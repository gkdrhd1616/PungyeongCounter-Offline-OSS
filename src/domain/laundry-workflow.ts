// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export const INTAKE_STATES = ["DRAFT", "CONFIRMED", "CANCELLED"] as const;
export const WORK_STATES = ["NOT_INSPECTED", "READY", "IN_PROCESS", "COMPLETED"] as const;
export const HOLD_STATES = ["NONE", "CUSTOMER_CONFIRMATION", "DAMAGE_REVIEW", "REWORK"] as const;
export const PAYMENT_STATES = ["UNPAID", "PARTIAL", "PAID", "REFUNDED"] as const;
export const SYNC_STATES = ["LOCAL_ONLY", "MATCHED", "DIFF", "STALE", "ERROR"] as const;

export type IntakeState = (typeof INTAKE_STATES)[number];
export type WorkState = (typeof WORK_STATES)[number];
export type HoldState = (typeof HOLD_STATES)[number];
export type PaymentState = (typeof PAYMENT_STATES)[number];
export type SyncState = (typeof SYNC_STATES)[number];
export type StateAxis = "intake" | "work" | "hold" | "payment" | "sync";

type StateByAxis = {
  intake: IntakeState;
  work: WorkState;
  hold: HoldState;
  payment: PaymentState;
  sync: SyncState;
};

const transitions: { [Axis in StateAxis]: Record<StateByAxis[Axis], readonly StateByAxis[Axis][]> } = {
  intake: { DRAFT: ["CONFIRMED", "CANCELLED"], CONFIRMED: ["CANCELLED"], CANCELLED: [] },
  // EasyHara의 완성 등록은 별도 작업 시작 없이 READY 품목을 바로 완성할 수 있다.
  work: { NOT_INSPECTED: ["READY"], READY: ["IN_PROCESS", "COMPLETED"], IN_PROCESS: ["COMPLETED"], COMPLETED: [] },
  hold: {
    NONE: ["CUSTOMER_CONFIRMATION", "DAMAGE_REVIEW", "REWORK"],
    CUSTOMER_CONFIRMATION: ["NONE"],
    DAMAGE_REVIEW: ["NONE"],
    REWORK: ["NONE"],
  },
  payment: { UNPAID: ["PARTIAL", "PAID"], PARTIAL: ["PAID", "REFUNDED"], PAID: ["REFUNDED"], REFUNDED: [] },
  sync: {
    LOCAL_ONLY: ["MATCHED", "DIFF", "STALE", "ERROR"],
    MATCHED: ["DIFF", "STALE", "ERROR"],
    DIFF: ["MATCHED", "STALE", "ERROR"],
    STALE: ["MATCHED", "DIFF", "ERROR"],
    ERROR: ["LOCAL_ONLY", "MATCHED", "DIFF", "STALE"],
  },
};

export function isTransitionAllowed<Axis extends StateAxis>(
  axis: Axis,
  from: StateByAxis[Axis],
  to: StateByAxis[Axis],
): boolean {
  return from === to || transitions[axis][from].includes(to);
}

export function assertTransition<Axis extends StateAxis>(
  axis: Axis,
  from: StateByAxis[Axis],
  to: StateByAxis[Axis],
): void {
  if (!isTransitionAllowed(axis, from, to)) {
    throw new Error(`허용되지 않은 세탁 상태 변경입니다: ${axis} ${from} → ${to}`);
  }
}

export function canStartWork(input: {
  intakeState: IntakeState;
  workState: WorkState;
  holdState: HoldState;
  itemCount: number;
  activeTagCount: number;
}): boolean {
  return input.intakeState === "CONFIRMED"
    && input.workState === "READY"
    && input.holdState === "NONE"
    && input.itemCount > 0
    && input.activeTagCount === input.itemCount;
}
