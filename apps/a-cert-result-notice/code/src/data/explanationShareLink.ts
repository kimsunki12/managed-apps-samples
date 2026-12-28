// 해설지 파일 하나의 조직 내 보기 공유 링크 (결정기록 C7). 응시자는 해설지 라이브러리 권한이 없어 파일 주소(?web=1)를 열 수 없으므로 메일에는 이 링크를 넣는다
// SharePoint REST: POST …/GetFileByServerRelativePath(decodedurl='…')/ListItemAllFields/ShareLink
//   settings.linkKind 2(조직 내 보기) · allowAnonymousAccess false · role 1(보기). 이미 있으면 같은 링크를 돌려준다 (Contoso에서 PDF 47개에 같은 본문으로 만들었다)
//   - 응답이 조직 내 보기(LinkKind 2)가 아니거나 익명 접근이면 쓰지 않고 던진다 (익명 링크는 쓰지 않는다)
//   - 해설지 연도 · 차수 폴더 바로 아래 PDF · Word가 아니면 부르기 전에 던진다 (원천 · 결과지 · 다른 라이브러리 파일의 권한을 바꾸지 않게 한다)
import { isExplanationFilePath } from "../domain/explanationFolder.ts";
import { normalizeExplanationUrl } from "../domain/explanationLinks.ts";
import type { Row } from "../domain/noticePlan.ts";
import type { NoticeHttp } from "./noticeWriter.ts";

const ORG_VIEW = 2;
const literal = (v: string) => `'${v.replaceAll("'", "''")}'`;
const HEADERS = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };

/** ShareLink 요청 본문. createLink가 false면 만들지 않고 있는 링크만 돌려받는다 */
export function shareLinkBody(createLink: boolean): string {
  return JSON.stringify({ request: { createLink, settings: {
    linkKind: ORG_VIEW, allowAnonymousAccess: false, role: 1, expiration: null, restrictShareMembership: false,
    updatePassword: false, password: "", description: "", applicationLink: false, limitUseToApplication: false,
  } } });
}

/** 대소문자를 가리지 않고 키 하나를 읽는다 (sharingLinkInfo · SharingLinkInfo) */
function field(row: unknown, key: string): unknown {
  if (!row || typeof row !== "object") return undefined;
  const hit = Object.keys(row).find((k) => k.toLowerCase() === key.toLowerCase());
  return hit === undefined ? undefined : (row as Row)[hit];
}

/** ShareLink 응답 → 조직 내 보기 링크. 링크가 없으면 undefined, 조직 내 보기가 아니거나 익명이면 던진다 */
export function orgViewLinkOfResponse(response: Row): string | undefined {
  const info = field(response, "sharingLinkInfo");
  const url = String(field(info, "Url") ?? "").trim();
  if (!url) return undefined;
  const kind = Number(field(info, "LinkKind"));
  const anonymous = field(info, "AllowsAnonymousAccess") === true;
  if (kind !== ORG_VIEW || anonymous)
    throw new Error(`조직 내 보기 링크가 아닌 링크(종류 ${Number.isFinite(kind) ? kind : "모름"}${anonymous ? " · 익명 접근" : ""})가 돌아와 쓰지 않았습니다`);
  return normalizeExplanationUrl(url);
}

async function shareLinkRequest(http: NoticeHttp, root: string, path: string, createLink: boolean): Promise<Row> {
  if (!isExplanationFilePath(root, path)) throw new Error(`해설지 폴더(해설지/<연도> 또는 해설지/<연도-차수>) 바로 아래 PDF · Word가 아니라 공유 링크를 만들지 않았습니다: ${path}`);
  return http({ method: "POST", uri: `_api/web/GetFileByServerRelativePath(decodedurl=${literal(path)})/ListItemAllFields/ShareLink`, headers: HEADERS, body: shareLinkBody(createLink) });
}

/** 파일의 조직 내 보기 링크. 없으면 만들고, 있으면 그 링크를 돌려준다. 만들지 못하면 던진다 */
export async function orgViewLinkOf(http: NoticeHttp, root: string, path: string): Promise<string> {
  const url = orgViewLinkOfResponse(await shareLinkRequest(http, root, path, true));
  if (!url) throw new Error("공유 링크 응답에 주소가 없습니다");
  return url;
}

/** 이미 있는 조직 내 보기 링크 (만들지 않는다). 없거나 읽지 못하면 undefined. 여러 개인 분야에서 사람이 고른 파일을 알아보는 데만 쓴다 */
export async function existingOrgViewLinkOf(http: NoticeHttp, root: string, path: string): Promise<string | undefined> {
  try {
    return orgViewLinkOfResponse(await shareLinkRequest(http, root, path, false));
  } catch {
    return undefined;
  }
}
