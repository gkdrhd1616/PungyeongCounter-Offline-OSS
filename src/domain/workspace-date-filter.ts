// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export const WORKSPACE_DATE_BASES = ["RECEIVED", "COMPLETED", "EXPECTED"] as const;
export type WorkspaceDateBasis = (typeof WORKSPACE_DATE_BASES)[number];

export const WORKSPACE_DATE_PRESETS = [
  "ALL", "TODAY", "PAST_7", "PAST_30", "NEXT_7", "CUSTOM", "UNSCHEDULED",
] as const;
export type WorkspaceDatePreset = (typeof WORKSPACE_DATE_PRESETS)[number];

export type WorkspaceDateFilter = {
  basis: WorkspaceDateBasis;
  preset: WorkspaceDatePreset;
  start: string;
  end: string;
};

export type WorkspaceDateRecord = {
  createdAt?: string | null;
  completedAt?: string | null;
  expectedDeliveryDate?: string | null;
};

export type WorkspaceDateContext = {
  timeZone?: string | null;
  asOfDate?: string | null;
};

export const WORKSPACE_DATE_BASIS_LABELS: Record<WorkspaceDateBasis, string> = {
  RECEIVED: "접수일", COMPLETED: "완성일", EXPECTED: "인도 예정일",
};

export const WORKSPACE_DATE_PRESET_LABELS: Record<WorkspaceDatePreset, string> = {
  ALL: "전체 기간", TODAY: "오늘", PAST_7: "최근 7일", PAST_30: "최근 30일",
  NEXT_7: "앞으로 7일", CUSTOM: "직접 기간", UNSCHEDULED: "예정일 미정",
};

export function createWorkspaceDateFilter(basis: WorkspaceDateBasis): WorkspaceDateFilter {
  return { basis, preset: "ALL", start: "", end: "" };
}

export function isWorkspaceDateKey(value: unknown): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function instantDateKey(value: Date, formatter: Intl.DateTimeFormat): string {
  const parts = formatter.formatToParts(value);
  return ["year", "month", "day"]
    .map((type) => (parts.find((part) => part.type === type)?.value ?? "").padStart(type === "year" ? 4 : 2, "0")).join("-");
}

/** Current store day for an absent server summary, never the browser-local day. */
export function getWorkspaceTodayDate(timeZone?: string | null, now = new Date()): string {
  let formatter: Intl.DateTimeFormat;
  try { formatter = formatterFor(timeZone?.trim() || "Asia/Seoul"); }
  catch { formatter = formatterFor("Asia/Seoul"); }
  return instantDateKey(now, formatter);
}

function shiftedDateKey(value: string, days: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day + days);
  date.setUTCHours(12, 0, 0, 0);
  return `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

export type ResolvedWorkspaceDateFilter = {
  start: string | null;
  end: string | null;
  error: string | null;
  summary: string;
};

/** Calendar days, not intake lead-time business days. Neither records nor settings change. */
export function resolveWorkspaceDateFilter(
  filter: WorkspaceDateFilter,
  context: WorkspaceDateContext = {},
): ResolvedWorkspaceDateFilter {
  const basisLabel = WORKSPACE_DATE_BASIS_LABELS[filter.basis];
  const invalid = (error: string): ResolvedWorkspaceDateFilter => ({
    start: null, end: null, error, summary: `${basisLabel ?? "날짜"} · 기간 확인 필요`,
  });
  if (!WORKSPACE_DATE_BASES.includes(filter.basis) || !WORKSPACE_DATE_PRESETS.includes(filter.preset)) {
    return invalid("날짜 기준과 조회 기간을 확인해 주세요.");
  }
  if (filter.preset === "ALL") {
    return { start: null, end: null, error: null, summary: `${basisLabel} · 전체 기간` };
  }
  if (filter.preset === "UNSCHEDULED") {
    if (filter.basis !== "EXPECTED") return invalid("예정일 미정은 인도 예정일 기준에서만 조회할 수 있습니다.");
    return { start: null, end: null, error: null, summary: "인도 예정일 · 미정만" };
  }

  let formatter: Intl.DateTimeFormat;
  try { formatter = formatterFor(context.timeZone?.trim() || "Asia/Seoul"); }
  catch { return invalid("매장 시간대를 확인할 수 없습니다. 잠시 후 다시 확인해 주세요."); }

  let start: string;
  let end: string;
  if (filter.preset === "CUSTOM") {
    if (!filter.start || !filter.end) return invalid("조회 시작일과 종료일을 모두 선택해 주세요.");
    if (!isWorkspaceDateKey(filter.start) || !isWorkspaceDateKey(filter.end)) {
      return invalid("올바른 조회 날짜를 선택해 주세요.");
    }
    if (filter.start > filter.end) return invalid("조회 종료일은 시작일보다 빠를 수 없습니다.");
    start = filter.start;
    end = filter.end;
  } else {
    const asOfDate = context.asOfDate ?? instantDateKey(new Date(), formatter);
    if (!isWorkspaceDateKey(asOfDate)) return invalid("매장 기준일을 확인할 수 없습니다. 날짜 범위를 직접 선택해 주세요.");
    start = shiftedDateKey(asOfDate, filter.preset === "PAST_7" ? -6 : filter.preset === "PAST_30" ? -29 : 0);
    end = shiftedDateKey(asOfDate, filter.preset === "NEXT_7" ? 6 : 0);
    if (!isWorkspaceDateKey(start) || !isWorkspaceDateKey(end)) return invalid("지원하는 조회 날짜 범위를 벗어났습니다.");
  }
  return {
    start, end, error: null,
    summary: `${basisLabel} · ${WORKSPACE_DATE_PRESET_LABELS[filter.preset]} · ${start === end ? start : `${start} ~ ${end}`}`,
  };
}

function recordDateKey(value: string | null | undefined, timeZone: string): string | null {
  if (!value) return null;
  if (isWorkspaceDateKey(value)) return value;
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    || !isWorkspaceDateKey(value.slice(0, 10))) return null;
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return null;
  try { return instantDateKey(instant, formatterFor(timeZone)); }
  catch { return null; }
}

/** Uses exactly the requested date axis; no created/completed/updated-at fallback. */
export function matchesWorkspaceDateFilter(
  record: WorkspaceDateRecord,
  filter: WorkspaceDateFilter,
  context: WorkspaceDateContext = {},
): boolean {
  const resolved = resolveWorkspaceDateFilter(filter, context);
  if (resolved.error) return false;
  if (filter.preset === "ALL") return true;
  if (filter.preset === "UNSCHEDULED") return record.expectedDeliveryDate == null || record.expectedDeliveryDate === "";
  const value = filter.basis === "RECEIVED" ? record.createdAt
    : filter.basis === "COMPLETED" ? record.completedAt : record.expectedDeliveryDate;
  const key = recordDateKey(value, context.timeZone?.trim() || "Asia/Seoul");
  return key !== null && resolved.start !== null && resolved.end !== null
    && key >= resolved.start && key <= resolved.end;
}
