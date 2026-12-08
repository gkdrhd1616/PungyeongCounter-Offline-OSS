// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomInt, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { expect, it, vi } from "vitest";
import { intakeSubmissionResultSchema } from "@/domain/intake-submission-contracts";
import { paymentPostingContextSchema } from "@/domain/payment-posting-contracts";
import { initializeOfflineDevelopment, restoreOfflineDevelopment } from "@/offline/local-development-ledger";
import { startOfflineDevelopmentServer } from "@/offline/local-development-server";

type Catalog = {
  items: { id: string; name: string; priceWon: number }[];
  methods: { id: string; name: string }[];
};

it("runs the standalone loopback app from a blank ledger through pickup, payment and isolated restore", async () => {
  const root = await mkdtemp(join(tmpdir(), "counter-dev-proof-"));
  const livePath = join(root, "live");
  const archivePath = join(root, "saved.backup");
  const restorePath = join(root, "restored");
  const firstPin = String(randomInt(100000, 1000000));
  const restoredPin = String(randomInt(100000, 1000000));
  const fetchLoopback = globalThis.fetch;
  let live: Awaited<ReturnType<typeof startOfflineDevelopmentServer>> | undefined;
  let restored: Awaited<ReturnType<typeof startOfflineDevelopmentServer>> | undefined;
  let restoreFetch: (() => void) | undefined;
  try {
    await initializeOfflineDevelopment(livePath, firstPin);
    live = await startOfflineDevelopmentServer(livePath, 0);
    await expect(startOfflineDevelopmentServer(livePath, 0)).rejects.toMatchObject({ code: "EEXIST" });
    const outbound = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline proof rejects outbound requests"));
    restoreFetch = () => outbound.mockRestore();

    // A browser shares its cookie jar across loopback ports.
    const cookies = new Map<string, string>();
    function client(origin: string) {
      const send = (path: string, body?: unknown, headers?: Record<string, string>) => fetchLoopback(`${origin}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Origin: origin, Cookie: [...cookies.values()].join("; "), "content-type": "application/json", ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const observeCookie = (response: Response) => {
        expect(response.status).toBe(200);
        const [cookie, ...attributes] = response.headers.get("set-cookie")!.split(";");
        const name = cookie.slice(0, cookie.indexOf("="));
        if (attributes.some((attribute) => attribute.trim() === "Max-Age=0")) cookies.delete(name);
        else cookies.set(name, cookie);
      };
      const login = async (pin: string) => {
        observeCookie(await send("/api/session/login", { pin }));
      };
      const logout = async () => {
        observeCookie(await send("/api/session/logout", {}));
      };
      return { send, login, logout };
    }
    const app = client(live.origin);
    const page = await app.send("/");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("connect-src 'self'");
    expect(await page.text()).toContain("/offline-app.js");
    expect((await app.send("/offline-app.js")).status).toBe(200);
    expect((await app.send("/api/offline/catalog")).status).toBe(401);
    await app.login(firstPin);
    const catalog = await (await app.send("/api/offline/catalog")).json() as Catalog;
    const method = catalog.methods.find(({ name }) => name === "드라이") ?? catalog.methods[0];
    expect(catalog.items.map(({ priceWon }) => priceWon)).toEqual([400, 600]);

    const intakeRequest = (items: { catalogItemId: string; laundryMethodId: string; tagLabel: string; price?: { mode: string } }[]) => ({
      createKey: randomUUID(), input: {
        customer: { name: "합성 검증 고객", phone: null, confirmedNoPhone: true }, source: "WALK_IN",
        outboundHandoffMethod: "STORE_PICKUP", items: items.map((item) => ({ ...item, paymentTimingOverride: "POSTPAY" })),
      },
    });
    const record = async (value: ReturnType<typeof intakeRequest>) => {
      const response = await app.send("/api/intakes/submit", value);
      expect(response.status, await response.clone().text()).toBe(201);
      return intakeSubmissionResultSchema.parse(await response.json());
    };
    const fixed = intakeRequest(catalog.items.map(({ id }, index) => ({
      catalogItemId: id, laundryMethodId: method.id, tagLabel: `04-10${index + 1}`,
    })));
    const fixedResult = await record(fixed);
    expect(fixedResult.intake).toMatchObject({ totalWon: 1000, tags: ["04-101", "04-102"] });
    expect((await app.send("/api/intakes/submit", fixed)).status).toBe(200);
    const ledger = `/api/payment-ledger/${fixedResult.intakeId}`;

    async function receive(path: string, amount: string, checkCashOnly = false) {
      const context = paymentPostingContextSchema.parse(await (await app.send(`${path}/posting-context`)).json());
      const item = context.intakes.find(({ summary }) => summary.intakeId === context.anchorIntakeId)!;
      const body = {
        operationKey: randomUUID(), customerId: context.customer.customerId,
        expectedCustomerFingerprint: context.customer.identityFingerprint, occurredAt: new Date().toISOString(),
        confirmedExternalAction: true, operationKind: "PAYMENT", amountWon: amount, reason: null,
        tenders: [{ method: "CASH", amountWon: amount }],
        allocations: [{ intakeId: context.anchorIntakeId, amountWon: amount,
          expectedPriceFingerprint: item.priceFingerprint, expectedLedgerRevision: item.ledgerRevision,
          firstRecordConfirmation: { confirmedNoUnrecordedHistory: true, legacyDifferenceReason: null } }],
      };
      if (checkCashOnly) {
        const card = await app.send("/api/payment-ledger/operations", {
          ...body, tenders: [{ method: "CARD", amountWon: amount }],
        });
        expect(card.status).toBe(400);
        expect(await card.json()).toMatchObject({ error: { code: "OFFLINE_PAYMENT_NOT_SUPPORTED" } });
        expect(await (await app.send(path)).json()).toMatchObject({ intake: { netRecordedWon: "0" } });
      }
      const written = await app.send("/api/payment-ledger/operations", body);
      expect(written.status, await written.clone().text()).toBe(201);
      const receipt = await written.json();
      const replay = await app.send("/api/payment-ledger/operations", body);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual({ ...receipt, replayed: true });
    }
    await receive(ledger, "400", true);
    expect(await (await app.send(ledger)).json()).toMatchObject({ intake: { netRecordedWon: "400", referenceBalanceWon: "600" } });
    for (const item of fixedResult.intake.items) {
      const tag = item.tagLabel!;
      const lookup = `/api/offline/garments?tag=${tag}`;
      expect(await (await app.send(lookup)).json()).toMatchObject({ itemId: item.id, workState: "READY", custodyState: "STORE" });
      const completion = { tag, itemId: item.id, operationKey: randomUUID() };
      const complete = await app.send("/api/offline/garments/complete", completion);
      expect(complete.status, await complete.clone().text()).toBe(200);
      expect(await complete.json()).toMatchObject({ workState: "COMPLETED", custodyState: "STORE" });
      expect((await app.send("/api/offline/garments/complete", completion)).status).toBe(200);
      const handoff = { tag, itemId: item.id, operationKey: randomUUID() };
      const shipped = await app.send("/api/offline/garments/handoff", handoff);
      expect(shipped.status, await shipped.clone().text()).toBe(200);
      expect(await shipped.json()).toMatchObject({ custodyState: "CUSTOMER" });
      expect((await app.send("/api/offline/garments/handoff", handoff)).status).toBe(200);
    }

    const deferred = await record(intakeRequest([{
      catalogItemId: catalog.items[0].id, laundryMethodId: method.id, tagLabel: "04-103", price: { mode: "UNDECIDED" },
    }]));
    const pending = deferred.intake.items[0];
    expect(pending).toMatchObject({ finalPriceWon: null, paymentTiming: "POSTPAY" });
    const query = `?intakeId=${deferred.intakeId}&itemId=${pending.id}`;
    const context = await (await app.send(`/api/offline/price-context${query}`)).json();
    expect(context).toMatchObject({ actionKind: "CONFIRM", canChange: true });
    const preview = await app.send(`/api/offline/price-preview${query}`, {
      expected: context.expected, newListPriceWon: 500, reason: "합성 가격 확인",
    });
    expect(preview.status, await preview.clone().text()).toBe(200);
    const quote = await preview.json();
    const save = { ...quote.input, quoteHash: quote.quoteHash, operationKey: randomUUID() };
    const confirmed = await app.send(`/api/offline/price-save${query}`, save);
    expect(confirmed.status, await confirmed.clone().text()).toBe(200);
    expect(await (await app.send(`/api/offline/price-save${query}`, save)).json()).toMatchObject({ replayed: true });
    await receive(`/api/payment-ledger/${deferred.intakeId}`, "500");

    const archive = await app.send("/api/offline/backup");
    expect(archive.status).toBe(200);
    await writeFile(archivePath, Buffer.from(await archive.arrayBuffer()));
    await record(intakeRequest([{
      catalogItemId: catalog.items[0].id, laundryMethodId: method.id, tagLabel: "04-104",
    }]));
    await expect(restoreOfflineDevelopment(archivePath, livePath, restoredPin)).rejects.toMatchObject({ code: "EEXIST" });
    await restoreOfflineDevelopment(archivePath, restorePath, restoredPin);
    restored = await startOfflineDevelopmentServer(restorePath, 0);
    const restoredApp = client(restored.origin);
    expect((await restoredApp.send("/api/offline/catalog")).status).toBe(401);
    await restoredApp.login(restoredPin);
    expect(await (await restoredApp.send(ledger)).json()).toMatchObject({ intake: { netRecordedWon: "400", referenceBalanceWon: "600" } });
    expect(await (await restoredApp.send("/api/offline/garments?tag=04-101")).json()).toMatchObject({ custodyState: "CUSTOMER" });
    expect(await (await restoredApp.send(`/api/offline/price-context${query}`)).json())
      .toMatchObject({ currentItemSnapshot: { finalPriceWon: 500 } });
    expect(await (await restoredApp.send(`/api/payment-ledger/${deferred.intakeId}`)).json())
      .toMatchObject({ intake: { netRecordedWon: "500", referenceBalanceWon: "0" } });
    expect((await restoredApp.send("/api/offline/garments?tag=04-104")).status).toBe(404);
    expect((await app.send("/api/offline/garments?tag=04-104")).status).toBe(200);
    await restoredApp.logout();
    expect((await restoredApp.send("/api/offline/catalog")).status).toBe(401);
    expect((await app.send("/api/offline/catalog")).status).toBe(200);
    expect((await app.send("/api/payment-ledger/mobile-links", {})).status).toBe(404);
    expect((await app.send("/api/hq/branches")).status).toBe(404);
    await live.close();
    live = undefined;
    const persisted = await PGlite.create(join(livePath, "ledger"));
    try {
      expect((await persisted.query(`SELECT
        (SELECT count(*)::int FROM item_handoff_events) AS handoffs,
        (SELECT count(*)::int FROM item_storage_events) AS storage,
        (SELECT count(*)::int FROM native_payment_headers) AS payments`)).rows)
        .toEqual([{ handoffs: 2, storage: 4, payments: 2 }]);
      expect((await persisted.query(`SELECT tablename FROM pg_tables
        WHERE schemaname='public' AND tablename ~ '^(app_users|integration_|counter_sync_|orderhub_|locker_|payment_execution|payment_provider_)'`)).rows)
        .toEqual([]);
    } finally {
      await persisted.close();
    }
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    restoreFetch?.();
    await restored?.close();
    await live?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
