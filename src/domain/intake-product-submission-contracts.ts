// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { createIntakeSchema, idempotencyKeySchema } from "@/domain/intake-contracts";
import { intakeSubmissionDetailSchema } from "@/domain/intake-submission-contracts";

const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const intakeProductGroupSelectionSchema = z.object({
  clientGroupKey: z.uuid(), templateId: z.uuid(), expectedRevision: z.number().int().positive(),
  expectedFingerprint: fingerprint,
  itemBindings: z.array(z.object({ componentKey: z.string().min(1).max(100), itemIndex: z.number().int().min(0).max(99) }).strict()).min(1).max(100),
}).strict();
export type IntakeProductGroupSelection = z.infer<typeof intakeProductGroupSelectionSchema>;

/** A separate version preserves the exact ordinary intake request and replay contract. */
export const intakeProductSubmissionRequestSchema = z.object({
  createKey: idempotencyKeySchema, input: createIntakeSchema,
  productGroups: z.array(intakeProductGroupSelectionSchema).min(1).max(100),
}).strict().superRefine((value, context) => {
  const keys = new Set<string>(); const items = new Set<number>();
  for (const [index, group] of value.productGroups.entries()) {
    if (keys.has(group.clientGroupKey) || new Set(group.itemBindings.map((entry) => entry.componentKey)).size !== group.itemBindings.length
      || group.itemBindings.some((entry) => entry.itemIndex >= value.input.items.length || items.has(entry.itemIndex))
      || new Set(group.itemBindings.map((entry) => entry.itemIndex)).size !== group.itemBindings.length) {
      context.addIssue({ code: "custom", path: ["productGroups", index], message: "세트와 구성품의 연결이 중복되거나 접수 품목과 다릅니다." });
    }
    // A selected set has one explicit BASE timing choice. Legacy requests
    // without overrides retain their existing independent catalog snapshots.
    // Extra processes remain independent, and a whole-intake choice wins.
    if (value.input.paymentTimingOverride === undefined) {
      const timings = group.itemBindings.map(binding => value.input.items[binding.itemIndex]?.paymentTimingOverride);
      if (timings.some(timing => timing !== undefined) && timings.some(timing => timing !== timings[0])) {
        context.addIssue({ code: "custom", path: ["productGroups", index],
          message: "세트 기본료의 선불·후불은 모든 구성품에 같은 선택을 적용해 주세요." });
      }
    }
    keys.add(group.clientGroupKey); group.itemBindings.forEach((entry) => items.add(entry.itemIndex));
  }
});
export type IntakeProductSubmissionRequest = z.infer<typeof intakeProductSubmissionRequestSchema>;
export function intakeProductSubmissionHashSource(request: IntakeProductSubmissionRequest): string {
  const parsed = intakeProductSubmissionRequestSchema.parse(request);
  return JSON.stringify({ input: parsed.input, productGroups: parsed.productGroups });
}
export const intakeProductSubmissionBindingSchema = z.object({
  clientGroupKey: z.uuid(), groupId: z.uuid(), templateId: z.uuid(), templateRevision: z.number().int().positive(), templateFingerprint: fingerprint,
  items: z.array(z.object({ componentKey: z.string(), itemIndex: z.number().int().nonnegative(), itemId: z.uuid() }).strict()).min(1),
}).strict();
export const intakeProductSubmissionResultSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"), createKey: idempotencyKeySchema, requestSha256: fingerprint,
  intakeId: z.uuid(), resultKind: z.literal("CREATED_AND_CONFIRMED"), snapshotKind: z.literal("RECORDED_RESULT_NOT_LIVE"),
  intake: intakeSubmissionDetailSchema, productGroups: z.array(intakeProductSubmissionBindingSchema).min(1),
  recordedAt: z.iso.datetime(), replayed: z.boolean(),
}).strict().superRefine((value, context) => {
  const detail = value.intake;
  if (value.intakeId !== detail.id || detail.intakeState !== "CONFIRMED" || !detail.confirmedAt || !detail.effectivePricing) {
    context.addIssue({ code: "custom", path: ["intake"], message: "세트 접수의 확정 결과와 유효 가격 근거가 필요합니다." });
  }
  const seen = new Set<string>();
  for (const [index, group] of value.productGroups.entries()) {
    const actual = detail.effectivePricing?.groups.find((entry) => entry.groupId === group.groupId);
    if (!actual || seen.has(group.groupId) || group.items.length !== actual.componentItemIds.length
      || new Set(group.items.map((item) => item.itemId)).size !== group.items.length
      || group.items.some((item) => detail.items[item.itemIndex]?.id !== item.itemId || !actual.componentItemIds.includes(item.itemId))) {
      context.addIssue({ code: "custom", path: ["productGroups", index], message: "저장한 세트와 실제 구성품의 연결이 다릅니다." });
    }
    seen.add(group.groupId);
  }
  if (seen.size !== detail.effectivePricing?.groups.length) context.addIssue({ code: "custom", path: ["productGroups"], message: "세트 저장 결과가 누락됐습니다." });
});
export type IntakeProductSubmissionResult = z.infer<typeof intakeProductSubmissionResultSchema>;
