// 해설지 링크 목록 일괄 등록 (결정기록 J71). 목록에 나온 차수들의 지금 링크를 읽고, 계획(planExplanationImport)대로 넣거나 고친다.
// 한 줄씩 saveExplanationLink로 저장한다: 읽은 뒤 다른 곳에서 바꾼 줄은 ETag로 멈추고(그 줄만 실패), 나머지 줄은 계속 저장한다.
// 목록에 없는 분야의 링크는 지우지 않는다. 커넥터 호출(http)을 받아서 쓴다 (noticeLists.ts가 붙인다)
import type { ImportRow } from "../domain/explanationLinkList.ts";
import { listExplanationLinks, saveExplanationLink, type ExplanationLink } from "./explanationLinkStore.ts";
import type { NoticeHttp } from "./noticeWriter.ts";

export type LinksByRound = Map<string, Map<string, ExplanationLink>>;

/** 차수 키들의 지금 링크 (차수 키 → 분야 → 링크). 목록이 없으면 ExplanationListMissingError */
export async function loadLinksForRounds(http: NoticeHttp, roundKeys: readonly string[]): Promise<LinksByRound> {
  const byRound: LinksByRound = new Map();
  for (const key of new Set(roundKeys)) byRound.set(key, await listExplanationLinks(http, key));
  return byRound;
}

export interface ImportFailure { roundKey: string; field: string; reason: string }
export interface ImportResult { created: number; updated: number; unchanged: number; failed: ImportFailure[] }

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 계획한 줄을 저장한다. current는 계획을 세울 때 읽은 링크(ETag 포함) */
export async function applyExplanationImport(http: NoticeHttp, rows: readonly ImportRow[], current: ReadonlyMap<string, ReadonlyMap<string, ExplanationLink>>): Promise<ImportResult> {
  const result: ImportResult = { created: 0, updated: 0, unchanged: 0, failed: [] };
  for (const row of rows) {
    try {
      const done = await saveExplanationLink(http, row.roundKey, row.field, row.url, current.get(row.roundKey)?.get(row.field));
      if (done === "created" || done === "updated" || done === "unchanged") result[done] += 1;
    } catch (e) {
      result.failed.push({ roundKey: row.roundKey, field: row.field, reason: messageOf(e) });
    }
  }
  return result;
}
