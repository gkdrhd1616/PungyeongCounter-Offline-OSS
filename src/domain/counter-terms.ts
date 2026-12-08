// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { OutboundHandoffMethod } from "@/domain/handoff-contracts";
import type { PaymentTiming } from "@/domain/payment-timing";

/**
 * Standard display terms (D-14 A, D-15 A). Glossary: docs/COUNTER_TERMS.md.
 * Display copy only: server error codes, contract names and enum values stay unchanged.
 * Helpers format labels; they never compute, round or total money.
 */

/** Payment timing is a schedule, not price certainty or a ledger result. */
export const PAYMENT_TIMING_TERMS = Object.freeze({
  PREPAY: "선불",
  POSTPAY: "후불",
  PARTIAL_POSTPAY: "부분후불",
  UNRECORDED: "결제 시점 미기록",
} as const);
/**
 * Outside the payment window an intake whose
 * rows mix 선불 and 후불 is named by what it is, in the payment window's own words ("품목별 선불·후불을 유지합니다"). Display
 * only: the PARTIAL_POSTPAY value and the payment window's wording stay.
 */
export const INTAKE_MIXED_PAYMENT_TIMING_TERM = "품목별 선불·후불";

export const HANDOFF_METHOD_HEADING = "인도 방법";
export const HANDOFF_METHOD_TERMS: Readonly<Record<OutboundHandoffMethod, string>> = Object.freeze({
  STORE_PICKUP: "매장 수령",
  ORDERHUB_DELIVERY: "배송(OrderHub)",
  LOCKER: "무인함",
  UNDECIDED: "방법 미정",
});

export const CUSTOMER_INTAKE_RECEIPT_TITLE = "세탁물 인수증";

export const SHIPPING_TAB_TERM = "출고";
/** OrderHub's unattended locker, one name in both apps. */
export const LOCKER_TERM = "무인함";
export const HANDOFF_ACTION_TERMS = Object.freeze({
  CUSTOMER_HANDOFF: "고객에게 인도",
  ORDERHUB_DRIVER_HANDOFF: "기사 인계",
} as const);

/** One list name everywhere; priceReview counts use their own name and are never mixed with it. */
export const PRICE_UNDECIDED_LIST_TERM = "금액 미정 목록";
export const PRICE_UNDECIDED_TERM = "금액 미정";
export const PRICE_REVIEW_TERM = "가격 확인 필요";

export const COUNT_UNIT_TERMS = Object.freeze({ ITEM: "점", INTAKE: "건" } as const);

/**
 * 결정 1 (흐름 8차): money not received is '미수 N원'. The display has three words — '미수 N원',
 * '받음 완료', '금액 미정' — and only old records are '참고' (receivableDisplay in receivable-display.ts).
 */
export const RECEIVABLE_TERM = "미수";

/** Visit-discount display (UI2-49, same copy as settings UI3-26). The server price policy decides and applies it at save time. */
export const VISIT_DISCOUNT_UNKNOWN_TERM = "방문 할인 확인 안 됨";

/** Unknown or invalid policy is never replaced by a guessed rate; a confirmed 0 stays distinct from unknown. */
export function visitDiscountTerm(basisPoints: number | null | undefined): string {
  if (typeof basisPoints !== "number" || !Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 10_000) {
    return VISIT_DISCOUNT_UNKNOWN_TERM;
  }
  if (basisPoints === 0) return "매장 방문 0%(할인 없음)";
  return `매장 방문 ${new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 2 }).format(basisPoints / 100)}% 할인`;
}

/** Result-confirm panel (UI1-13): same-request recheck, defer without discarding, confirmed-not-applied cleanup. */
export const RESULT_CONFIRM_ACTION_TERMS = Object.freeze({
  RECHECK_SAME_REQUEST: "같은 요청 결과 확인",
  // 보고서 8-6 흐름-30 (결정 62): '보류' is the work hold only; putting off a result check reads '확인 미룸'.
  DEFER_AND_CONTINUE: "확인 미룸 · 다른 업무 계속(보낸 요청은 그대로 보존)",
  CONFIRM_NOT_APPLIED_AND_CLEAR: "미반영 확인 · 요청 정리",
} as const);

/**
 * 흐름-26: the 검수 screen's one-line hint. A 작업 대기 item may be completed directly (the
 * server allows READY and IN_PROCESS alike), so recording 작업 시작 is optional. Words only; no rule changes.
 */
export const INSPECTION_START_OPTIONAL_HINT = "작업 시작 기록은 선택 · 완성은 바로 할 수 있습니다";

// --- UI1-13: shared result-confirm panel and visible blocked reasons ------
/** One title for every result-confirm panel; rows say what (완성·보관…) and how many items. */
export const RESULT_CONFIRM_PANEL_TITLE = "저장 결과 확인 필요";
/** Label of RECHECK_SAME_REQUEST while that same request is being checked. */
export const RESULT_CONFIRM_BUSY_TERM = "같은 요청 확인 중…";
/** Row state suffixes. A deferred row keeps its sent request; a rejected row was not applied by the server. */
export const RESULT_CONFIRM_STATE_TERMS = Object.freeze({
  REJECTED: "미반영 확인",
  DEFERRED: "확인 미룸(보낸 요청 보존)",
  UNREADABLE: "원문 확인 필요",
} as const);
/** Band under the tabs while they are locked (D-03 A: the lock scope itself is unchanged). */
export const COUNTER_LOCK_REASON_TERM = "작성 중인 정정을 닫거나 저장 결과를 확인한 뒤 이동할 수 있습니다";
/** Band action: moves focus to what holds the lock; it never closes, saves or unlocks anything. */
export const COUNTER_LOCK_GO_TO_TERM = "정정으로 이동";
/**
 * One line under a disabled '접수 확정 · 접수증'. Saving, a pending result and a storage error are
 * already said by the button label and the 접수 저장 결과 panel, so they have no line here.
 */
export const INTAKE_CONFIRM_BLOCKED_TERMS = Object.freeze({
  VISIT_READING: "기존 옷을 불러오는 중입니다 · 끝나면 확정할 수 있습니다",
  NO_ITEMS: "세탁물을 한 점 이상 선택하면 확정할 수 있습니다",
  PICKUP_DATE: "인도 예정일을 다시 고르면 확정할 수 있습니다",
} as const);
// --- end UI1-13 -------------------------------------------------------------

export const SENT_SAVE_REQUEST_TERM = "보낸 저장 요청";

// --- UI1-16: daily-screen wording without internal/dev words -------------
/** D-14 A short form of SENT_SAVE_REQUEST_TERM, for compounds such as '수금 저장 요청'. */
export const SENT_SAVE_REQUEST_SHORT_TERM = "저장 요청";
/** Collapsed block that alone holds internal IDs, request keys, server codes and raw server text. */
export const SUPPORT_INFO_TERM = "지원용 정보";
/** Set intake before store activation. Display only: the server flag and its message stay unchanged. */
export const SET_INTAKE_NOT_OPEN_TERM = "세트 접수는 아직 열리지 않았습니다(매장 활성화 전) · 단품 접수는 계속할 수 있습니다";
// --- end UI1-16 -----------------------------------------------------------

// --- UI1-12: in-app confirm dialog ----------------------------------------
/**
 * Keep-side button of the in-app confirm dialog. It has the default focus and is what Esc and a
 * backdrop press choose. The other button names the result with its target and count, never a bare '확인'.
 */
export const CONFIRM_KEEP_TERMS = Object.freeze({
  KEEP_EDITING: "계속 작성",
  KEEP_AS_IS: "그대로 두기",
} as const);
// --- end UI1-12 -----------------------------------------------------------

// --- UI2-13: intake reasons and hints shown in place -------------------------
/**
 * One line above the product area while the product buttons are off. Saving, a pending result,
 * a storage error and visit reading are already said by the confirm button and result panels.
 */
export const INTAKE_PRODUCT_PICK_BLOCKED_TERMS = Object.freeze({
  NO_CONTACT: "연락처를 입력하거나 연락처 없음을 확인하면 상품을 고를 수 있습니다",
  NO_NAME: "고객 이름을 입력하면 동일 고객 확인 뒤 상품을 고를 수 있습니다",
  IDENTITY_CHECKING: "동일 고객 확인이 끝나면 상품을 고를 수 있습니다",
  IDENTITY_REVIEW: "같은 이름과 전체 연락처의 기존 고객을 선택하면 상품을 고를 수 있습니다",
  IDENTITY_ERROR: "‘다시 확인’으로 동일 고객 확인을 마치면 상품을 고를 수 있습니다",
  ADDITION_REVIEW_OPEN: "‘추가분 다시 수정’을 누르면 상품을 더 고를 수 있습니다",
} as const);
/** 접수-7: the reason line's action that moves the cursor to the 연락처 field (focus only). */
export const INTAKE_PRODUCT_PICK_CONTACT_ACTION_TERM = "연락처 입력으로";
/** Next to an empty 배송 주소 while 배달 is on, before 접수 확정. Guidance only; the check at confirm stays. */
export const INTAKE_DELIVERY_ADDRESS_HINT_TERM = "배송 주소를 입력하면 배달 접수를 확정할 수 있습니다";
/** Appended to the search count while Enter would add the one result shown. */
export const CATALOG_SEARCH_ENTER_HINT_TERM = "Enter로 담기";
// --- end UI2-13 -----------------------------------------------------------
/**
 * 접수-4: in the payment rail above '결제 · 접수' while 선불 is chosen with a 금액 미정 or 부터 line.
 * Guidance only: the button stays on, and the checkout popup's own price check still decides.
 */
// The intake rail offers [선불][후불] only; the
// payment window keeps its own words. The 선불 checkout takes
// the money received for 미정·시작가 items too, so the hint no longer sends staff to 후불 and uses the checkout's one wording.
export const INTAKE_PREPAY_UNDECIDED_HINT_TERM = "미정·시작가 품목은 금액 확정 뒤 받습니다 · 결제 창에서 최종 확인합니다";

/** The payment/receivables search also matches tag labels on the server. */
export const PAYMENT_SEARCH_TARGET_TERMS = Object.freeze(["고객명", "전화번호", "접수번호", "택번호"] as const);
export const PAYMENT_SEARCH_LABEL = `결제·미수 · ${PAYMENT_SEARCH_TARGET_TERMS.join(", ")} 검색`;
export const PAYMENT_SEARCH_PLACEHOLDER = PAYMENT_SEARCH_TARGET_TERMS.join(" · ");

/** D-15 A product/option terms; settings screens adopt them in UI3-28. */
export const PRODUCT_OPTION_TERMS = Object.freeze({
  CATEGORY: "상품 분류",
  PRODUCT: "상품",
  OPTION_GROUP: "옵션 종류",
  OPTION: "옵션",
  METHOD: "처리방법",
} as const);

/** '묶음' is reserved for bundle products and date/customer group selection. */
export const GROUPING_TERM_USES = Object.freeze(["묶음상품", "날짜·고객 묶음 선택"] as const);

// --- UI2-09: pick an existing 처리방법 instead of registering the same name ----
/** Quick-add action when the typed name is already an active method: it selects, never registers. */
export const METHOD_EXISTING_SELECT_TERM = "이 방법 선택";
/** Status line beside that action. */
export const METHOD_EXISTING_NOTICE_TERM = `같은 이름의 ${PRODUCT_OPTION_TERMS.METHOD}이 이미 있어 등록하지 않고 고릅니다`;
// --- end UI2-09 -----------------------------------------------------------

export type TermReplacement = Readonly<{ term: string; use: string }>;

/**
 * Old product/option words, for reference and parenthetical mention only.
 * Bare '항목'/'품목' are settings-only old words (UI3-28 scopes them to the
 * settings product/option screens) and are intentionally omitted: elsewhere
 * '품목' remains the physical-item term (docs/COUNTER_TERMS.md).
 */
export const PRODUCT_OPTION_OLD_TERMS: readonly TermReplacement[] = Object.freeze([
  { term: "상품항목", use: PRODUCT_OPTION_TERMS.CATEGORY },
  { term: "상품품목", use: PRODUCT_OPTION_TERMS.PRODUCT },
  { term: "옵션항목", use: PRODUCT_OPTION_TERMS.OPTION_GROUP },
  { term: "옵션품목", use: PRODUCT_OPTION_TERMS.OPTION },
  { term: "처리방법 프리셋", use: PRODUCT_OPTION_TERMS.METHOD },
  { term: "세탁방법", use: PRODUCT_OPTION_TERMS.METHOD },
]);

/** Display terms that rendering checks reject (UI1-15b and later items). */
export const FORBIDDEN_TERMS: readonly TermReplacement[] = Object.freeze([
  { term: "단가 미확정", use: PRICE_UNDECIDED_TERM },
  { term: "가격 미확정", use: PRICE_UNDECIDED_TERM },
  { term: "단가 책정", use: PRICE_UNDECIDED_LIST_TERM },
  { term: "선결제 예정", use: PAYMENT_TIMING_TERMS.PREPAY },
  { term: "후결제 예정", use: PAYMENT_TIMING_TERMS.POSTPAY },
  { term: "부분 후불", use: PAYMENT_TIMING_TERMS.PARTIAL_POSTPAY },
  { term: "원요청", use: SENT_SAVE_REQUEST_TERM },
  { term: "매장수령", use: HANDOFF_METHOD_TERMS.STORE_PICKUP },
  { term: "OrderHub 배송", use: HANDOFF_METHOD_TERMS.ORDERHUB_DELIVERY },
  { term: "인도방법", use: HANDOFF_METHOD_HEADING },
  { term: "인도 방식", use: HANDOFF_METHOD_HEADING },
  // §3 '한 물건엔 한 이름': OrderHub's unattended locker is '무인함' in both apps.
  { term: "사물함", use: LOCKER_TERM },
  // UI1-16: internal/dev words. Header names and field identifiers are passed via `allow`.
  { term: "안티그래비티", use: "(표시하지 않음)" },
  { term: "Idempotency-Key", use: `요청 번호(${SUPPORT_INFO_TERM})` },
  { term: "revision", use: `수정 버전(${SUPPORT_INFO_TERM})` },
]);

const WON = String.raw`(?<![\d,])\d[\d,]*원`;

/** G-MONEY whitelist: the only forms that may show a starting/reference price. */
export const PRICE_REFERENCE_ALLOWED_FORMS = Object.freeze([
  { id: "UNDECIDED_WITH_REFERENCE", form: "금액 미정 (참고 N원부터)", where: "미정 금액 표기(접수·결제·조회 금액 칸 포함)", pattern: new RegExp(String.raw`금액 미정 \(참고 ${WON}부터\)`) },
  { id: "MIXED_PREVIEW", form: "확정 N원 + 미정 k건(참고 시작가 N원부터)", where: "할인 미리보기 등 확정·미정 합산 표기", pattern: new RegExp(String.raw`확정 ${WON} \+ 미정 [\d,]+건\(참고 시작가 ${WON}부터\)`) },
  { id: "CATALOG_REFERENCE", form: "N원부터", where: "카탈로그·설정의 참고가(금액 칸 밖)", pattern: new RegExp(String.raw`${WON}부터`) },
] as const);

function assertWon(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${label}은 0 이상의 정수 원이어야 합니다.`);
}

function wonText(value: number): string {
  return `${value.toLocaleString("ko-KR")}원`;
}

/** Missing historical timing is not today's default or evidence of a payment. */
export function paymentTimingTerm(timing: PaymentTiming | null | undefined): string {
  if (timing === "PREPAY") return PAYMENT_TIMING_TERMS.PREPAY;
  if (timing === "POSTPAY") return PAYMENT_TIMING_TERMS.POSTPAY;
  return PAYMENT_TIMING_TERMS.UNRECORDED;
}

export function handoffMethodTerm(method: OutboundHandoffMethod): string {
  return HANDOFF_METHOD_TERMS[method];
}

export function formatItemCount(count: number): string {
  return `${count.toLocaleString("ko-KR")}${COUNT_UNIT_TERMS.ITEM}`;
}

export function formatIntakeCount(count: number): string {
  return `${count.toLocaleString("ko-KR")}${COUNT_UNIT_TERMS.INTAKE}`;
}

/** '금액 미정' with an optional reference; never a bare 'N원부터' in an amount cell. */
export function formatUndecidedPrice(referenceWon?: number | null): string {
  if (referenceWon === null || referenceWon === undefined) return PRICE_UNDECIDED_TERM;
  assertWon(referenceWon, "참고가");
  return `${PRICE_UNDECIDED_TERM} (참고 ${wonText(referenceWon)}부터)`;
}

/** Catalog/settings reference only; amount cells use formatUndecidedPrice. */
export function formatCatalogReferencePrice(referenceWon: number): string {
  assertWon(referenceWon, "참고가");
  return `${wonText(referenceWon)}부터`;
}

/** Already-summed confirmed amount plus undecided count; a reference price never joins the total. */
export function formatConfirmedWithUndecided(confirmedWon: number, undecidedCount: number, referenceWon?: number | null): string {
  assertWon(confirmedWon, "확정 금액");
  if (!Number.isSafeInteger(undecidedCount) || undecidedCount < 1) throw new RangeError("미정 건수는 1 이상의 정수여야 합니다.");
  const base = `확정 ${wonText(confirmedWon)} + 미정 ${formatIntakeCount(undecidedCount)}`;
  if (referenceWon === null || referenceWon === undefined) return base;
  assertWon(referenceWon, "참고 시작가");
  return `${base}(참고 시작가 ${wonText(referenceWon)}부터)`;
}

export type ForbiddenTermHit = Readonly<{ term: string; use: string; index: number }>;

export type ForbiddenTermOptions = Readonly<{
  /** Exact phrases (header names, field identifiers) whose span is not checked. */
  allow?: readonly string[];
  /** Amount cells also reject a bare 'N원부터' outside the allowed reference forms. */
  amountCell?: boolean;
  terms?: readonly TermReplacement[];
}>;

const INPUT_RANGE_PATTERN = new RegExp(String.raw`${WON}부터\s*[\d,천만억]+원까지`, "g");
const BARE_FROM_PATTERN = new RegExp(String.raw`${WON}부터`, "g");

function spansOf(text: string, pattern: RegExp): Array<[number, number]> {
  return [...text.matchAll(new RegExp(pattern.source, "g"))].map(match => [match.index, match.index + match[0].length]);
}

function phraseSpans(text: string, phrase: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  if (!phrase) return spans;
  for (let index = text.indexOf(phrase); index >= 0; index = text.indexOf(phrase, index + 1)) spans.push([index, index + phrase.length]);
  return spans;
}

const covered = (spans: Array<[number, number]>, start: number, end: number) => spans.some(([from, to]) => from <= start && end <= to);

/** Rendering-test checker for display copy; it never rewrites text. */
export function findForbiddenTerms(text: string, options: ForbiddenTermOptions = {}): ForbiddenTermHit[] {
  const allowed = (options.allow ?? []).flatMap(phrase => phraseSpans(text, phrase));
  const hits: ForbiddenTermHit[] = [];
  for (const { term, use } of options.terms ?? FORBIDDEN_TERMS) {
    for (const [start, end] of phraseSpans(text, term)) {
      if (!covered(allowed, start, end)) hits.push({ term, use, index: start });
    }
  }
  if (options.amountCell) {
    const exempt = [
      ...allowed,
      ...spansOf(text, INPUT_RANGE_PATTERN),
      ...PRICE_REFERENCE_ALLOWED_FORMS.filter(form => form.id !== "CATALOG_REFERENCE").flatMap(form => spansOf(text, form.pattern)),
    ];
    for (const [start, end] of spansOf(text, BARE_FROM_PATTERN)) {
      if (!covered(exempt, start, end)) hits.push({ term: text.slice(start, end), use: PRICE_REFERENCE_ALLOWED_FORMS[0].form, index: start });
    }
  }
  return hits.sort((left, right) => left.index - right.index);
}

// --- UI2-12: server price preview in the intake payment rail ------------------
/**
 * Rows of the read-only server preview. Amounts the server previewed but did not save carry
 * ESTIMATE; the saved intake is the record. Payment timing is its own row, never '지금 받을 금액'.
 * Starting-price and undecided items stay out of 확정 (mixed form: formatConfirmedWithUndecided).
 */
export const PRICING_PREVIEW_TERMS = Object.freeze({
  BEFORE_DISCOUNT: "할인 전 합계",
  VISIT_DISCOUNT: "매장 방문 할인",
  AFTER_DISCOUNT: "할인 후 확정 금액",
  PAYMENT_TIMING: "결제 시점",
  ESTIMATE: "(예상)",
  SAVED_RESULT_IS_FINAL: "저장 결과가 맞습니다",
  /** Sets are priced at save from the stored set rule; the preview leaves them out. */
  SET_EXCLUDED: "(세트 제외)",
  SET_INCLUDED_NOTE: "세트 포함 · 저장 결과가 맞습니다",
  UNAVAILABLE: "예상 금액 확인 안 됨",
  CHECKING: "확인 중…",
  NOT_WALK_IN: "없음(매장 방문 접수 아님)",
  NO_DISCOUNT: "0원(할인 없음)",
} as const);
// --- end UI2-12 -------------------------------------------------------------

/* ---- UI3-09: save state of a separately saved settings part ---- */

/**
 * Input that was never sent is '저장 안 됨'. A sent request whose result is not confirmed (a kept
 * SENT_SAVE_REQUEST_TERM) is '저장 결과 확인 필요', never '저장 안 됨': it may already be applied.
 */
export const PART_SAVE_STATE_TERMS = Object.freeze({
  UNSAVED: "저장 안 됨",
  UNCONFIRMED: "저장 결과 확인 필요",
} as const);
export type PartSaveState = keyof typeof PART_SAVE_STATE_TERMS;

/** Names the part with its editor label, e.g. '기본 출고 영업일 저장 안 됨'. */
export function partSaveStateTerm(part: string, state: PartSaveState): string {
  return `${part} ${PART_SAVE_STATE_TERMS[state]}`;
}

/* ---- UI3-08: list kinds in settings > 상품과 옵션 ---- */

/**
 * The product list switches between base products and option-price products (a product whose own
 * price already includes one option, linked in option settings). Labels only. Since UI3-28 every settings screen
 * uses them; the old words '기본 품목'·'옵션 가격품목' stay only in the price-list CSV column names (file format).
 */
export const CATALOG_LIST_KIND_TERMS = Object.freeze({
  BASE: "기본 상품",
  OPTION_PRICE: "옵션 가격 상품",
} as const);

/* ---- UI3-22: add buttons and name examples in settings > 상품과 옵션 ---- */

/**
 * Add buttons in the D-15 words of PRODUCT_OPTION_TERMS (UI3-28; the UI3-22 interim words were 상품 항목·품목·
 * 옵션항목·옵션품목), so the product screen and the option screen never share an add button or a name example.
 * Option groups are never called '묶음' (GROUPING_TERM_USES).
 */
export const CATALOG_ADD_ACTION_TERMS = Object.freeze({
  PRODUCT_CATEGORY: `+ ${PRODUCT_OPTION_TERMS.CATEGORY} 추가`,
  PRODUCT: `+ ${PRODUCT_OPTION_TERMS.PRODUCT} 추가`,
  OPTION_GROUP: `+ ${PRODUCT_OPTION_TERMS.OPTION_GROUP} 만들기`,
  OPTION: `+ ${PRODUCT_OPTION_TERMS.OPTION} 추가`,
} as const);

export const CATALOG_NAME_EXAMPLES = Object.freeze({
  PRODUCT_CATEGORY: "예: 상의, 하의, 리빙",
  OPTION_GROUP: "예: 소재, 길이, 장식",
  OPTION: "예: 실크, 롱기장",
} as const);

/* ---- UI3-09 review: settings leave prompt with named parts ---- */

/** The question when nothing sent is waiting: leaving drops input that was never sent. */
export const SETTINGS_LEAVE_DISCARD_TERM = "저장하지 않은 설정 입력을 취소하고 이동할까요?";
/**
 * Leaving never cancels a sent request whose result is unconfirmed (a kept calendar request comes back on return,
 * and a sent PATCH may already be applied), so a prompt naming one says it stays and only unsent input is dropped.
 */
export const SETTINGS_LEAVE_KEEP_SENT_TERM = `${SENT_SAVE_REQUEST_TERM}은 그대로 둡니다. 보내지 않은 입력만 취소하고 이동할까요?`;

/** Leave prompt: the named parts (built by partSaveStateTerm), then the question that matches them. */
export function settingsLeavePrompt(parts: readonly string[]): string {
  const keepsSentRequest = parts.some(part => part.endsWith(` ${PART_SAVE_STATE_TERMS.UNCONFIRMED}`));
  return [...parts, keepsSentRequest ? SETTINGS_LEAVE_KEEP_SENT_TERM : SETTINGS_LEAVE_DISCARD_TERM].join("\n");
}

// --- UI2-16: payment list period basis and order (D-20 3안) ---
/**
 * The date a payment-list period counts. 미수·확인 필요/전체 접수 use the intake
 * date; 결제 내역 uses the ledger's actual occurrence time (Korea time).
 */
export const PAYMENT_LIST_BASIS_TERMS = Object.freeze({
  INTAKE_CREATED: "접수일 기준",
  PAYMENT_OCCURRED: "거래 시각 기준",
} as const);

export const PAYMENT_LIST_ORDER_TERMS = Object.freeze({
  OLDEST_FIRST: "오래된 순",
  NEWEST_FIRST: "최신순",
} as const);
// --- end UI2-16 ---

// --- item 1 (D7·D8): the whole-store 전체 접수·결제 내역 list in server pages ---
/**
 * The whole-store 전체 접수 and 결제 내역 lists come in pages of 100 rows and their summary covers the whole condition;
 * 미수·확인 필요 and one customer's list stay complete (UI2-16 words above). A remote change while more than the first
 * page is shown does not move the list back by itself: it says so and offers the reload.
 */
export const PAYMENT_LIST_PAGE_TERMS = Object.freeze({
  PAGED: "100건씩 표시 · 합계는 조건 전체",
  TOTAL: "조건 전체 접수",
  MORE: "100건 더 보기",
  MORE_LOADING: "다음 100건 조회 중…",
  CHANGED: "새 변경이 있습니다",
  RELOAD: "처음부터 다시 보기",
} as const);

/** '전체 N건 중 M건 표시': the whole condition's count and the rows shown so far. */
export function paymentListShownTerm(totalIntakeCount: number, shownCount: number): string {
  return `전체 ${totalIntakeCount}건 중 ${shownCount}건 표시`;
}
// --- end item 1 ---

// --- UI2-20: work-step text badges on the 검수·완성 list (D-14) ---
/**
 * Small text beside the big '접수' stage. WAITING/IN_PROCESS/HELD are the same
 * words as that screen's filter buttons. Display only: the stage stays
 * 접수 → 완성 → 출고, and work/hold enums and command preconditions are unchanged.
 */
export const WORK_STEP_TERMS = Object.freeze({
  WAITING: "미착수",
  IN_PROCESS: "처리 중",
  HELD: "보류",
  CHECK_PENDING: "체크 대기",
} as const);

/** '보류(고객 확인)': the reason word is the existing hold label, never a new one. */
export function formatHeldWorkStep(reasonLabel: string): string {
  return `${WORK_STEP_TERMS.HELD}(${reasonLabel})`;
}
// --- end UI2-20 ---

// --- UI1-05: customer row actions in unified search and today customers (D-05 A, D-06 A) ---
/**
 * Separate buttons beside a customer row; none of them saves anything. NEW_INTAKE starts that
 * customer's intake draft, CUSTOMER_DETAIL opens the customer tab, CLOTHES_ALL (today rows only)
 * opens that customer's clothes for all dates and carries no number: the today row count stays
 * today's activity scope (2.0 §7).
 */
export const CUSTOMER_ROW_ACTION_TERMS = Object.freeze({
  NEW_INTAKE: "새 접수",
  CUSTOMER_DETAIL: "고객 상세",
  CLOTHES_ALL: "맡긴 옷 보기(전체)",
} as const);

/** Primary button after a finished name search found no existing customer. Same command as the customer tab. */
export function newCustomerIntakeTerm(name: string): string {
  return `‘${name}’ 이름으로 신규 고객 접수`;
}
// --- end UI1-05 ---

// --- UI1-07: customer context band (D-10 A, D-11 A) ---
/**
 * Money line of the band. 결정 1 (흐름 8차): '미수 N원' is the sum of this customer's displayed 미수 (the payment
 * summary's receivableTotalWon); price-review intakes are counted, never valued, and nothing owed is '미수 없음', never a
 * lone '0원'.
 */
export const CUSTOMER_BAND_MONEY_TERMS = Object.freeze({
  RECEIVABLE: RECEIVABLE_TERM,
  NO_RECEIVABLE: "미수 없음",
  PRICE_REVIEW_NOTE: "(미수에 포함 안 함)",
  /** Always under the money line: what 미수 leaves out. */
  EXCLUSION_NOTE: "미수에는 금액 미정·가격 확인 필요·이전 기록(참고) 접수를 넣지 않습니다",
  CHECKING: "확인 중…",
  /** A cell that could not be read. Never '0원'. */
  UNAVAILABLE: "—",
} as const);

/**
 * Band buttons. All are navigation only: none saves, collects, notifies or hands off.
 * PAYMENTS opens that customer's '미수·확인 필요'. CUSTOMER_DETAIL appears only without a return origin.
 */
export const CUSTOMER_BAND_ACTION_TERMS = Object.freeze({
  NEW_INTAKE: CUSTOMER_ROW_ACTION_TERMS.NEW_INTAKE,
  CLOTHES_AND_SHIPPING: "맡긴 옷·출고",
  /** 11-21 (C16): '결제·미수', so it is not read as the payment screen's own '결제 내역' (RECORDS) toggle. */
  PAYMENTS: "결제·미수",
  INTAKE_HISTORY: "접수 이력",
  CUSTOMER_DETAIL: CUSTOMER_ROW_ACTION_TERMS.CUSTOMER_DETAIL,
  RETURN_TO_DETAIL: "고객 상세로 돌아가기",
  /** D-11 A: a read on the screen only; the full number already came with the band's GET. */
  REVEAL_PHONE: "연락처 보기",
  HIDE_PHONE: "연락처 가리기",
} as const);

/** Return button when the origin customer differs from the customer the band shows. */
export function customerBandReturnTerm(originCustomerName: string): string {
  return `${originCustomerName} 고객 상세로 돌아가기`;
}
// --- end UI1-07 ---

// --- UI3-20: one set of words for delete / reuse in settings lists ---
/**
 * The same "no longer offered for new choices" state in every settings list and the read-only window.
 * Display only: each button sends the request it sent before (a PATCH with the viewed revision/version and
 * isActive, or the option draft that '옵션 설정 저장' sends). 삭제 never removes past intake, price or tag
 * records, and an intake·payment·history cancel or correction is never called '삭제'.
 * '다시 사용' is offered only where a restore path exists (색상·무늬·브랜드·특이사항, 옵션, 보관 위치, 상품);
 * 분류·처리방법 use the status word only until UI3-10c. UI3-27 reuses DELETE_EFFECT in its in-app confirm.
 */
export const MASTER_LIST_TERMS = Object.freeze({
  DELETE: "삭제",
  DELETED: "삭제됨",
  ACTIVE: "사용 중",
  REUSE: "다시 사용",
  SHOW_DELETED: "삭제된 것도 보기",
  DELETE_EFFECT: "새 선택 목록에서만 빠집니다. 과거 접수·가격·택 기록은 남습니다.",
  REUSE_EFFECT: "새 선택 목록에 다시 나옵니다. 과거 기록은 그대로입니다.",
  REUSE_HINT: "삭제된 것은 ‘다시 사용’으로 되살립니다.",
  ONLY_DELETED_LEFT: "삭제된 것만 있습니다. ‘삭제된 것도 보기’를 켜면 보입니다.",
  REUSE_CATEGORY_DELETED: "분류가 삭제되어 있어 다시 사용해도 새 접수에는 나오지 않습니다.",
} as const);

/**
 * Old words for the same state that settings lists no longer show (the string check rejects them).
 * Price-list CSV column names and values stay as they are because they are a file format.
 */
export const MASTER_STATUS_OLD_TERMS = Object.freeze([
  "· 숨김", ">숨김<", "접수 숨김", "삭제됨 · 과거 기록 유지", "옵션 복원", "옵션항목 복원", ">복원<",
  "숨긴 항목 포함", "숨김 포함", "사용 중지", "\"HIDDEN\"", "접수 화면에 노출",
] as const);
// --- end UI3-20 ---

// --- UI3-07: product → option link → surcharge as one guided flow (D-15 words since UI3-28) ---
/**
 * Words for settings > 상품과 옵션: what each save button saves, the steps shown after a new product is saved, and the
 * trip between 옵션 관리 and 상품 관리. Display and navigation only: the product save (POST/PATCH) and the option-link
 * save (PUT) stay separate requests and buttons, and one never marks the other as saved. A new product follows its
 * 상품 분류 default until a link is changed, so nothing is '저장 안 됨' then; that state comes only from the link
 * selector (partSaveStateTerm with LINK_PART). UI3-28 put the UI3-07 interim words (항목 정보만 저장, 상품 항목 기본값,
 * 옵션항목, 상품항목) into the D-15 words of PRODUCT_OPTION_TERMS. Never '묶음' (GROUPING_TERM_USES).
 */
export const CATALOG_OPTION_FLOW_TERMS = Object.freeze({
  SAVE_PRODUCT: `${PRODUCT_OPTION_TERMS.PRODUCT} 정보만 저장`,
  CREATE_PRODUCT: `${PRODUCT_OPTION_TERMS.PRODUCT} 정보만 등록`,
  SAVE_CATEGORY: `${PRODUCT_OPTION_TERMS.CATEGORY} 정보만 저장`,
  SAVE_LINK: "옵션 연결만 저장",
  CREATE_FIRST_HINT: "1단계로 상품 정보를 등록하면 같은 화면에 2단계 옵션 연결이 열립니다.",
  LINK_STEP_HEADING: "2단계 · 옵션 연결",
  PRODUCT_SAVED: "① 상품 정보 저장됨",
  LINK_PART: "② 옵션 연결",
  LINK_SAVED: "② 옵션 연결 저장됨",
  LINK_SAVING: "② 옵션 연결 저장 중…",
  LINK_UNTOUCHED: `② 옵션 연결 · ${PRODUCT_OPTION_TERMS.CATEGORY} 기본값 따름 (바꿀 때만 따로 저장)`,
  GO_LINK: "이 상품 연결하러 가기",
  RETURN: "← 옵션 관리로 돌아가기",
  RETURN_LINK_HINT: "옵션 관리에서 연결하러 왔습니다. 옵션 연결을 저장한 뒤 돌아가면 추가금을 정할 수 있습니다.",
  RETURN_LINK_SAVED_HINT: "옵션 연결 저장됨 · 돌아가서 추가금을 정하세요.",
  // UI3-07 review: a saved link that still does not give this product the trip's option (none, another 옵션 종류, or a
  // 상품 분류 default under the product's own choice). The saved hint above is only for a save that links it.
  RETURN_LINK_NOT_LINKED_HINT: `옵션 연결은 저장됐지만 이 옵션은 아직 연결되지 않았습니다. 이 옵션이 든 ${PRODUCT_OPTION_TERMS.OPTION_GROUP}로 다시 저장하세요.`,
  RETURN_PRICE_HINT: "옵션 관리에서 가격을 고치러 왔습니다. 상품 정보를 저장한 뒤 돌아가세요.",
  RETURN_REREAD_NOTE: "돌아가면 옵션 관리를 최신 설정으로 다시 불러옵니다.",
  CATEGORY_DEFAULT_HEADING: `${PRODUCT_OPTION_TERMS.CATEGORY} 기본 연결`,
  CATEGORY_DEFAULT_HINT: `고른 ${PRODUCT_OPTION_TERMS.CATEGORY}의 ${PRODUCT_OPTION_TERMS.PRODUCT}은 따로 정하지 않으면 이 ${PRODUCT_OPTION_TERMS.OPTION_GROUP}를 씁니다. 연결과 추가금은 ‘옵션 설정 저장’ 한 번으로 함께 저장됩니다.`,
} as const);
// --- end UI3-07 ---

// --- UI1-10: one list-operation rule for the 검수·완성 and 보관 lists (D-04 A) ---
/**
 * The same button name and search-target hint on both lists. Typing never applies; Enter or
 * '검색' does. Storage adds its location. Shipping takes the same words in its own sub-issue (G-53).
 */
export const OPERATIONAL_SEARCH_TERMS = Object.freeze({
  BUTTON: "검색",
  BUTTON_BUSY: "검색 중…",
  WORK_TARGETS: "택번호 · 고객 · 연락처 · 접수번호 · 품목 · 처리내용",
  STORAGE_TARGETS: "택번호 · 고객 · 연락처 · 접수번호 · 품목 · 처리내용 · 보관 위치",
} as const);
// --- end UI1-10 ---

// --- 보관 구조 정리 (결정 댓글 ; 11-29 보관 하위 화면 제거) ---
/** The 보관 팝업 and 장기 words shared by 완성, 출고 and 설정 (docs/COUNTER_TERMS.md, row). */
export const STORAGE_PLACEMENT_TERMS = Object.freeze({
  COMPLETION_CHECK: "보관",
  HANDOFF_OPEN: "보관 위치·장기",
  POSITION: "위치 번호",
  SAVE_POSITION: "이 위치에 보관",
  SEND_LONG_STAY: "장기로 보내기",
  LONG_STAY: "장기",
  INCLUDE_LONG_STAY: "장기 포함",
  /** The chip after the 인도 방식 chips, '□ 장기 보관 N점' (same rule as INCLUDE_LONG_STAY). */
  LONG_STAY_CHIP: "장기 보관",
  DEFAULT_POSITION: "기본 보관 위치",
  FIND_IN_ALL_HISTORY: "전체 이력에서 찾기",
  /** B5: the 장기 location read failed; the 출고 list stays visible but locked until '다시 시도' succeeds. */
  LONG_STAY_READ_FAILED: "장기 보관 확인 실패",
  LONG_STAY_READ_RETRY: "다시 시도",
} as const);
// --- end 보관 구조 정리 ---

// --- UI1-11: per-reason counts of rows a date·customer group cell leaves out (D-04 A) ---
/**
 * Display only. A group cell still selects exactly the rows it selects today; these words count
 * the visible rows it leaves out, e.g. '완성 불가 2점 제외(보류 1·택 확인 1)' or '이미 보관 3점 제외'.
 * '보류'·'체크 대기' are the UI2-20 badge words and '택 확인' is the filter name on the same screen.
 * Shipping cells take the same words in their own sub-issue (G-53).
 */
export const GROUP_EXCLUSION_TERMS = Object.freeze({
  COMPLETION_BLOCKED: "완성 불가",
  EXCLUDED: "제외",
  /** 출고 group cells keep blocked rows selected, so they are counted as included. */
  HANDOFF_BLOCKED: "출고 불가",
  INCLUDED: "포함",
  REASONS: Object.freeze({
    HELD: WORK_STEP_TERMS.HELD,
    TAG: "택 확인",
    NOT_INSPECTED: "미검수",
    CHECK_PENDING: WORK_STEP_TERMS.CHECK_PENDING,
    UNLOCATED: "위치 미지정",
    COMPLETED: "이미 완성",
    SHIPPED: "이미 인도",
    STORED: "이미 보관",
    /** 흐름-7: a delivery item waits for the driver handoff, which the store does not do. */
    DELIVERY: "배달",
    LOCKER: "무인함",
    OTHER: "기타",
  } as const),
} as const);
// --- end UI1-11 ---

/**
 * 흐름-7 (W5·보완-6): the 출고 row's reason for a delivery item. The store cannot hand it to the
 * customer (the server already refuses that), and the driver handoff is not offered yet. Words only.
 */
export const HANDOFF_DELIVERY_PENDING_NOTE = "배달 · 기사 인계 준비 중 · 매장 인도 불가";

// --- O2-3: B4 central transmission state words ---
/**
 * Fixed state word for each device-saved intake in the B4 central transmission list, from the
 * device's own central journal state as last read. Display only: showing it sends nothing,
 * starts no read and never resends. '확인 필요' covers both an unknown central result and a hold.
 */
export const B4_CENTRAL_STATE_TERMS = Object.freeze({
  DEVICE_SAVED: "기기 저장",
  CENTRAL_APPLIED: "중앙 반영",
  NEEDS_CHECK: "확인 필요",
} as const);
export type B4CentralTransmissionState = "CENTRAL_PENDING" | "CENTRAL_ACK" | "CENTRAL_UNKNOWN" | "CENTRAL_HOLD";

export function b4CentralStateTerm(state: B4CentralTransmissionState): string {
  if (state === "CENTRAL_ACK") return B4_CENTRAL_STATE_TERMS.CENTRAL_APPLIED;
  if (state === "CENTRAL_PENDING") return B4_CENTRAL_STATE_TERMS.DEVICE_SAVED;
  return B4_CENTRAL_STATE_TERMS.NEEDS_CHECK;
}
// --- end O2-3 ---
