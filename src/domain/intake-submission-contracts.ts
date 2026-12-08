// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { intakeDeliveryPlanSchema } from "@/domain/intake-delivery-plan";
import { createIntakeSchema, idempotencyKeySchema, intakeProcessLineSchema, type IntakeDetail } from "@/domain/intake-contracts";
import { HOLD_STATES, INTAKE_STATES, SYNC_STATES, WORK_STATES } from "@/domain/laundry-workflow";
import { itemAttributeSnapshotSchema } from "@/domain/item-option-contracts";
import { paymentTimingSchema } from "@/domain/payment-timing";
import { intakeEffectivePricingSchema } from "@/domain/intake-effective-pricing";
import { TAG_LABEL_PATTERN } from "@/domain/tag-sequence";

export const intakeSubmissionRequestSchema = z.object({
  createKey: idempotencyKeySchema,
  input: createIntakeSchema,
}).strict();
export type IntakeSubmissionRequest = z.infer<typeof intakeSubmissionRequestSchema>;

/** Hash this exact UTF-8 string with SHA-256: identical to legacy intake.create.v1. */
export function intakeSubmissionHashSource(input: IntakeSubmissionRequest["input"]): string {
  return JSON.stringify(createIntakeSchema.parse(input));
}
const amount = z.number().int().nonnegative();
const dateTime = z.iso.datetime();
const handoffMethod = z.enum(["UNDECIDED", "STORE_PICKUP", "ORDERHUB_DELIVERY", "LOCKER"]);
export const intakeSubmissionDetailSchema: z.ZodType<IntakeDetail> = z.object({
  effectivePricing: intakeEffectivePricingSchema.optional(),
  id: z.uuid(), version: z.number().int().positive(), intakeNo: z.string(),
  source: z.enum(["ORDERHUB", "WALK_IN", "PHONE", "REWORK"]), sourceOrderId: z.string().nullable(),
  intakeState: z.enum(INTAKE_STATES), workState: z.enum(WORK_STATES), holdState: z.enum(HOLD_STATES), syncState: z.enum(SYNC_STATES),
  outboundHandoffMethod: handoffMethod, shippedAt: dateTime.nullable(), expectedDeliveryDate: z.iso.date().nullable(),
  deliveryPlan: intakeDeliveryPlanSchema.nullable().optional(),
  subtotalWon: amount, discountBasisPoints: amount, discountWon: amount, serviceFeeWon: amount, totalWon: amount,
  pricingComplete: z.boolean(), hasStartingPriceItems: z.boolean(), createdAt: dateTime, confirmedAt: dateTime.nullable(),
  customer: z.object({ id: z.uuid(), name: z.string(), phone: z.string().nullable(), address: z.string().nullable(), memo: z.string().nullable() }),
  itemCount: z.number().int().nonnegative(), shippedItemCount: z.number().int().nonnegative(), tags: z.array(z.string()),
  items: z.array(z.object({
    id: z.uuid(), itemUpdatedAt: dateTime, itemSeq: z.number().int().positive(), itemName: z.string(),
    treatment: z.string().nullable(), colorOrFeatures: z.string().nullable(), catalogItemId: z.string().nullable(),
    laundryMethodId: z.string().nullable(), manualPriceWon: amount.nullable(), pricingOverrideSource: z.enum(["METHOD", "MANUAL"]).nullable(),
    paymentTiming: paymentTimingSchema.nullable().optional(),
    catalogItemName: z.string().nullable(), basePriceWon: amount.nullable(), surchargeWon: amount.nullable(),
    listPriceWon: amount.nullable(), discountWon: amount.nullable(), finalPriceWon: amount.nullable(),
    // Stored intake.submit.v1 receipts from before migration 035 do not carry
    // this read-only field. Their recorded snapshot predates the new ledger.
    legacyItemPriceRevision: z.string().regex(/^(?:0|[1-9][0-9]*)$/).default("0"),
    priceStatus: z.string().nullable(), isStartingPrice: z.boolean().nullable(), tagLabel: z.string().nullable(), tagProvider: z.string().nullable(),
    workState: z.enum(WORK_STATES), holdState: z.enum(HOLD_STATES), completedAt: dateTime.nullable(),
    outboundHandoffMethod: handoffMethod, custodyState: z.enum(["STORE", "CUSTOMER", "ORDERHUB_DRIVER", "LEGACY_RELEASED_UNKNOWN"]),
    handedOffAt: dateTime.nullable(), handoffRevision: z.number().int().nonnegative(), shippedAt: dateTime.nullable(), cancelledAt: dateTime.nullable(),
    processLines: z.array(intakeProcessLineSchema).min(1).max(11).refine(
      (lines) => lines.length !== 1 || (lines[0].role === "BASE" && lines[0].lineSeq === 1),
      { message: "단일 공정은 최초 기본 공정이어야 합니다." },
    ).optional(),
    attributes: z.array(itemAttributeSnapshotSchema).max(20).optional(),
  })),
});
export const intakeSubmissionResultSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), createKey: idempotencyKeySchema, requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
  intakeId: z.uuid(),
  resultKind: z.enum(["CREATED_AND_CONFIRMED", "LEGACY_DRAFT_CONFIRMED", "LEGACY_RECOVERED_CURRENT"]),
  snapshotKind: z.literal("RECORDED_RESULT_NOT_LIVE"),
  intake: intakeSubmissionDetailSchema, recordedAt: dateTime, replayed: z.boolean(),
}).superRefine((value, context) => {
  if (value.intakeId !== value.intake.id) context.addIssue({ code: "custom", path: ["intakeId"], message: "접수 결과 대상이 다릅니다." });
  if (value.resultKind !== "LEGACY_RECOVERED_CURRENT" && value.intake.intakeState !== "CONFIRMED") {
    context.addIssue({ code: "custom", path: ["intake"], message: "확정 결과가 필요합니다." });
  }
  // Original creation receipts may contain one row only for explicit pending.
  // A legacy CURRENT recovery can instead show a later append-only price correction.
  if (value.resultKind !== "LEGACY_RECOVERED_CURRENT") {
    value.intake.items.forEach((item, index) => {
      if (item.processLines?.length !== 1) return;
      const line = item.processLines[0];
      if (line.priceStatus !== "UNDECIDED" || line.listPriceWon !== null || line.discountWon !== null
        || line.finalPriceWon !== null || line.isStartingPrice || item.listPriceWon !== null
        || item.discountWon !== null || item.finalPriceWon !== null || item.isStartingPrice !== false
        || value.intake.pricingComplete) {
        context.addIssue({ code: "custom", path: ["intake", "items", index, "processLines"],
          message: "단일 기본 공정의 최초 접수 결과는 금액 미정이어야 합니다." });
      }
    });
  }
});
export type IntakeSubmissionResult = z.infer<typeof intakeSubmissionResultSchema>;

/** D③-1: one earlier assignment a new tag overlaps (same number, same or unknown color, within the recent 9,999). */
export const intakeTagOverlapSchema = z.object({
  tagAssignmentId: z.uuid(), tagLabel: z.string().regex(TAG_LABEL_PATTERN), colorCode: z.string().nullable(),
  intakeNo: z.string(), itemName: z.string(), assignedAt: dateTime,
}).strict();
export const intakeTagOverlapsSchema = z.array(intakeTagOverlapSchema).min(1);

export const intakeSubmissionErrorSchema = z.object({ error: z.object({
  code: z.string(), message: z.string(), disposition: z.enum(["NOT_APPLIED", "RETAIN"]),
  createKey: idempotencyKeySchema.optional(), requestSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(), intakeId: z.uuid().optional(),
  tagOverlaps: intakeTagOverlapsSchema.optional(),
}) });

export const INTAKE_SUBMISSION_REJECTION_RESOURCE_TYPE = "intake_submission_rejection";
export const intakeSubmissionFailureReceiptSchema = z.object({
  kind: z.literal("INTAKE_SUBMISSION_REJECTED"),
  status: z.union([z.literal(400), z.literal(404), z.literal(409)]),
  recordedAt: dateTime,
  error: z.object({
    code: z.string(), message: z.string(), disposition: z.literal("NOT_APPLIED"),
    createKey: idempotencyKeySchema, requestSha256: z.string().regex(/^[a-f0-9]{64}$/),
    candidates: z.array(z.object({ id: z.uuid(), name: z.string(), phoneMasked: z.string(), customerCode: z.string(),
      lastIntakeDate: z.string().nullable(), currentItemCount: z.number().int().nonnegative() })).optional(),
    // D③-1: present only on a TAG_RECENT_OVERLAP rejection; older receipts have none.
    tagOverlaps: intakeTagOverlapsSchema.optional(),
  }),
});
export type IntakeSubmissionFailureReceipt = z.infer<typeof intakeSubmissionFailureReceiptSchema>;
