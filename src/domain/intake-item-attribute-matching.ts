// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ItemAttributeSelection, ItemAttributeSnapshot } from "@/domain/item-option-contracts";

/** Only server-selected snapshots matching the immutable input refs belong to
 * this response. Labels are never re-resolved from today's renamed master. */
export function matchesSubmittedAttributes(
  attributes: readonly ItemAttributeSnapshot[] | undefined,
  selections: readonly ItemAttributeSelection[] | undefined,
): boolean {
  if (selections === undefined) return attributes === undefined;
  return attributes !== undefined && attributes.length === selections.length
    && attributes.every((attribute, index) => attribute.optionId === selections[index].optionId
      && attribute.optionRevision === selections[index].expectedRevision);
}
