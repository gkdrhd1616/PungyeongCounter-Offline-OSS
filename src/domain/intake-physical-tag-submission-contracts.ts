// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { intakeSubmissionRequestSchema } from "@/domain/intake-submission-contracts";
import { intakeProductSubmissionRequestSchema } from "@/domain/intake-product-submission-contracts";
import { physicalTagSchema, physicalTagIdentity } from "@/domain/physical-tag-kinds";
import { readNumberTag } from "@/domain/number-tag-input";
import { physicalTagRequestJson } from "@/domain/physical-tag-central-contracts";

export const INTAKE_PHYSICAL_TAG_SUBMIT_SCOPE = "intake.submit.physical-tags.v1";
export const INTAKE_PRODUCT_PHYSICAL_TAG_SUBMIT_SCOPE = "intake.submit.products.physical-tags.v1";
export const INTAKE_PHYSICAL_TAG_SUBMIT_SCOPES = [INTAKE_PHYSICAL_TAG_SUBMIT_SCOPE, INTAKE_PRODUCT_PHYSICAL_TAG_SUBMIT_SCOPE];
const entries = z.array(z.object({
  itemIndex: z.number().int().nonnegative().max(99), slot: z.literal("PRIMARY"),
  tag: physicalTagSchema.refine(tag => readNumberTag(tag) !== null, "등록된 종류와 10색의 수동 번호택이 필요합니다."),
}).strict()).min(1).max(100);
export type IntakePhysicalTags = z.infer<typeof entries>;
function checkEntries(value: { input: { items: unknown[] }; physicalTags: IntakePhysicalTags }, context: z.RefinementCtx) {
  const items = new Set<number>(), identities = new Set<string>();
  for (const [index, entry] of value.physicalTags.entries()) {
    const identity = physicalTagIdentity(entry.tag);
    if (entry.itemIndex >= value.input.items.length || items.has(entry.itemIndex) || !identity || identities.has(identity.key)) {
      context.addIssue({ code: "custom", path: ["physicalTags", index], message: "품목 범위·PRIMARY 한 장·같은 접수의 번호택 중복을 확인해 주세요." });
    }
    items.add(entry.itemIndex); if (identity) identities.add(identity.key);
  }
}
/** Separate strict siblings. The original item/request contracts and their hashes stay unchanged. */
export const intakePhysicalTagSubmissionRequestSchema = intakeSubmissionRequestSchema.extend({ physicalTags: entries }).superRefine(checkEntries);
export const intakeProductPhysicalTagSubmissionRequestSchema = intakeProductSubmissionRequestSchema.safeExtend({ physicalTags: entries }).superRefine(checkEntries);
export type IntakePhysicalTagSubmissionRequest = z.infer<typeof intakePhysicalTagSubmissionRequestSchema>;
export type IntakeProductPhysicalTagSubmissionRequest = z.infer<typeof intakeProductPhysicalTagSubmissionRequestSchema>;
export function intakePhysicalTagSubmissionHashSource(request: IntakePhysicalTagSubmissionRequest | IntakeProductPhysicalTagSubmissionRequest): string {
  const parsed = "productGroups" in request ? intakeProductPhysicalTagSubmissionRequestSchema.parse(request)
    : intakePhysicalTagSubmissionRequestSchema.parse(request);
  const { createKey: _key, ...content } = parsed;
  void _key;
  // Match the JSON body sent by the screen: Zod preserves present optional
  // undefined keys, whereas JSON.stringify omits them on the wire.
  return physicalTagRequestJson(JSON.parse(JSON.stringify(content)));
}
