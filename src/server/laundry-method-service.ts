// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomUUID } from "node:crypto";
import type {
  CreateLaundryMethodInput,
  LaundryMethod,
  UpdateLaundryMethodInput,
} from "@/domain/laundry-method-contracts";
import type { LaundryDatabase } from "@/server/database";
import { IntakeServiceError } from "@/server/errors";
import {
  METHOD_SELECT, ensureDefaultLaundryMethods, hasMethodPriceRateColumn, toMethod, type MethodRow,
} from "@/device-core/pricing/laundry-method-read";

export { ensureDefaultLaundryMethods, resolveLaundryMethods } from "@/device-core/pricing/laundry-method-read";

export class LaundryMethodService {
  constructor(private readonly database: LaundryDatabase) {}

  async get(storeId: string, id: string): Promise<LaundryMethod> {
    const result = await this.database.query<MethodRow>(
      `SELECT ${METHOD_SELECT} FROM laundry_methods WHERE store_id = $1 AND id = $2`,
      [storeId, id],
    );
    if (!result.rows[0]) {
      throw new IntakeServiceError("LAUNDRY_METHOD_NOT_FOUND", "세탁방법을 찾을 수 없습니다.", 404);
    }
    return toMethod(result.rows[0]);
  }

  async list(storeId: string, includeInactive = false): Promise<LaundryMethod[]> {
    await ensureDefaultLaundryMethods(this.database, storeId);
    return this.listExisting(storeId, includeInactive);
  }

  /** Settings lookup must not bootstrap or seed a method merely by opening it. */
  async listExisting(storeId: string, includeInactive = false): Promise<LaundryMethod[]> {
    const result = await this.database.query<MethodRow>(
      `SELECT ${METHOD_SELECT}
       FROM laundry_methods
       WHERE store_id = $1 ${includeInactive ? "" : "AND is_active"}
       ORDER BY sort_order, name`,
      [storeId],
    );
    return result.rows.map(toMethod);
  }

  async create(storeId: string, input: CreateLaundryMethodInput): Promise<LaundryMethod> {
    await ensureDefaultLaundryMethods(this.database, storeId);
    const max = await this.database.query<{ max_sort: number | string }>(
      "SELECT COALESCE(MAX(sort_order), 0)::integer AS max_sort FROM laundry_methods WHERE store_id = $1",
      [storeId],
    );
    const id = `method:${storeId}:LOCAL:${randomUUID()}`;
    const code = `LOCAL_${randomUUID().replaceAll("-", "").toUpperCase()}`;
    try {
      const result = await this.database.query<MethodRow>(
        `INSERT INTO laundry_methods (
           id, store_id, code, name, kind, pricing_mode, default_price_won,
           sort_order, is_system_default
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false)
         RETURNING ${METHOD_SELECT}`,
        [
          id, storeId, code, input.name, input.kind,
          input.kind === "REPAIR" ? "REPLACE" : "BASE",
          input.kind === "REPAIR" ? input.defaultPriceWon ?? null : null,
          Number(max.rows[0]?.max_sort ?? 0) + 1,
        ],
      );
      return toMethod(result.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new IntakeServiceError("LAUNDRY_METHOD_NAME_CONFLICT", "같은 이름의 세탁방법이 이미 있습니다.", 409);
      }
      throw error;
    }
  }

  async update(storeId: string, id: string, input: UpdateLaundryMethodInput): Promise<LaundryMethod> {
    return this.database.transaction(async (transaction) => {
      const currentResult = await transaction.query<MethodRow>(
        `SELECT ${METHOD_SELECT} FROM laundry_methods WHERE store_id = $1 AND id = $2 FOR UPDATE`,
        [storeId, id],
      );
      const current = currentResult.rows[0];
      if (!current) throw new IntakeServiceError("LAUNDRY_METHOD_NOT_FOUND", "세탁방법을 찾을 수 없습니다.", 404);
      if (Number(current.revision) !== input.expectedRevision) {
        throw new IntakeServiceError("LAUNDRY_METHOD_VERSION_CONFLICT", "다른 화면에서 세탁방법이 수정되었습니다. 다시 불러와 주세요.", 409);
      }
      if (current.code === "UNSPECIFIED" && input.isActive === false) {
        throw new IntakeServiceError("LAUNDRY_METHOD_REQUIRED", "방법 미정은 기본 선택값이라 숨길 수 없습니다.", 409);
      }
      if (current.kind === "CLEANING" && input.defaultPriceWon != null) {
        throw new IntakeServiceError("INVALID_METHOD_PRICE", "일반 세탁방법에는 대체가격을 넣지 않습니다.", 400);
      }
      // a rate belongs to an ordinary method that names real work. A repair keeps its own
      // replacement price, and 방법 미정 has no work to price at a rate.
      if (input.priceRatePercent !== undefined && current.kind !== "CLEANING") {
        throw new IntakeServiceError("INVALID_METHOD_PRICE_RATE", "수선 방법에는 금액 배율을 넣지 않습니다. 수선은 정한 수선 금액을 받습니다.", 400);
      }
      if (input.priceRatePercent !== undefined && current.code === "UNSPECIFIED") {
        throw new IntakeServiceError("INVALID_METHOD_PRICE_RATE", "방법 미정에는 금액 배율을 넣지 않습니다.", 400);
      }
      const setsRate = input.priceRatePercent !== undefined;
      // A database without e2-0015 has nowhere to keep a rate: refuse it rather than save the rest without it.
      if (setsRate && !(await hasMethodPriceRateColumn(transaction))) {
        throw new IntakeServiceError("METHOD_PRICE_RATE_UNAVAILABLE", "이 장부는 아직 금액 배율을 저장할 수 없습니다. 업데이트 뒤 다시 정해 주세요.", 409);
      }
      try {
        // Every change takes the next revision (item and process addition quotes bind it, so a quote priced with the
        // old rate is refused as stale) and a rate change is kept in laundry_method_price_events by its trigger (e2-0015).
        const updated = await transaction.query<MethodRow>(
          `UPDATE laundry_methods
           SET name = COALESCE($3, name),
               default_price_won = CASE WHEN $4::boolean THEN $5 ELSE default_price_won END,
               is_active = COALESCE($6, is_active),${setsRate ? `
               price_rate_percent = $7::integer,` : ""}
               revision = revision + 1,
               updated_at = now()
           WHERE store_id = $1 AND id = $2
           RETURNING ${METHOD_SELECT}`,
          [
            storeId, id, input.name ?? null,
            input.defaultPriceWon !== undefined, input.defaultPriceWon ?? null,
            input.isActive ?? null,
            // 100% is stored as NULL, the one spelling of "no rate" the database accepts.
            ...(setsRate ? [input.priceRatePercent === 100 ? null : input.priceRatePercent] : []),
          ],
        );
        return toMethod(updated.rows[0]);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new IntakeServiceError("LAUNDRY_METHOD_NAME_CONFLICT", "같은 이름의 세탁방법이 이미 있습니다.", 409);
        }
        throw error;
      }
    });
  }
}
