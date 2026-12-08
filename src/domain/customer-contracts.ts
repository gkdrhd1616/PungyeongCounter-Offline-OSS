// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import type { ListIntakePayment, ListPhysicalTagColor } from "@/domain/shared-item-list";
import type { OperationalStageCounts } from "@/domain/operational-stage";
import { customerColorKeySchema, type CustomerColorKey } from "@/domain/customer-color-tags";

export const customerSearchQuerySchema = z.string().trim().min(1).max(100);
export const customerIdSchema = z.uuid();
export const customerDetailQuerySchema = z.object({
  includeOperationalStages: z.literal("1").optional(),
  includeCurrentIntakes: z.literal("1").optional(),
}).strict();
export type CustomerDetailQuery = z.infer<typeof customerDetailQuerySchema>;

/**
 * An optional color narrows the list and the
 * search to customers carrying that one of the 8 keys. Read only; the store still comes from the server runtime.
 */
export const customerListColorSchema = customerColorKeySchema.optional();

/**
 * 고객 탭 [미수 있음] (결제·미수 하위 탭 정리): an optional filter that narrows the list and the search to customers
 * with at least one '미수 N원' intake (the 고객 card's '안 받음' rule). Read only; the store comes from the server runtime.
 */
export const customerListReceivableSchema = z.literal("OUTSTANDING").optional();
export type CustomerListReceivable = NonNullable<z.infer<typeof customerListReceivableSchema>>;

export const customerBrowseQuerySchema = z.object({
  cursor: z.string().trim().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  color: customerListColorSchema,
  receivable: customerListReceivableSchema,
}).strict();

export const customerSearchInputSchema = z.object({
  query: customerSearchQuerySchema,
  limit: z.number().int().min(1).max(100).default(30),
  color: customerListColorSchema,
  receivable: customerListReceivableSchema,
}).strict();

/** 11-21 C10 B: the read-only phone-suffix lookup answers at most this many customers, then says hasMore. */
export const CUSTOMER_PHONE_SUFFIX_LIMIT = 30;
/** Exactly 4–7 ASCII digits, nothing else (no spaces, dashes or trimming); the store never comes from the body. */
export const customerPhoneSuffixInputSchema = z.object({
  suffix: z.string().regex(/^[0-9]{4,7}$/),
}).strict();

export const customerIdentityCheckInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  phone: z.string()
    .trim()
    .min(8)
    .max(30)
    .regex(/^[0-9+()\-\s]+$/)
    .refine((value) => value.replace(/\D/g, "").length >= 8),
  excludeCustomerId: z.uuid().optional(),
}).strict();

export type CustomerSearchResult = {
  id: string;
  name: string;
  phoneMasked: string | null;
  lastIntakeAt: string | null;
  currentItemCount: number;
  draftIntakeCount: number;
  /** staff-only color tag from address_snapshot; present only when the customer has a known one. */
  colorTag?: CustomerColorKey;
  /** 흐름 8차 PR B 2부: display-only '미수 합계' (the customer band's value); absent when not read. */
  receivableTotalWon?: string;
};

/** The phone-suffix lookup answer: the same masked list items as the customer search. */
export type CustomerPhoneSuffixPage = {
  customers: CustomerSearchResult[];
  hasMore: boolean;
};

export type CustomerBrowsePage = {
  customers: CustomerSearchResult[];
  nextCursor: string | null;
  /** [미수 있음] on the local adapter: the ledger moved while the short reads ran. */
  receivableChangedDuringRead?: true;
};

export type CustomerMasterRecord = {
  id: string;
  /** Absent/null on pre-correction schema; never substitute updatedAt. */
  revision?: string | null;
  name: string;
  phone: string | null;
  address: string | null;
  memo: string | null;
  orderHubLinked: boolean;
  createdAt: string;
  updatedAt: string;
  lastIntakeAt: string | null;
  currentItemCount: number;
  draftIntakeCount: number;
  /** staff-only color tag from address_snapshot; present only when the customer has a known one. */
  colorTag?: CustomerColorKey;
};

export type CustomerCurrentIntakeSummary = {
  id: string;
  createdAt: string;
  totalWon: number;
  pricingComplete: boolean;
  hasStartingPriceItems: boolean;
  payment: ListIntakePayment;
};

export type CustomerCurrentItem = {
  id: string;
  intakeId: string;
  intakeNo: string;
  intakeState: "DRAFT" | "CONFIRMED" | "CANCELLED";
  itemName: string;
  tagLabel: string | null;
  physicalTagColor?: ListPhysicalTagColor | null;
  workState: "NOT_INSPECTED" | "READY" | "IN_PROCESS" | "COMPLETED";
  holdState: "NONE" | "CUSTOMER_CONFIRMATION" | "DAMAGE_REVIEW" | "REWORK";
  expectedDeliveryDate: string | null;
  createdAt: string;
};

export type CustomerRecentIntake = {
  id: string;
  intakeNo: string;
  intakeState: "DRAFT" | "CONFIRMED" | "CANCELLED";
  workState: "NOT_INSPECTED" | "READY" | "IN_PROCESS" | "COMPLETED";
  customerNameSnapshot: string;
  customerPhoneMaskedSnapshot: string | null;
  itemCount: number;
  /** Present only for includeOperationalStages=1; old readers retain their exact shape. */
  operationalStageCounts?: OperationalStageCounts;
  totalWon: number;
  pricingComplete: boolean;
  hasStartingPriceItems: boolean;
  createdAt: string;
};

export type CustomerMasterDetail = {
  customer: CustomerMasterRecord;
  currentItems: CustomerCurrentItem[];
  currentIntakeSummaries?: CustomerCurrentIntakeSummary[];
  recentIntakes: CustomerRecentIntake[];
  hasMoreIntakes: boolean;
};

export type CustomerIdentityReviewCandidate = {
  id: string;
  name: string;
  phoneMasked: string;
  customerCode: string;
  lastIntakeDate: string | null;
  currentItemCount: number;
};

export type CustomerIdentityCheckResult = {
  status: "CLEAR" | "REVIEW_REQUIRED";
  candidates: CustomerIdentityReviewCandidate[];
};
