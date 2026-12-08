// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

/**
 * a customer's color tag is one key stored as `colorTag` inside the existing
 * `customers.address_snapshot` JSON. No column, table or migration; the name is never changed, so receipts and
 * customer messages, which print the name, never carry the tag. Only staff screens draw it.
 * The Windows device may show and change the tag. Its central
 * business window is the central web; its local work window saves to the device's own data only (storage THIS_DEVICE,
 * labelled on screen) because no device-to-central path exists for customer master edits. B4 mode follows the same
 * rule, and the device's offline customer data carries `colorTag` only as one of these 8 keys (bounded extra, D-4).
 */
export const CUSTOMER_TAG_COLORS = [
  { key: "BLACK", name: "검정", hex: "#252525" },
  { key: "RED", name: "빨강", hex: "#db3f3f" },
  { key: "ORANGE", name: "주황", hex: "#ed8b27" },
  { key: "YELLOW", name: "노랑", hex: "#edc834" },
  { key: "GREEN", name: "초록", hex: "#36a266" },
  { key: "BLUE", name: "파랑", hex: "#397cd6" },
  { key: "PURPLE", name: "보라", hex: "#9258c7" },
  { key: "GRAY", name: "회색", hex: "#92989e" },
] as const;
export const customerColorKeySchema = z.enum(["BLACK", "RED", "ORANGE", "YELLOW", "GREEN", "BLUE", "PURPLE", "GRAY"]);
export type CustomerColorKey = z.infer<typeof customerColorKeySchema>;
/** The address_snapshot key that holds the color. */
export const CUSTOMER_COLOR_TAG_SNAPSHOT_KEY = "colorTag";

/** A stored value read back: a known key, none, or something this screen does not know (kept, never guessed). */
export type StoredCustomerColor = Readonly<{ color: CustomerColorKey | null; unreadable: boolean }>;
export function readStoredCustomerColor(snapshot: unknown): StoredCustomerColor {
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) return { color: null, unreadable: false };
  if (!Object.hasOwn(snapshot, CUSTOMER_COLOR_TAG_SNAPSHOT_KEY)) return { color: null, unreadable: false };
  const value = (snapshot as Record<string, unknown>)[CUSTOMER_COLOR_TAG_SNAPSHOT_KEY];
  if (value === null) return { color: null, unreadable: false };
  const parsed = customerColorKeySchema.safeParse(value);
  return parsed.success ? { color: parsed.data, unreadable: false } : { color: null, unreadable: true };
}
/** A list or detail value: the known key, or null for none and for an unreadable stored value. */
export function customerColorFromColumn(value: string | null | undefined): CustomerColorKey | null {
  const parsed = customerColorKeySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** Where a save lands, from the server runtime: the central data, or only this device's local data (never sent on). */
export const customerColorTagStorageSchema = z.enum(["CENTRAL", "THIS_DEVICE"]);
export type CustomerColorTagStorage = z.infer<typeof customerColorTagStorageSchema>;

const revisionSchema = z.string().regex(/^[1-9]\d{0,18}$/);
export const customerColorTagStateSchema = z.object({
  customerId: z.uuid(),
  color: customerColorKeySchema.nullable(),
  /** A stored value that is not one of the keys: shown as none, and a save replaces it only by an explicit choice. */
  unreadable: z.boolean(),
  /** customers.master_revision, shared with customer corrections: a save on a stale revision is refused. */
  revision: revisionSchema,
  /** GET only; the stored save result stays unchanged so earlier receipts still replay. */
  storage: customerColorTagStorageSchema.optional(),
}).strict();
export type CustomerColorTagState= z.infer<typeof customerColorTagStateSchema>;

export const customerColorTagRequestSchema = z.object({
  color: customerColorKeySchema.nullable(),
  expectedRevision: revisionSchema,
  operationKey: z.string().regex(/^[A-Za-z0-9._:-]{8,200}$/),
}).strict();
export type CustomerColorTagRequest = z.infer<typeof customerColorTagRequestSchema>;

export const customerColorTagResultSchema = z.object({
  scope: z.literal("COUNTER_NATIVE"),
  customerId: z.uuid(),
  operationKey: customerColorTagRequestSchema.shape.operationKey,
  before: z.object({ color: customerColorKeySchema.nullable(), unreadable: z.boolean() }).strict(),
  color: customerColorKeySchema.nullable(),
  beforeRevision: revisionSchema,
  revision: revisionSchema,
  changed: z.boolean(),
  recordedAt: z.iso.datetime(),
  replayed: z.boolean(),
}).strict();
export type CustomerColorTagResult = z.infer<typeof customerColorTagResultSchema>;
