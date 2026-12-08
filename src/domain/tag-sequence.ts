// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export const TAG_LABEL_PATTERN = /^\d{2}-\d{3}$/;

/**
 * D③-1: management tag numbers are reused. Within a group NN the number 000 is the
 * last one (01-001 … 01-999, 01-000, 02-001 … 99-999, 99-000, then 01-001 again), so the numbers form a ring of
 * 99 × 1000 positions. A tag is identified by its number and its color; the number alone repeats.
 */
export const TAG_RING_SIZE = 99_000;
/** The predecessor when nothing is used yet: its next number is 01-001 (it sits on the ring where 99-000 sits). */
export const TAG_NOTHING_USED_PREDECESSOR = "00-000";

export function normalizeTagLabel(tagLabel: string): string {
  return tagLabel.toLocaleUpperCase("ko-KR");
}

type TagParts = { group: number; sequence: number };

export function parseTagLabel(tagLabel: string): TagParts {
  if (!TAG_LABEL_PATTERN.test(tagLabel)) {
    throw new Error(`태그 번호는 NN-NNN 형식이어야 합니다: ${tagLabel}`);
  }
  const [group, sequence] = tagLabel.split("-").map(Number);
  return { group, sequence };
}

/**
 * The ring position 0 … 98_999: (NN-1)*1000 + (NNN==0 ? 1000 : NNN) - 1. 00-000 is the nothing-used predecessor at the
 * position of 99-000. Null for anything else outside groups 01-99 (another 00-NNN, or not NN-NNN).
 */
export function tagRingPosition(tagLabel: string): number | null {
  if (!TAG_LABEL_PATTERN.test(tagLabel)) return null;
  const { group, sequence } = parseTagLabel(tagLabel);
  if (group === 0) return sequence === 0 ? TAG_RING_SIZE - 1 : null;
  return (group - 1) * 1_000 + (sequence === 0 ? 1_000 : sequence) - 1;
}

function tagLabelAt(position: number): string {
  const group = Math.floor(position / 1_000) + 1;
  const sequence = (position % 1_000) + 1;
  return `${String(group).padStart(2, "0")}-${String(sequence === 1_000 ? 0 : sequence).padStart(3, "0")}`;
}

/**
 * True when `candidate` is later than `reference` on the ring: ((p(candidate) - p(reference)) mod N) in 1 … N/2-1. Equal
 * labels, labels half a ring or more ahead (which read as behind), and invalid labels are never later.
 */
export function isTagLabelRingLater(candidate: string, reference: string): boolean {
  const later = tagRingPosition(candidate), earlier = tagRingPosition(reference);
  if (later === null || earlier === null) return false;
  const distance = (later - earlier + TAG_RING_SIZE) % TAG_RING_SIZE;
  return distance >= 1 && distance <= TAG_RING_SIZE / 2 - 1;
}

/** Plain sort order (not the ring): group, then number with 000 counted as 1000 (the last of its group). */
export function compareTagLabels(left: string, right: string): number {
  const leftParts = parseTagLabel(left);
  const rightParts = parseTagLabel(right);
  const value = ({ group, sequence }: TagParts) => group * 1_000 + (sequence === 0 ? 1_000 : sequence);
  return value(leftParts) - value(rightParts);
}

/** The next number on the ring (99-000 → 01-001, 00-000 → 01-001). Null only for a label that is not on the ring. */
export function nextTagLabel(tagLabel: string): string | null {
  const position = tagRingPosition(tagLabel);
  return position === null ? null : tagLabelAt((position + 1) % TAG_RING_SIZE);
}

/** The number before `tagLabel` on the ring; before 01-001 it is the nothing-used predecessor 00-000. */
export function previousTagLabel(tagLabel: string): string | null {
  const position = tagRingPosition(tagLabel);
  if (position === null) return null;
  return position === 0 ? TAG_NOTHING_USED_PREDECESSOR : tagLabelAt((position - 1 + TAG_RING_SIZE) % TAG_RING_SIZE);
}

/** The `count` numbers after `lastTagLabel`, wrapping after 99-000. Null only for a label that is not on the ring. */
export function allocateTagLabels(lastTagLabel: string, count: number): string[] | null {
  const labels: string[] = [];
  let cursor = lastTagLabel;
  for (let index = 0; index < count; index += 1) {
    const next = nextTagLabel(cursor);
    if (!next) return null;
    labels.push(next);
    cursor = next;
  }
  return labels;
}
