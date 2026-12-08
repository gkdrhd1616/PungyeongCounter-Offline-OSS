// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const PHONE_QUERY_PATTERN = /^[0-9+()\-\s]+$/;

/** Literal substring search only: punctuation is data, not a query language. */
export function prepareOperationalItemSearch(query?: string): {
  text: string;
  likePattern: string;
  phonePattern: string | null;
} | null {
  const text = query?.trim();
  if (!text) return null;
  const digits = PHONE_QUERY_PATTERN.test(text) ? text.replace(/\D/g, "") : "";
  return {
    text,
    likePattern: `%${text.replaceAll("!", "!!").replaceAll("%", "!%").replaceAll("_", "!_")}%`,
    // A phone suffix is a search clue, never a customer-identity decision.
    phonePattern: digits.length >= 4 ? `%${digits}%` : null,
  };
}

/**
 * Shared text meaning for work, storage and handoff. The callers still own
 * store scope, eligible states, ordering, date filters and payment reads.
 * Aliases are fixed here; neither SQL identifiers nor fragments come from input.
 */
export function buildOperationalItemSearchCondition(
  query: string | undefined,
  parameterOffset: number,
  includeStorageLocation = false,
): { condition: string; parameters: string[] } {
  const prepared = prepareOperationalItemSearch(query);
  if (!prepared) return { condition: "", parameters: [] };
  const parameters = [prepared.likePattern];
  const textParameter = `$${parameterOffset + 1}`;
  const fields = [
    "intake.customer_name_snapshot",
    "intake.intake_no",
    "item.item_name",
    "COALESCE(item.treatment, '')",
    "COALESCE(tag.tag_label, '')",
    ...(includeStorageLocation ? ["COALESCE(location.code, '')", "COALESCE(location.label, '')"] : []),
  ];
  const alternatives = fields.map((field) => `${field} ILIKE ${textParameter} ESCAPE '!'`);
  if (prepared.phonePattern) {
    parameters.push(prepared.phonePattern);
    alternatives.push(`regexp_replace(
      COALESCE(intake.customer_phone_snapshot, ''), '[^0-9]', '', 'g'
    ) LIKE $${parameterOffset + parameters.length} ESCAPE '!'`);
  }
  return { condition: `AND (${alternatives.join("\n        OR ")})`, parameters };
}
