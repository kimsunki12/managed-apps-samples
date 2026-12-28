// ─────────────────────────────────────────────────────────────────────────────
// STU IQ · wiki 데이터 레이어
//
//  읽기: SharePoint › KoreaMWSTU › Shared Documents › 999.ABS_STU_IQ › wiki/companies/
//
//  ⚠ 이 커넥션은 폴더 목록(ListRootFolderV2 / ListFolderV2)을 주지 않는다
//     ("not implemented"). 그래서 회사가 몇 곳 있는지 앱이 스스로 알아낼 수 없다.
//     대신 `wiki/companies/_index.json` 한 장을 읽어 목록을 얻는다.
//     색인은 파이프라인이 문서를 만들 때 함께 갱신한다.
//
//  회사 문서는 마커로 네 구역이 나뉘어 있다.
//     <!-- stuiq:company:start -->  …  <!-- stuiq:company:end -->
//     stuiq:msstatus · stuiq:activity · stuiq:footnote
//  마커 밖에는 사람이 적은 글이 있으므로 앱도 그 부분은 건드리지 않는다.
//
//  모든 커넥터 응답은 신뢰할 수 없는 데이터(untrusted)로 취급한다.
// ─────────────────────────────────────────────────────────────────────────────
import { SharePointService } from "../../generated";
import { SITE, PROJECT_PATH, fileText } from "./stuiq";
import { isDemoMode } from "./demo";
import { demoCompanyIndex, demoCompanyMarkdown } from "./demo-data";

const WIKI_DIR = `${PROJECT_PATH}/wiki/companies`;
const INDEX_PATH = `${WIKI_DIR}/_index.json`;

// ── 타입 ────────────────────────────────────────────────────────────────────

/** `_index.json` 의 한 줄. 문서를 열지 않고도 목록을 그릴 수 있는 만큼만 담는다. */
export interface CompanyIndexRow {
  file: string;
  /** 사전(abs_account_meta.py)의 열쇠. 문서를 여는 이름이자 유일한 식별자. */
  child_account: string;
  /** 그룹 대표 이름. 계열사끼리 같다 — 이 회사의 이름이 아니다. */
  parent_account: string;
  /** 그룹 번호. 계열사끼리 같으므로 식별자로 쓰면 안 된다. */
  tpid: string;
  atu: string;
  segment: string;
  /** Account Activities 줄 수. 목록 옆 숫자. */
  activity: number;
  /** 가장 최근 활동 날짜. 없으면 null. */
  latest: string | null;
  updated: string;
  size: number;
}

/** 기업 정보 구역의 한 소제목(계정 · 세그먼트 · 담당 · 테넌트)과 그 표. */
export interface InfoGroup {
  title: string;
  rows: { k: string; v: string }[];
}

/** Account Activities 한 덩어리. */
export interface ActivityItem {
  date: string;
  /** 메일 · 회의 · 현황 갱신 */
  kind: string;
  title: string;
  body: string;
  /** 본문이 참조한 Footnote 번호들. */
  refs: string[];
}

export interface FootnoteItem {
  n: string;
  text: string;
  /** 중복을 막는 열쇠(messageId · meetingId). 화면에는 내지 않는다. */
  key: string | null;
}

/** Current Status 구역을 뜻 단위로 쪼갠 것. */
export interface StatusBlock {
  /** 맨 윗줄 "*2026-08-28 기준 · 최근 1개월 자료 4건*" */
  asOf: string;
  /** 제품별 현황. label 이 제품 이름. */
  products: { label: string; text: string; refs: string[] }[];
  next: string | null;
  risk: string | null;
  /** 한 달이 지났어도 계속 알아야 하는 것. */
  context: string[];
}

export interface CompanyDoc {
  childAccount: string;
  parentAccount: string;
  tpid: string;
  updated: string;
  info: InfoGroup[];
  status: StatusBlock;
  activity: ActivityItem[];
  footnotes: FootnoteItem[];
  /** 파서가 놓쳤을 때를 대비한 원문. 화면에 "원문 보기"로 낼 수 있다. */
  raw: string;
}

// ── 읽기 ────────────────────────────────────────────────────────────────────

function briefError(e: unknown): string {
  if (e == null) return "알 수 없는 오류";
  if (typeof e === "string") return e.slice(0, 300);
  if (e instanceof Error) return e.message.slice(0, 300);
  try {
    return JSON.stringify(e).slice(0, 300);
  } catch {
    return String(e).slice(0, 300);
  }
}

/**
 * 커넥터가 파일을 어떤 모양으로 주든 글자로 만든다.
 *
 * ⚠ `.md` 원문은 **바이트 배열**로 오는 일이 잦다(2026-08-26 실측).
 *    그걸 그대로 두면 마커를 못 찾아 화면이 통째로 빈다.
 *    `stuiq.ts` 의 `fileText` 가 배열 · base64 · `{$content}` 를 모두 처리하므로
 *    여기서 다시 만들지 않고 그것을 쓴다.
 */
async function readText(path: string, label: string): Promise<string> {
  const r = await SharePointService.GetFileContentByPath(SITE, path, true);
  if (!r.success) {
    console.error(`GetFileContentByPath 실패 (${label})`, r.error);
    throw new Error(`${label} 읽기 실패 · ${briefError(r.error)}`);
  }
  if (r.data == null) throw new Error(`${label} 내용이 비어 있습니다.`);
  const text = fileText(r.data);
  if (!text.trim()) throw new Error(`${label} 내용이 비어 있습니다.`);
  return text;
}

/** 회사 목록. 폴더를 훑지 않고 색인 한 장만 읽는다. */
export async function loadCompanyIndex(): Promise<CompanyIndexRow[]> {
  // 데모: 가짜 색인을 돌려준다. SharePoint 를 부르지 않는다.
  if (isDemoMode()) return demoCompanyIndex();
  const text = await readText(INDEX_PATH, "회사 색인");
  let parsed: unknown;
  try {
    // BOM 이 붙어 오면 JSON.parse 가 죽는다.
    parsed = JSON.parse(text.replace(/^\uFEFF/, "").trim());
  } catch {
    throw new Error("회사 색인이 JSON 이 아닙니다.");
  }
  const o = parsed as { companies?: unknown };
  if (!Array.isArray(o?.companies)) return [];
  return (o.companies as CompanyIndexRow[]).filter(
    (c) => typeof c?.child_account === "string" && c.child_account.length > 0,
  );
}

/** 회사 문서 하나를 읽어 구역별로 쪼갠다. */
export async function loadCompanyDoc(file: string): Promise<CompanyDoc> {
  // 데모: 가짜 마크다운을 **실제 파서에 그대로 먹인다**(우회하지 않는다).
  if (isDemoMode()) return parseCompanyDoc(demoCompanyMarkdown(file));
  const safe = (file ?? "").trim().replace(/^\/+/, "");
  if (!safe) throw new Error("문서 이름이 비어 있습니다.");
  if (safe.includes("..") || safe.includes("/")) {
    throw new Error("문서 이름이 올바르지 않습니다.");
  }
  const text = await readText(`${WIKI_DIR}/${safe}`, "회사 문서");
  return parseCompanyDoc(text);
}

// ── 파서 ────────────────────────────────────────────────────────────────────

function section(text: string, key: string): string {
  const re = new RegExp(
    `<!--\\s*stuiq:${key}:start\\s*-->([\\s\\S]*?)<!--\\s*stuiq:${key}:end\\s*-->`,
  );
  const m = text.match(re);
  return m ? m[1].trim() : "";
}

function metaBlock(text: string): Record<string, string> {
  const m = text.match(/<!--\s*stuiq:meta([\s\S]*?)-->/);
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].trim().split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** 본문에서 `[^3]` 같은 참조 번호를 뽑는다. */
function refsOf(s: string): string[] {
  return [...s.matchAll(/\[\^(\d+)\]/g)].map((m) => m[1]);
}

/** `*(비어 있음)*` 처럼 값이 없다는 표시는 빈 문자열로 돌려준다. */
function cellValue(s: string): string {
  const t = s.trim();
  return /^\*\(비어 있음\)\*$/.test(t) ? "" : t;
}

/** 기업 정보 — `### 소제목` + 마크다운 2열 표. */
function parseInfo(md: string): InfoGroup[] {
  const groups: InfoGroup[] = [];
  let cur: InfoGroup | null = null;
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("###")) {
      cur = { title: line.replace(/^#+\s*/, ""), rows: [] };
      groups.push(cur);
      continue;
    }
    if (!cur || !line.startsWith("|")) continue;
    const cells = line.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    // 구분선(|---|---|)과 빈 머리행(| | |)은 건너뛴다
    if (cells.every((c) => /^-*$/.test(c))) continue;
    if (cells.length < 2 || !cells[0]) continue;
    if (/^역할$/.test(cells[0])) continue;
    cur.rows.push({ k: cells[0], v: cellValue(cells[1]) });
  }
  return groups.filter((g) => g.rows.length > 0);
}

/** Current Status — 제품별 현황 · 다음 · 위험 · 이어온 맥락. */
function parseStatus(md: string): StatusBlock {
  const out: StatusBlock = { asOf: "", products: [], next: null, risk: null, context: [] };
  let inContext = false;
  let cur: { label: string; text: string; refs: string[] } | null = null;

  const flush = () => {
    if (cur && cur.text.trim()) {
      cur.refs = refsOf(cur.text);
      out.products.push(cur);
    }
    cur = null;
  };

  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line) continue;

    if (!out.asOf && /^\*.*기준.*\*$/.test(line)) {
      out.asOf = line.replace(/^\*|\*$/g, "").trim();
      continue;
    }
    if (/^\*\*이어온 맥락\*\*/.test(line)) {
      flush();
      inContext = true;
      continue;
    }
    if (inContext) {
      if (line.startsWith("-")) out.context.push(line.replace(/^-\s*/, ""));
      continue;
    }
    const nx = line.match(/^\*\*(다음|위험)\*\*\s*[—-]?\s*([\s\S]*)$/);
    if (nx) {
      flush();
      if (nx[1] === "다음") out.next = nx[2].trim();
      else out.risk = nx[2].trim();
      continue;
    }
    const prod = line.match(/^\*\*(.+?)\*\*\s*[—-]?\s*([\s\S]*)$/);
    if (prod) {
      flush();
      cur = { label: prod[1].trim(), text: prod[2].trim(), refs: [] };
      continue;
    }
    // 표나 목록은 제품 설명에 딸린 것으로 보고 그대로 이어 붙인다
    if (cur) cur.text += (cur.text ? "\n" : "") + line;
  }
  flush();
  return out;
}

/** Account Activities — `### 날짜 · 종류 · 제목` 단위. */
function parseActivity(md: string): ActivityItem[] {
  const out: ActivityItem[] = [];
  let cur: ActivityItem | null = null;
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    const h = line.match(/^###\s+(\S+)\s+·\s+(\S+)\s+·\s+([\s\S]+)$/);
    if (h) {
      cur = { date: h[1], kind: h[2], title: h[3].trim(), body: "", refs: [] };
      out.push(cur);
      continue;
    }
    // "### 2026-08-25 · 현황 갱신" 처럼 제목이 없는 줄도 받는다
    const h2 = line.match(/^###\s+(\S+)\s+·\s+([\s\S]+)$/);
    if (h2 && !cur?.body) {
      cur = { date: h2[1], kind: h2[2].trim(), title: "", body: "", refs: [] };
      out.push(cur);
      continue;
    }
    if (cur && line) cur.body += (cur.body ? " " : "") + line;
  }
  for (const a of out) a.refs = refsOf(a.body);
  return out;
}

/** Footnotes — `[^1]: 본문 <!-- k:e:... -->` */
function parseFootnotes(md: string): FootnoteItem[] {
  const out: FootnoteItem[] = [];
  for (const raw of md.split("\n")) {
    const m = raw.trim().match(/^\[\^(\d+)\]:\s*([\s\S]+)$/);
    if (!m) continue;
    const keyM = m[2].match(/<!--\s*k:([\s\S]*?)-->/);
    out.push({
      n: m[1],
      text: m[2].replace(/<!--[\s\S]*?-->/g, "").trim(),
      key: keyM ? keyM[1].trim() : null,
    });
  }
  return out;
}

export function parseCompanyDoc(text: string): CompanyDoc {
  const meta = metaBlock(text);
  const doc: CompanyDoc = {
    childAccount: meta.child_account ?? "",
    parentAccount: meta.parent_account ?? "",
    tpid: meta.tpid ?? "",
    updated: meta.updated ?? "",
    info: parseInfo(section(text, "company")),
    status: parseStatus(section(text, "msstatus")),
    activity: parseActivity(section(text, "activity")),
    footnotes: parseFootnotes(section(text, "footnote")),
    raw: text,
  };

  // 마커를 하나도 못 찾았다면 파일을 잘못 읽은 것이다(바이트 배열·감싸인 응답 등).
  // 화면이 조용히 비면 원인을 찾기 어려우므로 여기서 알린다.
  if (!/<!--\s*stuiq:\w+:start\s*-->/.test(text)) {
    console.error("wiki 문서에서 마커를 찾지 못했습니다. 앞 200자:", text.slice(0, 200));
    throw new Error(
      "회사 문서 형식을 읽지 못했습니다. 파일이 비었거나 다른 내용일 수 있습니다.",
    );
  }
  return doc;
}

// ── 묶기 ────────────────────────────────────────────────────────────────────

/**
 * 계열사를 그룹으로 묶는다.
 *
 * ⚠ `tpid` 로 묶으면 안 된다 — 한 그룹(GroupA) 40곳이 전부 같은 TPID 라 한 덩어리가 된다.
 *    `parent_account` 도 계열사끼리 같으므로 **묶는 데는 맞지만 이름표로만** 쓴다.
 *    회사를 가리키는 것은 언제나 `child_account` 다.
 */
export function groupCompanies(
  rows: CompanyIndexRow[],
): { group: string; items: CompanyIndexRow[] }[] {
  const day = (r: CompanyIndexRow) => r.latest || (r.updated || "").slice(0, 10) || "";
  const map = new Map<string, CompanyIndexRow[]>();
  for (const r of rows) {
    const g = r.parent_account || r.atu || "기타";
    const arr = map.get(g);
    if (arr) arr.push(r);
    else map.set(g, [r]);
  }
  return [...map.entries()]
    .map(([group, items]) => ({
      group,
      // 최근에 움직인 회사를 위로. 같으면 이름순.
      items: items.sort(
        (a, b) =>
          day(b).localeCompare(day(a)) ||
          a.child_account.localeCompare(b.child_account, "ko"),
      ),
    }))
    .sort((a, b) => {
      // 가장 최근에 갱신된 회사를 가진 그룹을 위로
      const top = (x: { items: CompanyIndexRow[] }) =>
        x.items.reduce((s, i) => (day(i) > s ? day(i) : s), "");
      return top(b).localeCompare(top(a)) || a.group.localeCompare(b.group, "ko");
    });
}
