// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { z } from "zod";
import type { CounterPinCredentials } from "@/auth/counter-pin-login";
import { createLocalPinAccess } from "@/offline/local-pin-access";

type RequestHandler = (request: Request) => Promise<Response> | Response;
type IntakeHandler = (request: Request, intakeId: string) => Promise<Response> | Response;

export type LocalCounterHandlers = Partial<{
  submitIntake: RequestHandler;
  searchIntakes: RequestHandler;
  readIntake: IntakeHandler;
  listPayments: RequestHandler;
  searchPayments: RequestHandler;
  readPaymentDetail: IntakeHandler;
  readPostingContext: IntakeHandler;
  postPayment: RequestHandler;
  readCatalog: RequestHandler;
  findGarment: RequestHandler;
  completeGarment: RequestHandler;
  handoffGarment: RequestHandler;
  readPriceContext: RequestHandler;
  previewPrice: RequestHandler;
  savePrice: RequestHandler;
  downloadBackup: RequestHandler;
}>;

const intakeId = z.uuid();
const sessionPaths = new Set(["/api/session/login", "/api/session/logout"]);

function notFound(): Response {
  return Response.json({ error: { code: "ROUTE_NOT_FOUND" } }, { status: 404, headers: { "Cache-Control": "no-store" } });
}

/** Mounted only by the loopback launcher. Unlisted paths and methods never reach an application handler. */
export function createLocalCounterApi(origin: string, credentials: CounterPinCredentials, handlers: LocalCounterHandlers) {
  const access = createLocalPinAccess(origin, credentials);
  const exact = new Map<string, RequestHandler | undefined>([
    ["POST /api/intakes/submit", handlers.submitIntake],
    ["GET /api/intake-history", handlers.searchIntakes],
    ["GET /api/payment-ledger", handlers.listPayments],
    ["POST /api/payment-ledger", handlers.searchPayments],
    ["POST /api/payment-ledger/operations", handlers.postPayment],
    ["GET /api/offline/catalog", handlers.readCatalog],
    ["GET /api/offline/garments", handlers.findGarment],
    ["POST /api/offline/garments/complete", handlers.completeGarment],
    ["POST /api/offline/garments/handoff", handlers.handoffGarment],
    ["GET /api/offline/price-context", handlers.readPriceContext],
    ["POST /api/offline/price-preview", handlers.previewPrice],
    ["POST /api/offline/price-save", handlers.savePrice],
    ["GET /api/offline/backup", handlers.downloadBackup],
  ]);
  const reads: readonly (readonly [RegExp, IntakeHandler | undefined])[] = [
    [/^\/api\/intakes\/([^/]+)$/, handlers.readIntake],
    [/^\/api\/payment-ledger\/([^/]+)$/, handlers.readPaymentDetail],
    [/^\/api\/payment-ledger\/([^/]+)\/posting-context$/, handlers.readPostingContext],
  ];

  return async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    if (sessionPaths.has(pathname)) return access.session(request);
    const route = exact.get(`${request.method} ${pathname}`);
    if (route) return (await access.authorize(request)) ?? route(request);
    if (request.method !== "GET") return notFound();

    for (const [pattern, read] of reads) {
      const match = pattern.exec(pathname);
      if (!read || !match) continue;
      const parsedId = intakeId.safeParse(match[1]);
      if (parsedId.success) return (await access.authorize(request)) ?? read(request, parsedId.data);
    }
    return notFound();
  };
}
