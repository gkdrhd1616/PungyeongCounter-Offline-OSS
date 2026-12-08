// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { authenticateCounterPin, type CounterPinCredentials } from "@/auth/counter-pin-login";
import { COUNTER_OFFLINE_SESSION_COOKIE, counterSessionCookie, verifyCounterSession } from "@/auth/counter-session";

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

function json(body: unknown, status = 200, cookie?: string) {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(body, { status, headers });
}

function blockedOrigin() {
  return json({ error: { code: "INVALID_REQUEST_ORIGIN", message: "로컬 카운터에서만 요청할 수 있습니다." } }, 403);
}

/** Entry for a loopback-bound launcher. Only its own PIN and cookie can authorize a registered local route. */
export function createLocalPinAccess(origin: string, credentials: CounterPinCredentials) {
  const listener = new URL(origin);
  if (listener.origin !== origin || !LOOPBACK.has(listener.hostname) || !["http:", "https:"].includes(listener.protocol)) {
    throw new Error("The offline Counter requires an exact loopback origin");
  }
  // Cookies share a browser slot across ports unless the listener is part of the name.
  const scheme = listener.protocol === "https:" ? "https" : "http";
  const port = listener.port ? Number(listener.port) : scheme === "https" ? 443 : 80;
  const cookieName = `${COUNTER_OFFLINE_SESSION_COOKIE}_${scheme}_${port}` as const;
  const offlineCookie = (value: string, request: { url: string }, maxAge?: number) =>
    counterSessionCookie(value, { url: request.url, headers: new Headers() }, maxAge, cookieName);
  const { pinHash } = credentials;
  const configuredSecret = credentials.sessionSecret?.trim();
  const signingSecret = pinHash && !pinHash.includes("replace-with") && configuredSecret
    && configuredSecret.length >= 32 && !configuredSecret.startsWith("replace-")
    ? `counter-offline-session.v1:${origin}:${configuredSecret}` : undefined;

  function fromListener(request: Request): boolean {
    const host = request.headers.get("host");
    return new URL(request.url).origin === origin && (host === null || host.toLowerCase() === listener.host)
      && !request.headers.has("forwarded") && !request.headers.has("x-forwarded-host")
      && !request.headers.has("x-forwarded-proto");
  }

  return {
    async session(request: Request): Promise<Response> {
      if (!fromListener(request) || request.headers.get("origin") !== origin) return blockedOrigin();
      const { pathname, search } = new URL(request.url);
      if (request.method !== "POST" || search) return json({ error: { code: "ROUTE_NOT_FOUND" } }, 404);
      if (pathname === "/api/session/logout") return json({ authenticated: false }, 200, offlineCookie("", request, 0));
      if (pathname !== "/api/session/login") return json({ error: { code: "ROUTE_NOT_FOUND" } }, 404);
      return authenticateCounterPin(request, { pinHash, sessionSecret: signingSecret }, {
        writeCookie: offlineCookie,
        rateLimitKey: `offline-pin:${origin}`,
      });
    },

    /** The launcher selects a registered local handler before checking its session. */
    async authorize(request: Request): Promise<Response | null> {
      if (!fromListener(request)) return blockedOrigin();
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && request.headers.get("origin") !== origin) return blockedOrigin();
      const values = (request.headers.get("cookie") ?? "").split(";").map((cookie) => cookie.trim())
        .filter((cookie) => cookie.startsWith(`${cookieName}=`));
      if (signingSecret && values.length === 1
        && await verifyCounterSession(values[0].slice(cookieName.length + 1), Date.now(), signingSecret)) return null;
      return json({ error: { code: "AUTH_REQUIRED", message: "카운터 PIN을 입력해 주세요." } }, 401);
    },
  };
}
