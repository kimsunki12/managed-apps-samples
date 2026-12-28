// 해설지 폴더 → 조직 내 보기 공유 링크 → 해설지 링크 자동 채움 (결정기록 C7)
// 파일명 규칙(PDF · Word), 연도 · 차수 폴더, 폴더 밖 파일 거르기, 공유 링크 종류 검사, 비어 있는 분야만 채우기, 폴더 없음 · 읽기 실패
import { test } from "node:test";
import assert from "node:assert/strict";
import { chosenFileOf, explanationFileParts, explanationFolderOf, explanationYearFolderOf, fieldOfExplanationFile, fileUrlOf, isDirectlyInFolder, isExplanationFilePath,
  planFolderSync, scanExplanationFiles, yearFilesOfRound, type FolderFile } from "../src/domain/explanationFolder.ts";
import { folderSyncText, summarizeFolderSync } from "../src/domain/explanationFolderNote.ts";
import { listExplanationFolder, loadFolderChoices, MISPLACED_REASON, saveFileLink, syncExplanationLinksFromFolder, syncExplanationYearFromFolder } from "../src/data/explanationFolderSync.ts";
import { orgViewLinkOf, orgViewLinkOfResponse, shareLinkBody } from "../src/data/explanationShareLink.ts";
import { listExplanationLinks, saveExplanationLink } from "../src/data/explanationLinkStore.ts";
import { WORD_CODES } from "../src/domain/sourceBoard.ts";
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";
import type { Row } from "../src/domain/noticePlan.ts";
import type { NoticeHttp } from "../src/data/noticeWriter.ts";
import { EXPECTED_FIELD, PDF_ROWS } from "./fixtures/explanationPdfNames.ts";

const ROOT = "/sites/Demo/CONTOSO";
const ORIGIN = "https://example.invalid";
const FOLDER = `${ROOT}/해설지/2027-2`;
const YEAR = `${ROOT}/해설지/2027`;
const TOP = `${ROOT}/해설지`;
const file = (name: string, dir = FOLDER): FolderFile => ({ name, serverRelativePath: `${dir}/${name}`, url: fileUrlOf(ORIGIN, `${dir}/${name}`) });
/** 가짜 사이트가 만드는 조직 내 보기 링크 모양 */
const SHARE = /^https:\/\/example\.invalid\/:b:\/s\/Demo\/L\d+$/;

test("파일명 규칙 CONTOSO_{코드}_Set{n}: PDF · Word 모두, 코드는 대소문자를 가리지 않고 분야로 바뀐다", () => {
  assert.deepEqual(fieldOfExplanationFile("CONTOSO_DS_Set01_V3.0.docx"), { field: "DS" });
  assert.deepEqual(fieldOfExplanationFile("CONTOSO_DS_Set01_V3.0.pdf"), { field: "DS" });
  assert.deepEqual(fieldOfExplanationFile("contoso_ds_set02.DOCX"), { field: "DS" });
  assert.deepEqual(fieldOfExplanationFile("CONTOSO_BA_Set01.docx"), { field: "SW(BA)" });
  assert.deepEqual(fieldOfExplanationFile("CONTOSO_SWE(WEB)_Set03.docx"), { field: "SW(WEB)" });
  assert.deepEqual(fieldOfExplanationFile("CONTOSO_SEC(PC서버)_Set01_최종.docx"), { field: "Security(PC/서버/내부정보)" });
  assert.deepEqual(fieldOfExplanationFile("CONTOSO_N-W_Set01.docx"), { field: "N/W" });
  assert.deepEqual(fieldOfExplanationFile("CONTOSO_AA_Set01.docx"), { field: "AA" });
});

test("Contoso 해설지 PDF의 예외 이름 5개(앞에 「최종」, Set 번호 대신 「2차수」)도 분야 · 차수가 맞게 풀린다", () => {
  for (const [name, field, round] of [
    ["최종CONTOSO_ERP(CO)_Set01_V3.0.pdf", "ERP(CO)", 1], ["최종CONTOSO_ERP(MM)_Set01_V3.0.pdf", "ERP(MM)", 1],
    ["최종CONTOSO_ERP(PP)_Set01_V3.0.pdf", "ERP(PP)", 1], ["최종CONTOSO_ERP(SD)_Set01_V3.0.pdf", "ERP(SD)", 1],
    ["CONTOSO_SWE(WEB)_2차수_V3.1.pdf", "SW(WEB)", 2],
  ] as const) assert.deepEqual(explanationFileParts(name), { field, round }, name);
  assert.deepEqual(explanationFileParts("CONTOSO_DBA(SQL Server)_Set02_V3.0.pdf"), { field: "DBA(MSSQL)", round: 2 });
});

test("규칙에 맞지 않으면 추측하지 않고 이유를 돌려준다", () => {
  for (const name of ["해설지_DS.pdf", "DS_Set01.docx", "CONTOSO_DS.pdf", "CONTOSO_DS_Set01.xlsx", "CONTOSO_DS_Set01.docx.bin", "CONTOSO_DS_Set01.pdf.bin", "CONTOSO_XYZ_Set01.pdf"]) {
    assert.ok("reason" in fieldOfExplanationFile(name), name);
  }
  assert.match((fieldOfExplanationFile("CONTOSO_XYZ_Set01.pdf") as { reason: string }).reason, /XYZ/);
  assert.match((fieldOfExplanationFile("CONTOSO_DS_Set01.xlsx") as { reason: string }).reason, /PDF나 Word/);
});

test("Word 코드표의 모든 분야가 자기 파일명으로 자기 분야에 맞는다", () => {
  for (const [field, code] of Object.entries(WORD_CODES)) {
    assert.ok(STD_FIELD_ORDER.includes(field), field);
    assert.deepEqual(fieldOfExplanationFile(`CONTOSO_${code}_Set01.docx`), { field });
  }
});

test("분야마다 파일이 하나면 매칭(PDF · Word), 여럿이면 채우지 않고, 규칙 밖은 매칭 안 됨", () => {
  const scan = scanExplanationFiles([file("CONTOSO_DS_Set01.docx"), file("CONTOSO_DE_Set01_V3.0.pdf"), file("CONTOSO_BA_Set01.pdf"), file("CONTOSO_BA_Set02.pdf"), file("메모.docx"), file("~$CONTOSO_DS_Set01.docx")]);
  assert.deepEqual(scan.matched.map((m) => [m.field, m.file.name]), [["DS", "CONTOSO_DS_Set01.docx"], ["DE", "CONTOSO_DE_Set01_V3.0.pdf"]]);
  assert.deepEqual(scan.ambiguous.map((a) => [a.field, a.files.length]), [["SW(BA)", 2]]);
  assert.deepEqual(scan.unmatched.map((u) => u.file.name), ["메모.docx"]);
  // 같은 분야의 Word와 PDF가 함께 있어도 어느 쪽인지 정하지 않는다
  assert.deepEqual(scanExplanationFiles([file("CONTOSO_DS_Set01.docx"), file("CONTOSO_DS_Set01.pdf")]).ambiguous.map((a) => [a.field, a.files.length]), [["DS", 2]]);
});

test("연도 폴더: 파일명의 Set 번호(또는 「n차수」)가 차수다. 범위 밖 차수와 규칙 밖 파일은 이유와 함께 매칭 안 됨", () => {
  const files = ["CONTOSO_DS_Set01_V3.0.pdf", "CONTOSO_DS_Set02_V3.0.pdf", "CONTOSO_SWE(WEB)_2차수_V3.1.pdf", "CONTOSO_QA_Set07.pdf", "메모.pdf", "~$CONTOSO_DS_Set01.docx"].map((n) => file(n, YEAR));
  const r2 = yearFilesOfRound(files, 2);
  assert.deepEqual(r2.files.map((f) => f.name), ["CONTOSO_DS_Set02_V3.0.pdf", "CONTOSO_SWE(WEB)_2차수_V3.1.pdf"]);
  assert.deepEqual(r2.unmatched.map((u) => u.file.name), ["CONTOSO_QA_Set07.pdf", "메모.pdf"]);
  assert.match(r2.unmatched[0].reason, /차수 7/);
  assert.deepEqual(yearFilesOfRound(files, 1).files.map((f) => f.name), ["CONTOSO_DS_Set01_V3.0.pdf"]);
});

test("해설지 폴더 바로 아래만 인정한다: 원천 · 회차 폴더 · 하위 폴더 · 이름이 비슷한 폴더는 아니다", () => {
  assert.equal(isDirectlyInFolder(`${FOLDER}/CONTOSO_DS_Set01.docx`, FOLDER), true);
  assert.equal(isDirectlyInFolder(`${FOLDER.toLowerCase()}/CONTOSO_DS_Set01.docx`, FOLDER), true);
  assert.equal(isDirectlyInFolder(`${ROOT}/원천/2027-2/CONTOSO_DS_Set01.docx`, FOLDER), false);
  assert.equal(isDirectlyInFolder(`${ROOT}/2027-2/run/CONTOSO_DS_Set01.docx`, FOLDER), false);
  assert.equal(isDirectlyInFolder(`${FOLDER}/sub/CONTOSO_DS_Set01.docx`, FOLDER), false);
  assert.equal(isDirectlyInFolder(`${FOLDER}-copy/CONTOSO_DS_Set01.docx`, FOLDER), false);
  assert.equal(isDirectlyInFolder(`${FOLDER}/`, FOLDER), false);
  assert.equal(isDirectlyInFolder(`${FOLDER}/..`, FOLDER), false);
});

test("해설지 폴더 경로: 차수 폴더는 「연도-차수」 키만, 연도 폴더는 연도나 차수 키만 받는다", () => {
  assert.equal(explanationFolderOf(ROOT, "2027-2"), FOLDER);
  for (const bad of ["", "../원천", "2027-1-SW_WEB", "2027/2", "원천"]) assert.throws(() => explanationFolderOf(ROOT, bad), bad);
  assert.equal(explanationYearFolderOf(ROOT, "2027"), YEAR);
  assert.equal(explanationYearFolderOf(ROOT, "2027-2"), YEAR);
  for (const bad of ["", "../원천", "2027/2", "27", "2027-"]) assert.throws(() => explanationYearFolderOf(ROOT, bad), bad);
});

test("공유 링크는 해설지 연도 · 차수 폴더 바로 아래 PDF · Word에만 만든다: 원천 · 결과지 · 다른 라이브러리 · 하위 폴더 · 「..」는 부르기 전에 막는다", async () => {
  for (const ok of [`${YEAR}/CONTOSO_DS_Set01.pdf`, `${FOLDER}/CONTOSO_DS_Set01.docx`]) assert.equal(isExplanationFilePath(ROOT, ok), true, ok);
  const bad = [
    `${ROOT}/원천/2027-2/CONTOSO_DS_Set01.docx`, `${ROOT}/결과지/a@example.invalid/r/report.pdf`, "/sites/Demo/Shared Documents/해설지_2026/CONTOSO_DS_Set01_V3.0.pdf",
    `${TOP}/CONTOSO_DS_Set01.pdf`, `${YEAR}/sub/CONTOSO_DS_Set01.pdf`, `${YEAR}/../원천/CONTOSO_DS_Set01.pdf`, `${TOP}/../원천/CONTOSO_DS_Set01.pdf`,
    `${TOP}/원천/CONTOSO_DS_Set01.pdf`, `${YEAR}/CONTOSO_DS_Set01.xlsx`, `${YEAR}/..`, "/sites/Other/CONTOSO/해설지/2027/CONTOSO_DS_Set01.pdf",
  ];
  for (const p of bad) assert.equal(isExplanationFilePath(ROOT, p), false, p);
  const calls: unknown[] = [];
  const http: NoticeHttp = async (req) => { calls.push(req); return {}; };
  for (const p of bad) await assert.rejects(orgViewLinkOf(http, ROOT, p), /공유 링크를 만들지 않았습니다/, p);
  assert.equal(calls.length, 0);
});

test("공유 링크 요청은 조직 내 보기(linkKind 2) · 익명 불가 · 보기 권한이고, 다른 종류나 익명 링크 응답은 쓰지 않는다", () => {
  for (const createLink of [true, false]) {
    const { request } = JSON.parse(shareLinkBody(createLink));
    assert.equal(request.createLink, createLink);
    assert.equal(request.settings.linkKind, 2);
    assert.equal(request.settings.allowAnonymousAccess, false);
    assert.equal(request.settings.role, 1);
    assert.equal(request.settings.expiration, null);
  }
  const url = "https://contoso.sharepoint.com/:b:/s/Contoso_Contoso/IQDp";
  assert.equal(orgViewLinkOfResponse({ sharingLinkInfo: { Url: url, LinkKind: 2, AllowsAnonymousAccess: false } }), url);
  assert.equal(orgViewLinkOfResponse({ SharingLinkInfo: { url, linkKind: 2 } }), url);
  assert.equal(orgViewLinkOfResponse({ sharingLinkInfo: null }), undefined);
  assert.equal(orgViewLinkOfResponse({}), undefined);
  assert.throws(() => orgViewLinkOfResponse({ sharingLinkInfo: { Url: url, LinkKind: 2, AllowsAnonymousAccess: true } }), /조직 내 보기 링크가 아닌.*익명/);
  assert.throws(() => orgViewLinkOfResponse({ sharingLinkInfo: { Url: url, LinkKind: 3 } }), /종류 3/);
});

test("계획: 비어 있으면 넣고, 같은 공유 링크면 그대로, 같은 파일의 예전 파일 주소(?web=1)는 공유 링크로 바꾸고, 직접 넣은 다른 링크는 기본으로 유지, overwrite면 바꾼다", () => {
  const ds = { ...file("CONTOSO_DS_Set01.pdf"), shareUrl: "https://example.invalid/:b:/s/Demo/ds" };
  const da = file("CONTOSO_DA_Set01.pdf");
  const matched = scanExplanationFiles([ds, file("CONTOSO_DE_Set01.pdf"), da, file("CONTOSO_QA_Set01.pdf")]).matched;
  const current = new Map([["DS", { url: ds.shareUrl }], ["DE", { url: "https://manual.example.invalid/x" }], ["DA", { url: da.url }]]);
  const plan = planFolderSync(matched, current);
  assert.deepEqual(plan.rows.map((r) => [r.field, r.change]), [["DS", "unchanged"], ["DE", "kept"], ["DA", "relinked"], ["QA", "created"]]);
  assert.deepEqual(plan.writes.map((w) => [w.field, w.change]), [["DA", "relinked"], ["QA", "created"]]);
  assert.deepEqual(planFolderSync(matched, current, true).writes.map((w) => [w.field, w.change]), [["DE", "updated"], ["DA", "relinked"], ["QA", "created"]]);
});

type Listing = Row[] | "missing" | Error;
type Call = { method: string; uri: string; body?: string };
/** 해설지 폴더 목록 · 공유 링크(ShareLink) · 링크 목록을 메모리로 흉내 내는 http. 모든 요청을 적어 둔다.
 *  roundFolder: 차수 폴더(2027-2)의 파일. folders: 다른 폴더 경로 → 파일 (없는 폴더는 404). share: 돌려줄 링크 종류를 바꿔 본다 */
function fakeSite(roundFolder: Listing, folders: Record<string, Listing> = {}, share: { kind?: number; anonymous?: boolean } = {}) {
  const calls: Call[] = [];
  const rows: Row[] = [];
  const links = new Map<string, string>();
  const byPath: Record<string, Listing> = { [FOLDER]: roundFolder, ...folders };
  let next = 1;
  const http: NoticeHttp = async (req) => {
    calls.push({ method: req.method, uri: req.uri, body: req.body });
    const path = /decodedurl='((?:[^']|'')*)'\)/.exec(req.uri)?.[1].replaceAll("''", "'") ?? "";
    if (req.uri.includes("GetFolderByServerRelativePath")) {
      assert.equal(req.method, "GET", "폴더는 읽기만 한다");
      const listing = byPath[path] ?? "missing";
      if (listing === "missing") throw new Error("SharePoint HTTP 404: File Not Found.");
      if (listing instanceof Error) throw listing;
      return { value: listing };
    }
    if (req.uri.endsWith("/ListItemAllFields/ShareLink")) {
      assert.equal(req.method, "POST");
      const { request } = JSON.parse(req.body!);
      assert.equal(request.settings.linkKind, 2, "조직 내 보기 링크만");
      assert.equal(request.settings.allowAnonymousAccess, false, "익명 링크는 만들지 않는다");
      if (request.createLink && !links.has(path)) links.set(path, `${ORIGIN}/:b:/s/Demo/L${links.size + 1}`);
      const Url = links.get(path);
      return { sharingLinkInfo: Url ? { Url, LinkKind: share.kind ?? 2, AllowsAnonymousAccess: share.anonymous ?? false } : null };
    }
    const m = /items(?:\((\d+)\))?(?:\?(.*))?$/.exec(req.uri)!;
    if (req.method === "GET") {
      const rk = /RoundKey eq '(.*)'/.exec(decodeURIComponent(m[2] ?? ""))?.[1];
      return { value: rows.filter((r) => r.RoundKey === rk).map((r) => ({ ...r, "odata.etag": `"${r.v}"` })) };
    }
    if (!m[1]) { rows.push({ ...(JSON.parse(req.body!) as Row), Id: next++, v: 1 }); return {}; }
    const row = rows.find((r) => r.Id === Number(m[1]))!;
    Object.assign(row, JSON.parse(req.body ?? "{}"), { v: Number(row.v) + 1 });
    return {};
  };
  return { http, calls, rows, links };
}
const item = (name: string, dir = FOLDER): Row => ({ Name: name, ServerRelativeUrl: `${dir}/${name}` });
const shareCalls = (calls: Call[]) => calls.filter((c) => c.uri.endsWith("/ShareLink"));
const sharedPaths = (calls: Call[]) => shareCalls(calls).map((c) => /decodedurl='(.*)'\)/.exec(c.uri)![1]);
const listWrites = (calls: Call[]) => calls.filter((c) => c.method !== "GET" && !c.uri.endsWith("/ShareLink"));
const nonGet = (calls: Call[]) => calls.filter((c) => c.method !== "GET").length;
const OPTS = { root: ROOT, origin: ORIGIN, roundKey: "2027-2" };

test("자동 채움: 폴더의 해설지마다 조직 내 보기 공유 링크를 만들어 차수 · 분야 행으로 넣고, 폴더에는 GET만 간다", async () => {
  const site = fakeSite([item("CONTOSO_DS_Set01_V3.0.pdf"), item("CONTOSO_DE_Set01.docx"), item("메모.docx")]);
  const result = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: new Map() });
  assert.equal(result.created, 2);
  assert.deepEqual(result.rows.map((r) => [r.field, r.change]), [["DS", "created"], ["DE", "created"]]);
  assert.ok(result.rows.every((r) => SHARE.test(r.url)));
  assert.deepEqual(result.scan.unmatched.map((u) => u.file.name), ["메모.docx"]);
  const saved = await listExplanationLinks(site.http, "2027-2");
  assert.equal(saved.get("DS")?.url, site.links.get(`${FOLDER}/CONTOSO_DS_Set01_V3.0.pdf`));
  assert.match(saved.get("DE")!.url, SHARE);
  assert.ok(!saved.has("메모"));
  assert.deepEqual(sharedPaths(site.calls).sort(), [`${FOLDER}/CONTOSO_DE_Set01.docx`, `${FOLDER}/CONTOSO_DS_Set01_V3.0.pdf`]);
  assert.deepEqual(listWrites(site.calls).map((c) => JSON.parse(c.body!).Title).sort(), ["2027-2|DE", "2027-2|DS"]);
  assert.ok(site.calls.every((c) => c.uri.includes("해설지") || !c.uri.includes("GetFolder")), "폴더 읽기는 해설지 폴더만");
  assert.ok(!site.calls.some((c) => /원천|run/.test(c.uri)));
});

test("자동 채움: 한 번 더 돌려도 공유 링크도 목록도 쓰지 않고, 이미 있는 링크는 덮지 않는다. overwrite면 그 파일의 공유 링크로 바꾼다", async () => {
  const site = fakeSite([item("CONTOSO_DS_Set01.pdf"), item("CONTOSO_DE_Set01.pdf")]);
  await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: new Map() });
  site.rows.find((r) => r.StdField === "DE")!.ExplanationUrl = "https://manual.example.invalid/de";
  const before = nonGet(site.calls);
  const again = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: await listExplanationLinks(site.http, "2027-2") });
  assert.equal(again.created + again.updated, 0);
  assert.deepEqual(again.rows.map((r) => [r.field, r.change]), [["DS", "kept"], ["DE", "kept"]]);
  assert.equal(nonGet(site.calls), before);
  assert.equal(site.rows.find((r) => r.StdField === "DE")!.ExplanationUrl, "https://manual.example.invalid/de");

  const forced = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: await listExplanationLinks(site.http, "2027-2"), overwrite: true });
  assert.deepEqual(forced.rows.map((r) => [r.field, r.change]), [["DS", "unchanged"], ["DE", "updated"]]);
  assert.equal(forced.updated, 1);
  assert.equal(site.rows.find((r) => r.StdField === "DE")!.ExplanationUrl, site.links.get(`${FOLDER}/CONTOSO_DE_Set01.pdf`));
});

test("예전 자동 채움이 넣은 파일 주소(?web=1)는 응시자가 열 수 없어 같은 파일의 공유 링크로 바꾼다", async () => {
  const site = fakeSite([item("CONTOSO_DS_Set01.docx")]);
  await saveExplanationLink(site.http, "2027-2", "DS", file("CONTOSO_DS_Set01.docx").url);
  const r = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: await listExplanationLinks(site.http, "2027-2") });
  assert.deepEqual(r.rows.map((x) => [x.field, x.change]), [["DS", "relinked"]]);
  assert.equal(r.updated, 1);
  assert.match((await listExplanationLinks(site.http, "2027-2")).get("DS")!.url, SHARE);
});

test("공유 링크 응답이 조직 내 보기가 아니거나 익명이면 저장하지 않고 그 분야를 실패로 알린다", async () => {
  for (const share of [{ anonymous: true }, { kind: 3 }]) {
    const site = fakeSite([item("CONTOSO_DS_Set01.pdf")], {}, share);
    const r = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: new Map() });
    assert.equal(r.created, 0);
    assert.deepEqual(r.rows.map((x) => [x.field, x.change]), [["DS", "failed"]]);
    assert.match(r.failed[0].error, /조직 내 보기 링크가 아닌/);
    assert.equal(site.rows.length, 0);
    assert.match(folderSyncText(summarizeFolderSync(r)), /저장 실패 1건/);
  }
});

test("폴더 밖 경로로 돌아온 파일은 링크로 쓰지 않고 거른 이유를 남긴다", async () => {
  const site = fakeSite([item("CONTOSO_DS_Set01.docx", `${ROOT}/원천/2027-2`), item("CONTOSO_DE_Set01.docx")]);
  const listing = await listExplanationFolder(site.http, ROOT, ORIGIN, "2027-2");
  assert.deepEqual(listing.files.map((f) => f.name), ["CONTOSO_DE_Set01.docx"]);
  assert.equal(listing.rejected.length, 1);
  assert.match(listing.rejected[0].reason, /해설지 폴더 밖/);
});

test("폴더가 없으면(404) folderMissing으로 알리고 아무것도 쓰지 않는다. 다른 읽기 오류는 던진다", async () => {
  const missing = fakeSite("missing");
  const r = await syncExplanationLinksFromFolder(missing.http, { ...OPTS, current: new Map() });
  assert.equal(r.folderMissing, true);
  assert.equal(nonGet(missing.calls), 0);
  const denied = fakeSite(new Error("SharePoint HTTP 403: Access denied"));
  await assert.rejects(syncExplanationLinksFromFolder(denied.http, { ...OPTS, current: new Map() }), /403/);
});

test("분야 하나의 저장이 실패해도 나머지는 계속하고 실패를 알린다", async () => {
  const site = fakeSite([item("CONTOSO_DS_Set01.docx"), item("CONTOSO_DE_Set01.docx")]);
  const inner = site.http;
  const http: NoticeHttp = async (req) => {
    if (req.method === "POST" && /"Title":"2027-2\|DS"/.test(req.body ?? "")) throw new Error("SharePoint HTTP 500: SPDuplicateValuesFoundException");
    return inner(req);
  };
  const r = await syncExplanationLinksFromFolder(http, { ...OPTS, current: new Map() });
  assert.equal(r.created, 1);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].field, "DS");
  assert.match(r.failed[0].error, /먼저 바꿨습니다/);
});

test("요약 문구: 채움 · 여러 개 · 매칭 안 됨 · 읽기 실패를 알리고, 이미 있는 링크를 둔 것만이면 비운다", async () => {
  const site = fakeSite([item("CONTOSO_DS_Set01.docx"), item("CONTOSO_BA_Set01.docx"), item("CONTOSO_BA_Set02.docx"), item("메모.docx")]);
  const r = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: new Map() });
  const text = folderSyncText(summarizeFolderSync(r));
  assert.match(text, /폴더에서 링크 1건 채움/);
  assert.match(text, /파일이 여러 개라 채우지 않음: SW\(BA\)/);
  assert.match(text, /매칭 안 됨 1개/);
  assert.match(folderSyncText(summarizeFolderSync(null, "SharePoint HTTP 403")), /읽지 못해 있는 링크로 썼습니다.*403/);
  const none = { filled: 0, kept: 0, unmatched: 0, ambiguous: 0, ambiguousFields: [], failed: 0, folderMissing: false };
  assert.equal(folderSyncText(none), "");
  assert.equal(folderSyncText({ ...none, kept: 3 }), "", "한 번 채운 뒤 쓸 때마다 「유지」를 알리지 않는다");
  assert.match(folderSyncText({ ...none, folderMissing: true }), /폴더가 없어/);
});

const REAL = ["CONTOSO_BA_Set01_V3.0.docx", "CONTOSO_PM_Set01_V3.0.docx"];

test("실제 Contoso 해설지 파일명(_V3.0 꼬리, 내려받은 복사본의 「 (1)」)도 SW(BA)·PM으로 맞는다", () => {
  for (const [name, field] of [["CONTOSO_BA_Set01_V3.0.docx", "SW(BA)"], ["CONTOSO_PM_Set01_V3.0.docx", "PM"],
    ["CONTOSO_BA_Set01_V3.0 (1).docx", "SW(BA)"], ["CONTOSO_PM_Set01_V3.0 (1).docx", "PM"]] as const)
    assert.deepEqual(fieldOfExplanationFile(name), { field }, name);
  const scan = scanExplanationFiles(REAL.map((n) => file(n)));
  assert.deepEqual(scan.matched.map((m) => [m.field, m.file.name]), [["SW(BA)", REAL[0]], ["PM", REAL[1]]]);
  assert.equal(scan.ambiguous.length + scan.unmatched.length, 0);
  // 복사본 주소에는 공백이 %20으로, 괄호는 그대로 들어가고 주소 검사를 통과한다
  const copy = file("CONTOSO_BA_Set01_V3.0 (1).docx");
  assert.match(copy.url, /CONTOSO_BA_Set01_V3\.0%20\(1\)\.docx\?web=1$/);
});

test("원본과 복사본이 함께 있으면 어느 쪽인지 정하지 않고 여러 개로 보여 주고, 사람이 고른 파일을 파일 주소나 공유 링크로 알아본다", () => {
  const files = [file("CONTOSO_BA_Set01_V3.0 (1).docx"), file("CONTOSO_BA_Set01_V3.0.docx"), file(REAL[1])];
  const scan = scanExplanationFiles(files);
  assert.deepEqual(scan.matched.map((m) => m.field), ["PM"]);
  assert.equal(scan.ambiguous.length, 1);
  assert.equal(scan.ambiguous[0].field, "SW(BA)");
  assert.deepEqual(scan.ambiguous[0].files.map((f) => f.name), ["CONTOSO_BA_Set01_V3.0 (1).docx", "CONTOSO_BA_Set01_V3.0.docx"].sort((a, b) => a.localeCompare(b, "ko", { numeric: true })));
  const picked = scan.ambiguous[0].files[1];
  assert.equal(chosenFileOf(scan.ambiguous[0].files, picked.url), picked);
  assert.equal(chosenFileOf(scan.ambiguous[0].files, ""), undefined);
  assert.equal(chosenFileOf(scan.ambiguous[0].files, "https://manual.example.invalid/ba"), undefined);
  const shared = { ...picked, shareUrl: "https://example.invalid/:b:/s/Demo/ba" };
  assert.equal(chosenFileOf([scan.ambiguous[0].files[0], shared], shared.shareUrl), shared);
});

test("여러 개인 분야: 아직 안 골랐으면 채우지 않고 알리며, 사람이 고른 파일의 공유 링크를 저장하고 자동 채움은 그것을 덮지 않는다", async () => {
  const site = fakeSite([item("CONTOSO_BA_Set01_V3.0.docx"), item("CONTOSO_BA_Set02_V3.0.pdf"), item(REAL[1])]);
  const first = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: new Map() });
  assert.deepEqual(first.unresolved, ["SW(BA)"]);
  assert.equal(first.created, 1);
  const saved = await listExplanationLinks(site.http, "2027-2");
  assert.ok(!saved.has("SW(BA)"), "고르기 전에는 링크가 없다");
  assert.match(folderSyncText(summarizeFolderSync(first)), /파일이 여러 개라 채우지 않음: SW\(BA\)/);

  // 선택 목록은 이미 있는 링크만 읽고 만들지 않는다
  const choices = await loadFolderChoices(site.http, ROOT, ORIGIN, "2027-2");
  assert.deepEqual(choices.ambiguous.map((a) => a.field), ["SW(BA)"]);
  assert.ok(choices.ambiguous[0].files.every((f) => !f.shareUrl));
  assert.deepEqual([...site.links.keys()], [`${FOLDER}/${REAL[1]}`], "PM 것만 있다");

  // 사람이 Set02 파일을 고른다 → 그 파일의 조직 내 보기 링크를 만들어 저장
  const pick = choices.ambiguous[0].files.find((f) => f.name.includes("Set02"))!;
  assert.equal(await saveFileLink(site.http, ROOT, "2027-2", "SW(BA)", pick, saved.get("SW(BA)")), "created");
  const ba = String(site.rows.find((r) => r.StdField === "SW(BA)")!.ExplanationUrl);
  assert.equal(ba, site.links.get(pick.serverRelativePath));
  const after = await loadFolderChoices(site.http, ROOT, ORIGIN, "2027-2");
  assert.equal(chosenFileOf(after.ambiguous[0].files, ba)?.name, pick.name, "다시 열어도 고른 파일로 보인다");

  const before = nonGet(site.calls);
  const again = await syncExplanationLinksFromFolder(site.http, { ...OPTS, current: await listExplanationLinks(site.http, "2027-2") });
  assert.deepEqual(again.unresolved, []);
  assert.equal(again.created + again.updated, 0);
  assert.equal(nonGet(site.calls), before, "고른 뒤에는 아무것도 쓰지 않는다");
  assert.equal(site.rows.find((r) => r.StdField === "SW(BA)")!.ExplanationUrl, ba);
  assert.equal(folderSyncText(summarizeFolderSync(again)), "");
});

test("폴더 읽기만 하는 선택 목록: 폴더가 없으면 비어 있고, 쓰기는 하지 않는다", async () => {
  const site = fakeSite("missing");
  const c = await loadFolderChoices(site.http, ROOT, ORIGIN, "2027-2");
  assert.equal(c.folderMissing, true);
  assert.deepEqual(c.ambiguous, []);
  assert.ok(site.calls.every((x) => x.method === "GET"));
});

test("연도 폴더에 Contoso 해설지 PDF 47개를 차수 폴더 없이 두면 Set 번호로 차수를 정해 25 · 19 · 1 · 1 · 1개에 조직 내 보기 링크를 넣는다", async () => {
  const Y26 = `${ROOT}/해설지/2026`;
  const site = fakeSite("missing", { [Y26]: PDF_ROWS.map(([, , name]) => item(name, Y26)) });
  const r = await syncExplanationYearFromFolder(site.http, { root: ROOT, origin: ORIGIN, year: "2026" });
  assert.equal(r.folderMissing, false);
  assert.deepEqual(r.unmatched, []);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.rounds.map((x) => [x.roundKey, x.created, x.scan.ambiguous.length]), [["2026-1", 25, 0], ["2026-2", 19, 0], ["2026-3", 1, 0], ["2026-4", 1, 0], ["2026-5", 1, 0]]);
  assert.equal(r.created, 47);
  assert.equal(site.links.size, 47);
  assert.equal(new Set(site.rows.map((x) => x.ExplanationUrl)).size, 47);
  assert.deepEqual(site.rows.map((x) => x.Title).sort(), PDF_ROWS.map(([code, set]) => `2026-${Number(/\d+/.exec(set)![0])}|${EXPECTED_FIELD[code]}`).sort());
  const fileOf = (roundKey: string, field: string) => r.rounds.find((x) => x.roundKey === roundKey)!.rows.find((x) => x.field === field)!.file;
  assert.equal(fileOf("2026-1", "ERP(CO)"), "최종CONTOSO_ERP(CO)_Set01_V3.0.pdf");
  assert.equal(fileOf("2026-1", "ERP(SD)"), "최종CONTOSO_ERP(SD)_Set01_V3.0.pdf");
  assert.equal(fileOf("2026-2", "SW(WEB)"), "CONTOSO_SWE(WEB)_2차수_V3.1.pdf");
  assert.equal(fileOf("2026-2", "DBA(MSSQL)"), "CONTOSO_DBA(SQL Server)_Set02_V3.0.pdf");
  assert.equal(site.calls.filter((c) => c.uri.includes("GetFolder")).length, 7, "연도 폴더 · 해설지 맨 위 · 차수 폴더 다섯을 한 번씩만 읽는다");

  const before = nonGet(site.calls);
  const again = await syncExplanationYearFromFolder(site.http, { root: ROOT, origin: ORIGIN, year: "2026" });
  assert.equal(again.created + again.updated, 0);
  assert.equal(nonGet(site.calls), before, "한 번 더 눌러도 아무것도 쓰지 않는다");
});

test("연도 전체: 해설지 맨 위에 둔 파일은 링크하지 않고 자리를 알리며, 차수 폴더와 연도 폴더에 같은 분야가 있으면 사람이 고른다", async () => {
  const site = fakeSite([item("CONTOSO_DS_Set01.docx")], {
    [YEAR]: [item("CONTOSO_DS_Set02_V3.0.pdf", YEAR), item("CONTOSO_QA_Set01.pdf", YEAR), item("CONTOSO_QA_Set09.pdf", YEAR)],
    [TOP]: [item("CONTOSO_DE_Set01.pdf", TOP), item("읽어보기.txt", TOP)],
  });
  const r = await syncExplanationYearFromFolder(site.http, { root: ROOT, origin: ORIGIN, year: "2027" });
  assert.deepEqual(r.rounds.find((x) => x.roundKey === "2027-2")!.unresolved, ["DS"]);
  assert.deepEqual(r.rounds.find((x) => x.roundKey === "2027-1")!.rows.map((x) => [x.field, x.change]), [["QA", "created"]]);
  assert.equal(r.created, 1);
  assert.equal(r.unmatched.length, 2, "같은 파일은 차수마다 되풀이하지 않는다");
  assert.equal(r.unmatched[0].name, "CONTOSO_QA_Set09.pdf");
  assert.equal(r.unmatched[0].folder, YEAR);
  assert.match(r.unmatched[0].reason, /차수 9/);
  assert.deepEqual(r.unmatched[1], { name: "CONTOSO_DE_Set01.pdf", folder: TOP, reason: MISPLACED_REASON });
  assert.deepEqual(sharedPaths(site.calls), [`${YEAR}/CONTOSO_QA_Set01.pdf`]);
  assert.ok(!site.rows.some((x) => x.StdField === "DS" || x.StdField === "DE"));

  assert.equal((await syncExplanationYearFromFolder(fakeSite("missing").http, { root: ROOT, origin: ORIGIN, year: "2027" })).folderMissing, true);
  await assert.rejects(syncExplanationYearFromFolder(site.http, { root: ROOT, origin: ORIGIN, year: "../원천" }), /네 자리/);
});
