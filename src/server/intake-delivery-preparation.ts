// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { createHash } from "node:crypto";
import { buildIntakeDeliveryPlan, deliveryWeekdaysSchema, sameDeliveryWeekdays, type IntakeDeliveryPlan } from "@/domain/intake-delivery-plan";
import type { CreateIntakeInput } from "@/domain/intake-contracts";
import { intakeSubmissionHashSource } from "@/domain/intake-submission-contracts";
import type { QueryExecutor } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";

export type OrderHubDeliveryScheduleReader = (storeId: string) => Promise<{
  status: "READY" | "NOT_CONFIGURED" | "UNAVAILABLE";
  weekdays: number[] | null;
}>;

export type IntakeDeliveryPreparation = Readonly<{
  storeId: string; createKey: string; requestSha256: string;
  state: "CHECKED" | "REPLAY_ONLY";
  plan?: IntakeDeliveryPlan;
  error?: IntakeServiceError;
}>;

/** Run before the OUTERMOST transaction. Never hold the store lock over HTTP. */
export async function prepareIntakeDelivery(
  database: QueryExecutor, storeId: string, createKey: string, input: CreateIntakeInput,
  scopes: readonly string[], readSchedule: OrderHubDeliveryScheduleReader,
): Promise<IntakeDeliveryPreparation | undefined> {
  if (input.deliveryPlan === undefined) return undefined;
  const binding = { storeId, createKey, requestSha256: createHash("sha256").update(intakeSubmissionHashSource(input)).digest("hex") };
  const existing = await database.query(`SELECT id FROM api_idempotency_keys
    WHERE store_id=$1::uuid AND scope=ANY($2::text[]) AND idempotency_key=$3 LIMIT 1`, [storeId, [...scopes], createKey]);
  // This is only a read hint. The locked writer must still prove/replay the
  // original key; disappearance never authorizes creation without a fresh read.
  if (existing.rows.length) return { ...binding, state: "REPLAY_ONLY" };
  let weekdays: number[] | null = null;
  try {
    const schedule = await readSchedule(storeId);
    if (schedule.status === "READY") weekdays = deliveryWeekdaysSchema.parse(schedule.weekdays);
  } catch { /* An unavailable integration must not block an unpromised intake. */ }
  const plan = buildIntakeDeliveryPlan(input.expectedDeliveryDate!, weekdays);
  if (!sameDeliveryWeekdays(input.deliveryPlan.weekdays, weekdays)) {
    return { ...binding, state: "CHECKED", error: new IntakeServiceError("DELIVERY_SETTINGS_CHANGED",
      "OrderHub에서 확인한 배송 요일이 달라졌거나 확인되지 않습니다. 새 배송 예정 정보를 확인해 다시 접수해 주세요.", 409) };
  }
  return { ...binding, state: "CHECKED", plan };
}

export function checkedIntakeDeliveryPlan(
  preparation: IntakeDeliveryPreparation | undefined, storeId: string, createKey: string,
  requestSha256: string, input: CreateIntakeInput,
): IntakeDeliveryPlan | undefined {
  if (input.deliveryPlan === undefined) return undefined;
  if (!preparation || preparation.storeId !== storeId || preparation.createKey !== createKey
    || preparation.requestSha256 !== requestSha256 || preparation.state === "REPLAY_ONLY") {
    throw new IntakeServiceError("DELIVERY_PREPARATION_UNCONFIRMED", "접수 원요청과 배송 예정 확인 결과를 다시 확인해야 합니다.", 500);
  }
  if (preparation.error) throw preparation.error;
  if (!preparation.plan) throw new IntakeServiceError("DELIVERY_PREPARATION_UNCONFIRMED", "배송 예정 확인 결과를 찾을 수 없습니다.", 500);
  return preparation.plan;
}
