// 앱 환경 설정(src/data/environment.ts)을 점검한다. Contoso가 값을 바꾼 뒤 npm test로 설정이 비지 않았는지 볼 수 있다.
// 시험용 주소는 이 파일에 적지 않는다. 설정에 있는 값을 그대로 읽어 쓴다
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as environment from "../src/data/environment.ts";
import { resolveNoticeAddresses } from "../src/domain/noticeGuards.ts";
import { EXPLANATION_URL } from "../src/domain/noticeMail.ts";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");

test("설정 값의 꼴: 사이트는 https 주소, 라이브러리는 GUID, 테스트 모드는 참/거짓, 테스트 사서함은 1개 이상", () => {
  assert.match(environment.SITE_URL, /^https:\/\/[^/\s]+(\/[^/\s]+)*$/);
  assert.match(environment.LIBRARY_ID, GUID);
  assert.equal(typeof environment.NOTICE_TEST_MODE, "boolean");
  assert.ok(Array.isArray(environment.TEST_MAILBOXES) && environment.TEST_MAILBOXES.length > 0);
  assert.equal(typeof environment.PRODUCTION_TEST_RECIPIENT, "string");
  assert.match(environment.COMMON_EXPLANATION_URL, /^https:\/\//);
  assert.equal(EXPLANATION_URL, environment.COMMON_EXPLANATION_URL);
});

test("지금 설정으로 결과안내에 쓸 주소가 정해진다 (테스트 모드를 끄고 운영 테스트 수신자를 안 채우면 여기서 설정 오류로 알려 준다)", () => {
  const a = resolveNoticeAddresses({
    testMode: environment.NOTICE_TEST_MODE, testMailboxes: environment.TEST_MAILBOXES, productionTestRecipient: environment.PRODUCTION_TEST_RECIPIENT,
    senderMailbox: environment.SENDER_MAILBOX, approver: environment.APPROVER,
  });
  assert.equal(a.SenderMailbox, environment.SENDER_MAILBOX.trim());
  assert.equal(a.TestRecipient, (environment.NOTICE_TEST_MODE ? environment.TEST_MAILBOXES[0] : environment.PRODUCTION_TEST_RECIPIENT).trim());
});

test("옛 처리 취소용 Power Automate 환경 ID · 처리 흐름 ID 설정은 없다 — 앱은 Power Automate 관리 연결을 쓰지 않는다", () => {
  assert.equal("POWER_AUTOMATE_ENVIRONMENT_ID" in environment, false);
  assert.equal("PROCESSING_FLOW_ID" in environment, false);
  const files = (readdirSync(srcDir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  const used = files.filter((f) => /PowerAutomateManagementService|CancelFlowRun/.test(readFileSync(join(srcDir, f), "utf8")));
  assert.deepEqual(used, [], "generated/services/PowerAutomateManagementService가 없어도 빌드돼야 한다");
});

test("환경 값(사이트·라이브러리·사서함)은 environment.ts에만 적혀 있고 다른 앱 소스에는 없다", () => {
  const files = (readdirSync(srcDir, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && f.replaceAll("\\", "/") !== "data/environment.ts")
    .map((f) => ({ file: f.replaceAll("\\", "/"), text: readFileSync(join(srcDir, f), "utf8") }));
  assert.ok(files.length > 20, "소스를 읽지 못했다");
  const mailboxes = [environment.SENDER_MAILBOX, ...environment.APPROVER.split(";"), ...environment.TEST_MAILBOXES, environment.PDF_TEST_GRANTEE, environment.PRODUCTION_TEST_RECIPIENT]
    .map((v) => v.trim()).filter(Boolean);
  const values: { name: string; value: string; except?: string[] }[] = [
    { name: "SITE_URL", value: environment.SITE_URL },
    { name: "LIBRARY_ID", value: environment.LIBRARY_ID },
    ...mailboxes.map((value) => ({ name: "사서함", value })),
  ].filter(({ value }) => value.trim() !== ""); // 자리 표시자(빈 값)는 어느 파일에나 "들어 있는" 것으로 잡히므로 뺀다
  const found = values.flatMap(({ name, value, except }) => files.filter((f) => !except?.includes(f.file) && f.text.includes(value)).map((f) => `${name} → ${f.file}`));
  assert.deepEqual(found, [], "environment.ts에서 가져다 써야 한다");
});

test("이전 위치(testMailboxes.ts)는 값을 두지 않고 environment.ts에서 다시 내보내기만 한다", () => {
  const text = readFileSync(join(srcDir, "data", "testMailboxes.ts"), "utf8");
  assert.ok(!/export\s+(const|let|function)/.test(text), "값을 새로 정의하지 않는다");
  const exported = /export\s*\{([^}]*)\}\s*from\s*"\.\/environment"/.exec(text)?.[1].split(",").map((s) => s.trim()).filter(Boolean).sort();
  assert.deepEqual(exported, ["NOTICE_TEST_MODE", "PDF_TEST_GRANTEE", "PRODUCTION_TEST_RECIPIENT", "TEST_MAILBOXES"]);
  for (const name of exported ?? []) assert.ok(name in environment, name);
});
