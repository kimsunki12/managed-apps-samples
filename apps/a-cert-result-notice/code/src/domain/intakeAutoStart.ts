// 「새 파일 감지 → 변환 자동 시작」 규칙(순수). 앱이 열려 있는 동안 업로드 현황을 읽을 때마다 쓴다.
// 분야마다 「마지막으로 변환한 파일 지문」과 지금 지문을 비교해, 도착이 끝났고 지문이 달라진 분야만 자동 변환 대상으로 고른다.
// 변환만 시작할 뿐 회차 키는 쓰지 않는다(확정은 확인 화면에서 사람이 한다). 앱이 닫혀 있을 때의 감지는 이 파일의 범위가 아니다(흐름 필요).
import { buildConversionInput, conversionBlockReasons, conversionCommonReasons, type ConversionInput } from "./intakeConvert.ts";
import type { InboxRound, InboxTable } from "./intakeInbox.ts";

/** `회차폴더|분야키` → 마지막으로 변환을 시작한 때의 파일 지문 */
export type SignatureBook = Record<string, string>;

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/** 변환에 쓰이는 파일의 역할 · 이름 · 경로 · 수정 시각이 하나라도 바뀌면 달라지는 지문 */
export function fieldSignature(input: ConversionInput): string {
  const parts = input.files.map(file => `${file.role}|${file.path ?? ""}|${file.name}|${file.modified ?? ""}`).sort();
  return `${parts.length}:${hash(parts.join("\n"))}`;
}

const bookKey = (roundKey: string, fieldKey: string) => `${roundKey}|${fieldKey}`;

/** 이 줄들의 지금 지문. 변환 입력을 만들 수 없는 줄은 뺀다 */
export function signaturesOf(round: InboxRound, table: InboxTable, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const prepared = buildConversionInput(round, table, [key]);
    if (prepared.ok) out[key] = fieldSignature(prepared.input);
  }
  return out;
}

export interface AutoChanges {
  /** 도착이 끝났고 마지막 변환 뒤 파일이 바뀌었거나 아직 변환한 적 없는 분야 키 */
  changed: string[];
  /** 도착이 끝났고 지문이 같아 다시 변환할 필요 없는 분야 키 */
  unchanged: string[];
  /** 파일이 일부만 와서 기다리는 분야 */
  waiting: string[];
  /** 인사 Excel 문제 등 모든 분야의 변환을 막는 이유 */
  commonReasons: string[];
  /** changed + unchanged 의 지금 지문 */
  signatures: Record<string, string>;
}

export function detectChanges(round: InboxRound, table: InboxTable, book: SignatureBook): AutoChanges {
  const commonReasons = conversionCommonReasons(table);
  const ready = table.rows.filter(row => row.key !== null && !conversionBlockReasons(table, row).length && row.status === "모두 도착");
  const waiting = table.rows.filter(row => row.key !== null && row.status === "일부 도착").map(row => row.label);
  const signatures = commonReasons.length ? {} : signaturesOf(round, table, ready.map(row => row.key!));
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const key of Object.keys(signatures)) (book[bookKey(round.key, key)] === signatures[key] ? unchanged : changed).push(key);
  return { changed, unchanged, waiting, commonReasons, signatures };
}

/** 변환을 시작한 분야의 지문을 기록한 새 장부(실패해도 같은 파일로 되풀이해 자동 시작하지 않도록 시작할 때 기록한다) */
export function recordSignatures(book: SignatureBook, roundKey: string, signatures: Record<string, string>): SignatureBook {
  const next = { ...book };
  for (const [key, signature] of Object.entries(signatures)) next[bookKey(roundKey, key)] = signature;
  return next;
}

export interface AutoStartPlan {
  /** 지금 처리를 시작할 분야 키 */
  start: string[];
  /** 시작하지 않고 지문만 기록할 분야 키(켜기 전에 이미 와 있던 원본 · 이미 있는 회차 키) */
  baseline: string[];
}

/**
 * 자동 처리를 켠 상태에서 changed 분야 가운데 실제로 시작할 것을 고른다(J52).
 * 켠 시각(since) 이후에 새로 오거나 바뀐 원본만 시작한다. 수정 시각을 읽을 수 없으면 시작하지 않는다(안전 쪽).
 * 이미 회차 키가 있는 분야는 시작하지 않는다. 한 분야라도 키가 겹치면 처리 시작 전체가 거절되므로 다른 분야까지 막는 일을 피한다.
 */
export function autoStartPlan(round: InboxRound, table: InboxTable, keys: readonly string[], sinceMs: number | null, existingKeys: ReadonlySet<string>): AutoStartPlan {
  const start: string[] = [];
  const baseline: string[] = [];
  if (sinceMs === null) return { start, baseline };
  for (const key of keys) {
    const prepared = buildConversionInput(round, table, [key]);
    if (!prepared.ok) continue;
    const newest = Math.max(...prepared.input.files.map(file => (file.modified ? Date.parse(file.modified) : Number.NaN)));
    (existingKeys.has(key) || !(newest >= sinceMs) ? baseline : start).push(key);
  }
  return { start, baseline };
}

export function parseSignatureBook(text: string | null | undefined): SignatureBook {
  if (!text) return {};
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: SignatureBook = {};
    for (const [key, value] of Object.entries(raw)) if (typeof value === "string") out[key] = value;
    return out;
  } catch { return {}; }
}
