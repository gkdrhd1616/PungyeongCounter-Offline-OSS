// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import type { HoldState, WorkState } from "@/domain/laundry-workflow";
import type { IntakeProcessLine } from "@/domain/intake-contracts";
import type { ItemAttributeSnapshot } from "@/domain/item-option-contracts";
import type { ListDisplayFacts, ListPhysicalTagColor } from "@/domain/shared-item-list";
import type { CustomerColorKey } from "@/domain/customer-color-tags";

export const searchCompletionItemsInputSchema = z.object({
  query: z.string().trim().max(100, "검색어는 100자 이하여야 합니다.").optional(),
}).strict();

// Legacy name for the empty-query GET compatibility path. Operator searches use POST JSON.
export const searchCompletionItemsQuerySchema = searchCompletionItemsInputSchema;

export const completableWorkStateSchema = z.enum(["READY", "IN_PROCESS"]);

export const completeItemSelectionSchema = z.object({
  itemId: z.uuid("품목 ID 형식이 올바르지 않습니다."),
  expectedItemUpdatedAt: z.iso.datetime("조회 시각 형식이 올바르지 않습니다."),
  expectedWorkState: completableWorkStateSchema,
  expectedTagAssignmentId: z.uuid("택 배정 ID 형식이 올바르지 않습니다."),
}).strict();

export const completeItemsSchema = z.object({
  items: z.array(completeItemSelectionSchema)
    .min(1, "완성할 품목을 한 개 이상 선택해 주세요.")
    .max(200, "한 번에 최대 200개 품목을 완성할 수 있습니다."),
  /**
   * 완성 '묶음 완료' (owner request 2026-12-04; the press was folded into the 완성 button 2026-12-05): no current client
   * sends it. Still accepted so an older client's kept request replays and rechecks unchanged: every item must belong to
   * this intake. The notice no longer depends on it. No store field.
   */
  bundleIntakeId: z.uuid("접수 ID 형식이 올바르지 않습니다.").optional(),
}).strict().superRefine((value, context) => {
  const seen = new Set<string>();
  value.items.forEach((item, index) => {
    if (seen.has(item.itemId)) {
      context.addIssue({
        code: "custom",
        path: ["items", index, "itemId"],
        message: "같은 품목을 두 번 선택할 수 없습니다.",
      });
    }
    seen.add(item.itemId);
  });
});

export type SearchCompletionItemsInput = z.infer<typeof searchCompletionItemsInputSchema>;
export type SearchCompletionItemsQuery = SearchCompletionItemsInput;
export type CompletableWorkState = z.infer<typeof completableWorkStateSchema>;
export type CompleteItemSelection = z.infer<typeof completeItemSelectionSchema>;
export type CompleteItemsInput = z.infer<typeof completeItemsSchema>;

export type CompletionBlockedReason =
  | "INTAKE_HOLD"
  | "ITEM_HOLD"
  | "WORK_NOT_READY"
  | "PROCESS_WORK_PENDING"
  | "TAG_MISSING"
  | "ITEM_ALREADY_SHIPPED";

export type CompletionItem = {
  itemId: string;
  intakeId: string;
  intakeNo: string;
  /** Present in current reads; optional for older response fixtures. */
  customerId?: string;
  customerName: string;
  customerPhone: string | null;
  tagLabel: string | null;
  tagAssignmentId: string | null;
  itemName: string;
  treatment: string | null;
  /** Read-only current process prices and saved identification/inspection facts.
   * Optional for older readers; never included in completion write requests. */
  processLines?: IntakeProcessLine[];
  /** Explicitly enrolled work only; absence never means historical work was pending. */
  pendingProcessWorkCount?: number;
  attributes?: ItemAttributeSnapshot[];
  colorOrFeatures?: string | null;
  workState: WorkState;
  itemUpdatedAt: string;
  intakeVersion: number;
  intakeHoldState: HoldState;
  itemHoldState: HoldState;
  itemShippedAt: string | null;
  canComplete: boolean;
  completionBlockedReason: CompletionBlockedReason | null;
  createdAt: string;
  expectedDeliveryDate: string | null;
  /**
   * 완성 '모을 택' (owner request 2026-12-04): the whole intake's active items not yet completed / already completed,
   * read with the list (display only; optional for older responses). Never part of a completion request.
   */
  intakeOpenItemCount?: number;
  intakeCompletedItemCount?: number;
  /**
   * Display only, as in 출고: the color the row's 택 shows (the attached
   * 번호택's, else the management tag's stored one; null = none recorded, drawn as the default 흰색) and the customer's
   * color dot. Absent in older reads. Never part of a completion request.
   */
  tagColor?: ListPhysicalTagColor | null;
  customerColor?: CustomerColorKey | null;
} & ListDisplayFacts;

export type CompletionIntakeResult = {
  intakeId: string;
  intakeNo: string;
  workState: WorkState;
  completedAt: string | null;
  completedItemCount: number;
  activeItemCount: number;
};

/**
 * 결정 20: '작업 시작' for several selected 검수 items at once, up to 200 (the
 * completion batch limit). Each entry is the list row the operator saw; the server rechecks it under lock.
 */
export const MAX_START_WORK_SELECTION = 200;
export const startWorkItemSelectionSchema = z.object({
  itemId: z.uuid("품목 ID 형식이 올바르지 않습니다."),
  expectedItemUpdatedAt: z.iso.datetime("조회 시각 형식이 올바르지 않습니다."),
  expectedTagAssignmentId: z.uuid("택 배정 ID 형식이 올바르지 않습니다."),
}).strict();
export type StartWorkItemSelection = z.infer<typeof startWorkItemSelectionSchema>;
export const startWorkItemsSchema = z.object({
  items: z.array(startWorkItemSelectionSchema)
    .min(1, "작업을 시작할 품목을 한 개 이상 선택해 주세요.")
    .max(MAX_START_WORK_SELECTION, `한 번에 최대 ${MAX_START_WORK_SELECTION}개 품목의 작업을 시작할 수 있습니다.`),
}).strict().superRefine((value, context) => {
  const seen = new Set<string>();
  value.items.forEach((item, index) => {
    if (seen.has(item.itemId)) {
      context.addIssue({ code: "custom", path: ["items", index, "itemId"], message: "같은 품목을 두 번 선택할 수 없습니다." });
    }
    seen.add(item.itemId);
  });
});
export type StartWorkItemsInput = z.infer<typeof startWorkItemsSchema>;
export type StartWorkItemsResult = {
  startedItemIds: string[];
  intakes: { intakeId: string; intakeNo: string; workState: WorkState; version: number }[];
};

/**
 * 완성: what a completion did about an intake's notice, read from the committed transaction. RECORDED /
 * ALREADY_RECORDED carry the record's time; NO_CONTACT: no sendable same-store number; NOT_COMPLETE (an older bundle
 * request only): the intake still had an unfinished item, so nothing was recorded.
 */
export type LaundryCompleteNoticeResult =
  | { intakeId: string; status: "RECORDED" | "ALREADY_RECORDED"; recordedAt: string }
  | { intakeId: string; status: "NO_CONTACT" | "NOT_COMPLETE"; recordedAt: null };

export type CompleteItemsResult = {
  completedItemIds: string[];
  intakes: CompletionIntakeResult[];
  /** One per intake this completion left fully complete (owner request 2026-12-05); absent when none. */
  laundryCompleteNotices?: LaundryCompleteNoticeResult[];
  /** Older bundle requests (bundleIntakeId) and results stored before the array: that one intake's outcome. */
  laundryCompleteNotice?: LaundryCompleteNoticeResult;
};
