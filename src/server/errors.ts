// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export class IntakeServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "IntakeServiceError";
  }
}

export function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (!(error instanceof Error)) return false;
  const candidate = error as Error & { code?: string; constraint?: string; detail?: string };
  const description = `${candidate.constraint ?? ""} ${candidate.detail ?? ""} ${candidate.message}`;
  return candidate.code === "23505" && description.includes(constraint);
}
