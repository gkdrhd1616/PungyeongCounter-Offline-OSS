// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createLocalCounterRuntime } from "@/offline/local-counter-runtime";
import { openOfflineDevelopment } from "@/offline/local-development-ledger";
import { createLocalLedgerBackup } from "@/offline/local-ledger-backup";

const staticFiles = [
  ["/", "index.html", "text/html; charset=utf-8"],
  ["/offline-app.js", "app.js", "text/javascript; charset=utf-8"],
  ["/offline-app.css", "styles.css", "text/css; charset=utf-8"],
] as const;
const maxBodyBytes = 1_048_576;
const contentSecurityPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";

const errorResponse = (status: number, code: string) => Response.json({ error: { code } }, { status });

async function responseFor(request: IncomingMessage, origin: string, assets: ReadonlyMap<string, { bytes: string; contentType: string }>,
  api: (request: Request) => Promise<Response>): Promise<Response> {
  const host = new URL(origin).host;
  if (request.headers.host !== host || request.headers.forwarded !== undefined
    || request.headers["x-forwarded-host"] !== undefined || request.headers["x-forwarded-proto"] !== undefined) {
    return errorResponse(403, "INVALID_REQUEST_ORIGIN");
  }
  if (!request.url?.startsWith("/") || request.url.startsWith("//")) return errorResponse(400, "INVALID_REQUEST_TARGET");
  const url = new URL(request.url, origin);
  if (url.origin !== origin) return errorResponse(403, "INVALID_REQUEST_ORIGIN");
  const method = request.method ?? "GET";
  const asset = assets.get(url.pathname);
  if (asset && method === "GET") return new Response(asset.bytes, { headers: { "Content-Type": asset.contentType } });
  if (!url.pathname.startsWith("/api/")) return errorResponse(404, "ROUTE_NOT_FOUND");
  if (Number(request.headers["content-length"]) > maxBodyBytes) return errorResponse(413, "REQUEST_TOO_LARGE");

  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.byteLength;
    if (size > maxBodyBytes) return errorResponse(413, "REQUEST_TOO_LARGE");
    chunks.push(bytes);
  }
  if (size && (method === "GET" || method === "HEAD")) return errorResponse(400, "INVALID_REQUEST_BODY");
  return api(new Request(url, { method, headers, ...(size ? { body: Buffer.concat(chunks, size) } : {}) }));
}

async function sendResponse(response: Response, outgoing: ServerResponse) {
  outgoing.statusCode = response.status;
  for (const [name, value] of response.headers) {
    if (name !== "set-cookie") outgoing.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length) outgoing.setHeader("Set-Cookie", cookies);
  outgoing.setHeader("Cache-Control", "no-store");
  outgoing.setHeader("X-Content-Type-Options", "nosniff");
  outgoing.setHeader("Referrer-Policy", "no-referrer");
  outgoing.setHeader("Content-Security-Policy", contentSecurityPolicy);
  outgoing.end(Buffer.from(await response.arrayBuffer()));
}

export async function startOfflineDevelopmentServer(target: string, port: number) {
  const assets = new Map(await Promise.all(staticFiles.map(async ([url, file, contentType]) =>
    [url, { bytes: await readFile(new URL(`./dev-ui/${file}`, import.meta.url), "utf8"), contentType }] as const,
  )));
  const ledger = await openOfflineDevelopment(target);
  const settings = ledger.credentialConfig;
  let origin: string;
  let dispatch: (request: Request) => Promise<Response>;
  let tail: Promise<void> = Promise.resolve();
  const server = createServer(async (request, response) => {
    try {
      await sendResponse(await responseFor(request, origin, assets, (input) => {
        // Keep snapshots between complete business requests, including their database transactions.
        const next = tail.then(() => dispatch(input));
        tail = next.then(() => undefined, () => undefined);
        return next;
      }), response);
    } catch {
      if (!response.headersSent) await sendResponse(errorResponse(500, "OFFLINE_REQUEST_FAILED"), response);
      else response.destroy();
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("로컬 서버 주소를 확인하지 못했습니다.");
    origin = `http://127.0.0.1:${address.port}`;
    dispatch = createLocalCounterRuntime({
      origin, storeId: settings.storeId, database: ledger.database, credentials: settings,
      downloadBackup: async () => new Response(
        await createLocalLedgerBackup(ledger.pglite, { storeId: settings.storeId, schemaSha256: settings.schemaSha256 }),
        { headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="counter-offline.backup"',
        } },
      ),
    });
  } catch (error) {
    if (server.listening) server.close();
    await ledger.close();
    throw error;
  }
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await tail;
    await ledger.close();
  })();
  return { origin, close };
}
