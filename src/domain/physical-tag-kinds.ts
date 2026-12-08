// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";

/**
 * Physical tag contract (O2 design §2-3). A physical tag is the tag staff actually attached
 * (e.g. a numbered tag "① 12"), separate from the NN-NNN management tag (tag_assignments), which stays as is.
 *
 * - The common envelope is checked for shape only and never rewritten: a value that is not NFC, has leading or
 *   trailing whitespace, a control character or a lone surrogate is refused, not repaired, so bytes and hashes
 *   stay stable.
 * - A known (kind, kindVersion) is checked strictly. An unknown pair passes on its envelope shape alone (fields may
 *   be `{}`), so adding a kind never needs a new original format version and an older reader keeps the original.
 * - Value lists such as the store's ten colors are a write-path rule, not part of this contract.
 * - Pure module: no I/O, no Node built-ins. Not wired into any call site before U6 (O2-01 stage 1).
 */

export const PHYSICAL_TAG_SLOT_PATTERN = /^[A-Z][A-Z0-9_]{1,19}$/;
export const PHYSICAL_TAG_KIND_PATTERN = /^[A-Z][A-Z0-9_]{2,39}$/;
export const PHYSICAL_TAG_FIELD_KEY_PATTERN = /^[a-z][A-Za-z0-9]{0,39}$/;
export const PHYSICAL_TAG_KIND_VERSION_MIN = 1;
export const PHYSICAL_TAG_KIND_VERSION_MAX = 999;
export const PHYSICAL_TAG_MAX_FIELDS = 16;
export const PHYSICAL_TAG_FIELD_TEXT_MAX = 80;
export const PHYSICAL_TAG_PRINTED_LABEL_MAX = 80;
export const PHYSICAL_TAG_BARCODE_PAYLOAD_MAX = 200;
/**
 * barcodePayload "printable characters only" (design §2-3) read narrowly as printable ASCII, U+0020..U+007E, on top
 * of the original-text rule (so no leading or trailing space). Every value it accepts is printable under any reading,
 * and it needs no Unicode tables, so two runtimes can never disagree on an immutable original. It refuses format,
 * line and paragraph separator, private-use, unassigned and all other non-ASCII characters.
 */
export const PHYSICAL_TAG_BARCODE_PAYLOAD_PATTERN = /^[\x20-\x7e]+$/;
export const PHYSICAL_TAG_ENTRY_KINDS = Object.freeze(["MANUAL", "SCAN"] as const);

export const NUMBER_TAG_KIND = "NUMBER_TAG";
export const NUMBER_TAG_KIND_VERSION_1 = 1;
/** Known (kind, kindVersion) pairs. A published pair's rule never changes; a change is a new kindVersion. */
export const KNOWN_PHYSICAL_TAG_KINDS = Object.freeze([
  Object.freeze({ kind: NUMBER_TAG_KIND, kindVersion: NUMBER_TAG_KIND_VERSION_1 }),
] as const);
/** NUMBER_TAG v1 color code shape only. The ten store colors are checked on the write path (design T8). */
export const NUMBER_TAG_V1_COLOR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,19}$/;
export const NUMBER_TAG_V1_COLOR_NAME_MAX = 20;
export const NUMBER_TAG_V1_CIRCLED_DIGIT_MIN = 1;
export const NUMBER_TAG_V1_CIRCLED_DIGIT_MAX = 20;
/** 1 to 5 digits as printed. Leading zeros are kept in the label and dropped only in the identity key. */
export const NUMBER_TAG_V1_NUMBER_PATTERN = /^[0-9]{1,5}$/;
const NUMBER_TAG_V1_FIELD_KEYS = Object.freeze(["circledDigit", "colorCode", "colorName", "number"] as const);
/** Identity rule names. A rule never changes after use; a new rule is added instead (design §2-3). */
export const NUMBER_TAG_EXACT_V1 = "NUMBER_TAG_EXACT_V1";
export const PHYSICAL_TAG_IDENTITY_RULES = Object.freeze([NUMBER_TAG_EXACT_V1] as const);

export type PhysicalTagEntryKind = (typeof PHYSICAL_TAG_ENTRY_KINDS)[number];
export type PhysicalTagFieldValue = string | number | boolean | null;
export type PhysicalTag = Readonly<{
  kind: string;
  kindVersion: number;
  fields: Readonly<Record<string, PhysicalTagFieldValue>>;
  printedLabel: string;
  barcodePayload?: string;
  entry: PhysicalTagEntryKind;
}>;
export type NumberTagV1Fields = Readonly<{ colorCode: string; colorName: string; circledDigit: number; number: string }>;
export type PhysicalTagIdentityRule = (typeof PHYSICAL_TAG_IDENTITY_RULES)[number];
export type PhysicalTagIdentity = Readonly<{ rule: PhysicalTagIdentityRule; key: string }>;
export type PhysicalTagRejectReason = "ENVELOPE_INVALID" | "KNOWN_KIND_INVALID" | "PRINTED_LABEL_MISMATCH";
export type PhysicalTagCheck =
  | Readonly<{ ok: true; tag: PhysicalTag; known: boolean }>
  | Readonly<{ ok: false; reason: PhysicalTagRejectReason }>;

export class PhysicalTagContractError extends Error {
  constructor(readonly code: "PHYSICAL_TAG_INVALID", readonly reason: PhysicalTagRejectReason) {
    super("실물 택 형식을 확인해 주세요.");
    this.name = "PhysicalTagContractError";
  }
}

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const EDGE_WHITESPACE = /^\s|\s$/;

/**
 * The original-text rule shared by the O2 originals: a well-formed NFC string of min..max UTF-16 code units with
 * no control character and no leading or trailing whitespace. It refuses; it never trims or normalizes.
 */
export function isOriginalText(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max && !LONE_SURROGATE.test(value)
    && value.normalize("NFC") === value && !CONTROL_CHARACTER.test(value) && !EDGE_WHITESPACE.test(value);
}

export function isPhysicalTagSlot(value: unknown): value is string {
  return typeof value === "string" && PHYSICAL_TAG_SLOT_PATTERN.test(value);
}

export function isPhysicalTagBarcodePayload(value: unknown): value is string {
  return isOriginalText(value, 1, PHYSICAL_TAG_BARCODE_PAYLOAD_MAX) && PHYSICAL_TAG_BARCODE_PAYLOAD_PATTERN.test(value);
}

export function isKnownPhysicalTagKind(kind: string, kindVersion: number): boolean {
  return KNOWN_PHYSICAL_TAG_KINDS.some(known => known.kind === kind && known.kindVersion === kindVersion);
}

/** Own enumerable data properties of a plain object, exactly the allowed names; null when anything else is there. */
function exactRecord(value: unknown, allowed: readonly string[], required: readonly string[]): Map<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const entries = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.includes(key)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value") || descriptor.value === undefined) return null;
    entries.set(key, descriptor.value);
  }
  return required.every(key => entries.has(key)) ? entries : null;
}

function fieldValue(value: unknown): value is PhysicalTagFieldValue {
  return value === null || typeof value === "boolean" || (typeof value === "number" && Number.isSafeInteger(value))
    || isOriginalText(value, 0, PHYSICAL_TAG_FIELD_TEXT_MAX);
}

function copyFields(value: unknown): Record<string, PhysicalTagFieldValue> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = Reflect.ownKeys(value);
  if (keys.length > PHYSICAL_TAG_MAX_FIELDS
    || keys.some(key => typeof key !== "string" || !PHYSICAL_TAG_FIELD_KEY_PATTERN.test(key))) return null;
  const entries = exactRecord(value, keys as string[], []);
  if (!entries) return null;
  const copy: Record<string, PhysicalTagFieldValue> = {};
  for (const [key, child] of entries) {
    if (!fieldValue(child)) return null;
    copy[key] = child;
  }
  return copy;
}

/** "U+2460 + (circledDigit - 1), one space, number as printed" (design §2-3). */
export function assembleNumberTagV1PrintedLabel(circledDigit: number, number: string): string {
  if (!Number.isSafeInteger(circledDigit) || circledDigit < NUMBER_TAG_V1_CIRCLED_DIGIT_MIN
    || circledDigit > NUMBER_TAG_V1_CIRCLED_DIGIT_MAX || !NUMBER_TAG_V1_NUMBER_PATTERN.test(number)) {
    throw new PhysicalTagContractError("PHYSICAL_TAG_INVALID", "KNOWN_KIND_INVALID");
  }
  return `${String.fromCodePoint(0x2460 + circledDigit - 1)} ${number}`;
}

function numberTagV1Fields(fields: Readonly<Record<string, PhysicalTagFieldValue>>): NumberTagV1Fields | null {
  const entries = exactRecord(fields, NUMBER_TAG_V1_FIELD_KEYS, NUMBER_TAG_V1_FIELD_KEYS);
  if (!entries) return null;
  const colorCode = entries.get("colorCode"), colorName = entries.get("colorName");
  const circledDigit = entries.get("circledDigit"), number = entries.get("number");
  if (typeof colorCode !== "string" || !NUMBER_TAG_V1_COLOR_CODE_PATTERN.test(colorCode)
    || !isOriginalText(colorName, 1, NUMBER_TAG_V1_COLOR_NAME_MAX)
    || typeof circledDigit !== "number" || !Number.isSafeInteger(circledDigit)
    || circledDigit < NUMBER_TAG_V1_CIRCLED_DIGIT_MIN || circledDigit > NUMBER_TAG_V1_CIRCLED_DIGIT_MAX
    || typeof number !== "string" || !NUMBER_TAG_V1_NUMBER_PATTERN.test(number) || /^0+$/.test(number)) return null;
  return { colorCode, colorName, circledDigit, number };
}

/** NUMBER_TAG_EXACT_V1: NUMBER_TAG|color code|circled digit|number without leading zeros. */
export function numberTagExactV1Key(fields: NumberTagV1Fields): string {
  return `${NUMBER_TAG_KIND}|${fields.colorCode}|${fields.circledDigit}|${fields.number.replace(/^0+/, "")}`;
}

function deepFreeze<Value>(value: Value): Value {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/**
 * Checks one tag and returns a fresh plain copy (the input is never frozen or kept). The envelope is exact; a known
 * (kind, kindVersion) is also checked against its own rule; an unknown pair is accepted on its envelope alone.
 */
export function checkPhysicalTag(value: unknown): PhysicalTagCheck {
  const entries = exactRecord(value, ["kind", "kindVersion", "fields", "printedLabel", "barcodePayload", "entry"],
    ["kind", "kindVersion", "fields", "printedLabel", "entry"]);
  if (!entries) return { ok: false, reason: "ENVELOPE_INVALID" };
  const kind = entries.get("kind"), kindVersion = entries.get("kindVersion"), printedLabel = entries.get("printedLabel");
  const barcodePayload = entries.get("barcodePayload"), entry = entries.get("entry"), fields = copyFields(entries.get("fields"));
  if (typeof kind !== "string" || !PHYSICAL_TAG_KIND_PATTERN.test(kind)
    || typeof kindVersion !== "number" || !Number.isSafeInteger(kindVersion)
    || kindVersion < PHYSICAL_TAG_KIND_VERSION_MIN || kindVersion > PHYSICAL_TAG_KIND_VERSION_MAX
    || !fields || !isOriginalText(printedLabel, 1, PHYSICAL_TAG_PRINTED_LABEL_MAX)
    || (entries.has("barcodePayload") && !isPhysicalTagBarcodePayload(barcodePayload))
    || !PHYSICAL_TAG_ENTRY_KINDS.includes(entry as PhysicalTagEntryKind)) return { ok: false, reason: "ENVELOPE_INVALID" };
  const tag: PhysicalTag = {
    kind, kindVersion, fields, printedLabel,
    ...(entries.has("barcodePayload") ? { barcodePayload: barcodePayload as string } : {}),
    entry: entry as PhysicalTagEntryKind,
  };
  const known = isKnownPhysicalTagKind(kind, kindVersion);
  if (known) {
    // NUMBER_TAG v1 is the only known pair. It has no barcode and is typed by hand (design §2-3, T8).
    const numberFields = numberTagV1Fields(fields);
    if (!numberFields || tag.barcodePayload !== undefined || tag.entry !== "MANUAL") return { ok: false, reason: "KNOWN_KIND_INVALID" };
    if (printedLabel !== assembleNumberTagV1PrintedLabel(numberFields.circledDigit, numberFields.number)) {
      return { ok: false, reason: "PRINTED_LABEL_MISMATCH" };
    }
  }
  return { ok: true, tag, known };
}

export function parsePhysicalTag(value: unknown): PhysicalTag {
  const checked = checkPhysicalTag(value);
  if (!checked.ok) throw new PhysicalTagContractError("PHYSICAL_TAG_INVALID", checked.reason);
  return deepFreeze(checked.tag);
}

/** Zod form of checkPhysicalTag for composing originals; the output is the fresh copy, never the input object. */
export const physicalTagSchema = z.unknown().transform((value, context): PhysicalTag => {
  const checked = checkPhysicalTag(value);
  if (!checked.ok) {
    context.addIssue({ code: "custom", message: `PHYSICAL_TAG_${checked.reason}` });
    return z.NEVER;
  }
  return checked.tag;
});

/**
 * The identity a tag records under its kind's rule, recomputed from fields each time (design §2-2, §2-3). Unknown
 * kinds have no rule here and return null; the write path records them as FORMAT, never as a guessed key.
 */
export function physicalTagIdentity(tag: PhysicalTag): PhysicalTagIdentity | null {
  if (!isKnownPhysicalTagKind(tag.kind, tag.kindVersion)) return null;
  const fields = numberTagV1Fields(tag.fields);
  if (!fields) throw new PhysicalTagContractError("PHYSICAL_TAG_INVALID", "KNOWN_KIND_INVALID");
  return { rule: NUMBER_TAG_EXACT_V1, key: numberTagExactV1Key(fields) };
}
