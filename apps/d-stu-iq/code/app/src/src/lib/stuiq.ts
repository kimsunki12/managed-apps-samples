// ─────────────────────────────────────────────────────────────────────────────
// STU IQ 데이터 레이어  (명세서 기준)
//
//  읽기: SharePoint › KoreaMWSTU › Shared Documents › 999.ABS_STU_IQ › db/*.json
//        GetFileContentByPath 로 알려진 경로를 직접 읽는다.
//        (이 커넥션은 ListRootFolderV2/ListFolderV2 가 "not implemented" 이므로
//         폴더 탐색을 쓰지 않는다.)
//
//  쓰기: db/ 는 절대 건드리지 않는다(저녁 9시 관리자가 통째로 다시 씀).
//        대신 feedback/{YYYY-MM}.jsonl 에 "한 줄씩 덧붙인다".
//        was_oppid · was_score 를 반드시 남긴다(정확도 측정의 유일한 근거).
//
//  모든 커넥터 응답은 신뢰할 수 없는 데이터(untrusted)로 취급한다.
// ─────────────────────────────────────────────────────────────────────────────
import { SharePointService } from "../../generated";
import { isDemoMode, simulatedWrite } from "./demo";
import { demoDeals } from "./demo-data";

export const SITE = "https://<tenant>.sharepoint.com/teams/KoreaMWSTU";
export const LIBRARY = "Shared Documents";
export const PROJECT = "999.ABS_STU_IQ";
export const PROJECT_PATH = `/${LIBRARY}/${PROJECT}`;
const dbPath = (name: string) => `${PROJECT_PATH}/db/${name}`;

/** 현재 월(YYYY-MM) 기준 피드백 파일. */
export function feedbackMonth(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
const FEEDBACK_FOLDER = `${PROJECT_PATH}/feedback`;
const feedbackPath = (month: string) => `${FEEDBACK_FOLDER}/${month}.jsonl`;

// ── 레코드 타입 ─────────────────────────────────────────────────────────────
export interface Account {
  accountid: string;
  account: string;
  tpid: string;
  group: string;
  segment: string;
  deals: number;
  open: number;
  value: number;
  docs: number;
  owners: string[];
  wiki: string;
}

export interface DocItem {
  docid: string;
  name: string;
  kind: string;
  date: string | null;
  size: number;
  path: string;
}

export type Verdict = "confirmed" | "high" | "low" | "unassigned" | string;

export interface LinkItem {
  docid: string;
  accountid: string;
  account: string;
  oppid: string | null;
  opportunity: string | null;
  score: number | null;
  verdict: Verdict;
  pick_one: boolean;
  locked: boolean;
  was_oppid: string | null;
  was_score: number | null;
  corrected_at: string | null;
  why: string;
  by: string;
}

export interface Draft {
  oppid: string;
  opportunity: string;
  accountid: string;
  account: string;
  summary: string;
  comment: string;
  next: string;
  risk: string;
  confidence: number | null;
  docs: number | null;
  state: string;
  close: unknown;
  posted: boolean;
  posted_at: unknown;
  locked: boolean;
  by: string;
  generated: string;
}

/** deals.json — 스키마는 유동적이므로 알려진 칸만 선언하고 나머진 관용 처리. */
export interface Deal {
  oppid?: string;
  opportunity?: string;
  accountid?: string;
  account?: string;
  owner?: string;
  team?: string[];
  state?: string;
  close?: string | null;
  value?: number;
  conversation?: string;
  docs?: number;
  [k: string]: unknown;
}

/** feedback/{month}.jsonl 한 줄. 명세서 4-2 모양. */
export interface FeedbackLine {
  /**
   * ok    = 기계 판단이 맞다 (정확도 분모)
   * link  = 거래를 골라 확정 (연결 고침)
   * draft = 코멘트 고침
   * posted = 이 거래의 코멘트를 MSX 에 올렸다 (사람이 직접 표시)
   * unposted = 위 표시를 되돌린다
   * unlink = 이 (회사·거래) 줄이 틀림 — links 에서 그 줄만 뗌
   * noise = 수집 잘못 (애초에 들어오지 말았어야 함 — raw 에서 빼고 exclude.txt 도 고쳐야 함, 문서 단위)
   * unnoise = 위 "수집 잘못"을 취소 (문서 단위)
   *
   * 줄을 가리키는 자연키는 (docid, accountid, was_oppid) 다. was_oppid 에 그 줄의 원래 oppid 를 담는다.
   * links.json 엔 줄 자체 id 가 없고 저녁 배치가 순서를 바꾸므로, index 는 절대 저장하지 않는다.
   *
   * posted/unposted 는 문서가 아니라 **거래** 단위다. docid 는 비우고 oppid 만 채운다.
   *
   * 마지막 줄이 이긴다(last-write-wins): 저녁 배치도 docid·accountid·was_oppid 가 같은 줄들 중
   * 가장 늦은(at 최신) 한 줄만 반영해야 한다. noise/unnoise 도 문서 단위로 가장 늦은 것이 이긴다.
   */
  t: "ok" | "link" | "draft" | "posted" | "unposted" | "unlink" | "noise" | "unnoise";
  docid: string;
  was_oppid: string | null;
  oppid: string | null;
  was_score: number | null;
  by: string;
  at: string;
  note: string;
  /** noise 전용 — 왜 수집이 잘못됐는지(예: "회의 초대장", "사내 공지"). exclude.txt 규칙의 재료. */
  reason?: string;
  /** 화면 표시용(선택) — 파일에도 함께 남겨두면 나중에 읽기 편함. */
  accountid?: string;
  account?: string;
  opportunity?: string;
}

export interface Workspace {
  projectPath: string;
}
export async function resolveWorkspace(): Promise<Workspace> {
  return { projectPath: PROJECT_PATH };
}

// ── 커넥터 헬퍼 ─────────────────────────────────────────────────────────────
function briefError(err: unknown): string {
  if (!err) return "(상세 없음)";
  if (err instanceof Error) return err.message;
  try {
    const s = JSON.stringify(err);
    return s.length > 300 ? s.slice(0, 300) + "…" : s;
  } catch {
    return String(err);
  }
}

/** 커넥터가 이미 파싱한 객체를 주기도, 원문/ base64 문자열을 주기도 한다 — 둘 다 처리. */
function coerceJson(raw: unknown): unknown {
  if (raw != null && typeof raw === "object") return raw;
  if (typeof raw !== "string") return raw;
  const s = raw.replace(/^\uFEFF/, "").trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    try {
      return JSON.parse(decodeURIComponent(escape(atob(s))));
    } catch {
      throw new Error("파일 내용을 JSON 으로 해석하지 못했습니다.");
    }
  }
}

/** raw 가 바이트 배열(또는 char-code 배열)이면 그 숫자들을 뽑아낸다. 아니면 null. */
function toBytes(raw: unknown): number[] | null {
  // 진짜 배열
  if (Array.isArray(raw)) {
    return raw.every((n) => typeof n === "number") ? (raw as number[]) : null;
  }
  if (raw == null || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  // { type: "Buffer", data: [...] } (Node Buffer 직렬화)
  if (Array.isArray(obj.data) && (obj.data as unknown[]).every((n) => typeof n === "number"))
    return obj.data as number[];
  // { "0":35, "1":32, ... } 처럼 숫자 키가 0..n-1 로 이어지는 array-like
  const keys = Object.keys(obj);
  if (keys.length === 0) return null;
  const out: number[] = [];
  for (let i = 0; i < keys.length; i++) {
    const v = obj[String(i)];
    if (typeof v !== "number") return null;
    out.push(v);
  }
  return out;
}

/** 바이트 배열을 UTF-8 문자열로. TextDecoder 우선, 없으면 fromCharCode 폴백. */
function bytesToText(bytes: number[]): string {
  try {
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder("utf-8").decode(Uint8Array.from(bytes));
    }
  } catch {
    // 폴백으로 진행
  }
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

function asText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw != null && typeof raw === "object") {
    // 파일 내용이 바이트/char-code 배열로 오는 경우(예: .md 원문) → UTF-8 텍스트로 디코딩.
    const bytes = toBytes(raw);
    if (bytes) return bytesToText(bytes);
    try {
      return JSON.stringify(raw);
    } catch {
      return "";
    }
  }
  return raw == null ? "" : String(raw);
}

/**
 * 커넥터 응답을 글자로 만든다. `.md` 원문처럼 바이트 배열로 오는 것,
 * `{$content: base64}` 로 감싸 오는 것, 그냥 문자열인 것을 모두 받는다.
 *
 * wiki 문서 파서가 이걸 거치지 않으면 마커를 못 찾아 화면이 통째로 빈다.
 */
export function fileText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw != null && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    // { $content-type, $content } 로 감싸 온 경우
    for (const k of Object.keys(o)) {
      if (!/^\$?content$/i.test(k)) continue;
      const v = o[k];
      if (typeof v === "string") {
        try {
          const bin = atob(v.replace(/\s+/g, ""));
          const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
          return new TextDecoder("utf-8").decode(bytes);
        } catch {
          return v;
        }
      }
      if (v != null && typeof v === "object") return asText(v);
    }
  }
  return asText(raw);
}

async function readJsonByPath<T>(path: string, label: string): Promise<T> {
  const r = await SharePointService.GetFileContentByPath(SITE, path, true);
  if (!r.success) {
    console.error(`GetFileContentByPath 실패 (${label})`, r.error);
    throw new Error(`${label} 읽기 실패 · ${briefError(r.error)}`);
  }
  if (r.data == null) throw new Error(`${label} 내용이 비어 있습니다.`);
  return coerceJson(r.data) as T;
}

/** db/*.json 은 { ..., count, <key>: [...] } 모양. 배열만 꺼낸다. */
function unwrapList<T>(parsed: unknown, key: string): T[] {
  if (!parsed || typeof parsed !== "object") return [];
  const obj = parsed as Record<string, unknown>;
  if (Array.isArray(obj[key])) return obj[key] as T[];
  for (const v of Object.values(obj)) if (Array.isArray(v)) return v as T[];
  return [];
}

// ── db 로더 ─────────────────────────────────────────────────────────────────
export async function loadAccounts(): Promise<Account[]> {
  return unwrapList<Account>(await readJsonByPath(dbPath("accounts.json"), "고객사"), "accounts");
}
export async function loadDocuments(): Promise<DocItem[]> {
  return unwrapList<DocItem>(await readJsonByPath(dbPath("documents.json"), "문서"), "documents");
}
export async function loadLinks(): Promise<LinkItem[]> {
  return unwrapList<LinkItem>(await readJsonByPath(dbPath("links.json"), "판단"), "links");
}
export async function loadDrafts(): Promise<Draft[]> {
  return unwrapList<Draft>(await readJsonByPath(dbPath("drafts.json"), "초안"), "drafts");
}
/** deals.json 은 1.2MB — 요청 시에만. */
export async function loadDeals(): Promise<Deal[]> {
  // 데모: 가짜 거래 목록. SharePoint 를 부르지 않는다.
  if (isDemoMode()) return demoDeals();
  return unwrapList<Deal>(await readJsonByPath(dbPath("deals.json"), "거래"), "deals");
}

/** 원문 문서 하나를 문자열로 읽는다. db 가 아니라 프로젝트 하위 임의 경로(raw/…). */
export async function loadDocText(path: string): Promise<string> {
  const clean = (path ?? "").trim().replace(/^\/+/, "");
  if (!clean) throw new Error("원문 경로가 비어 있습니다.");
  const full = `${PROJECT_PATH}/${clean}`;
  const r = await SharePointService.GetFileContentByPath(SITE, full, true);
  if (!r.success) {
    console.error("GetFileContentByPath 실패 (원문)", r.error);
    throw new Error(`원문 읽기 실패 · ${briefError(r.error)}`);
  }
  if (r.data == null) throw new Error("원문 내용이 비어 있습니다.");
  return unwrapFileContent(r.data);
}

/**
 * 커넥터는 파일을 그대로 주기도, {$content-type, $content(base64)} 로 감싸 주기도 한다.
 * .md 회의록이 감싸여 오면 화면이 그 껍데기를 JSON 으로 읽어 "내용 없음" 이 됐다.
 * 껍데기를 벗겨 진짜 글자만 돌려준다.
 */
function unwrapFileContent(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw == null || typeof raw !== "object") return raw == null ? "" : String(raw);

  const o = raw as Record<string, unknown>;
  // 키 이름이 $content / content / Content 로 제각각이다
  for (const k of Object.keys(o)) {
    if (!/^\$?content$/i.test(k)) continue;
    const v = o[k];
    if (typeof v !== "string") continue;
    try {
      // base64 면 풀고, 아니면 그대로
      const bin = atob(v.replace(/\s+/g, ""));
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder("utf-8").decode(bytes);
    } catch {
      return v;
    }
  }
  return asText(raw);
}

// ── 피드백 (append-only JSONL) ──────────────────────────────────────────────
/** 이번 달 feedback/{month}.jsonl 을 읽어 한 줄씩 파싱. 없으면 빈 배열. */
export async function loadFeedback(month = feedbackMonth()): Promise<FeedbackLine[]> {
  const r = await SharePointService.GetFileContentByPath(SITE, feedbackPath(month), true);
  if (!r.success) {
    console.warn("feedback jsonl 없음/읽기 실패 — 빈 목록으로 시작", r.error);
    return [];
  }
  const text = asText(r.data);
  const lines: FeedbackLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const s = raw.trim();
    if (!s) continue;
    try {
      lines.push(JSON.parse(s) as FeedbackLine);
    } catch {
      // 깨진 줄은 건너뛴다.
    }
  }
  return lines;
}

/**
 * 피드백 한 줄을 이번 달 jsonl 에 덧붙인다(append-only).
 * 기존 내용을 읽어 뒤에 한 줄 붙여 다시 쓴다(overwrite). db/ 는 손대지 않는다.
 */
export async function appendFeedback(line: FeedbackLine): Promise<void> {
  // 데모: 피드백을 실제 SharePoint 에 절대 쓰지 않는다. 삼키고 끝낸다.
  if (isDemoMode()) {
    simulatedWrite("appendFeedback", undefined);
    return;
  }
  const month = feedbackMonth();
  // 기존 내용 확보(있으면).
  const prev = await SharePointService.GetFileContentByPath(SITE, feedbackPath(month), true);
  let base = prev.success ? asText(prev.data) : "";
  if (base && !base.endsWith("\n")) base += "\n";
  const body = base + JSON.stringify(line) + "\n";

  const r = await SharePointService.CreateFile(
    SITE,
    FEEDBACK_FOLDER,
    `${month}.jsonl`,
    body,
    true, // overwrite (직전 내용 포함해 다시 씀)
  );
  if (!r.success) {
    console.error("CreateFile(feedback jsonl) 실패", r.error);
    throw new Error(`피드백 저장 실패 · ${briefError(r.error)}`);
  }
}
