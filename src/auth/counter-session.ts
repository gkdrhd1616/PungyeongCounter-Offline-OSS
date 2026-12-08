// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export const COUNTER_SESSION_COOKIE = "pungyeong_counter_session";
export const COUNTER_OFFLINE_SESSION_COOKIE = "pungyeong_counter_offline_session";
// A store counter is a continuously operated terminal. Keep the browser signed
// in across ordinary restarts and overnight refreshes, while still bounding a
// lost-device session and refreshing an actively used terminal before expiry.
export const COUNTER_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;
export const COUNTER_SESSION_REFRESH_WINDOW_SECONDS = 7 * 24 * 60 * 60;

export type CounterSessionPayload = {
  version: 1;
  subject: "counter-operator";
  role: "OPERATOR";
  issuedAt: number;
  expiresAt: number;
};

type CounterCookieRequest = {
  headers: Headers;
  url: string;
};

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function sessionSecret(secret = process.env.COUNTER_SESSION_SECRET): string {
  const value = secret?.trim() ?? "";
  if (value.length < 32 || value.startsWith("replace-")) {
    throw new Error("COUNTER_SESSION_SECRET must be a configured value of at least 32 characters");
  }
  return value;
}

async function signingKey(secret?: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(sessionSecret(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function createCounterSession(now = Date.now(), secret?: string): Promise<string> {
  const payload: CounterSessionPayload = {
    version: 1,
    subject: "counter-operator",
    role: "OPERATOR",
    issuedAt: Math.floor(now / 1000),
    expiresAt: Math.floor(now / 1000) + COUNTER_SESSION_MAX_AGE_SECONDS,
  };
  const encodedPayload = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(secret),
    new TextEncoder().encode(encodedPayload),
  );
  return `${encodedPayload}.${encodeBase64Url(new Uint8Array(signature))}`;
}

export async function verifyCounterSession(
  value: string | null | undefined,
  now = Date.now(),
  secret?: string,
): Promise<CounterSessionPayload | null> {
  if (!value) return null;
  const [encodedPayload, encodedSignature, extra] = value.split(".");
  if (!encodedPayload || !encodedSignature || extra) return null;
  try {
    const verified = await crypto.subtle.verify(
      "HMAC",
      await signingKey(secret),
      decodeBase64Url(encodedSignature),
      new TextEncoder().encode(encodedPayload),
    );
    if (!verified) return null;
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedPayload))) as Partial<CounterSessionPayload>;
    if (payload.version !== 1
      || payload.subject !== "counter-operator"
      || payload.role !== "OPERATOR"
      || typeof payload.issuedAt !== "number"
      || typeof payload.expiresAt !== "number"
      || payload.issuedAt > Math.floor(now / 1000) + 60
      || payload.expiresAt <= Math.floor(now / 1000)) {
      return null;
    }
    return payload as CounterSessionPayload;
  } catch {
    return null;
  }
}

export function counterSessionNeedsRefresh(
  session: CounterSessionPayload,
  now = Date.now(),
): boolean {
  return session.expiresAt - Math.floor(now / 1000) <= COUNTER_SESSION_REFRESH_WINDOW_SECONDS;
}

export function counterSessionCookie(
  value: string,
  request: CounterCookieRequest,
  maxAge = COUNTER_SESSION_MAX_AGE_SECONDS,
  cookie: typeof COUNTER_SESSION_COOKIE | `${typeof COUNTER_OFFLINE_SESSION_COOKIE}_${"http" | "https"}_${number}` = COUNTER_SESSION_COOKIE,
): string {
  const forwardedProtocol = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const secure = forwardedProtocol === "https" || new URL(request.url).protocol === "https:";
  return `${cookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function counterAuthenticationRequired(): boolean {
  const explicit = process.env.COUNTER_AUTH_REQUIRED?.trim().toLowerCase();
  if (explicit === "true") return true;
  if (explicit === "false") return false;

  return process.env.COUNTER_DATABASE_MODE?.trim().toLowerCase() === "central"
    && process.env.COUNTER_DISABLE_AUTH?.trim().toLowerCase() !== "true";
}
