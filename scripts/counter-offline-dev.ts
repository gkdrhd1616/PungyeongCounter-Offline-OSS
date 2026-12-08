// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { stdin } from "node:process";
import { initializeOfflineDevelopment, restoreOfflineDevelopment } from "@/offline/local-development-ledger";
import { startOfflineDevelopmentServer } from "@/offline/local-development-server";

const usage = [
  "사용법",
  "  PIN 입력을 표준입력으로 전달: pnpm exec tsx scripts/counter-offline-dev.ts init <새 데이터 폴더>",
  "  실행: pnpm exec tsx scripts/counter-offline-dev.ts serve <데이터 폴더> [포트]",
  "  PIN 입력을 표준입력으로 전달: pnpm exec tsx scripts/counter-offline-dev.ts restore <백업 파일> <새 데이터 폴더>",
].join("\n");

async function readPin() {
  let value = "";
  stdin.setEncoding("utf8");
  for await (const chunk of stdin) {
    value += chunk;
    if (value.length > 32) throw new Error("PIN은 4~12자리 숫자로 입력해 주세요.");
  }
  const pin = value.trim();
  if (!/^\d{4,12}$/.test(pin)) throw new Error("PIN은 4~12자리 숫자로 입력해 주세요.");
  return pin;
}

async function main() {
  const [command, first, second, ...rest] = process.argv.slice(2);
  if (first && !rest.length) {
    if (command === "init" && !second) {
      await initializeOfflineDevelopment(first, await readPin());
      console.log("새 합성 장부가 준비됐습니다.");
      return;
    }
    if (command === "restore" && second) {
      await restoreOfflineDevelopment(first, second, await readPin());
      console.log("백업을 새 합성 장부 폴더에 복원했습니다.");
      return;
    }
    if (command === "serve") {
      const port = second === undefined ? 49015 : Number(second);
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || [3100, 3197].includes(port)) {
        throw new Error("오프라인 개발판 전용 로컬 포트를 선택해 주세요.");
      }
      const app = await startOfflineDevelopmentServer(first, port);
      console.log(`풍경카운터 오프라인 합성 개발판 ${app.origin}`);
      const stop = () => { void app.close().catch(() => { process.exitCode = 1; }); };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      return;
    }
  }
  throw new Error(usage);
}

void main().catch((error: unknown) => {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  if (code === "EEXIST") console.error("이미 사용 중인 폴더입니다. 새 폴더를 선택하거나 실행 중인 개발판을 확인해 주세요.");
  else if (code === "EADDRINUSE") console.error("이미 사용 중인 포트입니다. 다른 로컬 포트를 선택해 주세요.");
  else console.error(error instanceof Error ? error.message : "오프라인 개발판 작업을 완료하지 못했습니다.");
  process.exitCode = 1;
});
