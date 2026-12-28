// 엑셀 배분표(극장명 · 수량 · 메모) 읽기와 배분안 반영 판정. 엑셀 입력은 [엑셀로 반영] 한 곳 (사전 합의 수량도 같은 양식)
import { read, utils } from "xlsx";
import type { AllocRow, Theater } from "../types";
import type { Cell, Grid } from "./upload/normalize";
import { readGrid } from "./upload/xlsx";

export interface XlPick { t: Theater; qty: number; memo: string; line: number }
export interface XlParse { picks: XlPick[]; errors: string[]; warns: string[]; sum: number }
// empty: 반영할 줄 없음 · replace: 합계 = 메일 수량 → 배분표 교체 · fix: 합계 < 메일 수량 → 엑셀 극장 고정, 나머지 자동 · over: 합계 > 메일 수량 → 반영 안 함
export type XlMode = "empty" | "replace" | "fix" | "over";

export const XL_ORIGIN = "사전합의";
export const XL_HEAD = ["극장명", "수량", "메모"];
export const XL_SAMPLE: (string | number)[][] = [["용산아이파크몰", 300, "배급사 요청"], ["홍대", 150, ""]];
export const XL_TSV = [XL_HEAD, ...XL_SAMPLE].map((r) => r.join("\t")).join("\n");

// 극장명 비교용: "Fabrikam"와 공백을 빼고 소문자로. 한 번 더 느슨하게는 괄호 안 설명도 뺌
export const squash = (s: string) => s.replace(/fabrikam/gi, "").replace(/\s+/g, "").toLowerCase();
const bare = (s: string) => squash(s.replace(/\([^)]*\)/g, ""));
const unquote = (s: string) => s.trim().replace(/^"(.*)"$/, "$1").trim();
const str = (c: Cell) => (c == null ? "" : unquote(String(c)));

/** 이름으로 극장 찾기: 그대로 → Fabrikam·공백 무시 → 괄호 설명 무시. 느슨한 비교에서 두 극장이 겹치면 못 찾은 것으로 봄 */
export function theaterFinder(theaters: Theater[]) {
  const exact = new Map<string, Theater>();
  const loose = new Map<string, Theater | null>();
  const looser = new Map<string, Theater | null>();
  const put = (m: Map<string, Theater | null>, k: string, t: Theater) => {
    if (!k) return;
    const cur = m.get(k);
    m.set(k, cur === undefined || cur === t ? t : null);
  };
  for (const t of theaters) {
    if (!exact.has(t.name.trim())) exact.set(t.name.trim(), t);
    put(loose, squash(t.name), t);
    put(looser, bare(t.name), t);
  }
  return (name: string): Theater | undefined => exact.get(name.trim()) ?? loose.get(squash(name)) ?? looser.get(bare(name)) ?? undefined;
}

/** 수량 칸: 정수 ≥ 0. "1,000", "300장" 도 읽음. 못 읽으면 null */
export function toQty(c: Cell): number | null {
  if (typeof c === "number") return Number.isInteger(c) && c >= 0 ? c : null;
  const s = str(c).replace(/[,\s]|장|개|매/g, "");
  return /^\d+$/.test(s) ? Number(s) : null;
}

const SUM_ROW = /^(합계|총계|소계|계|합|total)$/i;

// 머리글: 앞쪽 5줄 안에 '극장'과 '수량'이 있는 줄
function findHead(grid: Grid) {
  let seen = 0;
  for (let i = 0; i < grid.length && seen < 5; i++) {
    const r = (grid[i] ?? []).map(str);
    if (!r.some(Boolean)) continue;
    seen++;
    const at = (...res: RegExp[]) => res.reduce((k, re) => (k >= 0 ? k : r.findIndex((v) => re.test(v))), -1);
    const name = at(/^극장명$/, /극장/);
    const qty = at(/^수량$/, /수량/);
    if (name >= 0 && qty >= 0) return { i, name, qty, memo: at(/메모/, /비고/, /사유/) };
  }
  return null;
}

/** 붙여넣은 글 → 칸. 탭으로 나뉘면 그대로, 아니면 "극장명 수량 메모" */
export function gridFromText(text: string): Grid {
  return text.split(/\r?\n/).map((line) => {
    if (line.includes("\t")) return line.split("\t");
    const m = line.match(/^(.+?)\s+([\d,]+)\s*(?:장|개|매)?(?:\s+(.*))?$/);
    return m ? [m[1], m[2], m[3] ?? ""] : [line];
  });
}

/** 엑셀·CSV 파일 → 칸. 행 번호 = 엑셀 행 번호 (첫 행부터 읽음). 시트가 여럿이면 머리글 있는 첫 시트 */
export async function readAllocFile(file: File): Promise<{ grid: Grid; sheet: string }> {
  const buf = await file.arrayBuffer();
  if (/\.csv$/i.test(file.name)) return { grid: readGrid(buf, file.name).rows, sheet: "CSV" };
  const wb = read(buf, { type: "array", dense: true });
  const grids = wb.SheetNames.map((s) => ({ sheet: s, grid: utils.sheet_to_json<Cell[]>(wb.Sheets[s], { header: 1, raw: true, defval: null, blankrows: true, range: 0 }) }));
  return grids.find((g) => findHead(g.grid)) ?? grids[0] ?? { grid: [], sheet: "" };
}

export interface XlOpt {
  // 극장이 지금 배분안에 있는지 (있으면 경품운영 여부와 상관없이 반영)
  inRows: (t: Theater) => boolean;
  eligible: (t: Theater) => boolean;
}

/** 칸 → 반영할 극장. 오류(못 읽은 수량·없는 극장·경품운영 불가)가 하나라도 있으면 반영하지 않음 */
export function parseAllocGrid(grid: Grid, theaters: Theater[], opt: XlOpt): XlParse {
  const find = theaterFinder(theaters);
  const head = findHead(grid);
  const col = head ?? { i: -1, name: 0, qty: 1, memo: 2 };
  let start = col.i + 1;
  if (!head) {
    // 머리글이 다른 이름이면 첫 줄 수량이 숫자가 아니고 극장도 아닐 때 머리글로 보고 건너뜀
    const first = grid.findIndex((r) => (r ?? []).some((c) => str(c)));
    if (first >= 0 && toQty(grid[first][1]) == null && !find(str(grid[first][0]))) start = first + 1;
  }
  const found = new Map<string, XlPick>();
  const errors: string[] = [];
  const warns: string[] = [];
  for (let i = start; i < grid.length; i++) {
    const r = grid[i] ?? [];
    const line = i + 1;
    const name = str(r[col.name]);
    const raw = r[col.qty];
    const memo = col.memo >= 0 ? str(r[col.memo]) : "";
    if (!name && !str(raw)) continue;
    if (SUM_ROW.test(name.replace(/\s/g, ""))) { warns.push(`${line}행 · 합계 줄 건너뜀`); continue; }
    if (!name) { errors.push(`${line}행 · 극장명 없음`); continue; }
    const qty = toQty(raw);
    if (qty == null) { errors.push(`${line}행 · 수량을 읽지 못함: ${str(raw) || "빈칸"} (${name})`); continue; }
    if (qty === 0) { warns.push(`${line}행 · 수량 0 건너뜀: ${name}`); continue; }
    const t = find(name);
    if (!t) { errors.push(`${line}행 · 극장 목록에 없음: ${name}`); continue; }
    if (!opt.inRows(t) && !opt.eligible(t)) { errors.push(`${line}행 · 경품운영 불가 극장: ${t.name}`); continue; }
    const prev = found.get(t.name);
    if (prev) warns.push(`${line}행 · 같은 극장 두 번: ${t.name} (${prev.line}행 대신 이 줄 수량)`);
    found.set(t.name, { t, qty, memo, line });
  }
  const picks = [...found.values()];
  return { picks, errors, warns, sum: picks.reduce((a, p) => a + p.qty, 0) };
}

export function allocMode(sum: number, qty: number | null | undefined): XlMode {
  if (!(sum > 0)) return "empty";
  if (!(qty != null && qty > 0) || sum === qty) return "replace";
  return sum < qty ? "fix" : "over";
}

const isFixedRow = (r: AllocRow) => r.origin === XL_ORIGIN || !!r.locked || !!r.added;

/** 엑셀에 없는 고정 행(사전 합의·고정 수량·직접 추가) 합계. fix 방식은 이 행을 그대로 둠 */
export function fixedOutside(rows: AllocRow[], excluded: Set<number>, picks: XlPick[]) {
  const names = new Set(picks.map((p) => p.t.name));
  return rows.reduce((a, r, i) => (excluded.has(i) || names.has(r.name) || !isFixedRow(r) ? a : { n: a.n + 1, qty: a.qty + r.qty }), { n: 0, qty: 0 });
}

/** fix 방식에서 남은 수량을 받을 AI안 극장 수 (엑셀에 없고 제외 안 된 AI안 행) */
export function aiLeft(rows: AllocRow[], excluded: Set<number>, picks: XlPick[]) {
  const names = new Set(picks.map((p) => p.t.name));
  return rows.filter((r, i) => !excluded.has(i) && !names.has(r.name) && !isFixedRow(r) && r.ai != null).length;
}

/**
 * replace 방식: 엑셀 극장은 엑셀 수량의 사전 합의(고정) 행으로, 엑셀에 없는 극장은 제외(복원 가능).
 * changed = 사전 합의로 바뀐 기존 행의 원래 모습 (사전 합의 삭제 시 되돌림용)
 */
export function replaceRows(rows: AllocRow[], excluded: Set<number>, picks: XlPick[]) {
  const left = new Map(picks.map((p) => [p.t.name, p]));
  const ex = new Set<number>();
  const changed: { row: AllocRow; off: boolean }[] = [];
  const next = rows.map((r, i) => {
    const p = left.get(r.name);
    if (!p) { ex.add(i); return r; }
    left.delete(r.name);
    if (r.origin !== XL_ORIGIN) changed.push({ row: r, off: excluded.has(i) });
    return { ...r, qty: p.qty, reason: p.memo || "엑셀 반영", origin: XL_ORIGIN, locked: true };
  });
  for (const p of left.values()) next.push({ name: p.t.name, code: p.t.code, team: p.t.team, ai: null, qty: p.qty, reason: p.memo || "엑셀 반영", origin: XL_ORIGIN, locked: true });
  return { rows: next, excluded: ex, changed };
}
