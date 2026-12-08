// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  itemAttributeSelectionsSchema,
  type ItemAttributeSelection,
  type ItemAttributeSnapshot,
  type ItemOption,
  type ItemOptionKind,
} from "@/domain/item-option-contracts";

export const ITEM_ATTRIBUTE_LABELS: Record<ItemOptionKind, string> = {
  COLOR: "색상", PATTERN: "무늬", BRAND: "브랜드", CONDITION: "검품",
};
export const ITEM_ATTRIBUTE_KINDS: ItemOptionKind[] = ["COLOR", "PATTERN", "BRAND", "CONDITION"];
export type ItemAttributeChoice = {
  selection: ItemAttributeSelection;
  // A recovered rejected command can retain refs without knowing old labels.
  // Never replace those refs just because a newer master list was fetched.
  snapshot?: ItemAttributeSnapshot;
};

// --- UI2-45: per-intake picker memory and the 20-choice limit ---
/**
 * UI copy of the shared contract limit (`itemAttributeSelectionsSchema` `.max(20)`
 * in item-option-contracts.ts). The contract stays the source of truth; a test
 * keeps this constant equal to it.
 */
export const ITEM_ATTRIBUTE_MAX_CHOICES = 20;

export type ItemAttributePickerMemory = {
  readonly scope: string;
  readonly kind: ItemOptionKind;
  readonly options: readonly ItemOption[] | null;
};

/**
 * One slot of browser-tab memory for the intake picker: the last tab and the
 * list read successfully within one host scope (one intake draft). Never stored
 * in sessionStorage/localStorage and never holds choices, so nothing is
 * selected or saved by remembering. A different scope replaces the slot.
 */
let pickerMemory: ItemAttributePickerMemory | null = null;

export function readItemAttributePickerMemory(scope?: string): ItemAttributePickerMemory | null {
  return scope && pickerMemory?.scope === scope ? pickerMemory : null;
}

export function rememberItemAttributePickerKind(scope: string, kind: ItemOptionKind): void {
  pickerMemory = { scope, kind, options: readItemAttributePickerMemory(scope)?.options ?? null };
}

export function rememberItemAttributePickerOptions(scope: string, options: readonly ItemOption[]): void {
  pickerMemory = { scope, kind: readItemAttributePickerMemory(scope)?.kind ?? "COLOR", options };
}

/** After a failed read: the next open reads again. The tab stays; other scopes are left alone. */
export function dropItemAttributePickerOptions(scope: string): void {
  const current = readItemAttributePickerMemory(scope);
  if (current) pickerMemory = { ...current, options: null };
}

export function forgetItemAttributePickerMemory(): void {
  pickerMemory = null;
}
// --- end UI2-45 ---

export function choiceFromOption(option: ItemOption): ItemAttributeChoice {
  return {
    selection: { optionId: option.id, expectedRevision: option.revision },
    snapshot: { optionId: option.id, kind: option.kind, name: option.name, colorHex: option.colorHex, optionRevision: option.revision },
  };
}

export function choicesFromAttributes(attributes?: ItemAttributeSnapshot[]): ItemAttributeChoice[] {
  return (attributes ?? []).map((snapshot) => ({
    selection: { optionId: snapshot.optionId, expectedRevision: snapshot.optionRevision },
    snapshot: { ...snapshot },
  }));
}

export function restoreAttributeChoices(selections?: ItemAttributeSelection[]): ItemAttributeChoice[] | undefined {
  return selections?.length ? selections.map((selection) => ({ selection: { ...selection } })) : undefined;
}

export function attributeRequest(choices?: ItemAttributeChoice[]): { attributeSelections?: ItemAttributeSelection[] } {
  if (!choices?.length) return {};
  return { attributeSelections: itemAttributeSelectionsSchema.parse(choices.map((choice) => choice.selection)) };
}

export function attributeCorrection(
  original: ItemAttributeSnapshot[] | undefined,
  choices: ItemAttributeChoice[] | undefined,
): { attributeSelections?: ItemAttributeSelection[] } {
  if (choices === undefined) return {};
  const before = choicesFromAttributes(original).map((choice) => choice.selection);
  const after = itemAttributeSelectionsSchema.parse(choices.map((choice) => choice.selection));
  return JSON.stringify(before) === JSON.stringify(after) ? {} : { attributeSelections: after };
}

export function toggleAttributeChoice(choices: ItemAttributeChoice[], option: ItemOption): ItemAttributeChoice[] {
  if (choices.some((choice) => choice.selection.optionId === option.id)) {
    return choices.filter((choice) => choice.selection.optionId !== option.id);
  }
  if (!option.isActive) throw new Error("숨긴 항목은 새로 선택할 수 없습니다.");
  if (choices.length >= ITEM_ATTRIBUTE_MAX_CHOICES) throw new Error(`한 품목의 선택 항목은 최대 ${ITEM_ATTRIBUTE_MAX_CHOICES}개입니다.`);
  return [...choices, choiceFromOption(option)];
}

export function refreshAttributeChoice(choices: ItemAttributeChoice[], option: ItemOption): ItemAttributeChoice[] {
  if (!option.isActive) throw new Error("숨긴 항목입니다. 선택을 해제하거나 다른 항목을 골라 주세요.");
  return choices.map((choice) => choice.selection.optionId === option.id ? choiceFromOption(option) : choice);
}

export function formatItemAttributes(attributes?: ItemAttributeSnapshot[]): string {
  return (attributes ?? []).map((item) => `${ITEM_ATTRIBUTE_LABELS[item.kind]}: ${item.name}`).join(" · ");
}

export function formatItemFeatures(freeText: string | null | undefined, attributes?: ItemAttributeSnapshot[]): string {
  return [formatItemAttributes(attributes), freeText?.trim()].filter(Boolean).join(" · ");
}
