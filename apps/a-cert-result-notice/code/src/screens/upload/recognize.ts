// 「자료 올리기」 화면이 보여 줄 인식 결과를 만든다(그리기 없음 · 시험 가능).
// 회차는 파일 이름에서 정해진 폴더(원천/<회차>/<분야>)로 알 수 있으므로, 여기서는 그 결과를 회차별로 묶고 쉬운 말로 바꾸기만 한다.
import { visibleInboxRows, type InboxCell, type InboxRole, type InboxRow, type InboxTable } from "../../domain/intakeInbox.ts";
import { conversionBlockReasons } from "../../domain/intakeConvert.ts";
import type { UploadRow } from "../../domain/uploadScreen.ts";

/** "2026-1" → "2026년 1차", 예전 방식 "2027-1-PM" → "2027년 1차 · PM". 모르는 모양은 그대로 */
export function roundTitle(key: string): string {
  const match = /^(20\d{2})-(\d+)(?:-(.+))?$/.exec(key);
  if (!match) return key;
  return `${match[1]}년 ${match[2]}차${match[3] ? ` · ${match[3]}` : ""}`;
}

export interface RecognizedFile { index: number; name: string; field: string | null; notes: string[] }
export interface RecognizedRound { key: string; title: string; files: RecognizedFile[]; fields: string[] }
export interface OtherFile { index: number; name: string; reason: string }
export interface Recognition {
  rounds: RecognizedRound[];
  /** 이름으로 회차를 알 수 없어 일단 맨 위 폴더에 두고 자동 정리를 기다릴 파일 */
  unknown: OtherFile[];
  /** 이름 · 종류 · 크기 · 같은 이름 문제로 올리지 않을 파일 */
  refused: OtherFile[];
}

/** 올리기 전 고른 파일을 회차별로 묶는다. 공통 파일이 여러 회차에 한 번씩 들어가면 회차마다 보인다 */
export function recognizeRows(rows: readonly UploadRow[]): Recognition {
  const rounds = new Map<string, RecognizedRound>();
  const unknown: OtherFile[] = [];
  const refused: OtherFile[] = [];
  for (const row of rows) {
    if (row.state === "blocked" || row.state === "rejected") { refused.push({ index: row.index, name: row.name, reason: row.reason }); continue; }
    const parts = row.folder.split("/");
    if (row.state === "wait" || parts.length < 2) { unknown.push({ index: row.index, name: row.name, reason: row.reason }); continue; }
    const key = parts[1];
    const round = rounds.get(key) ?? { key, title: roundTitle(key), files: [], fields: [] };
    const field = parts[2] ?? null;
    round.files.push({ index: row.index, name: row.name, field, notes: row.notes });
    if (field && !round.fields.includes(field)) round.fields.push(field);
    rounds.set(key, round);
  }
  return { rounds: [...rounds.values()].sort((a, b) => b.key.localeCompare(a.key)), unknown, refused };
}

/** 한 줄 요약: "파일 14개를 2개 회차로 인식했습니다 → 2026년 1차 (SW(WEB) · AA) · 2026년 2차 (Data). 2개는 회차를 알 수 없습니다." */
export function recognitionSummary(found: Recognition): string {
  const count = new Set([...found.rounds.flatMap(round => round.files.map(file => file.index)), ...found.unknown.map(file => file.index), ...found.refused.map(file => file.index)]).size;
  const parts = found.rounds.map(round => `${round.title}${round.fields.length ? ` (${round.fields.join(" · ")})` : ""}`);
  const head = found.rounds.length ? `파일 ${count}개를 ${found.rounds.length}개 회차로 인식했습니다 → ${parts.join(" · ")}.` : `파일 ${count}개 가운데 회차를 알아본 파일이 없습니다.`;
  const tail = [
    found.unknown.length ? `${found.unknown.length}개는 회차를 알 수 없습니다.` : "",
    found.refused.length ? `${found.refused.length}개는 올리지 않습니다.` : "",
  ].filter(Boolean).join(" ");
  return tail ? `${head} ${tail}` : head;
}

export type Mark = "있음" | "빠짐" | "문제" | "필요 없음";
/** 칸 상태를 쉬운 말로. 매핑처럼 확인표가 있어야 정해지는 칸(필요 시 · 필요 없음)은 「필요 없음」으로 둔다 */
export function cellMark(cell: InboxCell): Mark {
  if (cell.state === "도착") return "있음";
  if (cell.state === "누락") return "빠짐";
  if (cell.state === "오류" || cell.state === "중복") return "문제";
  return "필요 없음";
}

/** 표에 보일 열. Monito 결과 세 파일(퀴즈 · 결과 · 결과 링크)은 「Monito 결과」 한 칸으로 묶는다 */
export const CARD_COLUMNS: readonly { label: string; roles: readonly InboxRole[] }[] = [
  { label: "Monito 결과", roles: ["quiz", "results", "links"] },
  { label: "문항 Word", roles: ["word"] },
  { label: "문항-스킬 매핑", roles: ["mapping"] },
];

export function columnMark(row: InboxRow, roles: readonly InboxRole[]): { mark: Mark; detail: string[] } {
  const marks = roles.map(role => cellMark(row.cells[role]));
  const detail = roles.flatMap(role => row.cells[role].problems);
  const mark: Mark = marks.includes("문제") ? "문제" : marks.includes("빠짐") ? "빠짐" : marks.includes("있음") ? "있음" : "필요 없음";
  return { mark, detail };
}

export type FieldState = "ready" | "missing" | "active";
export interface FieldLine { row: InboxRow; state: FieldState; reasons: string[] }

/** 분야마다 처리를 시작할 수 있는지. 이미 실행이 있는 분야는 같은 회차가 겹치지 않게 「처리 중」으로 둔다(기존 도착 현황 표와 같은 규칙) */
export function fieldLines(table: InboxTable, active: { has(key: string): boolean }): FieldLine[] {
  return visibleInboxRows(table, { query: "", arrivedOnly: true }).map(row => {
    if (row.key && active.has(row.key)) return { row, state: "active" as const, reasons: [] };
    const reasons = conversionBlockReasons(table, row);
    return { row, state: reasons.length || !row.key ? "missing" as const : "ready" as const, reasons };
  });
}

export const readyKeys = (lines: readonly FieldLine[]): string[] => lines.filter(line => line.state === "ready").map(line => line.row.key!);
