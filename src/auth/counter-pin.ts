// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);

export async function hashCounterPin(pin: string, salt = randomBytes(16)): Promise<string> {
  if (!/^\d{4,12}$/.test(pin)) throw new Error("counter PIN must be 4 to 12 digits");
  const derived = await scrypt(pin, salt, 32) as Buffer;
  return `scrypt:${salt.toString("base64url")}:${derived.toString("base64url")}`;
}

export async function verifyCounterPin(pin: string, encoded: string | undefined): Promise<boolean> {
  if (!/^\d{4,12}$/.test(pin) || !encoded) return false;
  const separator = encoded.startsWith("scrypt:") ? ":" : "$";
  const [algorithm, saltValue, hashValue, extra] = encoded.split(separator);
  if (algorithm !== "scrypt" || !saltValue || !hashValue || extra) return false;
  try {
    const salt = Buffer.from(saltValue, "base64url");
    const expected = Buffer.from(hashValue, "base64url");
    if (salt.length < 16 || expected.length !== 32) return false;
    const actual = await scrypt(pin, salt, expected.length) as Buffer;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
