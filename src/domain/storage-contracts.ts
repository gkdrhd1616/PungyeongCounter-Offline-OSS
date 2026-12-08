// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

import type { IntakeProcessLine } from "@/domain/intake-contracts";
import type { ItemAttributeSnapshot } from "@/domain/item-option-contracts";
import type { ListDisplayFacts } from "@/domain/shared-item-list";

export const STORAGE_ITEM_STATES = ["ALL", "UNLOCATED", "STORED"] as const;
export const MAX_STORAGE_ITEMS_PER_COMMAND = 200;

const trimmedText = (label: string, maximum: number) => z.string()
  .trim()
  .min(1, `${label}을 입력해 주세요.`)
  .max(maximum, `${label}은 ${maximum}자 이하여야 합니다.`);

export const listStorageLocationsQuerySchema = z.object({
  includeInactive: z.enum(["true", "false"]).optional(),
}).strict();

export const createStorageLocationSchema = z.object({
  code: trimmedText("보관 위치 코드", 64),
  label: trimmedText("보관 위치 이름", 128),
  kind: trimmedText("보관 위치 종류", 40),
  capacity: z.number()
    .int("보관 가능 수량은 정수여야 합니다.")
    .min(1, "보관 가능 수량은 1 이상이어야 합니다.")
    .max(10_000, "보관 가능 수량은 10,000 이하여야 합니다.")
    .nullable()
    .default(null),
}).strict();

export const searchStorageItemsQuerySchema = z.object({
  query: z.string().trim().max(100, "검색어는 100자 이하여야 합니다.").optional(),
  state: z.enum(STORAGE_ITEM_STATES).optional(),
}).strict();

const storageLocationVersionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1);
export const updateStorageLocationSchema = z.union([z.object({
  expectedVersion: storageLocationVersionSchema,
  isActive: z.boolean(),
}).strict(), z.object({
  expectedVersion: storageLocationVersionSchema,
  label: createStorageLocationSchema.shape.label,
  kind: createStorageLocationSchema.shape.kind,
  capacity: createStorageLocationSchema.shape.capacity.removeDefault(),
}).strict()]);
export type UpdateStorageLocationInput = z.infer<typeof updateStorageLocationSchema>;

export const assignStorageItemsSchema = z.object({
  targetLocationId: z.uuid("보관 위치 ID 형식이 올바르지 않습니다."),
  items: z.array(z.object({
    itemId: z.uuid("품목 ID 형식이 올바르지 않습니다."),
    expectedStorageRevision: z.number()
      .int("보관 위치 버전은 정수여야 합니다.")
      .min(0, "보관 위치 버전은 0 이상이어야 합니다."),
    expectedTagAssignmentId: z.uuid("택 배정 ID 형식이 올바르지 않습니다.").nullable().optional(),
  }).strict())
    .min(1, "보관할 품목을 한 개 이상 선택해 주세요.")
    .max(MAX_STORAGE_ITEMS_PER_COMMAND, "한 번에 최대 200개 품목을 보관할 수 있습니다."),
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

export type ListStorageLocationsQuery = z.infer<typeof listStorageLocationsQuerySchema>;
export type CreateStorageLocationInput = z.infer<typeof createStorageLocationSchema>;
export type SearchStorageItemsQuery = z.infer<typeof searchStorageItemsQuerySchema>;
export type AssignStorageItemsInput = z.infer<typeof assignStorageItemsSchema>;
export type StorageItemState = (typeof STORAGE_ITEM_STATES)[number];

export type StorageLocation = {
  id: string;
  code: string;
  label: string;
  kind: string;
  capacity: number | null;
  occupiedCount: number;
  availableCount: number | null;
  isActive: boolean;
  version: number;
};

export type StorageItemLocation = Pick<StorageLocation, "id" | "code" | "label" | "kind">;

export type StorageItem = {
  itemId: string;
  intakeId: string;
  intakeNo: string;
  /** Present in current reads; optional for older response fixtures. */
  customerId?: string;
  customerName: string;
  customerPhone: string | null;
  tagLabel: string | null;
  /** Older server responses may omit this; current reads always include ID or null. */
  tagAssignmentId?: string | null;
  itemName: string;
  treatment: string | null;
  completedAt: string;
  expectedDeliveryDate: string | null;
  intakeHoldState: "NONE" | "CUSTOMER_CONFIRMATION" | "DAMAGE_REVIEW" | "REWORK";
  itemHoldState: "NONE" | "CUSTOMER_CONFIRMATION" | "DAMAGE_REVIEW" | "REWORK";
  storageState: Exclude<StorageItemState, "ALL">;
  storageRevision: number;
  storedAt: string | null;
  location: StorageItemLocation | null;
  /** Display-only facts (optional for older responses; never in a storage request). */
  intakeCreatedAt?: string;
  processLines?: IntakeProcessLine[];
  attributes?: ItemAttributeSnapshot[];
  colorOrFeatures?: string | null;
  /** A broken stored process/attribute record: only that cell asks for a check; the list still opens. */
  workDetailsUnreadable?: true;
} & ListDisplayFacts;

export type StorageAssignmentItemResult = {
  itemId: string;
  storageRevision: number;
  storageLocationId: string;
};

export type StorageAssignmentResult = {
  targetLocation: StorageLocation;
  assignedItemIds: string[];
  movedItemIds: string[];
  unchangedItemIds: string[];
  items: StorageAssignmentItemResult[];
  occurredAt: string;
};

export type StorageSelectionSnapshot = {
  itemId: string;
  intakeId: string;
  intakeNo: string;
  customerName: string;
  customerPhone: string | null;
  tagLabel: string | null;
  tagColorCode?: string | null;
  itemName: string;
  treatment: string | null;
  intakeHoldState: StorageItem["intakeHoldState"];
  itemHoldState: StorageItem["itemHoldState"];
  expectedStorageRevision: number;
  expectedTagAssignmentId?: string | null;
  originalLocation: StorageItemLocation | null;
};

export type StorageSelectionDrift = {
  itemId: string;
  missing: boolean;
  revisionChanged: boolean;
  locationChanged: boolean;
  tagChanged: boolean;
  expectedStorageRevision: number;
  currentStorageRevision: number | null;
  originalLocationId: string | null;
  currentLocationId: string | null;
};

export type StorageSelectionToggleResult = {
  selections: StorageSelectionSnapshot[];
  limitExceeded: boolean;
};

export type StorageTargetPreview = {
  assignedCount: number;
  movedCount: number;
  unchangedCount: number;
  changedCount: number;
  warningItemCount: number;
  capacityExceeded: boolean;
};

const HOLD_STATE_LABELS: Record<Exclude<StorageItem["itemHoldState"], "NONE">, string> = {
  CUSTOMER_CONFIRMATION: "고객 확인",
  DAMAGE_REVIEW: "손상 확인",
  REWORK: "재작업",
};

const STORAGE_REFRESH_REQUIRED_ERROR_CODES = new Set([
  "STORAGE_REVISION_CONFLICT",
  "STORAGE_TAG_ASSIGNMENT_CONFLICT",
  "STORAGE_TAG_ASSIGNMENT_REQUIRED",
  "STORAGE_LOCATION_CAPACITY_EXCEEDED",
  "STORAGE_LOCATION_INACTIVE",
  "STORAGE_LOCATION_NOT_FOUND",
  "STORAGE_SOURCE_LOCATION_NOT_FOUND",
  "STORAGE_ITEMS_NOT_FOUND",
  "STORAGE_INTAKE_NOT_CONFIRMED",
  "STORAGE_ITEM_CANCELLED",
  "STORAGE_ITEM_NOT_COMPLETED",
  "STORAGE_ITEM_ALREADY_SHIPPED",
]);

function locationId(location: StorageItemLocation | null): string | null {
  return location?.id ?? null;
}

function sameLocationSnapshot(
  left: StorageItemLocation | null,
  right: StorageItemLocation | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.id === right.id
    && left.code === right.code
    && left.label === right.label
    && left.kind === right.kind;
}

/**
 * Fixes the server revision, tag assignment and physical location at the exact moment
 * the operator selects an item. Refreshes must compare against this snapshot;
 * they must never silently replace it with a newer revision.
 */
export function createStorageSelectionSnapshot(item: StorageItem): StorageSelectionSnapshot {
  return {
    itemId: item.itemId,
    intakeId: item.intakeId,
    intakeNo: item.intakeNo,
    customerName: item.customerName,
    customerPhone: item.customerPhone,
    tagLabel: item.tagLabel,
    ...(item.physicalTagColor !== undefined ? { tagColorCode: item.physicalTagColor && item.physicalTagColor.code } : {}),
    itemName: item.itemName,
    treatment: item.treatment,
    intakeHoldState: item.intakeHoldState,
    itemHoldState: item.itemHoldState,
    expectedStorageRevision: item.storageRevision,
    ...(item.tagAssignmentId !== undefined ? { expectedTagAssignmentId: item.tagAssignmentId } : {}),
    originalLocation: item.location ? { ...item.location } : null,
  };
}

/**
 * Adds or removes one explicit group of items without replacing snapshots that
 * are already selected. This keeps the first selected revision authoritative.
 */
export function toggleStorageSelectionWithinLimit(
  current: StorageSelectionSnapshot[],
  candidates: StorageItem[],
  limit = MAX_STORAGE_ITEMS_PER_COMMAND,
): StorageSelectionToggleResult {
  const uniqueCandidates = [...new Map(candidates.map((item) => [item.itemId, item])).values()];
  if (uniqueCandidates.length === 0) return { selections: current, limitExceeded: false };

  const candidateIds = new Set(uniqueCandidates.map((item) => item.itemId));
  const selectedIds = new Set(current.map((item) => item.itemId));
  const allSelected = uniqueCandidates.every((item) => selectedIds.has(item.itemId));
  if (allSelected) {
    return {
      selections: current.filter((item) => !candidateIds.has(item.itemId)),
      limitExceeded: false,
    };
  }

  const additions = uniqueCandidates
    .filter((item) => !selectedIds.has(item.itemId))
    .map(createStorageSelectionSnapshot);
  if (current.length + additions.length > limit) {
    return { selections: current, limitExceeded: true };
  }
  return { selections: [...current, ...additions], limitExceeded: false };
}

/** Returns drift without mutating or auto-adopting the refreshed server state. */
export function findStorageSelectionDrift(
  selections: StorageSelectionSnapshot[],
  refreshedItems: StorageItem[],
): StorageSelectionDrift[] {
  const currentById = new Map(refreshedItems.map((item) => [item.itemId, item]));
  return selections.flatMap((selection) => {
    const current = currentById.get(selection.itemId);
    const currentLocationId = current ? locationId(current.location) : null;
    const originalLocationId = locationId(selection.originalLocation);
    const drift: StorageSelectionDrift = {
      itemId: selection.itemId,
      missing: !current,
      revisionChanged: current ? current.storageRevision !== selection.expectedStorageRevision : false,
      locationChanged: current ? !sameLocationSnapshot(current.location, selection.originalLocation) : false,
      tagChanged: current ? current.tagAssignmentId !== selection.expectedTagAssignmentId
        || current.tagLabel !== selection.tagLabel : false,
      expectedStorageRevision: selection.expectedStorageRevision,
      currentStorageRevision: current?.storageRevision ?? null,
      originalLocationId,
      currentLocationId,
    };
    return drift.missing || drift.revisionChanged || drift.locationChanged || drift.tagChanged ? [drift] : [];
  });
}

export function storageItemWarnings(
  item: Pick<StorageSelectionSnapshot, "tagLabel" | "intakeHoldState" | "itemHoldState">,
): string[] {
  const warnings: string[] = [];
  if (!item.tagLabel) warnings.push("택번호 없음");
  if (item.intakeHoldState !== "NONE") {
    warnings.push(`접수 보류: ${HOLD_STATE_LABELS[item.intakeHoldState]}`);
  }
  if (item.itemHoldState !== "NONE") {
    warnings.push(`품목 보류: ${HOLD_STATE_LABELS[item.itemHoldState]}`);
  }
  return warnings;
}

export function buildStorageTargetPreview(
  selections: StorageSelectionSnapshot[],
  target: StorageLocation,
): StorageTargetPreview {
  let assignedCount = 0;
  let movedCount = 0;
  let unchangedCount = 0;
  let warningItemCount = 0;

  for (const selection of selections) {
    if (storageItemWarnings(selection).length > 0) warningItemCount += 1;
    if (selection.originalLocation?.id === target.id) unchangedCount += 1;
    else if (selection.originalLocation) movedCount += 1;
    else assignedCount += 1;
  }
  const changedCount = assignedCount + movedCount;
  return {
    assignedCount,
    movedCount,
    unchangedCount,
    changedCount,
    warningItemCount,
    capacityExceeded: target.availableCount !== null && changedCount > target.availableCount,
  };
}

export function storageAssignmentInputFromSelection(
  targetLocationId: string,
  selections: StorageSelectionSnapshot[],
): AssignStorageItemsInput {
  return {
    targetLocationId,
    items: selections.map((selection) => ({
      itemId: selection.itemId,
      expectedStorageRevision: selection.expectedStorageRevision,
      ...(selection.expectedTagAssignmentId !== undefined
        ? { expectedTagAssignmentId: selection.expectedTagAssignmentId } : {}),
    })),
  };
}

export function storageAssignmentSignature(input: AssignStorageItemsInput): string {
  return JSON.stringify({
    targetLocationId: input.targetLocationId,
    items: [...input.items].sort((left, right) => left.itemId.localeCompare(right.itemId)),
  });
}

export function storageErrorRequiresRefresh(code: string): boolean {
  return STORAGE_REFRESH_REQUIRED_ERROR_CODES.has(code);
}
