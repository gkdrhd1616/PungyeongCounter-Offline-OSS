// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { AdditionalProcessInput, CreateIntakeInput, IntakeProcessLine } from "@/domain/intake-contracts";
import type { LaundryMethod } from "@/domain/laundry-method-contracts";
import type { PaymentTiming } from "@/domain/payment-timing";
import { applyMethodPriceRate, discountWon as rateDiscountWon } from "@/domain/price-arithmetic";
import { IntakeServiceError } from "@/server/errors";
import { resolveIntakePaymentTiming } from "@/server/intake-payment-timing";
import type { ResolvedPricingCatalogItem } from "@/device-core/pricing/catalog-read";

// The pure intake pricing kernel (WP4 PR6). Inputs in, result out: no database, no I/O, no clock and no randomness.
// src/server/intake-pricing.ts reads the catalog items and laundry methods and calls computeIntakePricing; it re-exports
// every name it exported before. PricingKernelInput is the seam later discount settings plug into.

export type ResolvedCreateItem = {
  input: CreateIntakeInput["items"][number];
  itemName: string;
  catalog: ResolvedPricingCatalogItem | null;
  method: LaundryMethod | null;
  paymentTiming: PaymentTiming;
  effectiveListPriceWon: number | null;
  overrideSource: "METHOD" | "MANUAL" | null;
  /** The method price rate (%) effectiveListPriceWon was multiplied by; null when none was applied. */
  methodPriceRatePercent?: number | null;
  discountWon: number | null;
  finalPriceWon: number | null;
  processLines?: ResolvedIntakeProcessLine[];
};

const MAXIMUM_LINE_PRICE_WON = 2_147_483_647;

/**
 * the list price of a catalog-priced line with an ordinary method that has a rate. Only a
 * price the catalog decided is multiplied: a price typed by staff, an undecided price, a repair price (REPLACE) and a
 * product group's price are never passed here. Returns the rate it applied, or null when the price stays as it was.
 * a starting price ("○○원부터", catalog isStartingPrice) is only a reference decided after
 * inspection, so it takes no rate: the reference stays the catalog's number and no rate is recorded. New intakes only;
 * an accepted line keeps the amount and rate it was saved with.
 */
function rateCatalogListPrice(
  listPriceWon: number | null,
  method: LaundryMethod | null,
  isStartingPrice: boolean,
): { listPriceWon: number | null; methodPriceRatePercent: number | null } {
  const rate = method?.pricingMode === "BASE" && !isStartingPrice ? method.priceRatePercent ?? null : null;
  if (listPriceWon === null || rate === null || rate === 100) return { listPriceWon, methodPriceRatePercent: null };
  const rated = applyMethodPriceRate(listPriceWon, rate);
  if (!Number.isSafeInteger(rated) || rated > MAXIMUM_LINE_PRICE_WON) {
    throw new IntakeServiceError("INTAKE_PRICE_OUT_OF_RANGE",
      "처리 방법 배율을 적용한 금액이 저장 범위(0~2,147,483,647원)를 벗어났습니다. 배율을 확인해 주세요.", 400,
      { maximumHeaderAmountWon: MAXIMUM_LINE_PRICE_WON });
  }
  return { listPriceWon: rated, methodPriceRatePercent: rate };
}

export type ResolvedIntakeProcessLine = Omit<IntakeProcessLine, "id"> & {
  // Dry pricing stays deterministic. The insert helper assigns an absent ID
  // exactly once inside the caller's creation transaction.
  id?: string;
  clientLineId: string | null;
  catalogRevision: number | null;
  methodRevision: number | null;
  methodPricingMode: "BASE" | "REPLACE" | null;
  /** The method price rate (%) listPriceWon was multiplied by; null when none was applied. */
  methodPriceRatePercent: number | null;
  manualPriceWon: number | null;
  basePriceWon: number | null;
  surchargeWon: number | null;
  /** Quote-only source revision. Never added to monetary fingerprints. */
  paymentTimingCategoryRevision?: number | null;
};

export type IntakePricing = {
  items: ResolvedCreateItem[];
  catalogVersionId: string | null;
  subtotalWon: number;
  discountBasisPoints: number;
  discountWon: number;
  serviceFeeWon: number;
  totalWon: number;
  pricingComplete: boolean;
  hasStartingPriceItems: boolean;
  /** Indices of items priced as 쿠폰 적용 제외 (rate 0 / no fixed share) by this pricing. */
  couponExcludedItemIndices: number[];
  /** Rule pricing only (discountRules given): what each rule took off and where. Never set by request pricing. */
  discountApplications?: DiscountRuleApplication[];
};

export function processLine(
  resolved: Omit<ResolvedCreateItem, "processLines">,
  lineSeq: number,
  role: "BASE" | "ADDITIONAL",
  clientLineId: string | null,
  label: string,
  discountBasisPoints: number,
): ResolvedIntakeProcessLine {
  const { catalog, method, input, overrideSource } = resolved;
  return {
    lineSeq,
    role,
    clientLineId,
    label,
    catalogItemId: catalog?.id ?? null,
    catalogItemName: catalog?.itemName ?? null,
    catalogVersionId: catalog?.catalogVersionId ?? null,
    catalogRevision: catalog?.revision ?? null,
    laundryMethodId: method?.id ?? null,
    laundryMethodName: method?.name ?? null,
    methodRevision: method?.revision ?? null,
    methodPricingMode: method?.pricingMode ?? null,
    methodPriceRatePercent: resolved.methodPriceRatePercent ?? null,
    manualPriceWon: input.manualPriceWon ?? null,
    basePriceWon: overrideSource ? 0 : catalog?.basePriceWon ?? null,
    surchargeWon: overrideSource ? 0 : catalog?.surchargeWon ?? null,
    listPriceWon: resolved.effectiveListPriceWon,
    discountBasisPoints: method?.pricingMode === "REPLACE" ? 0 : discountBasisPoints,
    discountWon: resolved.discountWon,
    finalPriceWon: resolved.finalPriceWon,
    priceStatus: input.price?.mode === "UNDECIDED" ? "UNDECIDED" : overrideSource === "METHOD" ? "METHOD_PRICE"
      : overrideSource === "MANUAL" ? "MANUAL_PRICE" : catalog?.priceStatus ?? null,
    isStartingPrice: input.price?.mode !== "UNDECIDED" && overrideSource === null && catalog?.isStartingPrice === true,
    paymentTiming: resolved.paymentTiming,
    paymentTimingCategoryRevision: catalog?.categoryRevision ?? null,
  };
}

export function resolveAdditionalProcess(
  line: AdditionalProcessInput,
  lineSeq: number,
  catalogById: Map<string, ResolvedPricingCatalogItem>,
  methodsById: Map<string, LaundryMethod>,
  discountBasisPoints: number,
): ResolvedIntakeProcessLine {
  const catalog = line.catalogItemId ? catalogById.get(line.catalogItemId) ?? null : null;
  const method = line.laundryMethodId ? methodsById.get(line.laundryMethodId) ?? null : null;
  if (line.catalogItemId && !catalog) {
    throw new IntakeServiceError("CATALOG_ITEM_NOT_FOUND", "추가 공정의 가격표 품목을 찾을 수 없습니다.", 400);
  }
  if (line.laundryMethodId && !method) {
    throw new IntakeServiceError("LAUNDRY_METHOD_NOT_FOUND", "추가 공정의 세탁방법을 찾을 수 없습니다.", 400);
  }
  let effectiveListPriceWon = catalog?.listPriceWon ?? null;
  let overrideSource: "METHOD" | "MANUAL" | null = null;
  let methodPriceRatePercent: number | null = null;
  let lineDiscountBasisPoints = discountBasisPoints;
  if (line.price?.mode === "UNDECIDED") {
    effectiveListPriceWon = null;
    // The original method remains a REPLACE method even before its price is known.
    overrideSource = method?.pricingMode === "REPLACE" ? "METHOD" : null;
  } else if (method?.pricingMode === "REPLACE") {
    effectiveListPriceWon = line.manualPriceWon ?? method.defaultPriceWon;
    if (effectiveListPriceWon === null) {
      throw new IntakeServiceError("ADDITIONAL_PROCESS_PRICE_REQUIRED", "추가 공정 가격을 입력해 주세요.", 400);
    }
    overrideSource = line.manualPriceWon !== undefined ? "MANUAL" : "METHOD";
    lineDiscountBasisPoints = 0;
  } else if (line.manualPriceWon !== undefined) {
    effectiveListPriceWon = line.manualPriceWon;
    overrideSource = "MANUAL";
  } else if (!catalog) {
    // A method describes work, not a second garment. Never fall back to the
    // physical item's catalog price for a method-only additional process.
    throw new IntakeServiceError("ADDITIONAL_PROCESS_PRICE_REQUIRED", "추가 공정 가격을 입력해 주세요.", 400);
  } else {
    // The catalog decided this line's price: the method's rate applies, except on a
    // starting price.
    ({ listPriceWon: effectiveListPriceWon, methodPriceRatePercent } = rateCatalogListPrice(effectiveListPriceWon, method,
      catalog.isStartingPrice === true));
  }
  const discountWon = effectiveListPriceWon === null ? null
    : rateDiscountWon(effectiveListPriceWon, lineDiscountBasisPoints);
  return processLine({
    input: line,
    itemName: catalog?.itemName ?? method?.name ?? line.label ?? "추가 공정",
    catalog,
    method,
    paymentTiming: resolveIntakePaymentTiming(catalog, method, line.paymentTiming),
    effectiveListPriceWon,
    overrideSource,
    methodPriceRatePercent,
    discountWon,
    finalPriceWon: effectiveListPriceWon === null ? null : effectiveListPriceWon - (discountWon ?? 0),
  }, lineSeq, "ADDITIONAL", line.clientLineId,
  line.label ?? method?.name ?? catalog?.itemName ?? "추가 공정", discountBasisPoints);
}

/**
 * spread a fixed-amount coupon over eligible list prices in proportion to them. Each share is
 * floor(amount x weight / total); the leftover won go one each to the largest remainders (earlier first on a tie),
 * so the shares add up to the amount exactly and none exceeds its own list price. Exact integer arithmetic.
 */
export function allocateFixedCheckoutDiscount(amountWon: number, weightsWon: readonly number[]): number[] {
  const total = weightsWon.reduce((sum, weight) => sum + BigInt(weight), 0n);
  const amount = BigInt(amountWon);
  if (amount < 1n || amount > total) {
    throw new IntakeServiceError("CHECKOUT_COUPON_EXCEEDS_ELIGIBLE", total === 0n
      ? "정액 쿠폰을 적용할 수 있는 작업이 없습니다(쿠폰 적용 제외 상품·수선·시작가·세트 구성품은 쿠폰을 받지 않습니다). 쿠폰을 빼고 접수해 주세요."
      : "정액 쿠폰 금액이 할인할 수 있는 금액(가격이 정해진 수선 외 작업의 합계, 쿠폰 적용 제외 상품 제외)보다 큽니다. 쿠폰 금액을 확인해 주세요.", 400,
      { eligibleWon: Number(total) });
  }
  const shares = weightsWon.map((weight) => (amount * BigInt(weight)) / total);
  let leftover = amount - shares.reduce((sum, share) => sum + share, 0n);
  const order = weightsWon.map((weight, index) => ({ index, remainder: (amount * BigInt(weight)) % total }))
    .filter((entry) => entry.remainder > 0n)
    .sort((left, right) => (left.remainder === right.remainder ? left.index - right.index
      : left.remainder > right.remainder ? -1 : 1));
  for (const entry of order) {
    if (leftover === 0n) break;
    shares[entry.index] += 1n;
    leftover -= 1n;
  }
  return shares.map(Number);
}

function applyFixedCheckoutDiscount(
  items: ResolvedCreateItem[], amountWon: number, excludedItemIndices: readonly number[] = [],
): ResolvedCreateItem[] {
  // Eligible: priced work that is not repair (REPLACE) and not a product group component (group pricing is decided
  // later from the intake rate). An item counts only when it is fully priced and holds no starting price (시작가,
  // confirmed after inspection): the preview's confirmed amounts leave such an item out, and confirming a starting
  // price later must not meet a share. An item with process lines contributes each eligible line.
  const targets: Array<{ itemIndex: number; lineIndex: number | null; weight: number }> = [];
  items.forEach((item, itemIndex) => {
    const startingPrice = item.processLines ? item.processLines.some((line) => line.isStartingPrice)
      : item.overrideSource === null && item.catalog?.isStartingPrice === true;
    if (excludedItemIndices.includes(itemIndex) || item.effectiveListPriceWon === null || startingPrice) return;
    if (item.processLines) {
      item.processLines.forEach((line, lineIndex) => {
        if (line.listPriceWon !== null && line.listPriceWon > 0 && line.methodPricingMode !== "REPLACE") {
          targets.push({ itemIndex, lineIndex, weight: line.listPriceWon });
        }
      });
    } else if (item.effectiveListPriceWon > 0 && item.method?.pricingMode !== "REPLACE") {
      targets.push({ itemIndex, lineIndex: null, weight: item.effectiveListPriceWon });
    }
  });
  const shares = allocateFixedCheckoutDiscount(amountWon, targets.map((target) => target.weight));
  const next = items.map((item) => ({ ...item, ...(item.processLines ? { processLines: [...item.processLines] } : {}) }));
  targets.forEach((target, index) => {
    const item = next[target.itemIndex];
    const share = shares[index];
    if (target.lineIndex === null) {
      item.discountWon = share;
      item.finalPriceWon = (item.effectiveListPriceWon as number) - share;
      return;
    }
    const lines = item.processLines as ResolvedIntakeProcessLine[];
    const line = lines[target.lineIndex];
    lines[target.lineIndex] = { ...line, discountWon: share, finalPriceWon: (line.listPriceWon as number) - share };
  });
  return next.map((item) => {
    if (!item.processLines || item.effectiveListPriceWon === null) return item;
    return {
      ...item,
      discountWon: item.processLines.reduce((sum, line) => sum + (line.discountWon ?? 0), 0),
      finalPriceWon: item.processLines.reduce((sum, line) => sum + (line.finalPriceWon ?? 0), 0),
    };
  });
}

export type PricingKernelOptions = { forceBaseProcessItemIndices?: readonly number[];
  /** Goal 3 (migration 056): items added to an intake recorded as a percent coupon intake. With the saved rate, an
   * item whose catalog item is 쿠폰 적용 제외 (server catalog row) takes rate 0, as it would have at creation. */
  savedPercentCoupon?: true };

/** Everything the kernel prices from: the request, the saved rate (added items), the options and the read catalog. */
export type PricingKernelInput = {
  input: Pick<CreateIntakeInput, "source" | "items" | "applyVisitDiscount" | "checkoutDiscountBasisPoints" | "checkoutFixedDiscountWon">;
  savedDiscountBasisPoints?: number;
  options: PricingKernelOptions;
  catalogById: Map<string, ResolvedPricingCatalogItem>;
  methodsById: Map<string, LaundryMethod>;
  /** 0.0.719 configurable discounts. Absent (every caller today): the request's own discount fields are priced as
   * before, unchanged. Present (even empty): the discounts come only from these rules; see computeRuleIntakePricing. */
  discountRules?: readonly DiscountRuleV1[];
};

export function computeIntakePricing(kernelInput: PricingKernelInput): IntakePricing {
  if (kernelInput.discountRules !== undefined) return computeRuleIntakePricing(kernelInput, kernelInput.discountRules);
  return computeRequestDiscountIntakePricing(kernelInput);
}

/** The pricing of the request's own discount fields (visit, percent coupon, fixed coupon, saved rate). */
function computeRequestDiscountIntakePricing(kernelInput: PricingKernelInput): IntakePricing {
  const { input, savedDiscountBasisPoints, options, catalogById, methodsById } = kernelInput;
  const catalogVersionIds = new Set([...catalogById.values()].map((item) => item.catalogVersionId));
  if (catalogVersionIds.size > 1) {
    throw new IntakeServiceError(
      "CATALOG_VERSION_MISMATCH",
      "서로 다른 가격표 버전의 품목을 한 접수에 사용할 수 없습니다.",
      409,
    );
  }
  const catalogVersionId = catalogVersionIds.values().next().value ?? null;
  // New checkout requests explicitly send false unless a discount is selected.
  // Omission retains the pre-checkout contract for frozen/B4 historical replay;
  // never reinterpret an older captured request at a different price.
  // A chosen percent coupon is the intake's rate instead; the contract
  // refuses it together with the visit discount.
  // ADD_ITEMS retains the intake's already agreed discount.
  // A fixed-amount coupon keeps the rate at 0 and is spread over the priced work below.
  const versionPolicy = catalogById.values().next().value;
  const fixedCheckoutDiscountWon = savedDiscountBasisPoints === undefined ? input.checkoutFixedDiscountWon : undefined;
  const discountBasisPoints = savedDiscountBasisPoints ?? input.checkoutDiscountBasisPoints
    ?? (fixedCheckoutDiscountWon !== undefined ? 0
      : input.source === "WALK_IN" && input.applyVisitDiscount !== false ? (versionPolicy?.visitDiscountBasisPoints ?? 0) : 0);
  // an item whose catalog item is set to 쿠폰 적용 제외 (Settings > 품목, read here from the
  // server's catalog row, never from the request) gets neither checkout coupon. Only a coupon chosen for this new
  // intake: a saved rate (added items) and the visit discount are unchanged. Product group components keep their rule.
  const percentCoupon = savedDiscountBasisPoints === undefined && input.checkoutDiscountBasisPoints !== undefined;
  const savedPercentCoupon = savedDiscountBasisPoints !== undefined && options.savedPercentCoupon === true;
  const couponExcludedItemIndices = percentCoupon || fixedCheckoutDiscountWon !== undefined || savedPercentCoupon
    ? input.items.flatMap((item, index) => item.catalogItemId && catalogById.get(item.catalogItemId)?.couponExcluded === true
      && !options.forceBaseProcessItemIndices?.includes(index) ? [index] : [])
    : [];
  if (percentCoupon && input.items.length > 0 && couponExcludedItemIndices.length === input.items.length) {
    throw new IntakeServiceError("CHECKOUT_COUPON_NO_ELIGIBLE_ITEMS",
      "모든 상품이 쿠폰 적용 제외라 쿠폰을 적용할 수 없습니다. 쿠폰을 빼고 접수해 주세요.", 400);
  }
  const rateItems = input.items.map<ResolvedCreateItem>((item, itemIndex) => {
    const catalog = item.catalogItemId ? catalogById.get(item.catalogItemId) ?? null : null;
    const method = item.laundryMethodId ? methodsById.get(item.laundryMethodId) ?? null : null;
    if (item.manualPriceWon !== undefined && !catalog) {
      throw new IntakeServiceError("MANUAL_PRICE_REQUIRES_CATALOG", "직접 가격은 가격표 품목을 선택한 경우에만 입력할 수 있습니다.", 400);
    }
    let effectiveListPriceWon = catalog?.listPriceWon ?? null;
    let overrideSource: "METHOD" | "MANUAL" | null = null;
    let methodPriceRatePercent: number | null = null;
    // A coupon-excluded item takes rate 0 on every line (fixed coupons already run at rate 0).
    const couponExcluded = couponExcludedItemIndices.includes(itemIndex);
    const itemRate = couponExcluded ? 0 : discountBasisPoints;
    let itemDiscountBasisPoints = itemRate;
    if (item.price?.mode === "UNDECIDED") {
      effectiveListPriceWon = null;
      overrideSource = method?.pricingMode === "REPLACE" ? "METHOD" : null;
      if (overrideSource === "METHOD") itemDiscountBasisPoints = 0;
    } else if (method?.pricingMode === "REPLACE") {
      effectiveListPriceWon = item.manualPriceWon ?? method.defaultPriceWon;
      if (effectiveListPriceWon === null) {
        throw new IntakeServiceError("REPAIR_PRICE_REQUIRED", "수선가격을 입력해 주세요.", 400);
      }
      overrideSource = item.manualPriceWon !== undefined ? "MANUAL" : "METHOD";
      itemDiscountBasisPoints = 0;
    } else if (item.manualPriceWon !== undefined) {
      effectiveListPriceWon = item.manualPriceWon;
      overrideSource = "MANUAL";
    } else if (catalog && !options.forceBaseProcessItemIndices?.includes(itemIndex)) {
      // The catalog decided this item's price: the method's rate applies. A product
      // group component (forceBaseProcessItemIndices) keeps the price its group decided. The visit discount and the
      // coupons below are taken from the rated price. A starting price takes no rate.
      ({ listPriceWon: effectiveListPriceWon, methodPriceRatePercent } = rateCatalogListPrice(effectiveListPriceWon, method,
        catalog.isStartingPrice === true));
    }
    const discountWon = effectiveListPriceWon !== null
      ? rateDiscountWon(effectiveListPriceWon, itemDiscountBasisPoints)
      : null;
    const resolved: ResolvedCreateItem = {
      input: item,
      itemName: catalog?.itemName ?? (item.itemName as string),
      catalog,
      method,
      paymentTiming: resolveIntakePaymentTiming(catalog, method, item.paymentTiming),
      effectiveListPriceWon,
      overrideSource,
      methodPriceRatePercent,
      discountWon,
      finalPriceWon: effectiveListPriceWon === null ? null : effectiveListPriceWon - (discountWon ?? 0),
    };
    if (item.additionalProcesses === undefined && item.price?.mode !== "UNDECIDED"
      && !options.forceBaseProcessItemIndices?.includes(itemIndex)) return resolved;

    const lines = [
      processLine(resolved, 1, "BASE", null, method?.name ?? "기본 세탁", itemRate),
      ...(item.additionalProcesses ?? []).map((line, index) => (
        resolveAdditionalProcess(line, index + 2, catalogById, methodsById, itemRate)
      )),
    ];
    const complete = lines.every((line) => line.listPriceWon !== null);
    return {
      ...resolved,
      effectiveListPriceWon: complete ? lines.reduce((sum, line) => sum + (line.listPriceWon ?? 0), 0) : null,
      discountWon: complete ? lines.reduce((sum, line) => sum + (line.discountWon ?? 0), 0) : null,
      finalPriceWon: complete ? lines.reduce((sum, line) => sum + (line.finalPriceWon ?? 0), 0) : null,
      processLines: lines,
    };
  });
  const items = fixedCheckoutDiscountWon === undefined ? rateItems
    : applyFixedCheckoutDiscount(rateItems, fixedCheckoutDiscountWon,
      [...(options.forceBaseProcessItemIndices ?? []), ...couponExcludedItemIndices]);
  const subtotalWon = items.reduce((sum, item) => sum + (item.effectiveListPriceWon ?? 0), 0);
  const discountWon = items.reduce((sum, item) => sum + (item.discountWon ?? 0), 0);
  const serviceFeeWon = 0;
  const totalWon = subtotalWon - discountWon + serviceFeeWon;
  // Native multi-process requests can exceed the INTEGER intake header even
  // while each individual line is within its allowed price range. Fail before
  // persistence, without changing legacy single-process pricing behavior.
  const maximumHeaderAmountWon = 2_147_483_647;
  if (items.some((item) => item.processLines !== undefined)
    && [subtotalWon, discountWon, totalWon].some((amount) => (
      !Number.isSafeInteger(amount) || amount < 0 || amount > maximumHeaderAmountWon
    ))) {
    throw new IntakeServiceError(
      "INTAKE_PRICE_OUT_OF_RANGE",
      "공정 금액 합계가 접수 금액의 저장 범위(0~2,147,483,647원)를 벗어났습니다. 가격을 확인해 주세요.",
      400,
      { maximumHeaderAmountWon },
    );
  }
  return {
    items,
    catalogVersionId,
    subtotalWon,
    discountBasisPoints,
    discountWon,
    serviceFeeWon,
    totalWon,
    pricingComplete: items.every((item) => item.effectiveListPriceWon !== null),
    hasStartingPriceItems: items.some((item) => item.processLines
      ? item.processLines.some((line) => line.isStartingPrice)
      : item.overrideSource === null && item.catalog?.isStartingPrice),
    couponExcludedItemIndices,
  };
}

// ---- Goal 3 (migration 056): the intake's discount kind and per-item coupon exclusion facts ----
export type IntakeDiscountKind = "NONE" | "VISIT" | "PERCENT_COUPON" | "FIXED_COUPON" | "RULES";

/** The kind of the discount a new intake was created with, from its validated request and its priced rate. */
export function intakeDiscountKind(
  input: Pick<CreateIntakeInput, "checkoutDiscountBasisPoints" | "checkoutFixedDiscountWon" | "discountRuleIds">,
  discountBasisPoints: number,
): IntakeDiscountKind {
  // Chosen stored rules price in shares mode (rate 0); the stored applications say what was applied.
  if (input.discountRuleIds !== undefined) return "RULES";
  if (input.checkoutFixedDiscountWon !== undefined) return "FIXED_COUPON";
  if (input.checkoutDiscountBasisPoints !== undefined) return "PERCENT_COUPON";
  return discountBasisPoints > 0 ? "VISIT" : "NONE";
}

type SavedItemRow = { pricing_override_source?: unknown; list_price_won_snapshot?: unknown; discount_won_snapshot?: unknown };
type SavedLineRow = { method_pricing_mode?: unknown; discount_basis_points?: unknown };
/**
 * Whether a saved item of a percent coupon intake was 쿠폰 적용 제외, only where its saved rows prove it. A non-repair
 * process line carries the item's rate (0: excluded, the intake rate: not excluded); repair-only lines prove nothing.
 * Without process lines only a catalog-priced item whose intake-rate discount would be positive proves it (discount 0:
 * excluded; that discount: not excluded). null: not provable.
 */
export function couponExclusionFromSavedRows(
  discountBasisPoints: number, item: SavedItemRow, lines: readonly SavedLineRow[],
): boolean | null {
  if (lines.length > 0) {
    const rates = new Set(lines.filter((line) => line.method_pricing_mode !== "REPLACE").map((line) => Number(line.discount_basis_points)));
    if (rates.size !== 1) return null;
    const [rate] = rates;
    return rate === 0 ? true : rate === discountBasisPoints ? false : null;
  }
  if (item.pricing_override_source !== null || typeof item.list_price_won_snapshot !== "number") return null;
  const discount = rateDiscountWon(item.list_price_won_snapshot, discountBasisPoints);
  if (discount <= 0) return null;
  return item.discount_won_snapshot === 0 ? true : item.discount_won_snapshot === discount ? false : null;
}

// ---- 0.0.719 configurable discounts (schema design §6.6.4 PricingInputV1.rules) ----
//
// A discount rule is settings data; this one pure interpreter prices it. Nothing here reads storage: the caller passes
// the rules it already holds. IntakeCore.create passes them when a request carries discountRuleIds (the VISIT preset plus
// the chosen rules' latest ACTIVE revisions, read in its transaction) and stores the result under the INTAKE_CREATE
// head; discount-rule-canonical.ts holds the row mapping below and the canonical rule_json / content_sha256.
//
// How a stored snapshot maps to DiscountRuleV1 (one `discount_rule_revisions` row, or its copy in the device
// historical snapshot): rule_id -> ruleId, revision -> revision, content_sha256 -> contentSha256, method -> method,
// value_bps -> valueBps (PERCENT) / value_won -> valueWon (FIXED), min_subtotal_won -> minSubtotalWon (0 when no
// minimum), target_category_ids -> targetCategoryIds (NULL -> null = every category), excluded_catalog_item_ids ->
// excludedCatalogItemIds, cap_won -> capWon (NULL -> null), combinable -> combinable; kind "RULE", schemaVersion 1.
// The catalog version's visit rate (price_catalog_versions.visit_discount_basis_points) maps through
// visitDiscountRulePreset (kind "VISIT"). The checkout coupons map through percentCouponRulePreset /
// fixedCouponRulePreset (kind "BUILTIN", ruleId "builtin:percent-coupon" / "builtin:fixed-coupon"). A stored
// application's kind is VISIT / BUILTIN / RULE, 1:1 with its rule_json.kind: VISIT and BUILTIN have no rule row
// (rule_id NULL), and BUILTIN is stored with builtin_rule_id = ruleId; only RULE names a stored rule revision.
// Category targets are matched against the catalog item's `category` value as the kernel reads it; a stored category
// id list must be written in that same key. A rule list is applied as given: the caller selects the rules of this
// intake (the visit preset plus what the operator chose), and each application below names its rule and revision so
// it can be recorded.

export const DISCOUNT_RULE_SCHEMA_VERSION = 1 as const;
/** Changes whenever the interpretation below changes (a new calculator version, never an in-place edit). */
export const DISCOUNT_RULE_CALCULATOR_VERSION = "counter-discount-rules-v1" as const;

type DiscountRuleCommonV1 = {
  schemaVersion: typeof DISCOUNT_RULE_SCHEMA_VERSION;
  /**
   * VISIT: the catalog version's visit discount (no stored rule row). BUILTIN: a built-in checkout coupon
   * ("builtin:percent-coupon" / "builtin:fixed-coupon"; no stored rule row). RULE: a stored rule revision.
   */
  kind: "VISIT" | "BUILTIN" | "RULE";
  ruleId: string;
  revision: number;
  contentSha256: string | null;
  /** The rule applies only when the list prices of the lines it can discount add up to at least this. 0: no minimum. */
  minSubtotalWon: number;
  /** Catalog category keys whose items the rule discounts; null: every category. */
  targetCategoryIds: readonly string[] | null;
  /** Catalog items the rule never discounts (쿠폰 적용 제외 for the coupon presets). */
  excludedCatalogItemIds: readonly string[];
  /** The most this rule takes off one intake; null: no cap. */
  capWon: number | null;
  /** false: the rule must be the only rule of the intake (the visit discount included). */
  combinable: boolean;
};
/** One discount rule, schema version 1. PERCENT: valueBps basis points of each line. FIXED: valueWon spread over lines. */
export type DiscountRuleV1 = DiscountRuleCommonV1 & ({ method: "PERCENT"; valueBps: number } | { method: "FIXED"; valueWon: number });

export type DiscountRuleApplication = {
  kind: DiscountRuleV1["kind"];
  ruleId: string;
  revision: number;
  contentSha256: string | null;
  method: DiscountRuleV1["method"];
  discountWon: number;
  /** Every line the rule could discount, in (item, line) order; lineSeq null: an item without process lines. */
  shares: Array<{ itemIndex: number; lineSeq: number | null; shareWon: number }>;
};

const PRESET_EXCLUSIONS: readonly string[] = [];
const VISIT_RULE_ID = "builtin:visit";
/** The only ruleIds a BUILTIN rule may carry (the table CHECK on builtin_rule_id allows the same two). */
const PERCENT_COUPON_RULE_ID = "builtin:percent-coupon";
const FIXED_COUPON_RULE_ID = "builtin:fixed-coupon";

/** Built-in preset: today's visit discount (all categories, no exclusions, combines with nothing that refuses it). */
export function visitDiscountRulePreset(valueBps: number): DiscountRuleV1 {
  return { schemaVersion: 1, kind: "VISIT", ruleId: VISIT_RULE_ID, revision: 1, contentSha256: null, method: "PERCENT",
    valueBps, minSubtotalWon: 0, targetCategoryIds: null, excludedCatalogItemIds: PRESET_EXCLUSIONS, capWon: null, combinable: true };
}

/** Built-in preset: today's percent checkout coupon, alone, without the 쿠폰 적용 제외 items. */
export function percentCouponRulePreset(valueBps: number, excludedCatalogItemIds: readonly string[]): DiscountRuleV1 {
  return { schemaVersion: 1, kind: "BUILTIN", ruleId: PERCENT_COUPON_RULE_ID, revision: 1, contentSha256: null,
    method: "PERCENT", valueBps, minSubtotalWon: 0, targetCategoryIds: null, excludedCatalogItemIds, capWon: null, combinable: false };
}

/** Built-in preset: today's fixed-amount checkout coupon, alone, without the 쿠폰 적용 제외 items. */
export function fixedCouponRulePreset(valueWon: number, excludedCatalogItemIds: readonly string[]): DiscountRuleV1 {
  return { schemaVersion: 1, kind: "BUILTIN", ruleId: FIXED_COUPON_RULE_ID, revision: 1, contentSha256: null,
    method: "FIXED", valueWon, minSubtotalWon: 0, targetCategoryIds: null, excludedCatalogItemIds, capWon: null, combinable: false };
}

/** Built-in preset: the coupon exclusion, i.e. the catalog items set to 쿠폰 적용 제외 (Settings > 품목). */
export function couponExcludedCatalogItemIds(catalogById: ReadonlyMap<string, ResolvedPricingCatalogItem>): string[] {
  return [...catalogById.values()].filter((item) => item.couponExcluded === true).map((item) => item.id);
}

/** The rules a new intake request's own discount fields stand for (the visit rate from the read catalog). */
export function requestDiscountRulePresets(
  input: Pick<CreateIntakeInput, "source" | "applyVisitDiscount" | "checkoutDiscountBasisPoints" | "checkoutFixedDiscountWon">,
  catalogById: ReadonlyMap<string, ResolvedPricingCatalogItem>,
): DiscountRuleV1[] {
  if (input.checkoutFixedDiscountWon !== undefined) {
    return [fixedCouponRulePreset(input.checkoutFixedDiscountWon, couponExcludedCatalogItemIds(catalogById))];
  }
  if (input.checkoutDiscountBasisPoints !== undefined) {
    return [percentCouponRulePreset(input.checkoutDiscountBasisPoints, couponExcludedCatalogItemIds(catalogById))];
  }
  const visitBasisPoints = catalogById.values().next().value?.visitDiscountBasisPoints ?? 0;
  return input.source === "WALK_IN" && input.applyVisitDiscount !== false && visitBasisPoints > 0
    ? [visitDiscountRulePreset(visitBasisPoints)] : [];
}

function ruleError(code: string, message: string, details?: Record<string, unknown>): IntakeServiceError {
  return new IntakeServiceError(code, message, 400, details);
}

function validateDiscountRule(rule: DiscountRuleV1): void {
  const int = (value: unknown, min: number, max: number) => Number.isSafeInteger(value) && (value as number) >= min
    && (value as number) <= max;
  const strings = (value: unknown) => Array.isArray(value) && value.every((entry) => typeof entry === "string");
  // VISIT and BUILTIN price outside shares mode (BUILTIN PERCENT) or name a plain built-in coupon, so they keep their
  // preset's shape: a carried rate must stand for the line amounts (no cap, no category target, no minimum, the
  // coupon alone), and a builtin_rule_id must name the coupon's own method. Anything else is a RULE.
  const presetShape = rule.capWon === null && rule.targetCategoryIds === null && rule.minSubtotalWon === 0;
  const valid = rule.schemaVersion === DISCOUNT_RULE_SCHEMA_VERSION
    && typeof rule.ruleId === "string" && rule.ruleId.length > 0
    && ((rule.kind === "VISIT" && rule.ruleId === VISIT_RULE_ID && rule.method === "PERCENT" && presetShape
        && Array.isArray(rule.excludedCatalogItemIds) && rule.excludedCatalogItemIds.length === 0)
      || (rule.kind === "BUILTIN" && presetShape && rule.combinable === false
        && ((rule.ruleId === PERCENT_COUPON_RULE_ID && rule.method === "PERCENT")
          || (rule.ruleId === FIXED_COUPON_RULE_ID && rule.method === "FIXED")))
      || (rule.kind === "RULE" && !rule.ruleId.startsWith("builtin:")))
    && int(rule.revision, 1, Number.MAX_SAFE_INTEGER)
    && (rule.contentSha256 === null || (typeof rule.contentSha256 === "string" && /^[a-f0-9]{64}$/.test(rule.contentSha256)))
    && (rule.method === "PERCENT" ? int(rule.valueBps, 0, 10_000)
      : rule.method === "FIXED" && int(rule.valueWon, 1, 2_147_483_647))
    && int(rule.minSubtotalWon, 0, 2_147_483_647)
    && (rule.targetCategoryIds === null || strings(rule.targetCategoryIds)) && strings(rule.excludedCatalogItemIds)
    && (rule.capWon === null || int(rule.capWon, 0, 2_147_483_647)) && typeof rule.combinable === "boolean";
  if (!valid) throw ruleError("DISCOUNT_RULE_INVALID", "할인 규칙 설정이 올바르지 않습니다.", { ruleId: rule.ruleId ?? null });
}

/**
 * Prices an intake from discount rules instead of the request's discount fields. Semantics (calculator v1):
 * - The request must not carry its own coupon, and there is no saved rate (added items keep request pricing).
 *   applyVisitDiscount is not read: the visit discount is the VISIT preset in the rule list.
 * - Lines are priced first without any discount (exactly as request pricing at rate 0), then the rules apply:
 *   all PERCENT rules, then all FIXED rules, each group in list order.
 * - A rule discounts an item when the item's catalog item is not in excludedCatalogItemIds and its catalog category is
 *   in targetCategoryIds (or that is null). A product group component (forced base process) is always discounted by a
 *   PERCENT rule (group pricing is decided later from the intake rate) and never by a FIXED rule, as today. In shares
 *   mode (below) the intake rate is 0 and a product group component stays in a PERCENT rule's eligible set with a
 * share of 0 (9c: group components 0 in a shares-mode intake, like today's fixed coupon), so the shares keys
 *   equal the eligible set discount_rule_line_eligible reads and an intake of group items alone is not refused.
 * - VISIT and BUILTIN rules keep their preset's shape (VISIT: "builtin:visit", PERCENT, no exclusions; BUILTIN:
 *   "builtin:percent-coupon" PERCENT or "builtin:fixed-coupon" FIXED, not combinable; both: no cap, no category target,
 *   no minimum). Any other shape is a RULE.
 * - PERCENT: each non-repair (REPLACE) line takes discountWon(list, valueBps) per rule; an undecided line takes none.
 * - Rates (discountBasisPoints): when no rule given is kind RULE and none is FIXED (so the VISIT preset alone or the
 *   BUILTIN percent coupon alone), the rule's rate is carried on each line it discounts and on the intake (an
 *   undecided line carries the rate too), as today. Otherwise (shares mode: any RULE rule or any FIXED rule) the
 *   intake and every process line carry discountBasisPoints 0 (a repair line keeps its own value, which is 0); the
 *   discount then lives only in the amounts and the applications' shares. Amounts, applications and shares are the
 *   same in both modes. Matches the stored invariant (check_price_operation_discounts, SHARES_MODE_RATE).
 *   Readers of a stored shares-mode intake must classify its discount from the stored applications, not from "rate 0
 *   with a discount" (that is not a fixed coupon), and must not give a later process the intake rate 0 as its rate.
 * - FIXED: min(valueWon, capWon) is spread with allocateFixedCheckoutDiscount over the lines today's fixed coupon
 *   spreads over (priced non-repair lines of fully priced items without a starting price), weighted by what each line
 *   still costs after the PERCENT rules. More than the eligible amount is refused, as today.
 * - capWon on a PERCENT rule: when its shares add up to more, the cap is spread over them with
 *   allocateFixedCheckoutDiscount (weights = the uncapped shares), so no line takes more than its uncapped share.
 * - minSubtotalWon: compared with the list prices of the priced lines the rule can discount; less is refused.
 * - combinable false: the rule must be the only rule given. A rule that can discount no item at all is refused.
 * - A line discounted beyond its list price (stacked rates over 100%) is refused.
 */
export function computeRuleIntakePricing(kernelInput: PricingKernelInput, rules: readonly DiscountRuleV1[]): IntakePricing {
  const { input, savedDiscountBasisPoints, options } = kernelInput;
  if (savedDiscountBasisPoints !== undefined || options.savedPercentCoupon === true
    || input.checkoutDiscountBasisPoints !== undefined || input.checkoutFixedDiscountWon !== undefined) {
    throw ruleError("DISCOUNT_RULES_CONFLICT", "할인 규칙과 요청의 쿠폰·저장된 할인율을 함께 쓸 수 없습니다.");
  }
  rules.forEach(validateDiscountRule);
  if (new Set(rules.map((rule) => rule.ruleId)).size !== rules.length) {
    throw ruleError("DISCOUNT_RULE_INVALID", "같은 할인 규칙을 두 번 적용할 수 없습니다.");
  }
  const lone = rules.find((rule) => !rule.combinable);
  if (lone && rules.length > 1) {
    throw ruleError("DISCOUNT_RULES_NOT_COMBINABLE", "다른 할인과 함께 쓸 수 없는 할인 규칙입니다.", { ruleId: lone.ruleId });
  }
  // Shares mode (S5 check_price_operation_discounts): a RULE rule or a FIXED rule; then no rate is carried.
  const sharesMode = rules.some((rule) => rule.kind === "RULE" || rule.method === "FIXED");
  const groupIndices = options.forceBaseProcessItemIndices ?? [];
  const base = computeRequestDiscountIntakePricing({
    ...kernelInput,
    input: { ...input, applyVisitDiscount: false, checkoutDiscountBasisPoints: undefined, checkoutFixedDiscountWon: undefined },
    discountRules: undefined,
  });
  type Slot = { itemIndex: number; lineIndex: number | null; lineSeq: number | null; listWon: number | null; repair: boolean;
    discount: number; basisPoints: number };
  const slots: Slot[] = [];
  base.items.forEach((item, itemIndex) => {
    if (item.processLines) {
      item.processLines.forEach((line, lineIndex) => slots.push({ itemIndex, lineIndex, lineSeq: line.lineSeq,
        listWon: line.listPriceWon, repair: line.methodPricingMode === "REPLACE", discount: 0, basisPoints: 0 }));
    } else {
      slots.push({ itemIndex, lineIndex: null, lineSeq: null, listWon: item.effectiveListPriceWon,
        repair: item.method?.pricingMode === "REPLACE", discount: 0, basisPoints: 0 });
    }
  });
  const excludedBy = (rule: DiscountRuleV1, itemIndex: number) => {
    const catalogItemId = base.items[itemIndex].input.catalogItemId;
    return !groupIndices.includes(itemIndex) && !!catalogItemId && rule.excludedCatalogItemIds.includes(catalogItemId);
  };
  const itemEligible = (rule: DiscountRuleV1, itemIndex: number) => {
    // A product group component is always in a PERCENT rule's eligible set (as discount_rule_line_eligible reads it);
    // in shares mode its share is 0, set where the PERCENT shares are computed.
    if (groupIndices.includes(itemIndex)) return true;
    if (excludedBy(rule, itemIndex)) return false;
    const category = base.items[itemIndex].catalog?.category;
    return rule.targetCategoryIds === null || (category !== undefined && rule.targetCategoryIds.includes(category));
  };
  const startingPrice = (item: ResolvedCreateItem) => item.processLines ? item.processLines.some((line) => line.isStartingPrice)
    : item.overrideSource === null && item.catalog?.isStartingPrice === true;
  const requireMinimum = (rule: DiscountRuleV1, eligible: readonly Slot[]) => {
    const basisWon = eligible.reduce((sum, slot) => sum + (slot.listWon ?? 0), 0);
    if (basisWon < rule.minSubtotalWon) {
      throw ruleError("DISCOUNT_RULE_MIN_SUBTOTAL_NOT_MET", "할인 규칙의 최소 금액에 미치지 않습니다.",
        { ruleId: rule.ruleId, minSubtotalWon: rule.minSubtotalWon, eligibleWon: basisWon });
    }
  };
  const applications: DiscountRuleApplication[] = [];
  const record = (rule: DiscountRuleV1, eligible: readonly Slot[], shares: readonly number[]) => {
    eligible.forEach((slot, index) => { slot.discount += shares[index]; });
    // Checked after every rule, so a FIXED rule never spreads over a line the rates already took past its price.
    if (eligible.some((slot) => slot.listWon !== null && slot.discount > slot.listWon)) {
      throw ruleError("DISCOUNT_RULES_EXCEED_PRICE", "할인 합계가 작업 가격보다 큽니다. 할인 규칙을 확인해 주세요.");
    }
    applications.push({ kind: rule.kind, ruleId: rule.ruleId, revision: rule.revision, contentSha256: rule.contentSha256,
      method: rule.method, discountWon: shares.reduce((sum, share) => sum + share, 0),
      shares: eligible.map((slot, index) => ({ itemIndex: slot.itemIndex, lineSeq: slot.lineSeq, shareWon: shares[index] })) });
  };
  let intakeBasisPoints = 0;
  const ordered = [...rules.filter((rule) => rule.method === "PERCENT"), ...rules.filter((rule) => rule.method === "FIXED")];
  for (const rule of ordered) {
    // FIXED: no eligible line is refused by allocateFixedCheckoutDiscount (CHECKOUT_COUPON_EXCEEDS_ELIGIBLE), as today.
    if (rule.method === "PERCENT" && base.items.length > 0 && !base.items.some((_, itemIndex) => itemEligible(rule, itemIndex))) {
      throw new IntakeServiceError("CHECKOUT_COUPON_NO_ELIGIBLE_ITEMS",
        "모든 상품이 쿠폰 적용 제외라 쿠폰을 적용할 수 없습니다. 쿠폰을 빼고 접수해 주세요.", 400, { ruleId: rule.ruleId });
    }
    if (rule.method === "PERCENT") {
      const eligible = slots.filter((slot) => !slot.repair && itemEligible(rule, slot.itemIndex));
      requireMinimum(rule, eligible);
      // Shares mode: a price decided later (an undecided line, a starting-price item) and a group component
      // keep their eligible key with share 0, so no later correction is locked by a share.
      let shares = eligible.map((slot) => slot.listWon === null || (sharesMode && (groupIndices.includes(slot.itemIndex)
        || startingPrice(base.items[slot.itemIndex]))) ? 0 : rateDiscountWon(slot.listWon, rule.valueBps));
      const total = shares.reduce((sum, share) => sum + share, 0);
      if (rule.capWon !== null && total > rule.capWon) {
        shares = rule.capWon === 0 ? shares.map(() => 0) : allocateFixedCheckoutDiscount(rule.capWon, shares);
      }
      eligible.forEach((slot) => { slot.basisPoints += rule.valueBps; });
      intakeBasisPoints += rule.valueBps;
      record(rule, eligible, shares);
      continue;
    }
    const eligible = slots.filter((slot) => {
      const item = base.items[slot.itemIndex];
      return !groupIndices.includes(slot.itemIndex) && itemEligible(rule, slot.itemIndex)
        && item.effectiveListPriceWon !== null && !startingPrice(item)
        && slot.listWon !== null && slot.listWon > 0 && !slot.repair;
    });
    requireMinimum(rule, eligible);
    const amountWon = rule.capWon === null ? rule.valueWon : Math.min(rule.valueWon, rule.capWon);
    const shares = amountWon === 0 ? eligible.map(() => 0)
      : allocateFixedCheckoutDiscount(amountWon, eligible.map((slot) => (slot.listWon as number) - slot.discount));
    record(rule, eligible, shares);
  }
  const items = base.items.map<ResolvedCreateItem>((item, itemIndex) => {
    const own = slots.filter((slot) => slot.itemIndex === itemIndex);
    if (!item.processLines) {
      const [slot] = own;
      return { ...item, discountWon: slot.listWon === null ? null : slot.discount,
        finalPriceWon: slot.listWon === null ? null : slot.listWon - slot.discount };
    }
    const processLines = item.processLines.map((line, lineIndex) => {
      const slot = own.find((entry) => entry.lineIndex === lineIndex) as Slot;
      return { ...line, discountBasisPoints: slot.repair ? line.discountBasisPoints : sharesMode ? 0 : slot.basisPoints,
        discountWon: slot.listWon === null ? null : slot.discount,
        finalPriceWon: slot.listWon === null ? null : slot.listWon - slot.discount };
    });
    const complete = item.effectiveListPriceWon !== null;
    return { ...item, processLines,
      discountWon: complete ? processLines.reduce((sum, line) => sum + (line.discountWon ?? 0), 0) : null,
      finalPriceWon: complete ? processLines.reduce((sum, line) => sum + (line.finalPriceWon ?? 0), 0) : null };
  });
  const subtotalWon = base.subtotalWon;
  const discountWon = items.reduce((sum, item) => sum + (item.discountWon ?? 0), 0);
  const serviceFeeWon = 0;
  const totalWon = subtotalWon - discountWon + serviceFeeWon;
  return {
    items,
    catalogVersionId: base.catalogVersionId,
    subtotalWon,
    discountBasisPoints: sharesMode ? 0 : intakeBasisPoints,
    discountWon,
    serviceFeeWon,
    totalWon,
    pricingComplete: base.pricingComplete,
    hasStartingPriceItems: base.hasStartingPriceItems,
    couponExcludedItemIndices: base.items.flatMap((_, itemIndex) => rules.some((rule) => excludedBy(rule, itemIndex)) ? [itemIndex] : []),
    discountApplications: applications,
  };
}
