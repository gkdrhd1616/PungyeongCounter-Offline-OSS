// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { paymentMoneySchema, type PaymentHandoffSummary } from "@/domain/payment-contracts";
import type { IntakeProcessLine } from "@/domain/intake-contracts";
import type { ItemAttributeSnapshot } from "@/domain/item-option-contracts";
import type { ListDisplayFacts, ListPhysicalTagColor } from "@/domain/shared-item-list";
import type { CustomerColorKey } from "@/domain/customer-color-tags";

export const MAX_HANDOFF_SELECTION = 200;

export const OUTBOUND_HANDOFF_METHODS = [
  "UNDECIDED",
  "STORE_PICKUP",
  "ORDERHUB_DELIVERY",
  "LOCKER",
] as const;

export const PHYSICAL_CUSTODY_STATES = [
  "STORE",
  "CUSTOMER",
  "ORDERHUB_DRIVER",
  "LEGACY_RELEASED_UNKNOWN",
] as const;

export const HANDOFF_ACTIONS = [
  "CUSTOMER_HANDOFF",
  "ORDERHUB_DRIVER_HANDOFF",
] as const;

export const HANDOFF_CORRECTION_ACTIONS = [
  "CORRECT_CUSTOMER_HANDOFF_TO_STORE",
] as const;

export const HANDOFF_BLOCKED_REASONS = [
  "INTAKE_HOLD",
  "ITEM_HOLD",
  "TAG_MISSING",
  "STORAGE_MISSING",
  // an item that would be completed on handoff still has its process checklist open.
  "PROCESS_CHECK_PENDING",
] as const;

export type OutboundHandoffMethod = (typeof OUTBOUND_HANDOFF_METHODS)[number];
export type PhysicalCustodyState = (typeof PHYSICAL_CUSTODY_STATES)[number];
export type HandoffAction = (typeof HANDOFF_ACTIONS)[number];
export type CustomerHandoffMode = "STORE_DELIVERY";
export type HandoffCorrectionAction = (typeof HANDOFF_CORRECTION_ACTIONS)[number];
export type HandoffBlockedReason = (typeof HANDOFF_BLOCKED_REASONS)[number];

export type HandoffPaymentState = "UNPAID" | "PARTIAL" | "PAID" | "REFUNDED";
export type HandoffHoldState = "NONE" | "CUSTOMER_CONFIRMATION" | "DAMAGE_REVIEW" | "REWORK";
export type HandoffItemWorkState = "NOT_INSPECTED" | "READY" | "IN_PROCESS" | "COMPLETED";

export type HandoffStorageLocation = {
  id: string;
  code: string;
  label: string;
};

export type HandoffItem = {
  itemId: string;
  intakeId: string;
  intakeNo: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  /**
   * display only, the customer's color tag for the dot left of the name; never frozen into a selection
   * or a request. Null for none and for a stored value that is not one of the 8 keys; absent from older responses.
   */
  customerColor?: CustomerColorKey | null;
  tagAssignmentId: string | null;
  tagLabel: string | null;
  /**
   * D③-2: display only, the dot beside the tag number so same-number rows can be told
   * apart: the attached 번호택's color, else the color stored with the tag (displayTagColor). Absent when neither is
   * one of the store's ten colors, and in older responses. Never sent in a request body.
   */
  tagColor?: ListPhysicalTagColor | null;
  itemName: string;
  treatment: string | null;
  /** Null for a READY/IN_PROCESS store-pickup item that a customer handoff completes. */
  completedAt: string | null;
  /** true when the customer handoff also records this item's completion (HANDOFF_AUTO_COMPLETE). Absent = false. */
  autoCompleteOnHandoff?: boolean;
  expectedDeliveryDate: string | null;
  itemUpdatedAt: string;
  itemWorkState: HandoffItemWorkState;
  itemHoldState: HandoffHoldState;
  intakeVersion: number;
  intakeHoldState: HandoffHoldState;
  paymentState: HandoffPaymentState;
  nativePayment?: PaymentHandoffSummary | null;
  storageLocation: HandoffStorageLocation | null;
  storageRevision: number;
  intakeHandoffMethod: OutboundHandoffMethod;
  itemHandoffMethodOverride: Exclude<OutboundHandoffMethod, "UNDECIDED"> | null;
  effectiveHandoffMethod: OutboundHandoffMethod;
  custodyState: PhysicalCustodyState;
  /** Counter-owned deposit/number-display record, separate from face-to-face physical custody. */
  lockerHandoff?: {
    transactionId: string;
    status: "STORAGE" | "ISSUED" | "DISPLAYED" | "HOLD";
    bindingId?: string;
    revision?: number;
    holdReasons?: string[];
  };
  /** Display only (무인함 (다)): the intake was collected through the locker app. Never frozen or sent. */
  lockerCollection?: true;
  handedOffAt: string | null;
  handoffRevision: number;
  orderHubLinked: boolean;
  /** Explicitly confirmed store-origin delivery. Older list results do not enable this method. */
  storeDeliveryEligible?: true;
  /** G2: this delivery intake can be sent to OrderHub driver delivery (not yet sent). */
  orderHubDeliveryExportable?: true;
  /** G2/G3: already sent to OrderHub delivery; OrderHub's delivery completion records the handoff automatically. */
  orderHubDeliveryExported?: true;
  handoffBlockedReasons: HandoffBlockedReason[];
  /** Display-only facts (optional for older responses; never frozen into a selection or a request). */
  intakeCreatedAt?: string;
  processLines?: IntakeProcessLine[];
  attributes?: ItemAttributeSnapshot[];
  colorOrFeatures?: string | null;
  /** A broken stored process/attribute record: only that cell asks for a check; the list still opens. */
  workDetailsUnreadable?: true;
} & ListDisplayFacts;

/**
 * Immutable operator-review snapshot. Display facts stay frozen alongside the
 * exact server axes used by the write command so a refresh cannot silently
 * change what the operator is confirming.
 */
export type HandoffSelectionSnapshot = {
  itemId: string;
  intakeId: string;
  intakeNo: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  tagAssignmentId: string | null;
  tagLabel: string | null;
  /** D③-2: display only (the review's dot); buildHandoffActionBody never reads it, so the request bytes do not change. */
  tagColor?: ListPhysicalTagColor | null;
  itemName: string;
  treatment: string | null;
  storageLocation: HandoffStorageLocation | null;
  /** completed by the handoff; never stored, so no location is needed. */
  autoCompleteOnHandoff?: true;
  effectiveHandoffMethod: OutboundHandoffMethod;
  paymentState: HandoffPaymentState;
  nativePayment?: PaymentHandoffSummary | null;
  orderHubLinked: boolean;
  expectedItemUpdatedAt: string;
  expectedItemWorkState: HandoffItemWorkState;
  expectedItemHoldState: HandoffHoldState;
  expectedIntakeVersion: number;
  expectedIntakeHoldState: HandoffHoldState;
  expectedPaymentState: HandoffPaymentState;
  expectedPaymentLedgerRevision?: string;
  expectedTagAssignmentId: string | null;
  expectedStorageLocationId: string | null;
  expectedStorageRevision: number;
  expectedOutboundHandoffMethod: OutboundHandoffMethod;
  expectedCustodyState: PhysicalCustodyState;
  expectedHandedOffAt: string | null;
  expectedHandoffRevision: number;
  expectedOrderHubLinked: boolean;
};

const handoffActionItemSchema = z.object({
  itemId: z.uuid("품목 ID 형식이 올바르지 않습니다."),
  expectedItemUpdatedAt: z.iso.datetime("품목 확인 시각이 올바르지 않습니다."),
  expectedItemWorkState: z.enum(["NOT_INSPECTED", "READY", "IN_PROCESS", "COMPLETED"]),
  expectedItemHoldState: z.enum(["NONE", "CUSTOMER_CONFIRMATION", "DAMAGE_REVIEW", "REWORK"]),
  expectedIntakeVersion: z.number().int().positive("접수 버전은 1 이상이어야 합니다."),
  expectedIntakeHoldState: z.enum(["NONE", "CUSTOMER_CONFIRMATION", "DAMAGE_REVIEW", "REWORK"]),
  expectedPaymentState: z.enum(["UNPAID", "PARTIAL", "PAID", "REFUNDED"]),
  // Older released clients omit this axis; a supplied revision is strict.
  expectedPaymentLedgerRevision: paymentMoneySchema.optional(),
  expectedTagAssignmentId: z.uuid("택 배정 ID 형식이 올바르지 않습니다.").nullable(),
  expectedStorageLocationId: z.uuid("보관 위치 ID 형식이 올바르지 않습니다.").nullable(),
  expectedStorageRevision: z.number().int().min(0, "보관 위치 버전은 0 이상이어야 합니다."),
  expectedOutboundHandoffMethod: z.enum(OUTBOUND_HANDOFF_METHODS),
  expectedCustodyState: z.enum(PHYSICAL_CUSTODY_STATES),
  expectedHandedOffAt: z.iso.datetime("인도 확인 시각이 올바르지 않습니다.").nullable(),
  expectedHandoffRevision: z.number().int().min(0, "인도 버전은 0 이상이어야 합니다."),
  expectedOrderHubLinked: z.boolean(),
}).strict();

export const searchHandoffItemsInputSchema = z.object({
  query: z.string().trim().max(100, "검색어는 100자 이하여야 합니다.").optional(),
  customerId: z.uuid("고객 ID 형식이 올바르지 않습니다.").optional(),
}).strict();

export const handoffActionInputSchema = z.object({
  action: z.enum(HANDOFF_ACTIONS),
  customerHandoffMode: z.literal("STORE_DELIVERY").optional(),
  items: z.array(handoffActionItemSchema)
    .min(1, "인도할 품목을 한 개 이상 선택해 주세요.")
    .max(MAX_HANDOFF_SELECTION, "한 번에 최대 200개 품목을 인도할 수 있습니다."),
}).strict().superRefine((value, context) => {
  if (value.customerHandoffMode && value.action !== "CUSTOMER_HANDOFF") {
    context.addIssue({ code: "custom", path: ["customerHandoffMode"], message: "매장 배달은 고객 인도로만 기록할 수 있습니다." });
  }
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

export const handoffCorrectionInputSchema = z.object({
  action: z.literal("CORRECT_CUSTOMER_HANDOFF_TO_STORE"),
  reason: z.string()
    .trim()
    .min(4, "정정 사유를 4자 이상 입력해 주세요.")
    .max(200, "정정 사유는 200자 이하여야 합니다."),
  item: z.object({
    itemId: z.uuid("품목 ID 형식이 올바르지 않습니다."),
    expectedItemUpdatedAt: z.iso.datetime("품목 확인 시각이 올바르지 않습니다."),
    expectedCustodyState: z.literal("CUSTOMER"),
    expectedHandedOffAt: z.iso.datetime("인도 확인 시각이 올바르지 않습니다."),
    expectedHandoffRevision: z.number().int().min(1, "인도 버전은 1 이상이어야 합니다."),
    expectedIntakeVersion: z.number().int().positive("접수 버전은 1 이상이어야 합니다."),
  }).strict(),
}).strict();

export type SearchHandoffItemsInput = z.infer<typeof searchHandoffItemsInputSchema>;
export type HandoffActionInput = z.infer<typeof handoffActionInputSchema>;
export type HandoffCorrectionInput = z.infer<typeof handoffCorrectionInputSchema>;

export type HandoffActionItemResult = {
  itemId: string;
  custodyState: Extract<PhysicalCustodyState, "CUSTOMER" | "ORDERHUB_DRIVER">;
  handoffRevision: number;
};

export type HandoffIntakeResult = {
  intakeId: string;
  intakeNo: string;
  handedOffItemCount: number;
  activeItemCount: number;
  allHandedOff: boolean;
  handedOffAt: string | null;
};

export type HandoffActionResult = {
  action: HandoffAction;
  customerHandoffMode?: CustomerHandoffMode;
  handedOffItemIds: string[];
  handedOffAt: string;
  items: HandoffActionItemResult[];
  intakes: HandoffIntakeResult[];
  /** items this handoff also completed. Absent on results stored before auto-completion. */
  autoCompletedItemIds?: string[];
  /** G3: recorded automatically from an OrderHub delivery completion, never from a staff request. */
  orderHubDelivery?: { orderId: string; sequence: number };
};

export const handoffCorrectionResultSchema = z.object({
  itemId: z.uuid(),
  custodyState: z.literal("STORE"),
  handedOffAt: z.null(),
  handoffRevision: z.number().int().positive(),
  itemUpdatedAt: z.iso.datetime(),
  intakeId: z.uuid(),
  intakeVersion: z.number().int().positive(),
});

export const CONCRETE_OUTBOUND_HANDOFF_METHODS = [
  "STORE_PICKUP",
  "ORDERHUB_DELIVERY",
  "LOCKER",
] as const;

export type ConcreteOutboundHandoffMethod = (typeof CONCRETE_OUTBOUND_HANDOFF_METHODS)[number];

export const HANDOFF_METHOD_CHANGE_SCOPE = "handoff-items.method.v1" as const;

export const changeHandoffMethodInputSchema = z.object({
  method: z.enum(CONCRETE_OUTBOUND_HANDOFF_METHODS),
  intakeId: z.uuid("접수 ID 형식이 올바르지 않습니다."),
  expectedIntakeVersion: z.number().int().positive("접수 버전은 1 이상이어야 합니다."),
  item: z.object({
    itemId: z.uuid("품목 ID 형식이 올바르지 않습니다."),
    expectedItemUpdatedAt: z.iso.datetime("품목 확인 시각이 올바르지 않습니다."),
    expectedHandoffRevision: z.number().int().min(0, "인도 버전은 0 이상이어야 합니다."),
  }).strict().optional(),
}).strict();

export type ChangeHandoffMethodInput = z.infer<typeof changeHandoffMethodInputSchema>;

export type ChangeHandoffMethodResult = {
  intakeId: string;
  intakeVersion: number;
  intakeHandoffMethod: OutboundHandoffMethod;
  method: ConcreteOutboundHandoffMethod;
  items: Array<{
    itemId: string;
    itemHandoffMethodOverride: ConcreteOutboundHandoffMethod | null;
    effectiveHandoffMethod: ConcreteOutboundHandoffMethod;
    itemUpdatedAt: string;
  }>;
};

export type HandoffCorrectionResult = z.infer<typeof handoffCorrectionResultSchema>;
