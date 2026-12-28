// 해설지 링크 목록 [HR] Explanation Links가 SharePoint에 없을 때(HTTP 404)의 처리
// 목록 없음(404)과 그 밖의 오류(409·412·500 등)를 구분한다. 후자는 지금처럼 원문 오류로 드러나야 한다
// 가짜 http로 오류 경로를 재현한다. 상태 코드가 붙은 오류는 실제 noticePlan.unwrapResponse로 만들어 noticeLists.ts의 http와 같은 모양으로 맞춘다 (SharePoint에는 연결하지 않는다)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EXPLANATION_LIST_MISSING_MESSAGE, EXPLANATION_TITLE, ExplanationListMissingError, isExplanationListMissing, isListMissingFailure,
  listExplanationLinks, listExplanationLinksForWrite, saveExplanationLink,
} from "../src/data/explanationLinkStore.ts";
import { unwrapResponse, type Row } from "../src/domain/noticePlan.ts";
import type { NoticeHttp } from "../src/data/noticeWriter.ts";
import { clipText } from "../src/domain/operationsStatus.ts";

/** 요청을 모두 적어 두고, 상태 코드 봉투를 실제 unwrapResponse로 풀어 던지게 하는 http */
function envelopeHttp(statusCode: number, body: unknown) {
  const calls: { method: string; uri: string }[] = [];
  const http: NoticeHttp = async (req) => { calls.push({ method: req.method, uri: req.uri }); return unwrapResponse({ statusCode, body }); };
  return { http, calls };
}
/** 커넥터 자체가 실패로 돌려준 경우. noticeLists.ts의 http가 「SharePoint: <메시지>」로 던지는 모양 */
const connectorFailure = (message: string): NoticeHttp => async () => { throw new Error(`SharePoint: ${message}`); };

const LIST_404_BODY = { error: { code: "-1, System.ArgumentException", message: { lang: "en-US", value: `List '${EXPLANATION_TITLE}' does not exist at site with URL 'https://site.invalid/sites/hr'.` } } };

test("목록이 없으면(HTTP 404) 읽기가 「목록 없음」 오류로 실패하고, 어떤 목록이 없는지 알린다", async () => {
  const { http, calls } = envelopeHttp(404, LIST_404_BODY);
  await assert.rejects(listExplanationLinks(http, "2026-1"), (e: unknown) => {
    assert.ok(isExplanationListMissing(e));
    assert.ok(e instanceof ExplanationListMissingError);
    assert.equal((e as Error).message, EXPLANATION_LIST_MISSING_MESSAGE);
    assert.ok((e as Error).message.includes(EXPLANATION_TITLE), "없는 목록 이름");
    assert.match((e as Error).message, /404/);
    assert.match(((e as Error).cause as Error).message, /^SharePoint HTTP 404:/, "원래 오류는 cause에 남는다");
    return true;
  });
  assert.deepEqual(calls.map((c) => c.method), ["GET"], "읽기 한 번뿐");
});

test("상태 코드가 404면 본문이 무엇이든 목록 없음이다 (본문 문구는 보지 않는다)", async () => {
  for (const body of ["<html>Not Found</html>", "", { error: "x" }, LIST_404_BODY]) {
    await assert.rejects(listExplanationLinks(envelopeHttp(404, body).http, "2026-1"), (e: unknown) => isExplanationListMissing(e));
  }
});

test("그 밖의 오류(400·401·403·409·412·429·500·503)는 목록 없음으로 바꾸지 않고 원문 오류 그대로 던진다", async () => {
  for (const status of [400, 401, 403, 409, 412, 429, 500, 503]) {
    const { http } = envelopeHttp(status, { error: `status ${status}` });
    await assert.rejects(listExplanationLinks(http, "2026-1"), (e: unknown) => {
      assert.ok(!isExplanationListMissing(e), `HTTP ${status}`);
      assert.match((e as Error).message, new RegExp(`^SharePoint HTTP ${status}:`));
      return true;
    });
  }
});

test("열이 없다는 500(목록은 있음)은 문구에 does not exist가 있어도 목록 없음이 아니다", async () => {
  const body = { error: { message: { value: "Column 'RoundKey' does not exist. It may have been deleted by another user." } } };
  await assert.rejects(listExplanationLinks(envelopeHttp(500, body).http, "2026-1"), (e: unknown) => {
    assert.ok(!isExplanationListMissing(e));
    assert.match((e as Error).message, /^SharePoint HTTP 500:/);
    return true;
  });
});

test("커넥터가 상태 코드 없이 실패로 돌려준 경우: 404이거나 목록이 없다는 문구일 때만 목록 없음이다", async () => {
  const missing = [
    "Request failed with status 404",
    `List '${EXPLANATION_TITLE}' does not exist at site with URL 'https://site.invalid/sites/hr'.`,
    `'${EXPLANATION_TITLE}' 목록이 사이트에 없습니다.`,
  ];
  for (const message of missing) {
    await assert.rejects(listExplanationLinks(connectorFailure(message), "2026-1"), (e: unknown) => isExplanationListMissing(e), message);
  }
  const others = [
    "커넥터 요청 실패",
    "Column 'RoundKey' does not exist. It may have been deleted by another user.",
    "The field or property 'RoundKey' does not exist.",
    "'RoundKey' 필드 또는 속성이 존재하지 않습니다.",
    "Request failed with status 4040",
    "Forbidden",
  ];
  for (const message of others) {
    await assert.rejects(listExplanationLinks(connectorFailure(message), "2026-1"), (e: unknown) => {
      assert.ok(!isExplanationListMissing(e), message);
      assert.equal((e as Error).message, `SharePoint: ${message}`);
      return true;
    });
  }
});

test("isListMissingFailure · isExplanationListMissing는 오류가 아닌 값이나 다른 모듈에서 만든 오류도 안전하게 판정한다", () => {
  assert.equal(isListMissingFailure(undefined), false);
  assert.equal(isListMissingFailure(null), false);
  assert.equal(isListMissingFailure("SharePoint HTTP 404: x"), true);
  assert.equal(isListMissingFailure(new Error("SharePoint HTTP 409: x")), false);
  assert.equal(isExplanationListMissing(undefined), false);
  assert.equal(isExplanationListMissing(null), false);
  assert.equal(isExplanationListMissing("ExplanationListMissingError"), false);
  assert.equal(isExplanationListMissing(new Error("SharePoint HTTP 404: x")), false);
  // 시험 하네스처럼 다른 영역(realm)에서 만든 오류는 instanceof로 알 수 없으므로 이름으로 알아본다
  assert.equal(isExplanationListMissing({ name: "ExplanationListMissingError", message: "x" }), true);
});

test("목록 없음 문구는 운영 현황의 오류 줄(200자까지)에 잘리지 않고 들어간다", () => {
  assert.ok(EXPLANATION_LIST_MISSING_MESSAGE.length <= 200, String(EXPLANATION_LIST_MISSING_MESSAGE.length));
  assert.equal(clipText(EXPLANATION_LIST_MISSING_MESSAGE, 200), EXPLANATION_LIST_MISSING_MESSAGE);
});

test("안내 목록 쓰기용 읽기: 목록이 없으면 아무것도 쓰지 않았다는 이유와 함께 멈추고, 요청은 읽기 한 번뿐이다", async () => {
  const { http, calls } = envelopeHttp(404, LIST_404_BODY);
  await assert.rejects(listExplanationLinksForWrite(http, "2026-1"), (e: unknown) => {
    assert.ok(isExplanationListMissing(e));
    const message = (e as Error).message;
    assert.match(message, /아무것도 쓰지 않았습니다/);
    assert.match(message, /해설지 보기/);
    assert.ok(message.includes(EXPLANATION_TITLE));
    assert.match(message, /사이트 주소/);
    return true;
  });
  assert.deepEqual(calls.map((c) => c.method), ["GET"]);
});

test("안내 목록 쓰기용 읽기: 그 밖의 오류는 원문 그대로 던진다 (목록 없음으로 바꾸지 않는다)", async () => {
  for (const status of [409, 412, 500]) {
    await assert.rejects(listExplanationLinksForWrite(envelopeHttp(status, {}).http, "2026-1"), (e: unknown) => {
      assert.ok(!isExplanationListMissing(e), `HTTP ${status}`);
      assert.match((e as Error).message, new RegExp(`^SharePoint HTTP ${status}:`));
      return true;
    });
  }
});

test("안내 목록 쓰기용 읽기: 목록은 있는데 링크가 하나도 없으면 막지 않는다 (그 수는 쓰기 결과로 알린다)", async () => {
  const http: NoticeHttp = async () => ({ value: [] });
  const empty = await listExplanationLinksForWrite(http, "2026-1");
  assert.equal(empty.size, 0);
  const some: NoticeHttp = async () => ({ value: [{ Id: 7, StdField: "Cloud", ExplanationUrl: "https://contoso.sharepoint.com/a", "odata.etag": '"3"' } as Row] });
  const links = await listExplanationLinksForWrite(some, "2026-1");
  assert.equal(links.get("Cloud")?.url, "https://contoso.sharepoint.com/a");
});

test("링크 저장 중의 404는 목록 없음으로 바꾸지 않는다 (행이 없다는 뜻일 수도 있다). 화면은 저장 뒤 다시 읽어 목록 없음을 알아본다", async () => {
  const { http } = envelopeHttp(404, LIST_404_BODY);
  await assert.rejects(saveExplanationLink(http, "2026-1", "Cloud", "https://contoso.sharepoint.com/a"), (e: unknown) => {
    assert.ok(!isExplanationListMissing(e));
    assert.match((e as Error).message, /^SharePoint HTTP 404:/);
    return true;
  });
});
