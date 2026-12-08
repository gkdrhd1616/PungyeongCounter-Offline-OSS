// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { NUMBER_TAG_COLORS } from "@/domain/physical-tag-central-contracts";
import {
  NUMBER_TAG_KIND, NUMBER_TAG_KIND_VERSION_1, NUMBER_TAG_V1_NUMBER_PATTERN, assembleNumberTagV1PrintedLabel,
  checkPhysicalTag, isOriginalText, physicalTagIdentity, type PhysicalTag,
} from "@/domain/physical-tag-kinds";

// O2-10 (design §2-6): the intake screen's number tag input, shared by the offline device container (O2-10) and the
// online one (O2-09). A tag is the O2-01 envelope as is (MANUAL, no barcode); its identity rule stays with the tag
// kinds and the store's ten colors with the central contracts (answer to Q7: the color list is not declared
// again). Nothing here reads storage, the network or the device.

export type NumberTag = PhysicalTag;
export type NumberTagColorCode = keyof typeof NUMBER_TAG_COLORS;
export type NumberTagStart = Readonly<{ colorCode: string; circledDigit: number; number: string }>;
export type NumberTagChange = Readonly<{ clientId: string; tag: NumberTag | null }>;
type TaggedItem = Readonly<{ clientId: string; physicalTag?: unknown }>;

/** The store's ten colors in the central order, with the names the original records (colorName). */
export const NUMBER_TAG_STORE_COLORS = Object.freeze((Object.keys(NUMBER_TAG_COLORS) as NumberTagColorCode[])
  .map(code => Object.freeze({ code, name: NUMBER_TAG_COLORS[code] })));
/** ①~⑩ are shown first and ⑪~⑳ behind 더보기. */
export const NUMBER_TAG_FIRST_DIGITS = 10;
export const NUMBER_TAG_MAX_DIGIT = 20;
/** O2 records one tag per item. */
export const NUMBER_TAG_SLOT = "PRIMARY";
const NUMBER_TAG_MAX_NUMBER = 99999;

export function isStoreNumberTagColor(code: unknown): code is NumberTagColorCode {
  return typeof code === "string" && Object.hasOwn(NUMBER_TAG_COLORS, code);
}

export function circledDigitLabel(digit: number): string {
  return Number.isSafeInteger(digit) && digit >= 1 && digit <= NUMBER_TAG_MAX_DIGIT ? String.fromCodePoint(0x2460 + digit - 1) : "";
}

/** A tag the store can record: one of its colors, ①~⑳ and 1 to 5 printed digits that are not all zeros. */
export function buildNumberTag(start: NumberTagStart): NumberTag | null {
  if (!isStoreNumberTagColor(start.colorCode) || !Number.isSafeInteger(start.circledDigit) || start.circledDigit < 1
    || start.circledDigit > NUMBER_TAG_MAX_DIGIT || typeof start.number !== "string"
    || !NUMBER_TAG_V1_NUMBER_PATTERN.test(start.number)) return null;
  const checked = checkPhysicalTag({ kind: NUMBER_TAG_KIND, kindVersion: NUMBER_TAG_KIND_VERSION_1,
    fields: { colorCode: start.colorCode, colorName: NUMBER_TAG_COLORS[start.colorCode], circledDigit: start.circledDigit,
      number: start.number },
    printedLabel: assembleNumberTagV1PrintedLabel(start.circledDigit, start.number), entry: "MANUAL" });
  return checked.ok && checked.known ? checked.tag : null;
}

/**
 * A stored value read back (a restored draft is not validated where it is cast): only a number tag the store can
 * record, rebuilt from its own fields, so a changed name or label is refused instead of kept.
 */
export function readNumberTag(value: unknown): NumberTag | null {
  const checked = checkPhysicalTag(value);
  if (!checked.ok || !checked.known || checked.tag.kind !== NUMBER_TAG_KIND) return null;
  const { colorCode, circledDigit, number } = checked.tag.fields;
  if (typeof colorCode !== "string" || typeof circledDigit !== "number" || typeof number !== "string") return null;
  const rebuilt = buildNumberTag({ colorCode, circledDigit, number });
  return rebuilt && rebuilt.fields.colorName === checked.tag.fields.colorName && rebuilt.printedLabel === checked.tag.printedLabel
    ? rebuilt : null;
}

export function numberTagStart(tag: NumberTag): NumberTagStart {
  return { colorCode: String(tag.fields.colorCode), circledDigit: Number(tag.fields.circledDigit), number: String(tag.fields.number) };
}

/** The chip text, for example "흰색 ① 12". */
export function numberTagLabel(tag: NumberTag): string {
  return `${String(tag.fields.colorName)} ${tag.printedLabel}`;
}

/** The next printed number with its width kept ("012" → "013", "099" → "100"); none after 99999. */
export function nextNumberTagNumber(number: string): string | null {
  if (!NUMBER_TAG_V1_NUMBER_PATTERN.test(number)) return null;
  const next = Number(number) + 1;
  return next > NUMBER_TAG_MAX_NUMBER ? null : String(next).padStart(number.length, "0");
}

/**
 * 자동 +1: tags for the items that have none, in item order, from the start. A tag already put on an item is a
 * physical fact and is never renumbered. Null when the start is not a store tag or the numbers would pass 99999.
 */
export function fillNumberTags(items: readonly TaggedItem[], start: NumberTagStart):
  Readonly<{ changes: readonly NumberTagChange[]; next: string | null }> | null {
  if (!buildNumberTag(start)) return null;
  const changes: NumberTagChange[] = [];
  let number: string | null = start.number;
  for (const item of items) {
    if (item.physicalTag !== undefined) continue;
    const tag = number === null ? null : buildNumberTag({ ...start, number });
    if (!tag || number === null) return null;
    changes.push({ clientId: item.clientId, tag });
    number = nextNumberTagNumber(number);
  }
  return { changes, next: changes.length ? number : start.number };
}

/**
 * Applies changes by clientId. A null tag removes the field and marks the item `numberTagRemoved` (P2: a
 * removal staff made stays a removal in the draft, so the 번호택 row's automatic tagging does not put it back after the
 * draft is resumed); a tag clears that mark. Items without a change are returned as they are.
 */
export function applyNumberTagChanges<Item extends { clientId: string; physicalTag?: NumberTag; numberTagRemoved?: true }>(
  items: readonly Item[], changes: readonly NumberTagChange[]): Item[] {
  const byId = new Map(changes.map(change => [change.clientId, change.tag]));
  return items.map(item => {
    if (!byId.has(item.clientId)) return item;
    const tag = byId.get(item.clientId) ?? null;
    const copy: Record<string, unknown> = { ...item };
    if (tag !== null) { delete copy.numberTagRemoved; return { ...copy, physicalTag: tag } as unknown as Item; }
    delete copy.physicalTag;
    return { ...copy, numberTagRemoved: true } as unknown as Item;
  });
}

/** clientIds whose tag has the same identity key as another item's tag in this intake ("012" and "12" match). */
export function sameIntakeNumberTagDuplicates(items: readonly TaggedItem[]): ReadonlySet<string> {
  const byKey = new Map<string, string[]>();
  for (const item of items) {
    const tag = item.physicalTag === undefined ? null : readNumberTag(item.physicalTag);
    const identity = tag ? physicalTagIdentity(tag) : null;
    if (identity) byKey.set(identity.key, [...(byKey.get(identity.key) ?? []), item.clientId]);
  }
  return new Set([...byKey.values()].filter(ids => ids.length > 1).flat());
}

/** True when an item carries a tag value that is not a store number tag. */
export function hasUnreadableNumberTag(items: readonly TaggedItem[]): boolean {
  return items.some(item => item.physicalTag !== undefined && !readNumberTag(item.physicalTag));
}

/**
 * The format 2 original's physicalTags: one PRIMARY entry per tagged item, itemIndex being the item's position in
 * the request's items (the same order the request is frozen in). Unreadable values are left out; callers refuse them
 * first with hasUnreadableNumberTag.
 */
export function numberTagOriginalEntries(items: readonly TaggedItem[]):
  readonly Readonly<{ itemIndex: number; slot: typeof NUMBER_TAG_SLOT; tag: NumberTag }>[] {
  return items.flatMap((item, itemIndex) => {
    const tag = item.physicalTag === undefined ? null : readNumberTag(item.physicalTag);
    return tag ? [{ itemIndex, slot: NUMBER_TAG_SLOT, tag }] : [];
  });
}

/**
 * O2-11b: a correction reason (up to 200) or a 그대로 둠 note (up to 1000), pre-checked with the central text rule:
 * not empty, NFC, no control character and no space at either end. The server checks it again.
 */
export function isNumberTagNoteText(value: unknown, max: 200 | 1000): value is string {
  return isOriginalText(value, 1, max);
}
