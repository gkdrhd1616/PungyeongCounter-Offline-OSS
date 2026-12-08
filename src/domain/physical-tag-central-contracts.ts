// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { isOriginalText, physicalTagSchema, type PhysicalTag } from "@/domain/physical-tag-kinds";

/** O2-04 draft. New sibling contracts; existing intake/original schemas stay byte-for-byte unchanged. */
export const physicalTagUuid = z.uuid().regex(/^[0-9a-f-]+$/);
const seq = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1);
const operationKey = z.string().regex(/^[A-Za-z0-9._:-]{8,200}$/);
const originalText = (max: number) => z.string().refine(value => isOriginalText(value, 1, max));
export const NUMBER_TAG_COLORS = Object.freeze({
  WHITE: "흰색", PINK: "분홍", BLUE: "청색", YELLOW: "노랑", GREEN: "녹색",
  PURPLE: "보라", JADE: "옥색", GRAY: "회색", ORANGE: "오렌지", COFFEE: "커피색",
} as const);

export const physicalTagRecordRequestSchema = z.object({
  operationKey, itemId: physicalTagUuid, expectedSeq: seq,
  action: z.enum(["ATTACH", "DETACH"]), tag: physicalTagSchema.optional(), reason: originalText(200),
}).strict().superRefine((value, context) => {
  if ((value.action === "ATTACH") !== (value.tag !== undefined) || (value.action === "DETACH" && Object.hasOwn(value, "tag"))) {
    context.addIssue({ code: "custom", message: "ATTACH requires tag; DETACH forbids tag" });
  }
});
export const physicalTagReviewRequestSchema = z.object({
  operationKey, identityKey: originalText(200).nullable(),
  expectedRecordIds: z.array(physicalTagUuid).min(1).max(1000)
    .refine(ids => new Set(ids).size === ids.length, "Duplicate expected record"),
  note: originalText(1000),
}).strict();
export const physicalTagCheckRequestSchema = z.object({
  kind: z.literal("NUMBER_TAG"), color: z.enum(Object.keys(NUMBER_TAG_COLORS) as [keyof typeof NUMBER_TAG_COLORS, ...Array<keyof typeof NUMBER_TAG_COLORS>]),
  digit: z.coerce.number().int().min(1).max(20), number: z.string().regex(/^[0-9]{1,5}$/).refine(value => !/^0+$/.test(value)),
}).strict();

export type PhysicalTagRecordRequest = z.infer<typeof physicalTagRecordRequestSchema>;
export type PhysicalTagReviewRequest = z.infer<typeof physicalTagReviewRequestSchema>;
export type PhysicalTagCheckRequest = z.infer<typeof physicalTagCheckRequestSchema>;
export type PhysicalTagCheckState = "CLEAR" | "OVERLAP" | "FORMAT";
export type CentralPhysicalTagRecord = Readonly<{
  id: string; intakeId: string; itemId: string; slot: string; seq: number; supersedesRecordId: string | null;
  action: "ATTACH" | "DETACH"; tag: PhysicalTag | null;
  identityRule: string | null; identityKey: string | null;
  source: "ONLINE_INTAKE" | "OFFLINE_B4" | "CORRECTION";
  checkAtRecord: PhysicalTagCheckState; checkReasons: readonly string[];
  reason: string | null; actorRole: string; recordedAt: string;
}>;
export type PhysicalTagReviewGroup = Readonly<{
  identityRule: string | null; identityKey: string | null;
  recordIds: readonly string[]; itemIds: readonly string[];
  reasons: readonly ("CURRENT_OVERLAP" | "RECORDED_CHECK")[];
}>;
export type PhysicalTagRecordResult = Readonly<{
  scope: "COUNTER_NATIVE"; operationKey: string; record: CentralPhysicalTagRecord; replayed: boolean;
}>;
export type PhysicalTagReviewResult = Readonly<{
  scope: "COUNTER_NATIVE"; operationKey: string; decisionId: string;
  identityRule: string | null; identityKey: string | null; recordIds: readonly string[];
  recordedAt: string; replayed: boolean;
}>;

/** Called only after strict parsing; preserves array order and every original string. */
export function physicalTagRequestJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(physicalTagRequestJson).join(",")}]`;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, child]) => `${JSON.stringify(key)}:${physicalTagRequestJson(child)}`).join(",")}}`;
  }
  throw new Error("Physical tag canonical JSON requires parsed JSON values");
}
