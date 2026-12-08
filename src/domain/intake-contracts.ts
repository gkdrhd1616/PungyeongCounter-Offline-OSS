// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { intakeDeliveryPlanSchema, type IntakeDeliveryPlan } from "@/domain/intake-delivery-plan";
import {
  INTAKE_STATES,
  type HoldState,
  type IntakeState,
  type SyncState,
  type WorkState,
} from "@/domain/laundry-workflow";
import { orderHubSourceOrderIdSchema } from "@/domain/orderhub-identifiers";
import { TAG_LABEL_PATTERN } from "@/domain/tag-sequence";
import { itemAttributeSelectionsSchema, type ItemAttributeSnapshot } from "@/domain/item-option-contracts";
import { paymentTimingSchema, type PaymentTiming } from "@/domain/payment-timing";

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();

const nullableOptionalText = (max: number) => z.string().trim().min(1).max(max).nullable().optional();

const customerPhoneSchema = z.string()
  .trim()
  .min(8, "전화번호가 너무 짧습니다.")
  .max(30)
  .regex(/^[0-9+()\-\s]+$/, "전화번호 형식이 올바르지 않습니다.")
  .refine((phone) => phone.replace(/\D/g, "").length >= 8, "전화번호 숫자를 8자리 이상 입력해 주세요.");

function checkConfirmedNoPhone(
  value: { phone?: string | null; confirmedNoPhone?: boolean },
  context: z.RefinementCtx,
) {
  if ((value.phone === null && value.confirmedNoPhone !== true)
    || (value.confirmedNoPhone === true && value.phone !== null)) {
    context.addIssue({ code: "custom", path: ["confirmedNoPhone"], message: "연락처 없음 여부를 명시적으로 확인해 주세요." });
  }
}

export const intakeItemSchema = z.object({
  catalogItemId: z.string().trim().min(1).max(300).optional(),
  itemName: z.string().trim().min(1, "품목명을 입력해 주세요.").max(200).optional(),
  laundryMethodId: z.string().trim().min(1).max(200).optional(),
  // Viewed policy expectation only. The server resolves the saved snapshot.
  // No parser default: existing pending requests retain their original hash.
  paymentTiming: paymentTimingSchema.optional(),
  manualPriceWon: z.number().int().min(0).max(10_000_000).optional(),
  treatment: optionalText(500),
  colorOrFeatures: optionalText(500),
  tagLabel: z.string()
    .trim()
    .regex(TAG_LABEL_PATTERN, "태그 번호는 NN-NNN 형식이어야 합니다.")
    .optional(),
  // Absent for legacy requests: do not add a default key to their retry hash.
  attributeSelections: itemAttributeSelectionsSchema.refine((items) => items.length > 0,
    "품목 특징을 한 개 이상 선택해 주세요.").optional(),
}).strict().refine(
  (item) => item.catalogItemId !== undefined || item.itemName !== undefined,
  { message: "가격표 품목 또는 직접 입력 품목명이 필요합니다." },
);

// Explicit new-intake choice, not a zero price or a default added to old hashes.
export const nativeIntakeUndecidedPriceSchema = z.object({ mode: z.literal("UNDECIDED") }).strict();
function checkNativeUndecidedPrice(
  value: { price?: { mode: "UNDECIDED" }; manualPriceWon?: number },
  context: z.RefinementCtx,
) {
  if (value.price !== undefined && value.manualPriceWon !== undefined) {
    context.addIssue({ code: "custom", path: ["manualPriceWon"], message: "금액 미정과 직접 금액을 함께 지정할 수 없습니다." });
  }
}

export const additionalIntakeProcessSchema = z.object({
  clientLineId: z.uuid(),
  catalogItemId: z.string().trim().min(1).max(300).optional(),
  laundryMethodId: z.string().trim().min(1).max(200).optional(),
  paymentTiming: paymentTimingSchema.optional(),
  // Explicit new-intake choice; paymentTiming above remains the viewed policy.
  paymentTimingOverride: paymentTimingSchema.optional(),
  manualPriceWon: z.number().int().min(0).max(10_000_000).optional(),
  price: nativeIntakeUndecidedPriceSchema.optional(),
  label: optionalText(200),
}).strict().refine(
  (line) => line.catalogItemId !== undefined || line.laundryMethodId !== undefined,
  { message: "추가 공정의 가격표 품목 또는 세탁방법을 선택해 주세요." },
).superRefine(checkNativeUndecidedPrice);

// Keep the original strict item contract for ADD_ITEMS. No default here:
// older creation requests must retain their exact parsed JSON and retry hash.
export const nativeCreateIntakeItemSchema = intakeItemSchema.safeExtend({
  paymentTimingOverride: paymentTimingSchema.optional(),
  price: nativeIntakeUndecidedPriceSchema.optional(),
  additionalProcesses: z.array(additionalIntakeProcessSchema).min(1).max(10).optional(),
}).superRefine((item, context) => {
  checkNativeUndecidedPrice(item, context);
  const seenLineIds = new Set<string>();
  item.additionalProcesses?.forEach((line, index) => {
    const lineId = line.clientLineId.toLowerCase();
    if (seenLineIds.has(lineId)) {
      context.addIssue({ code: "custom", path: ["additionalProcesses", index, "clientLineId"],
        message: "같은 추가 공정을 한 품목에 두 번 보낼 수 없습니다." });
    }
    seenLineIds.add(lineId);
  });
});

/**
 * D③-1: the earlier tag assignments staff confirmed after a 409
 * TAG_RECENT_OVERLAP, by the `tagAssignmentId` each overlap line carried. The server saves only when the overlaps it
 * re-reads under the store's tag lock are exactly this set; a confirmation is never for a number as such. Each id once.
 * Optional with no default: a request without it keeps its exact JSON and hash.
 */
export const confirmedTagOverlapIdsSchema = z.array(z.uuid("확인한 택 배정 ID 형식이 올바르지 않습니다."))
  .min(1).max(1000)
  .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, "같은 택 배정을 두 번 확인할 수 없습니다.");

export const orderHubPickupIntakeSourceSchema = z.object({
  stagingId: z.uuid(),
  sourceRevision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type OrderHubPickupIntakeSource = z.infer<typeof orderHubPickupIntakeSourceSchema>;

export const createIntakeSchema = z.object({
  customer: z.object({
    id: z.uuid().optional(),
    name: z.string().trim().max(100),
    phone: customerPhoneSchema.nullable(),
    address: optionalText(500),
    memo: optionalText(2_000),
    // No default: parsing an older phone-bearing request must preserve its
    // exact JSON/hash for intake.create.v1 and intake.submit.v1 recovery.
    confirmedNoPhone: z.boolean().optional(),
  }).strict().superRefine(checkConfirmedNoPhone),
  source: z.enum(["WALK_IN", "PHONE", "ORDERHUB"]),
  // New checkout sends false by default. Omitted older requests preserve both
  // their original retry hashes and the historical catalog-discount behavior.
  applyVisitDiscount: z.boolean().optional(),
  // a percent coupon chosen in the checkout popup, stored only as the intake's existing
  // discount rate (discount_basis_points). Any source; never together with the visit discount. Omitted when
  // no coupon is chosen, so every request without one keeps its exact JSON and hash.
  checkoutDiscountBasisPoints: z.number().int().min(1).max(10_000).optional(),
  // a fixed-amount coupon (won) chosen in the checkout popup. The server spreads it over the priced,
  // non-repair work in proportion to list price and stores the shares in the existing discount columns with
  // rate 0. Never together with the visit discount or a percent coupon; omitted when not chosen (same JSON/hash).
  checkoutFixedDiscountWon: z.number().int().min(1).max(2_147_483_647).optional(),
  // 0.0.719: the stored discount rules staff chose at checkout; never applied
  // automatically. The server prices each rule's latest ACTIVE revision in the create transaction. Parsed to lowercase
  // ascending ids, so every hash of the parsed request carries the sorted set. Never together with a checkout coupon;
  // the visit discount stays applyVisitDiscount. Omitted when none is chosen (same JSON/hash as before).
  discountRuleIds: z.array(z.uuid()).min(1).max(10)
    .transform((ids) => ids.map((id) => id.toLowerCase()).sort())
    .refine((ids) => ids.every((id, index) => index === 0 || ids[index - 1] !== id), "같은 할인 규칙을 두 번 고를 수 없습니다.")
    .optional(),
  sourceOrderId: orderHubSourceOrderIdSchema.optional(),
  // Only reviewed pickup staging uses this binding. Manual OrderHub reception
  // remains one-to-many; absent fields never change old request JSON/hashes.
  orderHubPickupSource: orderHubPickupIntakeSourceSchema.optional(),
  expectedDeliveryDate: z.iso.date().optional(),
  // Optional without defaults: old saved requests keep their exact JSON/hash.
  outboundHandoffMethod: z.enum(["UNDECIDED", "STORE_PICKUP", "ORDERHUB_DELIVERY", "LOCKER"]).optional(),
  deliveryPlan: intakeDeliveryPlanSchema.optional(),
  // Explicit timing for this new intake only, after each viewed policy check.
  // No default: older requests retain their exact parsed JSON and retry hash.
  paymentTimingOverride: paymentTimingSchema.optional(),
  lastTagLabel: z.string()
    .trim()
    .regex(TAG_LABEL_PATTERN, "마지막 태그 번호는 NN-NNN 형식이어야 합니다.")
    .optional(),
  items: z.array(nativeCreateIntakeItemSchema).min(1, "품목을 한 개 이상 등록해 주세요.").max(100),
  // D③-1: the confirmed earlier assignments of a recent-overlap warning. No default: older requests retain their exact
  // parsed JSON and retry hash.
  confirmedTagOverlapIds: confirmedTagOverlapIdsSchema.optional(),
}).strict().superRefine((value, context) => {
  const allowNamelessOrderHubPickup = value.source === "ORDERHUB"
    && value.orderHubPickupSource !== undefined
    && value.customer.phone !== null;
  if (!value.customer.name && !allowNamelessOrderHubPickup) {
    context.addIssue({ code: "custom", path: ["customer", "name"], message: "고객 이름을 입력해 주세요." });
  }
  if (value.applyVisitDiscount && value.source !== "WALK_IN") {
    context.addIssue({ code: "custom", path: ["applyVisitDiscount"], message: "방문 할인은 매장 방문 접수에만 적용할 수 있습니다." });
  }
  if (value.applyVisitDiscount && value.checkoutDiscountBasisPoints !== undefined) {
    context.addIssue({ code: "custom", path: ["checkoutDiscountBasisPoints"], message: "방문 할인과 쿠폰은 함께 적용할 수 없습니다." });
  }
  if (value.checkoutFixedDiscountWon !== undefined
    && (value.applyVisitDiscount || value.checkoutDiscountBasisPoints !== undefined)) {
    context.addIssue({ code: "custom", path: ["checkoutFixedDiscountWon"], message: "정액 쿠폰은 방문 할인이나 다른 쿠폰과 함께 적용할 수 없습니다." });
  }
  if (value.discountRuleIds !== undefined
    && (value.checkoutDiscountBasisPoints !== undefined || value.checkoutFixedDiscountWon !== undefined)) {
    context.addIssue({ code: "custom", path: ["discountRuleIds"], message: "할인 규칙과 쿠폰은 함께 적용할 수 없습니다." });
  }
  if (value.orderHubPickupSource !== undefined && value.source !== "ORDERHUB") {
    context.addIssue({ code: "custom", path: ["orderHubPickupSource"], message: "수거 원본은 오더허브 접수에만 연결할 수 있습니다." });
  }
  if (value.outboundHandoffMethod === "ORDERHUB_DELIVERY") {
    if (!value.customer.address || !value.expectedDeliveryDate || !value.deliveryPlan
      || value.deliveryPlan.readyDate !== value.expectedDeliveryDate) {
      context.addIssue({ code: "custom", path: ["deliveryPlan"], message: "배달 접수의 주소·기준일·배송 예정 정보를 확인해 주세요." });
    }
  } else if (value.deliveryPlan !== undefined) {
    context.addIssue({ code: "custom", path: ["deliveryPlan"], message: "배달 접수에만 배송 예정 정보를 보낼 수 있습니다." });
  }
  if (value.source === "ORDERHUB" && !value.sourceOrderId) {
    context.addIssue({
      code: "custom",
      path: ["sourceOrderId"],
      message: "오더허브 접수에는 sourceOrderId가 필요합니다.",
    });
  }
  if (value.source !== "ORDERHUB" && value.sourceOrderId) {
    context.addIssue({
      code: "custom",
      path: ["sourceOrderId"],
      message: "오더허브 접수가 아니면 sourceOrderId를 보낼 수 없습니다.",
    });
  }

  const explicitTagCount = value.items.filter((item) => item.tagLabel !== undefined).length;
  if (value.lastTagLabel && explicitTagCount > 0) {
    context.addIssue({
      code: "custom",
      path: ["items"],
      message: "자동 태그 배정에서는 품목별 tagLabel을 함께 보낼 수 없습니다.",
    });
  }
  if (!value.lastTagLabel && explicitTagCount !== value.items.length) {
    context.addIssue({
      code: "custom",
      path: ["lastTagLabel"],
      message: "lastTagLabel을 보내거나 모든 품목의 tagLabel을 지정해야 합니다.",
    });
  }

  const seenTags = new Set<string>();
  value.items.forEach((item, index) => {
    if (!item.tagLabel) return;
    const normalized = item.tagLabel.toLocaleUpperCase("ko-KR");
    if (seenTags.has(normalized)) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "tagLabel"],
        message: "한 접수에서 같은 태그를 두 번 사용할 수 없습니다.",
      });
    }
    seenTags.add(normalized);
  });
  const lineOwners = new Map<string, number>();
  value.items.forEach((item, itemIndex) => {
    item.additionalProcesses?.forEach((line, lineIndex) => {
      const lineId = line.clientLineId.toLowerCase();
      const previousItem = lineOwners.get(lineId);
      if (previousItem !== undefined && previousItem !== itemIndex) {
        context.addIssue({ code: "custom", path: ["items", itemIndex, "additionalProcesses", lineIndex, "clientLineId"],
          message: "같은 추가 공정 ID를 여러 품목에 사용할 수 없습니다." });
      }
      lineOwners.set(lineId, itemIndex);
    });
  });
});

export const intakeIdSchema = z.uuid();

const updateCustomerSchema = z.object({
  name: z.string().trim().min(1, "고객 이름을 입력해 주세요.").max(100).optional(),
  phone: customerPhoneSchema.nullable().optional(),
  address: nullableOptionalText(500),
  memo: nullableOptionalText(2_000),
  confirmedNoPhone: z.boolean().optional(),
}).strict().refine(
  (value) => value.name !== undefined
    || value.phone !== undefined
    || value.address !== undefined
    || value.memo !== undefined,
  { message: "수정할 고객정보를 한 개 이상 보내 주세요." },
).superRefine(checkConfirmedNoPhone);

const updateIntakeItemSchema = z.object({
  itemId: z.uuid(),
  catalogItemId: z.string().trim().min(1).max(300).optional(),
  laundryMethodId: z.string().trim().min(1).max(200).nullable().optional(),
  manualPriceWon: z.number().int().min(0).max(10_000_000).nullable().optional(),
  treatment: nullableOptionalText(500),
  colorOrFeatures: nullableOptionalText(500),
  // Omitted means unchanged; an explicit empty array clears only these labels.
  attributeSelections: itemAttributeSelectionsSchema.optional(),
}).strict().refine(
  (value) => value.catalogItemId !== undefined
    || value.laundryMethodId !== undefined
    || value.manualPriceWon !== undefined
    || value.treatment !== undefined
    || value.colorOrFeatures !== undefined
    || value.attributeSelections !== undefined,
  { message: "수정할 품목정보를 한 개 이상 보내 주세요." },
);

export const updateIntakeSchema = z.object({
  expectedVersion: z.number().int().positive(),
  customer: updateCustomerSchema.optional(),
  expectedDeliveryDate: z.iso.date().nullable().optional(),
  itemUpdates: z.array(updateIntakeItemSchema).min(1).max(100).optional(),
  cancelItemIds: z.array(z.uuid()).min(1).max(100).optional(),
  cancelIntake: z.literal(true).optional(),
}).strict().superRefine((value, context) => {
  if (value.customer === undefined
    && value.expectedDeliveryDate === undefined
    && value.itemUpdates === undefined
    && value.cancelItemIds === undefined
    && value.cancelIntake === undefined) {
    context.addIssue({ code: "custom", message: "수정할 접수정보를 한 개 이상 보내 주세요." });
  }
  if (value.cancelIntake && (
    value.customer !== undefined
    || value.expectedDeliveryDate !== undefined
    || value.itemUpdates !== undefined
    || value.cancelItemIds !== undefined
  )) {
    context.addIssue({
      code: "custom",
      path: ["cancelIntake"],
      message: "접수 전체 삭제는 다른 수정과 함께 처리할 수 없습니다.",
    });
  }
  const seenItemIds = new Set<string>();
  value.itemUpdates?.forEach((item, index) => {
    if (seenItemIds.has(item.itemId)) {
      context.addIssue({
        code: "custom",
        path: ["itemUpdates", index, "itemId"],
        message: "같은 품목을 한 요청에서 두 번 수정할 수 없습니다.",
      });
    }
    seenItemIds.add(item.itemId);
  });
  const seenCancelledItemIds = new Set<string>();
  value.cancelItemIds?.forEach((itemId, index) => {
    if (seenCancelledItemIds.has(itemId)) {
      context.addIssue({
        code: "custom",
        path: ["cancelItemIds", index],
        message: "같은 품목을 한 요청에서 두 번 삭제할 수 없습니다.",
      });
    }
    if (seenItemIds.has(itemId)) {
      context.addIssue({
        code: "custom",
        path: ["cancelItemIds", index],
        message: "같은 품목을 동시에 수정하고 삭제할 수 없습니다.",
      });
    }
    seenCancelledItemIds.add(itemId);
  });
});

export const listIntakesQuerySchema = z.object({
  query: z.string().trim().max(100, "검색어는 100자 이하여야 합니다.").optional(),
  intakeState: z.enum(INTAKE_STATES).optional(),
  customerId: z.uuid().optional(),
}).strict();

export const idempotencyKeySchema = z.string()
  .trim()
  .min(8, "Idempotency-Key는 8자 이상이어야 합니다.")
  .max(200)
  .regex(/^[A-Za-z0-9._:-]+$/, "Idempotency-Key 형식이 올바르지 않습니다.");

export type CreateIntakeInput = z.infer<typeof createIntakeSchema>;
export type AdditionalProcessInput = z.infer<typeof additionalIntakeProcessSchema>;
export type ListIntakesQuery = z.infer<typeof listIntakesQuerySchema>;
export type UpdateIntakeInput = z.infer<typeof updateIntakeSchema>;

export const intakeProcessLineSchema = z.object({
  id: z.uuid(),
  lineSeq: z.number().int().min(1).max(11),
  role: z.enum(["BASE", "ADDITIONAL"]),
  label: z.string().trim().min(1).max(200),
  catalogItemId: z.string().nullable(),
  catalogItemName: z.string().nullable(),
  catalogVersionId: z.string().nullable(),
  laundryMethodId: z.string().nullable(),
  laundryMethodName: z.string().nullable(),
  listPriceWon: z.number().int().min(0).nullable(),
  discountBasisPoints: z.number().int().min(0).max(10_000),
  discountWon: z.number().int().min(0).nullable(),
  finalPriceWon: z.number().int().min(0).nullable(),
  priceStatus: z.string().nullable(),
  isStartingPrice: z.boolean(),
  // Historical or older response rows have no established payment policy.
  paymentTiming: paymentTimingSchema.nullable().optional(),
}).strict().superRefine((line, context) => {
  if ((line.role === "BASE") !== (line.lineSeq === 1)) {
    context.addIssue({ code: "custom", path: ["lineSeq"], message: "공정 순서와 역할이 일치하지 않습니다." });
  }
  if (line.listPriceWon === null) {
    if (line.discountWon !== null || line.finalPriceWon !== null) {
      context.addIssue({ code: "custom", path: ["finalPriceWon"], message: "가격 미정 공정은 합계도 미정이어야 합니다." });
    }
  } else if (line.discountWon === null || line.finalPriceWon !== line.listPriceWon - line.discountWon
    // The rate rule, or a fixed coupon share (rate 0, 0..list price; 3, migration 055).
    || (line.discountWon !== Math.round(line.listPriceWon * line.discountBasisPoints / 10_000)
      && (line.discountBasisPoints !== 0 || line.discountWon > line.listPriceWon))) {
    context.addIssue({ code: "custom", path: ["finalPriceWon"], message: "공정 가격과 할인 합계가 일치하지 않습니다." });
  }
});

export type IntakeProcessLine = z.infer<typeof intakeProcessLineSchema>;

export type IntakeSummary = {
  id: string;
  version: number;
  intakeNo: string;
  intakeState: IntakeState;
  workState: WorkState;
  itemCount: number;
  shippedItemCount: number;
  tags: string[];
  items: Array<{
    id: string;
    productGroupLabel?: string;
    itemSeq: number;
    itemName: string;
    tagLabel: string | null;
    treatment: string | null;
    workState: WorkState;
    shippedAt: string | null;
    finalPriceWon: number | null;
  }>;
  customerName: string;
  customerPhone: string | null;
  expectedDeliveryDate: string | null;
  subtotalWon: number;
  discountBasisPoints: number;
  discountWon: number;
  serviceFeeWon: number;
  totalWon: number;
  pricingComplete: boolean;
  hasStartingPriceItems: boolean;
  createdAt: string;
  confirmedAt: string | null;
  shippedAt: string | null;
};

export type IntakeItemDetail = {
  tagColorCode?: string | null;
  id: string;
  itemUpdatedAt: string;
  itemSeq: number;
  itemName: string;
  treatment: string | null;
  colorOrFeatures: string | null;
  attributes?: ItemAttributeSnapshot[];
  catalogItemId: string | null;
  laundryMethodId: string | null;
  /** Intake-time base-work policy, not a payment or price-certainty fact. */
  paymentTiming?: PaymentTiming | null;
  manualPriceWon: number | null;
  pricingOverrideSource: "METHOD" | "MANUAL" | null;
  catalogItemName: string | null;
  basePriceWon: number | null;
  surchargeWon: number | null;
  listPriceWon: number | null;
  discountWon: number | null;
  finalPriceWon: number | null;
  legacyItemPriceRevision: string;
  priceStatus: string | null;
  isStartingPrice: boolean | null;
  tagLabel: string | null;
  tagProvider: string | null;
  workState: WorkState;
  holdState: HoldState;
  completedAt: string | null;
  outboundHandoffMethod: "UNDECIDED" | "STORE_PICKUP" | "ORDERHUB_DELIVERY" | "LOCKER";
  custodyState: "STORE" | "CUSTOMER" | "ORDERHUB_DRIVER" | "LEGACY_RELEASED_UNKNOWN";
  handedOffAt: string | null;
  handoffRevision: number;
  shippedAt: string | null;
  cancelledAt: string | null;
  processLines?: IntakeProcessLine[];
};

export type IntakeDetail = {
  /** Whether this detail read its current item colors. Older servers omit the field. */
  itemTagColorsRead?: boolean;
  effectivePricing?: import("@/domain/intake-effective-pricing").IntakeEffectivePricing;
  id: string;
  version: number;
  intakeNo: string;
  source: "ORDERHUB" | "WALK_IN" | "PHONE" | "REWORK";
  sourceOrderId: string | null;
  intakeState: IntakeState;
  workState: WorkState;
  holdState: HoldState;
  syncState: SyncState;
  outboundHandoffMethod: "UNDECIDED" | "STORE_PICKUP" | "ORDERHUB_DELIVERY" | "LOCKER";
  shippedAt: string | null;
  expectedDeliveryDate: string | null;
  deliveryPlan?: IntakeDeliveryPlan | null;
  subtotalWon: number;
  discountBasisPoints: number;
  discountWon: number;
  serviceFeeWon: number;
  totalWon: number;
  pricingComplete: boolean;
  hasStartingPriceItems: boolean;
  createdAt: string;
  confirmedAt: string | null;
  customer: {
    id: string;
    name: string;
    phone: string | null;
    address: string | null;
    memo: string | null;
  };
  itemCount: number;
  shippedItemCount: number;
  tags: string[];
  items: IntakeItemDetail[];
};
