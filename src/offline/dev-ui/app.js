// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const byId = (id) => document.getElementById(id);
const formatWon = new Intl.NumberFormat("ko-KR");
const won = (value) => `${formatWon.format(BigInt(value))}원`;
const workLabels = { NOT_INSPECTED: "미검품", READY: "작업 대기", IN_PROCESS: "작업 중", COMPLETED: "완성" };
const custodyLabels = { STORE: "매장 보관", CUSTOMER: "출고 완료" };
const items = byId("items");
const pendingWrites = new Map();
let catalog;
let lastIntake;
let garment;
let payment;
let priceContext;
let pricePreview;
let busy = false;

// Mirrors src/domain/payment-reason.ts (this classic script cannot import it): strip only U+0020 like
// PostgreSQL btrim, count code points like PostgreSQL length(), 4..500, and refuse whitespace-only input.
function paymentReasonInput(value) {
  const reason = value.replace(/^ +| +$/g, "");
  const length = [...reason].length;
  return { reason, valid: length >= 4 && length <= 500 && value.trim().length > 0 };
}

class RequestError extends Error {
  constructor(message, status, disposition) {
    super(message);
    this.status = status;
    this.disposition = disposition;
  }
}

function notice(message, error = false) {
  const box = byId("notice");
  box.textContent = message;
  box.hidden = !message;
  box.classList.toggle("error", error);
}

async function send(path, body) {
  const options = { credentials: "same-origin", redirect: "error", cache: "no-store" };
  if (body !== undefined) {
    options.method = "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(body);
  }
  return fetch(path, options);
}

async function json(path, body) {
  const response = await send(path, body);
  const value = await response.json().catch(() => null);
  if (!response.ok) {
    throw new RequestError(value?.error?.message || `요청을 처리하지 못했습니다 (${response.status}).`,
      response.status, value?.error?.disposition);
  }
  if (!value) throw new Error("요청 결과를 확인하지 못했습니다.");
  return value;
}

function task(work) {
  return async (event) => {
    event?.preventDefault();
    if (busy) return;
    busy = true;
    notice("");
    try {
      await work();
    } catch (error) {
      notice(error instanceof Error ? error.message : "요청을 처리하지 못했습니다.", true);
    } finally {
      busy = false;
    }
  };
}

// If a response is lost, retain the original body and key for an explicit, same-intent retry.
async function writeOnce(key, path, intent, makeBody) {
  const signature = JSON.stringify(intent);
  let pending = pendingWrites.get(key);
  if (pending && pending.signature !== signature) {
    throw new Error("이전 저장 결과를 확인하려면 당시와 같은 입력으로 먼저 다시 확인해 주세요.");
  }
  if (!pending) {
    pending = { intent, signature, body: makeBody(crypto.randomUUID()), uncertain: false };
    pendingWrites.set(key, pending);
  }
  try {
    const value = await json(path, pending.body);
    pendingWrites.delete(key);
    return value;
  } catch (error) {
    if (!(error instanceof RequestError) || error.status >= 500) pending.uncertain = true;
    else if (!pending.uncertain || error.disposition === "NOT_APPLIED") pendingWrites.delete(key);
    if (pending.uncertain && pendingWrites.has(key)) {
      throw new Error(`${error.message} 같은 입력으로 다시 누르면 기존 요청으로 결과를 확인합니다.`);
    }
    throw error;
  }
}

function openView(view) {
  for (const panel of document.querySelectorAll("[data-panel]")) panel.hidden = panel.dataset.panel !== view;
  for (const button of document.querySelectorAll("[data-view]")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  document.querySelector(`[data-panel="${view}"] h1`).focus();
}

function appendOption(select, id, title) {
  const option = document.createElement("option");
  option.value = id;
  option.textContent = title;
  select.append(option);
}

function updateItemButtons() {
  const count = items.children.length;
  for (const button of items.querySelectorAll("[data-remove]")) button.disabled = count <= 1;
  byId("add-item").disabled = count >= 100;
}

function addItem() {
  const row = byId("item-template").content.firstElementChild.cloneNode(true);
  const products = row.querySelector('[name="catalog"]');
  const methods = row.querySelector('[name="method"]');
  appendOption(products, "", "품목 선택");
  for (const entry of catalog.items) {
    appendOption(products, entry.id, entry.priceWon == null ? entry.name : `${entry.name} · ${won(entry.priceWon)}`);
  }
  for (const entry of catalog.methods) appendOption(methods, entry.id, entry.name);
  row.querySelector("[data-remove]").addEventListener("click", () => {
    row.remove();
    updateItemButtons();
  });
  items.append(row);
  updateItemButtons();
  return products;
}

async function lookupTag(tag) {
  return json(`/api/offline/garments?tag=${encodeURIComponent(tag.trim())}`);
}

async function loadGarment(tag) {
  garment = undefined;
  priceContext = undefined;
  clearPricePreview();
  byId("garment-result").hidden = true;
  byId("price-panel").hidden = true;
  await showGarment(await lookupTag(tag));
}

function showIntake(result) {
  lastIntake = result.intake;
  const summary = lastIntake.pricingComplete ? won(lastIntake.totalWon) : "금액 미정 · 후불";
  byId("intake-summary").textContent = `${lastIntake.intakeNo} · ${lastIntake.itemCount}점 · ${summary}`;
  const tags = byId("saved-tags");
  tags.replaceChildren();
  for (const item of lastIntake.items) {
    if (!item.tagLabel) continue;
    const row = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    const price = item.finalPriceWon == null ? "금액 미정 · 후불" : won(item.finalPriceWon);
    button.textContent = `${item.tagLabel} · ${item.itemName} · ${price}`;
    button.addEventListener("click", task(async () => {
      openView("garment");
      byId("tag").value = item.tagLabel;
      await loadGarment(item.tagLabel);
    }));
    row.append(button);
    tags.append(row);
  }
  tags.hidden = !tags.children.length;
  byId("intake-payment").hidden = false;
}

function pricePath(action, selected) {
  return `/api/offline/price-${action}?${new URLSearchParams({ intakeId: selected.intakeId, itemId: selected.itemId })}`;
}

function garmentWriteKey(action, selected) {
  return `garment:${action}:${selected.itemId}`;
}

function clearPricePreview() {
  pricePreview = undefined;
  byId("price-preview").hidden = true;
  byId("price-save").hidden = true;
}

function showPricePreview(preview) {
  pricePreview = preview;
  const caption = byId("price-preview");
  caption.textContent = preview.afterIntakeTotalWon === null ? "이전에 보낸 금액 확정 요청을 확인합니다."
    : `품목 금액 ${won(preview.input.newListPriceWon)} · 확정 후 접수 청구액 ${won(preview.afterIntakeTotalWon)}`;
  caption.hidden = false;
  byId("price-save").hidden = false;
}

function pendingPricePreview(pending) {
  return { input: pending.body, quoteHash: pending.body.quoteHash, afterIntakeTotalWon: null };
}

async function showGarment(result) {
  garment = result;
  byId("garment-result").hidden = false;
  byId("garment-tag").textContent = result.tag;
  byId("garment-name").textContent = result.itemName;
  byId("garment-work").textContent = workLabels[result.workState] ?? result.workState;
  const storage = result.custodyState === "STORE" && result.storageLocationCode ? ` · ${result.storageLocationCode}` : "";
  byId("garment-custody").textContent = `${custodyLabels[result.custodyState] ?? result.custodyState}${storage}`;
  byId("complete").disabled = !["READY", "IN_PROCESS"].includes(result.workState) && !pendingWrites.has(garmentWriteKey("complete", result));
  byId("handoff").disabled = (result.workState !== "COMPLETED" || result.custodyState !== "STORE")
    && !pendingWrites.has(garmentWriteKey("handoff", result));
  clearPricePreview();
  priceContext = undefined;
  byId("price-panel").hidden = true;
  byId("price-form").reset();
  const pending = pendingWrites.get(`price:${result.itemId}`);
  if (pending) {
    priceContext = { expected: pending.body.expected };
    byId("new-price").value = pending.intent.newListPriceWon;
    byId("price-reason").value = pending.intent.reason;
    byId("price-panel").hidden = false;
    showPricePreview(pendingPricePreview(pending));
    return;
  }
  const context = await json(pricePath("context", result));
  if (context.actionKind !== "CONFIRM" || !context.canChange || context.currentItemSnapshot.finalPriceWon !== null) return;
  priceContext = context;
  byId("price-panel").hidden = false;
}

async function loadPayment(intakeId, tag) {
  payment = undefined;
  byId("payment-result").hidden = true;
  intakeId ??= (await lookupTag(tag)).intakeId;
  const path = `/api/payment-ledger/${encodeURIComponent(intakeId)}`;
  const [detail, context] = await Promise.all([json(path), json(`${path}/posting-context`)]);
  const target = context.intakes.find((entry) => entry.summary.intakeId === intakeId);
  if (!target) throw new Error("선택한 접수의 수납 대상이 없습니다.");
  const summary = detail.intake;
  payment = { intakeId, context, target, tag };
  if (tag) byId("payment-tag").value = tag;
  byId("payment-result").hidden = false;
  byId("ledger-intake").textContent = `${summary.intakeNo} · ${summary.customerName}`;
  byId("total-won").textContent = summary.pricingComplete ? won(summary.totalWon) : "금액 미정";
  byId("received-won").textContent = won(summary.netRecordedWon);
  byId("balance-won").textContent = summary.referenceBalanceWon == null ? "확정 후 확인" : won(summary.referenceBalanceWon);
  const list = byId("receipt-list");
  list.replaceChildren();
  for (const entry of detail.entries) {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = "현금 수납";
    const amount = document.createElement("strong");
    amount.textContent = won(entry.amountWon);
    row.append(label, amount);
    list.append(row);
  }
  list.hidden = !list.children.length;
  const pending = pendingWrites.get(`cash:${intakeId}`);
  const blocked = byId("payment-blocked");
  blocked.hidden = target.canReceivePayment && !pending;
  blocked.textContent = pending ? "이전에 보낸 수납 요청의 결과를 먼저 확인해 주세요."
    : summary.pricingComplete ? target.paymentBlockedReason ?? "수납할 금액을 확인해 주세요."
      : "금액 미정 · 후불 상태입니다. 번호택 조회에서 금액을 확정해 주세요.";
  const form = byId("cash-form");
  form.reset();
  form.hidden = !target.canReceivePayment && !pending;
  const originalConfirmation = pending?.body.allocations[0].firstRecordConfirmation;
  const confirmationRequired = pending ? Boolean(originalConfirmation) : target.firstRecordConfirmationRequired;
  byId("first-record-label").hidden = !confirmationRequired;
  byId("first-record").required = confirmationRequired;
  const reasonRequired = confirmationRequired && (pending ? Boolean(originalConfirmation.legacyDifferenceReason)
    : target.legacyDifferenceReasonRequired);
  byId("legacy-reason-label").hidden = !reasonRequired;
  byId("legacy-reason").hidden = !reasonRequired;
  byId("legacy-reason").required = reasonRequired;
  if (pending) {
    byId("cash").value = pending.intent.amountWon;
    byId("first-record").checked = pending.intent.confirmed;
    byId("legacy-reason").value = pending.intent.reason;
  }
}

byId("login-form").addEventListener("submit", task(async () => {
  const pin = byId("pin");
  try {
    await json("/api/session/login", { pin: pin.value });
    catalog = await json("/api/offline/catalog");
    if (!catalog.items.length || !catalog.methods.length) throw new Error("합성 품목과 세탁 방법을 불러오지 못했습니다.");
    if (!items.children.length) addItem();
    byId("login-view").hidden = true;
    byId("workspace").hidden = false;
    byId("logout").hidden = false;
    openView("intake");
  } finally {
    pin.value = "";
  }
}));

byId("logout").addEventListener("click", task(async () => {
  await json("/api/session/logout", {});
  byId("workspace").hidden = true;
  byId("logout").hidden = true;
  byId("login-view").hidden = false;
  byId("pin").focus();
}));

for (const button of document.querySelectorAll("[data-view]")) {
  button.addEventListener("click", () => openView(button.dataset.view));
}
byId("add-item").addEventListener("click", () => addItem().focus());

byId("intake-form").addEventListener("submit", task(async () => {
  const form = byId("intake-form");
  const input = {
    customer: { name: byId("customer").value.trim(), phone: null, confirmedNoPhone: byId("no-phone").checked },
    source: "WALK_IN",
    outboundHandoffMethod: "STORE_PICKUP",
    items: Array.from(items.children, (row) => {
      const item = {
        catalogItemId: row.querySelector('[name="catalog"]').value,
        laundryMethodId: row.querySelector('[name="method"]').value,
        tagLabel: row.querySelector('[name="tag"]').value,
      };
      if (row.querySelector('[name="deferred"]').checked) {
        item.price = { mode: "UNDECIDED" };
        item.paymentTimingOverride = "POSTPAY";
      }
      return item;
    }),
  };
  const result = await writeOnce("intake", "/api/intakes/submit", input, (createKey) => ({ createKey, input }));
  form.reset();
  items.replaceChildren();
  addItem();
  showIntake(result);
  notice(result.replayed ? "기존 접수 저장 결과를 확인했습니다." : "접수와 번호택을 저장했습니다.");
}));

byId("garment-form").addEventListener("submit", task(async () => {
  await loadGarment(byId("tag").value);
}));

for (const action of ["complete", "handoff"]) {
  byId(action).addEventListener("click", task(async () => {
    if (!garment) return;
    const { tag, itemId } = garment;
    const intent = { tag, itemId };
    const result = await writeOnce(garmentWriteKey(action, garment), `/api/offline/garments/${action}`, intent,
      (operationKey) => ({ ...intent, operationKey }));
    await showGarment(result);
    notice(action === "complete" ? "완성 처리했습니다." : "출고 처리했습니다.");
  }));
}

byId("price-form").addEventListener("input", clearPricePreview);
byId("price-form").addEventListener("submit", task(async () => {
  if (!priceContext) return;
  const amount = byId("new-price").value.trim();
  const reason = byId("price-reason").value.trim();
  if (amount === "" || Number(amount) > 10000000 || !reason) {
    throw new Error("확정할 금액과 사유를 입력해 주세요.");
  }
  const key = `price:${garment.itemId}`;
  const pending = pendingWrites.get(key);
  const intended = { newListPriceWon: Number(amount), reason };
  if (pending && pending.signature !== JSON.stringify(intended)) {
    throw new Error("이전에 보낸 금액과 사유로 먼저 저장 결과를 확인해 주세요.");
  }
  if (pending) {
    showPricePreview(pendingPricePreview(pending));
  } else {
    const preview = await json(pricePath("preview", garment), { expected: priceContext.expected, ...intended });
    if (preview.actionKind !== "CONFIRM") throw new Error("미정 금액만 확정할 수 있습니다.");
    showPricePreview(preview);
  }
}));

byId("price-save").addEventListener("click", task(async () => {
  if (!pricePreview) return;
  const { input, quoteHash } = pricePreview;
  const intent = { newListPriceWon: input.newListPriceWon, reason: input.reason };
  await writeOnce(`price:${garment.itemId}`, pricePath("save", garment), intent,
    (operationKey) => ({ ...input, quoteHash, operationKey }));
  byId("price-panel").hidden = true;
  clearPricePreview();
  notice(`금액을 ${won(input.newListPriceWon)}으로 확정했습니다.`);
}));

byId("garment-payment").addEventListener("click", task(async () => {
  openView("payment");
  await loadPayment(garment.intakeId, garment.tag);
}));
byId("intake-payment").addEventListener("click", task(async () => {
  openView("payment");
  await loadPayment(lastIntake.id, lastIntake.tags[0]);
}));
byId("payment-lookup").addEventListener("submit", task(async () => {
  await loadPayment(undefined, byId("payment-tag").value);
}));

byId("cash-form").addEventListener("submit", task(async () => {
  if (!payment) return;
  const amountWon = byId("cash").value.trim();
  if (!/^[1-9][0-9]*$/.test(amountWon) || BigInt(amountWon) > 9007199254740991n) {
    throw new Error("받은 금액을 1원 이상으로 입력해 주세요.");
  }
  const { intakeId, context, target, tag } = payment;
  const key = `cash:${intakeId}`;
  if (!target.canReceivePayment && !pendingWrites.has(key)) throw new Error("현재 접수는 수납할 수 없습니다.");
  const confirmed = byId("first-record").checked;
  const { reason, valid: reasonValid } = paymentReasonInput(byId("legacy-reason").value);
  if (target.legacyDifferenceReasonRequired && !reasonValid) throw new Error("이전 장부와 다른 이유를 4~500자로 입력해 주세요.");
  const intent = { amountWon, confirmed, reason };
  const result = await writeOnce(key, "/api/payment-ledger/operations", intent, (operationKey) => ({
    operationKey,
    customerId: context.customer.customerId,
    expectedCustomerFingerprint: context.customer.identityFingerprint,
    occurredAt: new Date().toISOString(),
    operationKind: "PAYMENT",
    amountWon,
    confirmedExternalAction: byId("actual-cash").checked,
    reason: null,
    tenders: [{ method: "CASH", amountWon }],
    allocations: [{
      intakeId, amountWon, expectedPriceFingerprint: target.priceFingerprint, expectedLedgerRevision: target.ledgerRevision,
      firstRecordConfirmation: target.firstRecordConfirmationRequired ? {
        confirmedNoUnrecordedHistory: confirmed,
        legacyDifferenceReason: target.legacyDifferenceReasonRequired ? reason : null,
      } : null,
    }],
  }));
  byId("cash-form").reset();
  notice(result.replayed ? "기존 수납 결과를 확인했습니다." : `현금 ${won(amountWon)} 수납을 저장했습니다.`);
  await loadPayment(intakeId, tag);
}));

byId("backup").addEventListener("click", task(async () => {
  const response = await send("/api/offline/backup");
  if (!response.ok) {
    const value = await response.json().catch(() => null);
    throw new Error(value?.error?.message || "백업을 만들지 못했습니다.");
  }
  const address = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = address;
  link.download = "풍경카운터-장부-백업.counter";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(address), 1000);
  notice("장부 백업 파일을 내려받았습니다.");
}));
