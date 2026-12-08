// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

const money = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);

/** Public selling-price evidence. Internal component allocations never belong here. */
export const intakeEffectiveChargeLineSchema = z.object({
  key: z.string().min(1),
  kind: z.enum(["GROUP_BASE", "STANDALONE_BASE", "PROCESS", "LEGACY_ITEM"]),
  groupId: z.uuid().nullable(),
  itemId: z.uuid().nullable(),
  processLineId: z.uuid().nullable(),
  decisionKind: z.enum(["CONFIRMED_AMOUNT", "CONFIRMED_ZERO", "UNDECIDED"]),
  label: z.string().min(1),
  listPriceWon: money.nullable(),
  discountWon: money.nullable(),
  finalPriceWon: money.nullable(),
  zeroReason: z.string().nullable(),
  isStartingPrice: z.boolean(),
  priceRevision: money,
  basisFingerprint: fingerprint,
}).strict();
export type IntakeEffectiveChargeLine = z.infer<typeof intakeEffectiveChargeLineSchema>;

export const intakeEffectivePricingGroupSchema = z.object({
  groupId: z.uuid(),
  label: z.string().min(1),
  componentItemIds: z.array(z.uuid()),
  activeItemIds: z.array(z.uuid()),
  basePricingMode: z.enum(["GROUP", "STANDALONE", "CANCELLED"]),
}).strict();

export const intakeEffectivePricingSchema = z.object({
  version: z.literal(2),
  activeItemCount: money,
  subtotalWon: money,
  discountWon: money,
  serviceFeeWon: money,
  totalWon: money,
  confirmedChargeWon: money,
  undecidedChargeCount: money,
  pricingComplete: z.boolean(),
  hasStartingPrice: z.boolean(),
  lines: z.array(intakeEffectiveChargeLineSchema),
  groups: z.array(intakeEffectivePricingGroupSchema),
}).strict().superRefine((value, context) => {
  const keys = value.lines.map((line) => line.key);
  if (new Set(keys).size !== keys.length) {
    context.addIssue({ code: "custom", path: ["lines"], message: "유효 가격선 키가 중복됐습니다." });
  }
  for (const [index, line] of value.lines.entries()) {
    const values = [line.listPriceWon, line.discountWon, line.finalPriceWon];
    if (values.some((amount) => amount === null) && values.some((amount) => amount !== null)
      || line.listPriceWon !== null && line.discountWon !== null && line.finalPriceWon !== null
        && line.listPriceWon - line.discountWon !== line.finalPriceWon
      || line.decisionKind === "CONFIRMED_AMOUNT" && (line.listPriceWon === null || line.listPriceWon <= 0 || line.finalPriceWon === null)
      || line.decisionKind === "CONFIRMED_ZERO" && (line.finalPriceWon !== 0
        || (line.kind === "GROUP_BASE" || line.kind === "STANDALONE_BASE") && !line.zeroReason?.trim())
      || line.decisionKind === "UNDECIDED" && !line.isStartingPrice && line.finalPriceWon !== null
      || line.kind === "GROUP_BASE" && (line.groupId === null || line.itemId !== null)
      || line.kind !== "GROUP_BASE" && line.itemId === null
      || line.kind === "PROCESS" && line.processLineId === null) {
      context.addIssue({ code: "custom", path: ["lines", index], message: "유효 가격선의 금액과 의미가 일치하지 않습니다." });
    }
  }
  const groupedItems = new Set<string>();
  const groupIds = new Set<string>();
  for (const [index, group] of value.groups.entries()) {
    const componentIds = new Set(group.componentItemIds);
    const activeIds = new Set(group.activeItemIds);
    const lines = value.lines.filter((line) => line.groupId === group.groupId);
    const invalid = groupIds.has(group.groupId) || componentIds.size !== group.componentItemIds.length
      || activeIds.size !== group.activeItemIds.length || group.activeItemIds.some((id) => !componentIds.has(id))
      || group.componentItemIds.some((id) => groupedItems.has(id))
      || (group.basePricingMode === "CANCELLED") !== (activeIds.size === 0)
      || group.basePricingMode === "GROUP" && lines.filter((line) => line.kind === "GROUP_BASE").length !== 1
      || group.basePricingMode === "STANDALONE" && (lines.some((line) => line.kind === "GROUP_BASE")
        || group.activeItemIds.some((id) => lines.filter((line) => line.kind === "STANDALONE_BASE" && line.itemId === id).length !== 1))
      || lines.some((line) => line.itemId !== null && !activeIds.has(line.itemId));
    if (invalid) {
      context.addIssue({ code: "custom", path: ["groups", index], message: "상품그룹 구성품과 현재 기본 가격선이 일치하지 않습니다." });
    }
    groupIds.add(group.groupId);
    for (const id of group.componentItemIds) groupedItems.add(id);
  }
  if (value.lines.some((line) => line.groupId !== null && !groupIds.has(line.groupId))) {
    context.addIssue({ code: "custom", path: ["lines"], message: "부모 상품그룹이 없는 가격선은 사용할 수 없습니다." });
  }
  if (value.totalWon !== value.subtotalWon - value.discountWon + value.serviceFeeWon
    || value.confirmedChargeWon !== value.serviceFeeWon + value.lines.reduce((sum, line) => (
      sum + (line.decisionKind !== "UNDECIDED" && !line.isStartingPrice ? line.finalPriceWon ?? 0 : 0)
    ), 0)
    || value.undecidedChargeCount !== value.lines.filter((line) => line.decisionKind === "UNDECIDED").length
    || value.pricingComplete !== (value.undecidedChargeCount === 0)
    || value.hasStartingPrice !== value.lines.some((line) => line.isStartingPrice)) {
    context.addIssue({ code: "custom", path: ["totalWon"], message: "유효 가격 합계와 가격선 근거가 일치하지 않습니다." });
  }
});
export type IntakeEffectivePricing = z.infer<typeof intakeEffectivePricingSchema>;
