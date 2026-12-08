// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import {
  itemAttributeSnapshotSchema,
  type ItemAttributeSnapshot,
} from "@/domain/item-option-contracts";
import { IntakeServiceError } from "@/server/errors";

const snapshotsSchema = z.array(itemAttributeSnapshotSchema).max(20).superRefine((values, context) => {
  if (new Set(values.map((value) => value.optionId)).size !== values.length) {
    context.addIssue({ code: "custom", message: "품목 특징 기록이 중복되어 있습니다." });
  }
});

/** NULL (including pre-migration rows) deliberately produces no DTO property. */
export function readItemAttributes(value: unknown): ItemAttributeSnapshot[] | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = snapshotsSchema.safeParse(value);
  if (!parsed.success) throw new IntakeServiceError("ITEM_ATTRIBUTES_INVALID", "품목 특징 기록을 확인하지 못했습니다.", 500);
  return parsed.data;
}
