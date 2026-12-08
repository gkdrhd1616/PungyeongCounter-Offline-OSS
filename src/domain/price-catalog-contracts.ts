// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import { paymentTimingSchema, type PaymentTiming } from "@/domain/payment-timing";

const booleanQuery = z.enum(["true", "false"])
  .transform((value) => value === "true")
  .optional();

export const listPriceCatalogQuerySchema = z.object({
  query: z.string().trim().max(100).optional(),
  category: z.string().trim().max(100).optional(),
  includeInactive: booleanQuery,
}).strict();

export const catalogItemIdSchema = z.string().trim().min(1).max(300);
export const catalogCategoryIdSchema = z.string().trim().min(1).max(300);

export const createPriceCatalogItemSchema = z.object({
  itemName: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100),
  listPriceWon: z.number().int().min(0).max(10_000_000),
  paymentTiming: paymentTimingSchema.nullable().optional(),
}).strict();

export const updatePriceCatalogItemSchema = z.object({
  expectedRevision: z.number().int().positive(),
  itemName: z.string().trim().min(1).max(200).optional(),
  category: z.string().trim().min(1).max(100).optional(),
  listPriceWon: z.number().int().min(0).max(10_000_000).optional(),
  isActive: z.boolean().optional(),
  paymentTiming: paymentTimingSchema.nullable().optional(),
  couponExcluded: z.boolean().optional(),
  vendorConsignment: z.boolean().optional(),
  /** Settings > 품목: the 처리방법 a new intake row of this product starts with. null = 기본(드라이). Central only. */
  defaultLaundryMethodId: z.string().trim().min(1).max(300).nullable().optional(),
}).strict().refine(
  (value) => value.itemName !== undefined
    || value.category !== undefined
    || value.listPriceWon !== undefined
    || value.isActive !== undefined
    || value.paymentTiming !== undefined
    || value.couponExcluded !== undefined
    || value.vendorConsignment !== undefined
    || value.defaultLaundryMethodId !== undefined,
  { message: "수정할 상품정보를 한 개 이상 보내 주세요." },
);

/**
 * the category (항목) checkbox in Settings > 품목 sets one flag on every listed item in one save.
 * All or nothing: every item revision is checked first in one transaction. Storage stays per item.
 */
export const updatePriceCatalogItemFlagsSchema = z.object({
  items: z.array(z.object({
    id: z.string().trim().min(1).max(300),
    expectedRevision: z.number().int().positive(),
  }).strict()).min(1).max(5000),
  couponExcluded: z.boolean().optional(),
  vendorConsignment: z.boolean().optional(),
}).strict().refine(
  (value) => (value.couponExcluded === undefined) !== (value.vendorConsignment === undefined),
  { message: "바꿀 설정을 한 가지 보내 주세요." },
).refine(
  (value) => new Set(value.items.map((item) => item.id)).size === value.items.length,
  { message: "같은 상품을 두 번 보낼 수 없습니다." },
);

export const createPriceCatalogCategorySchema = z.object({
  name: z.string().trim().min(1).max(100),
  paymentTiming: paymentTimingSchema.nullable().optional(),
}).strict();

export const updatePriceCatalogCategorySchema = z.object({
  expectedRevision: z.number().int().positive(),
  name: z.string().trim().min(1).max(100).optional(),
  isActive: z.boolean().optional(),
  paymentTiming: paymentTimingSchema.nullable().optional(),
}).strict().refine(
  (value) => value.name !== undefined || value.isActive !== undefined || value.paymentTiming !== undefined,
  { message: "수정할 항목정보를 한 개 이상 보내 주세요." },
);

export type ListPriceCatalogQuery = z.infer<typeof listPriceCatalogQuerySchema>;
export type UpdatePriceCatalogItem = z.infer<typeof updatePriceCatalogItemSchema>;
export type UpdatePriceCatalogItemFlags = z.infer<typeof updatePriceCatalogItemFlagsSchema>;
export type CreatePriceCatalogItem = z.infer<typeof createPriceCatalogItemSchema>;
export type CreatePriceCatalogCategory = z.infer<typeof createPriceCatalogCategorySchema>;
export type UpdatePriceCatalogCategory = z.infer<typeof updatePriceCatalogCategorySchema>;

export type PriceCatalogCategory = {
  id: string;
  name: string;
  itemCount: number;
  sortOrder: number;
  isActive: boolean;
  revision: number;
  updatedAt: string;
  paymentTiming: PaymentTiming;
};

export type PriceCatalogItem = {
  id: string;
  itemName: string;
  category: string;
  baseItemName: string;
  basePriceWon: number;
  surchargeWon: number;
  listPriceWon: number;
  sourceListPriceWon: number;
  priceStatus: string;
  isStartingPrice: boolean;
  customerVisible: boolean;
  isActive: boolean;
  categorySort: number;
  sortOrder: number;
  revision: number;
  updatedAt: string;
  source: { sheet: string; row: number };
  paymentTiming: PaymentTiming | null;
  effectivePaymentTiming: PaymentTiming;
  /** left out of both checkout coupons (percent and fixed). Default false. */
  couponExcluded?: boolean;
  /** 업체위탁. The intake screen leaves it out of the payment taken now by default. Never read by pricing. Optional only so older readers and fixtures stay valid; the server always sends both. */
  vendorConsignment?: boolean;
  /**
   * Settings > 품목 (11-29): the 처리방법 a new intake row of this product starts with; null = 기본(드라이). Present
   * only where the store database keeps it (central, e2-0005); a device catalog leaves it out and starts rows as 드라이.
   * Never read by pricing, saved intakes or payments.
   */
  defaultLaundryMethodId?: string | null;
};

export type PriceCatalog = {
  version: {
    id: string;
    key: string;
    sourceFileName: string;
    sourceSha256: string;
  };
  policy: {
    visitDiscountBasisPoints: number;
    pickupDeliveryRoundtripFeeWon: number;
    surchargeCombination: string;
  };
  categories: PriceCatalogCategory[];
  items: PriceCatalogItem[];
};
