// J110 정오답 링크 파일 바꾸기: 이미 처리한 회차의 사람별 Monito 링크(monitoUrl)를 새 링크 파일(invitation_links 등) 값으로 바꾼다.
// 점수 · 검수 · AI 진단 문장은 건드리지 않는다. 바꾼 값은 실행 폴더의 monito-links-<uuid>.json(누적 전체 표)과
// CONTOSO_ValidationLogs의 MONITO_LINKS_REPLACED 기록으로 남기고, 회차를 읽을 때(sharepoint.ts readSnapshot) 가장 최근 표를 덮어쓴다.
// - 파일 여러 개를 한 번에 받는다. 파일 이름(분야 · 차수 · 온라인)으로 회차를 고른다. 오프라인 · 온라인 파일은 서로 다른 회차다
// - 같은 회차의 파일끼리 같은 이메일에 다른 링크가 있으면 「중복」으로 보이고 그 사람은 바꾸지 않는다
// - 누적: 이번 파일에 없는 사람은 직전에 바꾼 값(없으면 처음 링크)을 그대로 둔다 (mergeStoredLinks)
import { SITTING_OF_BASE, classifyMonito, sittingBatchKey, splitBatchKey } from "../engine/convert/standardNames.ts";
import { emailOf } from "../engine/convert/crSources.ts";
import { linkProblem } from "../engine/convert/linkRule.ts";

export const MONITO_LINKS_CODE = "MONITO_LINKS_REPLACED";
export const MONITO_LINKS_FILE = /^monito-links-[0-9a-f-]{36}\.json$/;
/** 머리줄을 찾는 행 수 (headerMatch.ts와 같은 폭) */
const HEADER_SCAN_ROWS = 20;

export interface LinkRow { email: string; url: string; file: string; row: number }
export interface LinkFileRead { name: string; rows: LinkRow[]; problems: string[]; error?: string }

/** 링크 파일 한 개의 행(readXlsxRows 결과)을 읽는다. 머리줄은 「이메일」 · 「URL」 칸으로 찾고 다른 열(이름 · 인증 코드 등)은 쓰지 않는다 */
export function readLinkRows(name: string, rows: readonly { row: number; cells: readonly string[] }[]): LinkFileRead {
  const headerAt = rows.slice(0, HEADER_SCAN_ROWS).findIndex((r) => r.cells.some((c) => c.trim() === "이메일") && r.cells.some((c) => c.trim() === "URL"));
  if (headerAt < 0) return { name, rows: [], problems: [], error: "머리줄(이메일 · URL)을 찾지 못했습니다. Monito 링크 파일인지 확인하세요." };
  const head = rows[headerAt].cells.map((c) => c.trim());
  const ei = head.indexOf("이메일");
  const ui = head.indexOf("URL");
  const out: LinkRow[] = [];
  const problems: string[] = [];
  for (const r of rows.slice(headerAt + 1)) {
    const email = emailOf(r.cells[ei] ?? "");
    const url = (r.cells[ui] ?? "").trim();
    if (!email && !url) continue;
    if (!email) { problems.push(`${name} ${r.row}행: 이메일이 비어 있습니다`); continue; }
    if (!url) { problems.push(`${name} ${r.row}행 ${email}: 링크가 비어 있습니다`); continue; }
    const bad = linkProblem(url);
    if (bad) { problems.push(`${name} ${r.row}행 ${email}: ${bad}`); continue; }
    out.push({ email, url, file: name, row: r.row });
  }
  return { name, rows: out, problems };
}

export interface LinkPerson { id: string; name: string; email: string; monitoUrl: string }
/** people가 null이면 아직 그 회차를 읽지 못한 것이다 (대조 · 저장하지 않는다) */
export interface LinkTarget { key: string; label: string; runId: string | null; people: readonly LinkPerson[] | null }

/** 파일 이름 → 넣을 회차. 이름이 Monito 링크 파일이 아니거나 이 차수의 회차가 아니면 이유 */
export function routeLinkFile(name: string, year: number, round: number, targets: readonly LinkTarget[]): { key: string } | { reason: string } {
  const found = classifyMonito(name, year);
  if (!found || found[0] !== "links") return { reason: "파일 이름이 Monito 링크 파일(…_invitation_links · …_result_links) 형식이 아닙니다" };
  const sitting = SITTING_OF_BASE.get(found[2]);
  if (!sitting) return { reason: "파일 이름의 차수를 알 수 없습니다" };
  if (sitting.round !== round) return { reason: `${sitting.round}차수 파일이라 이 회차(${round}차)에 넣지 않습니다` };
  const key = sittingBatchKey(sitting, year);
  if (targets.some((t) => t.key === key)) return { key };
  // 분야 구분 없는 옛 회차(「연도-차수」 하나)면 그 회차에 넣는다
  if (targets.length === 1 && splitBatchKey(targets[0].key)?.[2] === null) return { key: targets[0].key };
  return { reason: `이 차수에 ${found[1]}${sitting.online ? " 온라인" : ""} 회차가 없습니다` };
}

export interface LinkChange { id: string; name: string; email: string; from: string; to: string }
export interface LinkConflict { email: string; urls: { url: string; file: string }[] }
export interface BatchLinkPlan {
  key: string; label: string; runId: string | null; files: string[];
  changed: LinkChange[]; same: number;
  /** 파일에 없는 사람. 지금 링크(직전에 바꾼 값 또는 처음 링크)를 그대로 둔다 */
  missing: { id: string; name: string; email: string; current: string }[];
  /** 파일에는 있지만 이 회차 응시자가 아닌 이메일 */
  extra: string[];
  conflicts: LinkConflict[];
  /** 저장할 표(이메일 → 링크). 이 회차 응시자 가운데 파일에 한 링크로 있는 사람 전부 */
  links: Record<string, string>;
  /** 저장할 수 없는 이유 (처리 전 회차 등) */
  blocked?: string;
}
export interface LinkReplacePlan { batches: BatchLinkPlan[]; unrouted: { file: string; reason: string }[]; fileErrors: { file: string; error: string }[]; rowProblems: string[] }

/** 고른 파일 전체를 회차별로 합쳐 지금 링크와 대조한다 */
export function planLinkReplace(files: readonly LinkFileRead[], year: number, round: number, targets: readonly LinkTarget[]): LinkReplacePlan {
  const unrouted: LinkReplacePlan["unrouted"] = [];
  const fileErrors: LinkReplacePlan["fileErrors"] = [];
  const rowProblems: string[] = [];
  const byKey = new Map<string, LinkFileRead[]>();
  for (const f of files) {
    if (f.error) { fileErrors.push({ file: f.name, error: f.error }); continue; }
    const where = routeLinkFile(f.name, year, round, targets);
    if ("reason" in where) { unrouted.push({ file: f.name, reason: where.reason }); continue; }
    rowProblems.push(...f.problems);
    byKey.set(where.key, [...(byKey.get(where.key) ?? []), f]);
  }
  const batches = targets.filter((t) => byKey.has(t.key)).map((t): BatchLinkPlan => {
    const own = byKey.get(t.key)!;
    const seen = new Map<string, { url: string; file: string }[]>();
    for (const r of own.flatMap((f) => f.rows)) {
      const list = seen.get(r.email) ?? [];
      if (!list.some((x) => x.url === r.url)) list.push({ url: r.url, file: r.file });
      seen.set(r.email, list);
    }
    const conflicts = [...seen].filter(([, urls]) => urls.length > 1).map(([email, urls]) => ({ email, urls }));
    const plan: BatchLinkPlan = { key: t.key, label: t.label, runId: t.runId, files: own.map((f) => f.name), changed: [], same: 0, missing: [], extra: [], conflicts, links: {} };
    if (!t.runId) return { ...plan, blocked: "아직 처리하지 않은 회차라 바꿀 링크가 없습니다. 이 파일을 원천 자료에 함께 올려 처리하면 그 링크가 들어갑니다" };
    if (!t.people) return { ...plan, blocked: "이 회차의 결과를 아직 읽지 못했습니다. 잠시 뒤 파일을 다시 고르세요" };
    const people = new Set(t.people.map((p) => emailOf(p.email)));
    plan.extra = [...seen.keys()].filter((e) => !people.has(e));
    for (const p of t.people) {
      const email = emailOf(p.email);
      const urls = seen.get(email);
      if (!urls) { plan.missing.push({ id: p.id, name: p.name, email: p.email, current: p.monitoUrl }); continue; }
      if (urls.length > 1) continue;
      plan.links[email] = urls[0].url;
      if (urls[0].url === p.monitoUrl) plan.same += 1;
      else plan.changed.push({ id: p.id, name: p.name, email: p.email, from: p.monitoUrl, to: urls[0].url });
    }
    return plan;
  });
  return { batches, unrouted, fileErrors, rowProblems };
}

/** 누적: 직전 표 위에 이번 표를 덮는다. 이번에 없는 사람은 직전 값을 그대로 둔다 */
export function mergeStoredLinks(previous: Readonly<Record<string, string>> | null | undefined, next: Readonly<Record<string, string>>): Record<string, string> {
  return { ...(previous ?? {}), ...next };
}

/** 저장된 표를 응시자에게 덮는다 (이메일은 emailOf로 맞춘다) */
export function applyMonitoLinks<T extends { email: string; monitoUrl: string }>(candidates: readonly T[], links: Readonly<Record<string, string>> | null | undefined): T[] {
  if (!links) return [...candidates];
  return candidates.map((c) => {
    const url = Object.hasOwn(links, emailOf(c.email)) ? links[emailOf(c.email)] : undefined;
    return url && url !== c.monitoUrl ? { ...c, monitoUrl: url } : c;
  });
}

export interface MonitoLinksFile { batchKey: string; runId: string; links: Record<string, string>; sources: { name: string; sha256: string }[]; savedAt: string; savedBy: string }

/** 저장 파일을 읽어 검사한다. 회차 · 실행이 다르거나 링크가 받을 수 없는 주소면 던진다 */
export function parseMonitoLinksFile(value: unknown, batchKey: string, runId: string): MonitoLinksFile {
  const v = value as Partial<MonitoLinksFile> | null;
  if (!v || typeof v !== "object" || v.batchKey !== batchKey || v.runId !== runId) throw new Error("정오답 링크 바꾸기 파일의 회차 · 실행이 이 회차와 다릅니다.");
  if (!v.links || typeof v.links !== "object" || Array.isArray(v.links)) throw new Error("정오답 링크 바꾸기 파일에 링크 표가 없습니다.");
  for (const [email, url] of Object.entries(v.links)) {
    if (typeof url !== "string" || linkProblem(url)) throw new Error(`정오답 링크 바꾸기 파일의 ${email} 링크가 올바르지 않습니다.`);
  }
  return { batchKey, runId, links: v.links as Record<string, string>, sources: Array.isArray(v.sources) ? v.sources : [],
    savedAt: typeof v.savedAt === "string" ? v.savedAt : "", savedBy: typeof v.savedBy === "string" ? v.savedBy : "" };
}

/** ValidationLogs 행 가운데 가장 최근(가장 큰 Id) MONITO_LINKS_REPLACED 기록의 파일 이름. 없으면 null */
export function latestMonitoLinksFile(rows: readonly Record<string, unknown>[], runId: string): string | null {
  let best: { id: number; file: string } | null = null;
  for (const r of rows) {
    const id = r.Id ?? r.ID;
    if (r.Code !== MONITO_LINKS_CODE || r.RunId !== runId || typeof id !== "number") continue;
    let file: unknown;
    try { file = (JSON.parse(String(r.Detail)) as { file?: unknown }).file; } catch { continue; }
    if (typeof file !== "string" || !MONITO_LINKS_FILE.test(file)) continue;
    if (!best || id > best.id) best = { id, file };
  }
  return best?.file ?? null;
}
