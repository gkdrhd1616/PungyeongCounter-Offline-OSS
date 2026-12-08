// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import type { HoldState, IntakeState, WorkState } from "@/domain/laundry-workflow";
import type { PhysicalCustodyState } from "@/domain/handoff-contracts";

/** Display-only projection. Never replace ledger enums or command preconditions. */
export const OPERATIONAL_STAGES = ["RECEIVED", "COMPLETED", "SHIPPED"] as const;
export type OperationalStage = (typeof OPERATIONAL_STAGES)[number];
export type OperationalStageItemFacts = {
  workState: WorkState;
  intakeState?: IntakeState;
  cancelledAt?: string | null;
  intakeCancelledAt?: string | null;
  shippedAt?: string | null;
  /** Completion reads use this existing field name. */
  itemShippedAt?: string | null;
  custodyState?: PhysicalCustodyState;
  handedOffAt?: string | null;
};
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const operationalStageCountsSchema = z.object({
  received: count, completed: count, shipped: count,
}).strict().refine(value => Number.isSafeInteger(value.received + value.completed + value.shipped));
export type OperationalStageCounts = z.infer<typeof operationalStageCountsSchema>;

export function operationalStageFromItem(item: OperationalStageItemFacts): OperationalStage | null {
  if (item.cancelledAt || item.intakeCancelledAt || (item.intakeState !== undefined && item.intakeState !== "CONFIRMED")) return null;
  if (item.shippedAt || item.itemShippedAt || (item.handedOffAt && (
    item.custodyState === "CUSTOMER" || item.custodyState === "ORDERHUB_DRIVER" || item.custodyState === "LEGACY_RELEASED_UNKNOWN"
  ))) return "SHIPPED";
  if (item.workState === "COMPLETED") return "COMPLETED";
  if (item.workState === "NOT_INSPECTED" || item.workState === "READY" || item.workState === "IN_PROCESS") return "RECEIVED";
  return null;
}

export function formatOperationalStage(stage: OperationalStage | null): string {
  if (stage === "RECEIVED") return "접수";
  if (stage === "COMPLETED") return "완성";
  if (stage === "SHIPPED") return "출고";
  return "상태 확인";
}

export function operationalStageCountsFromItems(items: readonly OperationalStageItemFacts[], intakeState?: IntakeState): OperationalStageCounts {
  const counts: OperationalStageCounts = { received: 0, completed: 0, shipped: 0 };
  for (const item of items) {
    const stage = operationalStageFromItem(intakeState === undefined ? item : { ...item, intakeState });
    if (stage === "RECEIVED") counts.received++;
    else if (stage === "COMPLETED") counts.completed++;
    else if (stage === "SHIPPED") counts.shipped++;
  }
  return counts;
}

export function formatOperationalStageCounts(counts: OperationalStageCounts): string {
  const parsed = operationalStageCountsSchema.parse(counts);
  return `접수 ${parsed.received.toLocaleString("ko-KR")} · 완성 ${parsed.completed.toLocaleString("ko-KR")} · 출고 ${parsed.shipped.toLocaleString("ko-KR")}`;
}

/** UI2-20 auxiliary work-step facts for a received item. Display only. */
export type WorkStepFacts = OperationalStageItemFacts & {
  intakeHoldState?: HoldState;
  itemHoldState?: HoldState;
  /** Explicitly enrolled work only; absence never means work is pending. */
  pendingProcessWorkCount?: number;
};
export type WorkSteps = Readonly<{
  progress: "WAITING" | "IN_PROCESS";
  hold: Exclude<HoldState, "NONE"> | null;
  checkPending: boolean;
}>;

/**
 * Null outside the received stage. progress uses the same work-state sets as the
 * completion filters (미착수 = NOT_INSPECTED·READY, 처리 중 = IN_PROCESS); the
 * intake hold is named before the item hold, like the blocked reason.
 */
export function workStepsFromItem(item: WorkStepFacts): WorkSteps | null {
  if (operationalStageFromItem(item) !== "RECEIVED") return null;
  const intakeHold = item.intakeHoldState && item.intakeHoldState !== "NONE" ? item.intakeHoldState : null;
  const itemHold = item.itemHoldState && item.itemHoldState !== "NONE" ? item.itemHoldState : null;
  return Object.freeze({
    progress: item.workState === "IN_PROCESS" ? "IN_PROCESS" : "WAITING",
    hold: intakeHold ?? itemHold,
    checkPending: (item.pendingProcessWorkCount ?? 0) > 0,
  });
}
