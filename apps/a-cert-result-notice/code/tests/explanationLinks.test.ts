// 해설지 링크 (차수·기술분야별): 주소 검사, 목록 읽기·쓰기, 메일 본문 자리 치환, 대상자 비교 열
import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPLANATION_PLACEHOLDER, explanationKey, normalizeExplanationUrl, roundKeyOf } from "../src/domain/explanationLinks.ts";
import { listExplanationLinks, saveExplanationLink } from "../src/data/explanationLinkStore.ts";
import { explanationValue, noticeBodyHtml, renderNoticeMail, NOTICE_LABELS } from "../src/domain/noticeMail.ts";
import { planRecipients, type Row } from "../src/domain/noticePlan.ts";
import type { NoticeHttp } from "../src/data/noticeWriter.ts";

test("차수 키와 목록 Title", () => {
  assert.equal(roundKeyOf({ year: 2026, round: 1 }), "2026-1");
  assert.equal(explanationKey("2026-1", "SW(WEB)"), "2026-1|SW(WEB)");
});

test("DNS 레이블 63자 초과·잘못된 문자 호스트는 받지 않는다 (Codex 재리뷰 077120c)", () => {
  assert.throws(() => normalizeExplanationUrl("https://" + "a".repeat(64) + ".sharepoint.com/sites/HR"));
  assert.throws(() => normalizeExplanationUrl("https://-contoso.sharepoint.com"));
  assert.throws(() => normalizeExplanationUrl("https://contoso_.sharepoint.com"));
  assert.throws(() => normalizeExplanationUrl("https://" + "a.".repeat(127) + "com"));
  assert.equal(normalizeExplanationUrl("https://" + "a".repeat(63) + ".sharepoint.com/x"), "https://" + "a".repeat(63) + ".sharepoint.com/x");
  assert.equal(normalizeExplanationUrl("https://콘토소.kr/해설"), "https://xn--9l4b95wcwb.kr/%ED%95%B4%EC%84%A4");
});

/** 메모리 목록. Title 고유, ETag는 행 버전 */
function fakeList() {
  const rows: Row[] = [];
  let next = 1;
  const http: NoticeHttp = async (req) => {
    const m = /items(?:\((\d+)\))?(?:\?(.*))?$/.exec(req.uri)!;
    if (req.method === "GET") {
      const rk = /RoundKey eq '(.*)'/.exec(decodeURIComponent(m[2] ?? ""))?.[1];
      return { value: rows.filter((r) => r.RoundKey === rk).map((r) => ({ ...r, "odata.etag": `"${r.v}"` })) };
    }
    const op = req.headers["X-HTTP-Method"];
    if (!m[1]) {
      const body = JSON.parse(req.body!) as Row;
      if (rows.some((r) => r.Title === body.Title)) throw new Error("SharePoint HTTP 500: SPDuplicateValuesFoundException 중복된 값");
      rows.push({ ...body, Id: next++, v: 1 });
      return {};
    }
    const i = rows.findIndex((r) => r.Id === Number(m[1]));
    if (req.headers["IF-MATCH"] !== "*" && req.headers["IF-MATCH"] !== `"${rows[i].v}"`) throw new Error("SharePoint HTTP 412: 요청 ETag 값");
    if (op === "DELETE") rows.splice(i, 1);
    else Object.assign(rows[i], JSON.parse(req.body!), { v: Number(rows[i].v) + 1 });
    return {};
  };
  return { rows, http };
}

test("링크를 넣고·고치고·지운다, 다른 곳에서 먼저 바꿨으면 멈춘다", async () => {
  const { rows, http } = fakeList();
  assert.equal(await saveExplanationLink(http, "2026-1", "Cloud", "https://contoso.sharepoint.com/a"), "created");
  assert.deepEqual([rows[0].Title, rows[0].RoundKey, rows[0].StdField, rows[0].ExplanationUrl], ["2026-1|Cloud", "2026-1", "Cloud", "https://contoso.sharepoint.com/a"]);
  let links = await listExplanationLinks(http, "2026-1");
  assert.equal(links.get("Cloud")?.url, "https://contoso.sharepoint.com/a");
  assert.equal((await listExplanationLinks(http, "2026-2")).size, 0);
  assert.equal(await saveExplanationLink(http, "2026-1", "Cloud", "https://contoso.sharepoint.com/a", links.get("Cloud")), "unchanged");
  assert.equal(await saveExplanationLink(http, "2026-1", "Cloud", " https://contoso.sharepoint.com/b ", links.get("Cloud")), "updated");
  // 읽은 뒤(버전 1) 바뀌었으면(버전 2) 412 → 다시 읽으라는 안내
  await assert.rejects(saveExplanationLink(http, "2026-1", "Cloud", "https://contoso.sharepoint.com/c", links.get("Cloud")), /다시 읽은 뒤/);
  // 같은 키를 새로 만들려 하면 중복 → 같은 안내
  await assert.rejects(saveExplanationLink(http, "2026-1", "Cloud", "https://contoso.sharepoint.com/c"), /다시 읽은 뒤/);
  await assert.rejects(saveExplanationLink(http, "2026-1", "AA", "http://x.com"), /https/);
  links = await listExplanationLinks(http, "2026-1");
  assert.equal(await saveExplanationLink(http, "2026-1", "Cloud", "", links.get("Cloud")), "deleted");
  assert.equal(rows.length, 0);
  assert.equal(await saveExplanationLink(http, "2026-1", "Cloud", ""), "unchanged");
});

test("본문 버튼을 {{ExplanationUrl}} 자리로 두면 대상자 값으로 바뀐다 (흐름 H6과 같은 치환)", () => {
  const body = noticeBodyHtml(2026, { ExplanationUrl: EXPLANATION_PLACEHOLDER });
  assert.ok(body.includes(`href="${EXPLANATION_PLACEHOLDER}"`));
  const value = explanationValue("https://contoso.sharepoint.com/:f:/s/HR?e=a&d=1");
  assert.equal(value, "https://contoso.sharepoint.com/:f:/s/HR?e=a&amp;d=1");
  const html = renderNoticeMail(body, "가", NOTICE_LABELS, ["", "", "", "", ""], { ExplanationUrl: value });
  assert.ok(html.includes(`href="${value}"`));
  assert.ok(!html.includes("{{"));
});

test("ExplanationUrl이 바뀌면 대기 대상자를 고친다", () => {
  const existing = [{ id: 1, employeeId: "E1", sendStatus: "대기", fields: { Title: "가", RecipientEmail: "a@x", ExplanationUrl: "" } as Row }];
  const same = planRecipients("C", existing, [{ employeeId: "E1", fields: { Title: "가", RecipientEmail: "a@x", ExplanationUrl: "" } }]);
  assert.equal(same[0].kind, "skip");
  const changed = planRecipients("C", existing, [{ employeeId: "E1", fields: { Title: "가", RecipientEmail: "a@x", ExplanationUrl: "https://contoso.sharepoint.com/a" } }]);
  assert.equal(changed[0].kind, "update");
});
