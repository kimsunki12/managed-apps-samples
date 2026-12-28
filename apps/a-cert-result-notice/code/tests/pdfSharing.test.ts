import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isReservedEmailDomain, latestPdfUrls, ownerFolder, pdfFolderClash, pdfGrantee, pdfGrantTarget, pdfPersonFolderName, personPdfFolder, safeFolderName,
} from "../src/data/pdfSharing.ts";
import { RESULT_NO_FIELD_FOLDER, RESULT_ONLINE_SUFFIX, resultBatchFolder } from "../src/domain/resultSheetFolder.ts";

const boxes = [1, 2, 3, 4, 5].map((n) => `contoso-test0${n}@example.com`);

// ── J84: 결과지/<연도-차수>/<분야 폴더>/<성명_사번>/<runId>/pdf-<식별 키>-<uuid>/report.pdf (가짜 이름 · 주소만 쓴다) ──
test("J84 회차 폴더: 분야 회차 키에서 「연도-차수/분야 폴더」를 만든다 (원천 폴더와 같은 이름, 온라인은 따로)", () => {
  assert.equal(resultBatchFolder("2026-2-TA"), "2026-2/TA");
  assert.equal(resultBatchFolder("2026-2-DBA_ORACLE"), "2026-2/DBA(Oracle)");
  assert.equal(resultBatchFolder("2026-2-TA_ON"), `2026-2/TA${RESULT_ONLINE_SUFFIX}`);
  assert.equal(resultBatchFolder("2026-2-TA_ON"), "2026-2/TA_온라인");
  assert.equal(resultBatchFolder("2026-2-SEC_PCSERVER"), "2026-2/Security(PC-서버-내부정보)", "/ → - (fieldFolderName)");
  assert.equal(resultBatchFolder("2026-2-NW"), "2026-2/N-W");
  assert.equal(resultBatchFolder("2026-2"), `2026-2/${RESULT_NO_FIELD_FOLDER}`);
  for (const bad of ["2026-2-ta", "2026", "2026-6-TA", "2026-2-TA/..", "", "결과지"]) assert.throws(() => resultBatchFolder(bad), /회차 키 형식이 아닙니다/, bad);
});

test("J84 사람 폴더: 성명_사번, 사번이 없으면 성명_이메일 앞부분(소문자), 성명이 없으면 이메일 앞부분만", () => {
  assert.equal(pdfPersonFolderName({ name: "홍길동", employeeNo: "12345678", email: "Gildong.Hong@contoso.net" }), "홍길동_12345678");
  assert.equal(pdfPersonFolderName({ name: " 홍길동 ", employeeNo: "  ", email: " Gildong.Hong@Contoso.net " }), "홍길동_gildong.hong");
  assert.equal(pdfPersonFolderName({ name: "홍길동", email: "gildong.hong+t01@contoso.net" }), "홍길동_gildong.hong+t01");
  assert.equal(pdfPersonFolderName({ name: "", employeeNo: "12345678", email: "Gildong.Hong@contoso.net" }), "gildong.hong");
  assert.equal(pdfPersonFolderName({ name: "   ", email: "p0001@masked.invalid" }), "p0001");
  // 분해형(NFD) 한글 성명도 같은 폴더 이름이 된다
  assert.equal(pdfPersonFolderName({ name: "홍길동".normalize("NFD"), employeeNo: "1", email: "a@b.c" }), "홍길동_1");
  assert.throws(() => pdfPersonFolderName({ name: "", email: "" }), /사람 폴더 이름/);
  assert.throws(() => pdfPersonFolderName({ name: " . ", email: "@contoso.net" }), /사람 폴더 이름/);
});

test("J84 폴더 이름: SharePoint 금지 문자(\" * : < > ? / \\ | # %)와 제어 문자는 -로, 앞뒤 공백 · 끝 마침표는 없앤다", () => {
  assert.equal(safeFolderName('a"b*c:d<e>f?g/h\\i|j#k%l'), "a-b-c-d-e-f-g-h-i-j-k-l");
  assert.equal(safeFolderName("  김 철수.. . "), "김 철수");
  assert.equal(safeFolderName("탭\t이름"), "탭-이름");
  assert.equal(pdfPersonFolderName({ name: "김#철/수", employeeNo: "A:1%", email: "x@y.z" }), "김-철-수_A-1-");
  assert.equal(pdfPersonFolderName({ name: "이영희.", employeeNo: "", email: "young.lee.@contoso.net" }), "이영희._young.lee");
});

test("J84 결과지 사람 폴더 전체: 결과지/<연도-차수>/<분야 폴더>/<사람>", () => {
  const person = { name: "홍길동", employeeNo: "12345678", email: "gildong.hong@contoso.net" };
  assert.equal(personPdfFolder("2026-2-TA", person), "결과지/2026-2/TA/홍길동_12345678");
  assert.equal(personPdfFolder("2026-2-TA_ON", person), "결과지/2026-2/TA_온라인/홍길동_12345678");
  assert.equal(personPdfFolder("2026-2-SEC_PCSERVER", { ...person, employeeNo: undefined }), "결과지/2026-2/Security(PC-서버-내부정보)/홍길동_gildong.hong");
  assert.equal(personPdfFolder("2026-2", person), "결과지/2026-2/분야 구분 없음/홍길동_12345678");
  assert.throws(() => personPdfFolder("not-a-key", person), /회차 키 형식이 아닙니다/);
});

test("J84 사람 폴더 겹침: 식별 키가 다른 사람이 같은 폴더(대소문자 · 한글 정규화 무시)를 쓰면 그 사람을 알려 준다", () => {
  const folder = "결과지/2026-2/TA/홍길동_gildong.hong";
  assert.equal(pdfFolderClash(folder, "E1", [{ employeeId: "E1", folder }, { employeeId: "E2", folder: "결과지/2026-2/TA/홍길동_12345678" }]), null);
  assert.equal(pdfFolderClash(folder, "E1", [{ employeeId: "E2", folder: "결과지/2026-2/ta/홍길동_GILDONG.HONG".normalize("NFD") }]), "E2");
  // 사번이 없고 성명 · 이메일 앞부분이 같은 다른 도메인 사람 (가짜 주소)
  const a = personPdfFolder("2026-2-TA", { name: "홍길동", email: "gildong.hong@contoso.net" });
  const b = personPdfFolder("2026-2-TA", { name: "홍길동", email: "gildong.hong@contoso-sample.kr" });
  assert.equal(pdfFolderClash(a, "E1", [{ employeeId: "E2", folder: b }]), "E2");
  // 사번이 있으면 갈린다
  assert.equal(pdfFolderClash(personPdfFolder("2026-2-TA", { name: "홍길동", employeeNo: "1", email: "gildong.hong@contoso.net" }), "E1",
    [{ employeeId: "E2", folder: personPdfFolder("2026-2-TA", { name: "홍길동", employeeNo: "2", email: "gildong.hong@contoso-sample.kr" }) }]), null);
});

test("J84 메일 결과지 버튼 주소: 새 꼴 경로와 예전 꼴 경로를 모두 받는다", () => {
  const root = "/sites/Contoso_Demo/CONTOSO";
  const origin = "https://example.sharepoint.com";
  const current = new Map(["E1", "E2"].map((e) => [e, { diagnosticVersion: "v1", sourceHash: "h1" }] as const));
  const fresh = `${root}/${personPdfFolder("2026-2-SEC_PCSERVER", { name: "홍길동", employeeNo: "12345678", email: "gildong.hong@contoso.net" })}/r/pdf-E1-${"a".repeat(36)}/report.pdf`;
  const old = `${root}/결과지/b@x.com/2026-1/r/pdf-E2-1/report.pdf`;
  const urls = latestPdfUrls([{ id: 1, detail: { employeeId: "E1", serverRelativePath: fresh, diagnosticVersion: "v1", sourceHash: "h1" } },
    { id: 2, detail: { employeeId: "E2", serverRelativePath: old, diagnosticVersion: "v1", sourceHash: "h1" } }], origin, root, current);
  assert.equal(urls.get("E1"), new URL(fresh, origin).href);
  assert.equal(urls.get("E2"), new URL(old, origin).href);
  assert.equal(decodeURIComponent(new URL(urls.get("E1") ?? "").pathname), fresh, "괄호 · 한글이 든 주소도 그대로 되돌아온다");
});

test("결과지 폴더는 대상자 이메일 이름 (02 C13)", () => {
  assert.equal(ownerFolder(" Demo.90000004@Example.com "), "결과지/demo.90000004@example.com");
  assert.throws(() => ownerFolder("a/b@example.com"));
  assert.throws(() => ownerFolder("없음"));
});

test("테스트 모드면 응시자(식별 키)마다 테스트 사서함 하나로 고정, 아니면 본인 주소", () => {
  const a = pdfGrantee("90000004", "demo.90000004@example.com", boxes);
  assert.ok(boxes.includes(a));
  assert.equal(pdfGrantee("90000004", "demo.90000004@example.com", boxes), a);
  assert.equal(pdfGrantee("90000004", "Demo.90000004@example.com", null), "demo.90000004@example.com");
});

test("RFC 2606 예약 도메인 주소를 알아본다", () => {
  for (const email of ["p1@masked.invalid", "P1@MASKED.INVALID", "a@invalid", "a@x.test", "a@x.example", "a@localhost", "a@x.localhost",
    "a@example.com", "a@example.net", "a@example.org", "a@mail.example.com", " a@masked.invalid. "]) {
    assert.equal(isReservedEmailDomain(email), true, email);
  }
  for (const email of ["a@contoso.net", "a@invalid.contoso.net", "a@test.com", "a@myexample.com", "a@example.co.kr", "a@notexample.org", "a@contest", "없음", ""]) {
    assert.equal(isReservedEmailDomain(email), false, email);
  }
});

test("결과지 권한: 운영 모드에서 실제 주소는 본인, 예약 도메인(가명 데이터)은 시험용 계정에 준다", () => {
  const grantee = "pdf-tester@no-such-domain.invalid";
  assert.deepEqual(pdfGrantTarget("E1", "Real.Person@contoso.net", false, grantee), { grantee: "real.person@contoso.net", syntheticRecipient: false });
  assert.deepEqual(pdfGrantTarget("E1", "p0001@masked.invalid", false, grantee), { grantee, syntheticRecipient: true });
  assert.deepEqual(pdfGrantTarget("E1", "Real.Person@contoso.net", true, grantee), { grantee, syntheticRecipient: false });
  assert.deepEqual(pdfGrantTarget("E1", "p0001@masked.invalid", true, grantee), { grantee, syntheticRecipient: true });
});

test("메일 결과지 버튼 주소: 식별 키마다 가장 나중에 저장한 대상자 폴더 PDF", () => {
  const root = "/sites/Contoso_Demo/CONTOSO";
  const at = (id: number, employeeId: string, path: string) => ({ id, detail: { employeeId, serverRelativePath: path, diagnosticVersion: "v1", sourceHash: "h1" } });
  const current = new Map(["E1", "E2", "E3"].map((e) => [e, { diagnosticVersion: "v1", sourceHash: "h1" }] as const));
  const urls = latestPdfUrls([
    at(9, "E1", `${root}/결과지/a@x.com/2026-1/r/pdf-E1-2/report.pdf`),
    at(3, "E1", `${root}/결과지/a@x.com/2026-1/r/pdf-E1-1/report.pdf`),
    at(4, "E2", `${root}/2026-1/r/pdf-E2-1/report.pdf`),
    at(5, "E3", `${root}/결과지/c@x.com/2026-1/r/pdf-E3-1/report.pdf`),
    at(6, "E3", `${root}/2026-1/r/pdf-E3-2/report.pdf`),
  ], "https://contoso.sharepoint.com", root, current);
  assert.equal(urls.get("E1"), new URL(`${root}/결과지/a@x.com/2026-1/r/pdf-E1-2/report.pdf`, "https://contoso.sharepoint.com").href);
  // 대상자 폴더 밖의 이전 저장본은 대상자가 열 수 없어 쓰지 않는다. 나중 것이 폴더 밖이면 앞의 것도 쓰지 않는다
  assert.equal(urls.has("E2"), false);
  assert.equal(urls.has("E3"), false);
});

test("1-3: 이메일에서 만든 17자 식별 키로도 폴더·권한·PDF 주소가 이메일과 독립적으로 이어진다", () => {
  const key = "P9b823044c61d6496";
  const tagged = "demo.90000004+t01@example.com"; // 테스트 사서함 모드의 local+tag@domain 형식
  assert.match(key, /^[A-Za-z0-9_-]{1,40}$/);
  assert.equal(ownerFolder(tagged), `결과지/${tagged}`);
  assert.equal(pdfGrantee(key, tagged, null), tagged);
  assert.ok(boxes.includes(pdfGrantee(key, tagged, boxes)));
  const root = "/sites/Contoso_Demo/CONTOSO";
  const path = `${root}/${ownerFolder(tagged)}/2026-1/r/pdf-${key}-1/report.pdf`;
  const urls = latestPdfUrls([{ id: 1, detail: { employeeId: key, serverRelativePath: path, diagnosticVersion: "v", sourceHash: "h" } }], "https://example.sharepoint.com", root,
    new Map([[key, { diagnosticVersion: "v", sourceHash: "h" }]]));
  assert.equal(urls.get(key), new URL(path, "https://example.sharepoint.com").href);
});

test("검토 B#2: 지금 검수 버전·원본 지문과 다른 PDF 이력은 메일 링크로 쓰지 않는다", () => {
  const root = "/sites/Contoso_Demo/CONTOSO";
  const origin = "https://example.sharepoint.com";
  const log = (id: number, employeeId: string, diagnosticVersion: string, sourceHash: string) =>
    ({ id, detail: { employeeId, serverRelativePath: `${root}/결과지/a@x.com/2026-1/r/pdf-${employeeId}-${id}/report.pdf`, diagnosticVersion, sourceHash } });
  const current = new Map([["E1", { diagnosticVersion: "v2", sourceHash: "h2" }], ["E2", { diagnosticVersion: "v1", sourceHash: "h1" }]]);
  const urls = latestPdfUrls([
    log(1, "E1", "v1", "h1"), // 검수를 다시 열기 전 PDF
    log(2, "E2", "v1", "hX"), // 원본이 바뀐 뒤의 옛 PDF
    log(3, "E3", "v1", "h1"), // 지금 확정본이 없는 사람
  ], origin, root, current);
  assert.equal(urls.size, 0);
  const fresh = latestPdfUrls([log(1, "E1", "v1", "h1"), log(4, "E1", "v2", "h2")], origin, root, current);
  assert.equal(fresh.get("E1"), new URL(`${root}/결과지/a@x.com/2026-1/r/pdf-E1-4/report.pdf`, origin).href);
  // 더 나중 이력이 옛 버전이어도 지금 버전과 맞는 이력을 쓴다
  const mixed = latestPdfUrls([log(4, "E1", "v2", "h2"), log(5, "E1", "v1", "h1")], origin, root, current);
  assert.equal(mixed.get("E1"), new URL(`${root}/결과지/a@x.com/2026-1/r/pdf-E1-4/report.pdf`, origin).href);
});