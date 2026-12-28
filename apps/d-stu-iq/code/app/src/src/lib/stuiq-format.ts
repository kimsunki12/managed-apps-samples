// STU IQ 화면 공용 포맷터·규칙 (말투: 영어 코드값 금지)
import type { Verdict } from "@/lib/stuiq";

const nf = new Intl.NumberFormat("ko-KR");
export const fmtInt = (n: number | null | undefined) => nf.format(n ?? 0);
/** 금액($M) — 소수 1자리. */
export const fmtMoney = (n: number | null | undefined) =>
  `$${(n ?? 0).toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;

export function fmtDate(s: unknown): string {
  if (!s) return "";
  return String(s).slice(0, 10);
}

/** verdict → 사람 말. 영어 코드값을 그대로 쓰지 않는다. */
export function verdictLabel(v: Verdict, locked?: boolean): string {
  if (locked || v === "confirmed") return "사람이 확인함";
  if (v === "high") return "확신 높음";
  if (v === "low") return "확신 낮음";
  if (v === "unassigned") return "회사 모름";
  return String(v);
}
export function verdictTone(
  v: Verdict,
  locked?: boolean,
): "default" | "secondary" | "outline" | "destructive" {
  if (locked || v === "confirmed") return "default";
  if (v === "high") return "secondary";
  if (v === "unassigned") return "destructive";
  return "outline";
}

/** pick_one → 하나만 / 여럿 */
export const pickLabel = (pickOne: boolean) => (pickOne ? "하나만" : "여럿");

/** 88자 자르고 … */
export function truncate(s: string | null | undefined, n = 88): string {
  const t = (s ?? "").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

export function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `id-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }
}

// ── 되짚어 가는 링크 ────────────────────────────────────────────────────────
// 화면에서 본 것을 원문·MSX 로 확인할 수 있어야 한다.
// (index.html 과 같은 주소를 쓴다)
const SITE_DOCS =
  "https://<tenant>.sharepoint.com/teams/KoreaMWSTU/Shared%20Documents/999.ABS_STU_IQ";
const MSX_OPP =
  "https://<msx-org>.crm.dynamics.com/main.aspx?etn=opportunity&pagetype=entityrecord&id=";

/** raw/2026-08/xxx.json → SharePoint 원문 주소. 경로 조각마다 인코딩한다. */
export function docUrl(path: string | null | undefined): string | null {
  const p = (path ?? "").trim().replace(/^\/+/, "");
  if (!p) return null;
  return `${SITE_DOCS}/${p.split("/").map(encodeURIComponent).join("/")}`;
}

/** oppid → MSX 거래 화면. */
export function msxUrl(oppid: string | null | undefined): string | null {
  const id = (oppid ?? "").trim();
  return id ? MSX_OPP + encodeURIComponent(id) : null;
}

// ── 요약을 날짜별로 쪼갠다 ──────────────────────────────────────────────────
// 통글로 두면 안 읽힌다. 다만 문장 속 날짜까지 자르면 글이 깨진다 —
// "기존 MSX 코멘트(2026-06-11)에 따르면" 의 괄호 안 날짜가 그런 경우다.
const DATE_RE = /(\d{4}[-.]\d{1,2}[-.]\d{1,2})/g;

/**
 * 사건의 머리로 쓰인 날짜인가, 문장 속에 박힌 날짜인가.
 *
 * 실제로 깨졌던 예 —
 *   "CustomerA V-Team 주간 미팅에서 CoWork가 2026-06-30부터 전면 유료로 전환된다는"
 * 여기서 자르면 "CoWork가" 와 "부터 전면 유료로" 로 문장이 두 동강 난다.
 *
 * 두 가지로 가른다.
 *   뒤 — 날짜에 한글이 바로 붙으면 조사다(…부터, …까지, …에). 문장 속이다.
 *   앞 — 사건 머리는 글 첫머리이거나 마침표·쉼표·줄바꿈 뒤에 온다.
 */
function isEventDate(before: string, after: string): boolean {
  if (/^[가-힣]/.test(after)) return false;
  if (/[([（]\s*$/.test(before) || /^\s*[)\]）]/.test(after)) return false;
  return before.trim() === "" || /[.,;·\n]\s*$/.test(before);
}

export interface StoryEvent {
  date: string;
  text: string;
}
export interface Story {
  head: string;
  events: StoryEvent[];
}

export function splitStory(summary: string | null | undefined): Story {
  const s = (summary ?? "").trim();
  if (!s) return { head: "", events: [] };

  const raw = s.split(DATE_RE);
  if (raw.length < 3) return { head: s, events: [] };

  // 문장 속 날짜(괄호 안 · 조사가 붙은 것 · 날짜 범위)는 사건이 아니다 — 도로 붙인다.
  const parts: string[] = [raw[0]];
  for (let i = 1; i < raw.length; i += 2) {
    let date = raw[i];
    let tail = raw[i + 1] ?? "";
    const range = tail.match(/^\/\d{1,2}/);
    if (range) {
      date += range[0];
      tail = tail.slice(range[0].length);
    }
    const prev = parts[parts.length - 1];
    if (isEventDate(prev, tail)) {
      parts.push(date, tail);
    } else {
      parts[parts.length - 1] = prev + date + tail;
    }
  }
  if (parts.length < 3) return { head: s, events: [] };

  const events: StoryEvent[] = [];
  for (let i = 1; i < parts.length; i += 2) {
    const text = (parts[i + 1] ?? "").trim().replace(/^[,·\s]+/, "");
    if (text) events.push({ date: parts[i].replace(/\./g, "-"), text });
  }
  return events.length
    ? { head: parts[0].trim(), events }
    : { head: s, events: [] };
}

// ── localStorage 안전 래퍼 (SharePoint 미리보기에서 예외가 남 — try/catch 필수) ──
export function safeGet(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function safeSet(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 미리보기 등에서 막힐 수 있음 — 무시 */
  }
}
