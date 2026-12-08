// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readNumberTag, isStoreNumberTagColor, type NumberTagColorCode } from "@/domain/number-tag-input";
import { NUMBER_TAG_COLORS } from "@/domain/physical-tag-central-contracts";
import type { ListPhysicalTagColor } from "@/domain/shared-item-list";
import { TAG_LABEL_PATTERN, normalizeTagLabel } from "@/domain/tag-sequence";

/**
 * D③-2 (decisions ): a management tag number repeats (D③-1), so a number never
 * picks an item by itself. Every screen that finds items by number lists each match with its color, its intake number
 * and its item, and staff press one row; the write still names that row's itemId and expectedTagAssignmentId only.
 * Pure: no reads, storage, clock or request bodies. Nothing here is ever frozen into a selection's write fields.
 */

/** Shown, with no dot, where the color of a tag is not known (the read could not tell): never a guessed color. */
export const TAG_COLOR_UNKNOWN_TERM = "색 미확인";
/**
 * Kept for older readers only; no tag display shows it any more.
 * A tag whose record says it has no color (null) is shown as the default 흰색, as the
 * 완성 '모을 택' line already does. Display only: the stored null, the overlap rule and every write are unchanged, and the
 * D③-2 overlap warning, whose rule treats a colorless tag as every color, keeps its own '색 없음' (TAG_COLOR_NONE_WORD).
 */
export const TAG_COLOR_NONE_TERM = "색 없음";
/** The store color a recorded "no color" tag is shown as (display only). */
export const TAG_DEFAULT_COLOR_CODE = "WHITE" as const;
/** The 출고 row a 번호택 search pick narrowed to: marked, never selected. */
export const TAG_PICK_TARGET_TERM = "고른 번호택";
/** 조회: an intake found only through a label it no longer carries (released by a replacement). */
export const PAST_TAG_MATCH_TERM = "지난 택번호로 찾음";

/** The applied words as one exact management number ('04-964', spaces around allowed), normalized; otherwise null. */
export function exactTagQuery(query: string | null | undefined): string | null {
  const text = query?.trim() ?? "";
  return TAG_LABEL_PATTERN.test(text) ? normalizeTagLabel(text) : null;
}

export function isExactTagQuery(query: string | null | undefined): boolean {
  return exactTagQuery(query) !== null;
}

/** Whether a stored label is that exact number (labels compare trimmed and upper-cased, as the database does). */
export function isSameTagNumber(tagLabel: string | null | undefined, exactLabel: string): boolean {
  return typeof tagLabel === "string" && normalizeTagLabel(tagLabel.trim()) === exactLabel;
}

/** A ListPhysicalTagColor whose code is known to be one of the store's ten colors. */
export type StoreTagColor = ListPhysicalTagColor & { code: NumberTagColorCode };

/** One of the store's ten colors with its word, or undefined for none or a code this store does not know. */
export function tagColorFromCode(code: string | null | undefined): StoreTagColor | undefined {
  return isStoreNumberTagColor(code) ? { code, name: NUMBER_TAG_COLORS[code] } : undefined;
}

/**
 * (조회·수정 detail): an opened intake's item tag color, taken from the same list read's row while that
 * row still carries the same label. A missing field on an older list row does not establish that the tag has no color.
 */
export function listedTagColor(
  listItems: ReadonlyArray<{ id: string; tagLabel: string | null; tagColorCode?: string | null }> | undefined,
  itemId: string, tagLabel: string | null,
): { color: StoreTagColor | null | undefined; found: boolean } {
  const listed = listItems?.find((item) => item.id === itemId);
  if (!listed || tagLabel === null || listed.tagLabel !== tagLabel) return { color: undefined, found: false };
  return { color: listed.tagColorCode === null ? null : tagColorFromCode(listed.tagColorCode), found: true };
}

export function detailTagColor(
  item: { id: string; tagLabel: string | null; tagColorCode?: string | null },
  listItems: Parameters<typeof listedTagColor>[0], itemTagColorsRead?: boolean,
) {
  if (itemTagColorsRead === false) return undefined;
  if (itemTagColorsRead || item.tagColorCode !== undefined) return item.tagColorCode;
  return listedTagColor(listItems, item.id, item.tagLabel).color;
}

/**
 * The color a tag-number candidate shows: the item's currently attached 번호택 color; when no
 * 번호택 is attached, the color stored with the management tag (tag_assignments.color_code, e2-0008); otherwise none.
 * An attached 번호택 whose color is not one of the store's ten shows none, never the stored one in its place.
 */
export function displayTagColor(
  attachedCode: string | null | undefined, storedCode: string | null | undefined,
): StoreTagColor | null | undefined {
  if (attachedCode === null && storedCode === null) return null;
  if (attachedCode !== null && attachedCode !== undefined) return tagColorFromCode(attachedCode);
  return tagColorFromCode(storedCode);
}

/** Only a valid attached physical tag provides an item's color. */
export function itemTagColorCode(tag: unknown): string | undefined {
  const known = readNumberTag(tag);
  return known ? String(known.fields.colorCode) : undefined;
}

/** Plain-text controls and notices cannot contain a swatch; retain the same visible color words. */
export type TagDisplayColor = string | { code: string } | null | undefined;

/**
 * The store color a tag is shown with: its own store color; the default 흰색 when its record says no color (null);
 * undefined when the color is not known (the read could not tell, or the code is not one of the store's colors).
 */
export function shownTagColor(color: TagDisplayColor): StoreTagColor | undefined {
  if (color === null) return tagColorFromCode(TAG_DEFAULT_COLOR_CODE);
  return tagColorFromCode(typeof color === "string" ? color : color?.code);
}

function tagColorWord(color: TagDisplayColor): string {
  return shownTagColor(color)?.name ?? TAG_COLOR_UNKNOWN_TERM;
}

export function tagNumberWords(label: string | null | undefined, color?: TagDisplayColor, missing = "미배정"): string {
  return label?.trim() ? `${tagColorWord(color)} ${label}` : missing;
}

export type TagNumberRow = { itemId: string; tagLabel: string | null };

/** The normalized numbers two or more rows share, each with those rows' item ids in row order. Rows without a tag never count. */
export function sameTagNumberGroups(rows: readonly TagNumberRow[]): ReadonlyMap<string, readonly string[]> {
  const byLabel = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.tagLabel || !row.tagLabel.trim()) continue;
    const label = normalizeTagLabel(row.tagLabel.trim());
    const ids = byLabel.get(label) ?? [];
    if (!ids.includes(row.itemId)) ids.push(row.itemId);
    byLabel.set(label, ids);
  }
  return new Map([...byLabel].filter(([, ids]) => ids.length >= 2));
}

/** Item ids whose number another row also carries: the rows that show their intake number inline. */
export function sameTagNumberItemIds(rows: readonly TagNumberRow[]): ReadonlySet<string> {
  return new Set([...sameTagNumberGroups(rows).values()].flat());
}

/**
 * The words under a 출고 search for one exact number that two or more listed rows carry; null for any other search,
 * so a broad search ('964') never raises it. `outside` counts the same number's rows the current view hides.
 */
export function tagNumberPickNotice(
  appliedQuery: string | null | undefined, shownRows: readonly TagNumberRow[], allRows: readonly TagNumberRow[] = shownRows,
): string | null {
  const exact = exactTagQuery(appliedQuery);
  if (!exact) return null;
  const shown = new Set(shownRows.filter(row => isSameTagNumber(row.tagLabel, exact)).map(row => row.itemId));
  const outside = new Set(allRows.filter(row => isSameTagNumber(row.tagLabel, exact) && !shown.has(row.itemId)).map(row => row.itemId));
  if (shown.size + outside.size < 2) return null;
  return `같은 택번호 ${exact} · ${shown.size + outside.size}점 있습니다 · 색·접수번호·품목을 보고 하나만 고르세요`
    + (outside.size > 0 ? ` · 지금 조건 밖 ${outside.size}점` : "");
}

/**
 * with an exact 'NN-NNN' search that lists two or more rows carrying that number, those rows
 * are picked one at a time by their color, intake and item. A date or customer group toggle leaves them out, so one
 * press never puts two same-number items into one 출고. Any other search returns nothing and groups behave as before.
 */
export function groupPickExcludedItemIds(appliedQuery: string | null | undefined, shownRows: readonly TagNumberRow[]): ReadonlySet<string> {
  const exact = exactTagQuery(appliedQuery);
  if (!exact) return new Set();
  const matches = shownRows.filter(row => isSameTagNumber(row.tagLabel, exact)).map(row => row.itemId);
  return new Set(matches.length >= 2 ? matches : []);
}

/** Said when a group toggle left same-number rows for staff to pick one by one. */
export const GROUP_PICK_SAME_TAG_MESSAGE = "같은 택번호가 여러 점이라 묶음 선택에서 뺐습니다 · 색·접수번호·품목을 보고 한 점씩 고르세요";

/** A review warning when one selection holds two or more items with the same number (display only; nothing is blocked). */
export function sameTagNumberSelectionNotice(selections: readonly TagNumberRow[]): string | null {
  const groups = [...sameTagNumberGroups(selections)];
  if (groups.length === 0) return null;
  return `같은 택번호를 함께 골랐습니다 · ${groups.map(([label, ids]) => `${label} ${ids.length}점`).join(", ")}`
    + " · 색·접수번호·품목이 맞는지 확인하세요";
}

/** '택 04-964 · 흰색 · 접수 A-12' for buttons and screen readers: the number, its color words and the intake. */
export function tagCandidateWords(row: { tagLabel: string | null; tagColor?: ListPhysicalTagColor | null; intakeNo: string }): string {
  return `택 ${row.tagLabel ?? "없음"} · ${tagColorWord(row.tagColor)} · 접수 ${row.intakeNo}`;
}
