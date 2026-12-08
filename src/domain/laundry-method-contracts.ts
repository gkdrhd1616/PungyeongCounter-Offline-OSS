// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

const booleanQuery = z.enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();

export const listLaundryMethodsQuerySchema = z.object({
  includeInactive: booleanQuery,
}).strict();

export const laundryMethodIdSchema = z.string().trim().min(1).max(200);

export const createLaundryMethodSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(["CLEANING", "REPAIR"]),
  defaultPriceWon: z.number().int().min(0).max(10_000_000).nullable().optional(),
}).strict().superRefine((value, context) => {
  if (value.kind === "CLEANING" && value.defaultPriceWon != null) {
    context.addIssue({ code: "custom", path: ["defaultPriceWon"], message: "일반 세탁방법에는 대체가격을 넣지 않습니다." });
  }
});

/**
 * an ordinary method's price rate in percent, 1..1000. 100 is the same as no rate: the
 * service stores it as NULL, the one spelling of 100% the database accepts.
 */
export const METHOD_PRICE_RATE_MIN_PERCENT = 1;
export const METHOD_PRICE_RATE_MAX_PERCENT = 1000;

export const updateLaundryMethodSchema = z.object({
  expectedRevision: z.number().int().positive(),
  name: z.string().trim().min(1).max(100).optional(),
  defaultPriceWon: z.number().int().min(0).max(10_000_000).nullable().optional(),
  priceRatePercent: z.number().int().min(METHOD_PRICE_RATE_MIN_PERCENT).max(METHOD_PRICE_RATE_MAX_PERCENT).optional(),
  isActive: z.boolean().optional(),
}).strict().refine(
  (value) => value.name !== undefined || value.defaultPriceWon !== undefined || value.priceRatePercent !== undefined
    || value.isActive !== undefined,
  { message: "수정할 세탁방법을 한 개 이상 보내 주세요." },
);

export type CreateLaundryMethodInput = z.infer<typeof createLaundryMethodSchema>;
export type UpdateLaundryMethodInput = z.infer<typeof updateLaundryMethodSchema>;

export type LaundryMethod = {
  id: string;
  code: string;
  name: string;
  kind: "CLEANING" | "REPAIR";
  pricingMode: "BASE" | "REPLACE";
  defaultPriceWon: number | null;
  /** The rate (%) a catalog-priced line with this method pays; null is 100%. Ordinary (CLEANING) methods only. */
  priceRatePercent: number | null;
  sortOrder: number;
  isActive: boolean;
  isSystemDefault: boolean;
  revision: number;
  updatedAt: string;
};
