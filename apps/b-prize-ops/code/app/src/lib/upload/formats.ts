// 특별관 보유(TheaterFormats)·IMC 고정 수량(IMCFixedQty) 엑셀 읽기와 비교. 기준정보 설계안 9.1, 9.2
import { check, FIX_FILE, type Check } from "./checks";
import { cmpCp } from "./csv";
import { blank, colLetter, isSummary, num, text, type Grid, type SiteRef } from "./normalize";

export const HALL_CHOICES = ["IMAX", "4DX", "ULTRA 4DX", "SCREENX", "기타"];
export const QTY_CHOICES = [...HALL_CHOICES, "전체"];

/** 포맷 글자 → 리스트 선택값. 실적 영화종류와 같은 규칙 (ULTRA 4DX 먼저). 모르면 null */
export function normFormat(v: unknown): string | null {
  const s = text(v).toUpperCase().replace(/\s+/g, " ");
  if (!s) return null;
  const z = s.replace(/[\s-]/g, "");
  if (z.includes("ULTRA4DX")) return "ULTRA 4DX";
  if (z.includes("IMAX")) return "IMAX";
  if (z.includes("4DX")) return "4DX";
  if (z.includes("SCREENX") || z === "SX") return "SCREENX";
  if (/DOLBY|SOUNDX|ATMOS|기타|SPHEREX|STARIUM|SWEETBOX|PRIVATE|TEMPUR|GOLDCLASS|CINEDECHEF|PRIME/.test(z)) return "기타";
  if (z === "전체" || z === "ALL") return "전체";
  return null;
}

const squash = (s: string) => text(s).toLowerCase().replace(/[\s_()]/g, "");

export interface ColSpec { key: string; label: string; names: string[] }

export const FORMAT_SPECS: ColSpec[] = [
  { key: "site", label: "극장명", names: ["극장명", "극장", "사이트", "사이트명", "site", "name", "theater"] },
  { key: "format", label: "포맷", names: ["포맷", "특별관", "특별관포맷", "format", "상영관종류"] },
  { key: "screens", label: "관 수", names: ["관수", "관 수", "상영관수", "screencount", "screens"] },
  { key: "seats", label: "좌석 수", names: ["좌석수", "좌석 수", "특별관좌석수", "formatseats", "seats"] },
  { key: "note", label: "비고", names: ["비고", "메모", "note"] },
];
export const QTY_SPECS: ColSpec[] = [
  { key: "site", label: "극장명", names: FORMAT_SPECS[0].names },
  { key: "format", label: "포맷", names: FORMAT_SPECS[1].names },
  { key: "qty", label: "고정 수량", names: ["고정수량", "고정 수량", "수량", "fixedqty", "qty", "배분수량"] },
  { key: "note", label: "비고", names: ["비고", "메모", "note"] },
];

const specOf = (specs: ColSpec[], h: string) => specs.find((s) => s.names.some((n) => squash(n) === squash(h)));

/** 첫 시트에서 아는 열 이름이 2개 이상인 첫 줄을 머리글로 봄 (설계안 9장 공통 형식 확인) */
export function findHeader(rows: Grid, specs: ColSpec[], alsoKnown: (h: string) => boolean = () => false) {
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const head = (rows[r] ?? []).map(text);
    const hits = head.filter((h) => h && (specOf(specs, h) || alsoKnown(h))).length;
    if (hits >= 2) {
      const idx: Record<string, number> = {};
      head.forEach((h, i) => {
        const s = h && specOf(specs, h);
        if (s && !(s.key in idx)) idx[s.key] = i;
      });
      return { row: r, head, idx };
    }
  }
  return null;
}

/** 머리글 아래 데이터 줄 (빈 줄에서 끝, 합계 줄 뺌). line = 엑셀 줄 번호 */
export function bodyRows(rows: Grid, headRow: number) {
  const out: { line: number; r: unknown[] }[] = [];
  for (let k = headRow + 1; k < rows.length; k++) {
    const r = rows[k] ?? [];
    if (r.every(blank)) break;
    if (isSummary(r[0]) || isSummary(r[1])) continue;
    out.push({ line: k + 1, r });
  }
  return out;
}

// ---------- 특별관 보유 ----------
export interface FormatRow { line: number; site: string; format: string; screens: number | null; seats: number | null; note: string }
export interface HallItem { id?: number; code: string; format: string; screens: number | null; seats: number | null; active: boolean; note?: string; title?: string }

export function parseFormats(rows: Grid, idxIn?: Record<string, number>) {
  const h = findHeader(rows, FORMAT_SPECS);
  const headRow = h?.row ?? 0;
  const idx = { ...(h?.idx ?? {}), ...(idxIn ?? {}) };
  const errors: Check[] = [];
  const missing = ["site", "format"].filter((k) => !(k in idx));
  if (missing.length) {
    errors.push(check("F-E01", "error", "극장명, 포맷 열을 찾지 못했습니다", missing.map((k) => FORMAT_SPECS.find((s) => s.key === k)!.label), "열 연결에서 직접 골라 주세요"));
    return { headRow, head: h?.head ?? (rows[0] ?? []).map(text), idx, items: [] as FormatRow[], errors };
  }
  const items: FormatRow[] = [];
  const unknown: string[] = [];
  const badNum: string[] = [];
  for (const { line, r } of bodyRows(rows, headRow)) {
    const site = text(r[idx.site]);
    if (!site) continue;
    const nums = (k: "screens" | "seats") => {
      if (!(k in idx) || blank(r[idx[k]])) return null;
      const v = num(r[idx[k]]);
      if (v == null || v < 0) { badNum.push(`${colLetter(idx[k])}${line} '${text(r[idx[k]])}'`); return null; }
      return v;
    };
    const screens = nums("screens"), seats = nums("seats");
    const note = "note" in idx ? text(r[idx.note]) : "";
    for (const part of text(r[idx.format]).split(/[,/;·+\n]+/).map((x) => x.trim()).filter(Boolean)) {
      const f = normFormat(part);
      if (!f || f === "전체") { unknown.push(`${colLetter(idx.format)}${line} '${part}'`); continue; }
      items.push({ line, site, format: f, screens, seats, note });
    }
  }
  if (unknown.length) errors.push(check("F-E02", "error", "모르는 포맷 값 (IMAX, 4DX, ULTRA 4DX, SCREENX, 기타만 받음)", unknown, FIX_FILE));
  if (badNum.length) errors.push(check("F-E04", "error", "관 수·좌석 수가 숫자가 아니거나 0보다 작습니다", badNum, FIX_FILE));
  return { headRow, head: h?.head ?? [], idx, items, errors };
}

export interface Diff<T> { add: T[]; change: { before: T; after: T }[]; off: T[]; same: T[] }

/** 전체 교체 비교: 파일에 없는 기존 행은 끔 */
export function diffHalls(file: HallItem[], cur: HallItem[]): Diff<HallItem> {
  const byKey = new Map(cur.map((c) => [`${c.code}|${c.format}`, c]));
  const seen = new Set<string>();
  const d: Diff<HallItem> = { add: [], change: [], off: [], same: [] };
  for (const f of file) {
    const k = `${f.code}|${f.format}`;
    seen.add(k);
    const c = byKey.get(k);
    if (!c) d.add.push(f);
    else if (!c.active || (f.screens ?? null) !== (c.screens ?? null) || (f.seats ?? null) !== (c.seats ?? null) || (f.note ?? "") !== (c.note ?? "")) d.change.push({ before: c, after: { ...f, id: c.id } });
    else d.same.push(c);
  }
  for (const c of cur) if (c.active && !seen.has(`${c.code}|${c.format}`)) d.off.push(c);
  return d;
}

export function formatChecks(
  items: FormatRow[], codeOf: (n: string) => string, theaters: SiteRef[], planShowing: Set<string> | null,
): Check[] {
  const out: Check[] = [];
  const dup = new Map<string, number[]>();
  for (const it of items) {
    const code = codeOf(it.site);
    if (!code) continue;
    const k = `${code}|${it.format}`;
    dup.set(k, [...(dup.get(k) ?? []), it.line]);
  }
  const name = (code: string) => theaters.find((t) => t.code === code)?.name ?? code;
  const d = [...dup].filter(([, l]) => l.length > 1).map(([k, l]) => `${name(k.split("|")[0])} ${k.split("|")[1]} (${l.join(", ")}줄)`);
  if (d.length) out.push(check("F-E03", "error", "같은 극장 + 포맷이 두 번 나옵니다", d, FIX_FILE));
  if (planShowing?.size) {
    const miss = [...planShowing].filter((k) => !dup.has(k)).map((k) => `${name(k.split("|")[0])} ${k.split("|")[1]}`);
    if (miss.length) out.push(check("F-W01", "warn", "마지막 운영계획에서 상영(Showing Y)인데 보유 목록에 없는 극장 × 포맷", miss));
  }
  const x = [...new Set([...dup.keys()].map((k) => k.split("|")[0]))].filter((c) => theaters.find((t) => t.code === c)?.op.trim() === "X").map(name);
  if (x.length) out.push(check("F-W02", "warn", "경품운영 X 극장 (IMC 후보가 되지 않음)", x));
  return out;
}

// ---------- IMC 고정 수량 ----------
export type QtyShape = "long" | "wide";
export interface QtyRow { line: number; site: string; format: string; qty: number; note: string }
export interface QtyItem { id?: number; code: string; format: string; qty: number; active: boolean; note?: string; title?: string }

const wideFormat = (h: string) => {
  const f = normFormat(h);
  return f && f !== "기타" ? f : null;
};

export function parseQty(rows: Grid, opt: { shape?: QtyShape; idx?: Record<string, number>; wideCols?: number[] } = {}) {
  const h = findHeader(rows, QTY_SPECS, (x) => !!wideFormat(x));
  const headRow = h?.row ?? 0;
  const head = h?.head ?? (rows[0] ?? []).map(text);
  const idx = { ...(h?.idx ?? {}), ...(opt.idx ?? {}) };
  const autoWide = head.map((x, i) => (i !== idx.site && wideFormat(x) ? i : -1)).filter((i) => i >= 0);
  const shape: QtyShape = opt.shape ?? ("qty" in idx || !autoWide.length ? "long" : "wide");
  const wideCols = opt.wideCols ?? autoWide;
  const errors: Check[] = [];
  const missing = !("site" in idx) ? ["극장명"] : shape === "long" ? ("qty" in idx ? [] : ["고정 수량"]) : wideCols.length ? [] : ["포맷 열"];
  if (missing.length) {
    errors.push(check("Q-E01", "error", "극장명 또는 수량 열을 찾지 못했습니다", missing, "열 연결에서 직접 골라 주세요"));
    return { headRow, head, idx, shape, wideCols, items: [] as QtyRow[], errors };
  }
  const items: QtyRow[] = [];
  const bad: string[] = [];
  const badFmt: string[] = [];
  const take = (line: number, site: string, fmt: string, cell: unknown, col: number, note: string) => {
    if (blank(cell)) return;
    const v = num(cell);
    if (v == null || v < 0 || !Number.isInteger(v)) { bad.push(`${colLetter(col)}${line} '${text(cell)}'`); return; }
    items.push({ line, site, format: fmt, qty: v, note });
  };
  for (const { line, r } of bodyRows(rows, headRow)) {
    const site = text(r[idx.site]);
    if (!site) continue;
    const note = "note" in idx ? text(r[idx.note]) : "";
    if (shape === "long") {
      let fmt = "전체";
      if ("format" in idx && !blank(r[idx.format])) {
        const f = normFormat(r[idx.format]);
        if (!f) { badFmt.push(`${colLetter(idx.format)}${line} '${text(r[idx.format])}'`); continue; }
        fmt = f;
      }
      take(line, site, fmt, r[idx.qty], idx.qty, note);
    } else {
      for (const c of wideCols) take(line, site, wideFormat(head[c]) ?? normFormat(head[c]) ?? "전체", r[c], c, note);
    }
  }
  if (bad.length) errors.push(check("Q-E02", "error", "수량이 0 이상 정수가 아닙니다", bad, FIX_FILE));
  if (badFmt.length) errors.push(check("Q-E02", "error", "모르는 포맷 값", badFmt, FIX_FILE));
  return { headRow, head, idx, shape, wideCols, items, errors };
}

export function diffQty(file: QtyItem[], cur: QtyItem[]): Diff<QtyItem> {
  const byKey = new Map(cur.map((c) => [`${c.code}|${c.format}`, c]));
  const seen = new Set<string>();
  const d: Diff<QtyItem> = { add: [], change: [], off: [], same: [] };
  for (const f of file) {
    const k = `${f.code}|${f.format}`;
    seen.add(k);
    const c = byKey.get(k);
    if (!c) d.add.push(f);
    else if (!c.active || c.qty !== f.qty || (f.note ?? "") !== (c.note ?? "")) d.change.push({ before: c, after: { ...f, id: c.id } });
    else d.same.push(c);
  }
  for (const c of cur) if (c.active && !seen.has(`${c.code}|${c.format}`)) d.off.push(c);
  return d;
}

export function qtyChecks(items: QtyRow[], codeOf: (n: string) => string, theaters: SiteRef[], held: Set<string>): Check[] {
  const out: Check[] = [];
  const name = (code: string) => theaters.find((t) => t.code === code)?.name ?? code;
  const lines = new Map<string, number[]>();
  const sums: Record<string, number> = {};
  for (const it of items) {
    const code = codeOf(it.site);
    if (!code) continue;
    const k = `${code}|${it.format}`;
    lines.set(k, [...(lines.get(k) ?? []), it.line]);
    sums[it.format] = (sums[it.format] ?? 0) + it.qty;
  }
  const dup = [...lines].filter(([, l]) => l.length > 1).map(([k, l]) => `${name(k.split("|")[0])} ${k.split("|")[1]} (${l.join(", ")}줄)`);
  if (dup.length) out.push(check("Q-E03", "error", "같은 극장 + 포맷이 두 번 나옵니다", dup, FIX_FILE));
  if (held.size) {
    const notHeld = [...lines.keys()].filter((k) => !k.endsWith("|전체") && !held.has(k)).map((k) => `${name(k.split("|")[0])} ${k.split("|")[1]}`);
    if (notHeld.length) out.push(check("Q-W01", "warn", "특별관 보유 목록에 없는 극장 + 포맷", notHeld));
    const noQty = [...held].filter((k) => !lines.has(k) && !lines.has(`${k.split("|")[0]}|전체`)).map((k) => `${name(k.split("|")[0])} ${k.split("|")[1]}`);
    if (noQty.length) out.push(check("Q-W03", "warn", "특별관 보유에는 있는데 고정 수량이 없음 (FIXED_QTY_MISSING 규칙으로 처리)", noQty));
  }
  const x = [...new Set([...lines.keys()].map((k) => k.split("|")[0]))].filter((c) => theaters.find((t) => t.code === c)?.op.trim() === "X").map(name);
  if (x.length) out.push(check("Q-W02", "warn", "경품운영 X 극장", x));
  const sumList = Object.entries(sums).sort((a, b) => QTY_CHOICES.indexOf(a[0]) - QTY_CHOICES.indexOf(b[0]) || cmpCp(a[0], b[0])).map(([f, n]) => `${f} 합 ${n.toLocaleString()}`);
  if (sumList.length) out.push(check("Q-W04", "warn", "포맷별 합계 (건 수량과 다르면 FIXED_QTY_MISMATCH 규칙으로 처리)", sumList));
  return out;
}

/** 파일에 나온 포맷만 비교 대상으로 (IMC 표에 없는 ULTRA 4DX·기타·전체 행은 끄지 않음) */
export const inFormats = <T extends { format: string }>(cur: T[], formats: Iterable<string>) => {
  const s = new Set(formats);
  return cur.filter((c) => s.has(c.format));
};

// ---------- IMC팀 특별관 포스터 수량 표: 포맷 블록(번호·극장명·좌석수·포스터 수)이 옆으로 나란히 ----------
export interface ImcBlock {
  format: string | null; title: string; left: number; siteCol: number; seatCol: number; qtyCol: number;
  rows: number; seats: number; qty: number; total: { line: number; seats: number | null; qty: number | null } | null;
}

const IMC_SITE = ["극장명", "극장", "사이트명"];
const IMC_SEATS = ["좌석수", "좌석", "특별관좌석수"];
const IMC_QTY = ["포스터수", "포스터", "포스터수량", "고정수량", "수량", "배분수량"];
const isIn = (names: string[]) => (h: string) => !!h && names.includes(squash(h));
const blockFormat = (v: unknown) => {
  const f = normFormat(v);
  return f && f !== "전체" && f !== "기타" ? f : null;
};

/** 극장명 열이 minBlocks 개 이상인 머리글 줄과 블록 범위 */
export function findImcHeader(rows: Grid, minBlocks = 2) {
  for (let r = 0; r < Math.min(rows.length, 30); r++) {
    const head = (rows[r] ?? []).map(text);
    const sites = head.map((h, i) => (isIn(IMC_SITE)(h) ? i : -1)).filter((i) => i >= 0);
    if (sites.length < minBlocks) continue;
    const blocks = sites.map((s, i) => {
      const lo = i ? sites[i - 1] + 1 : 0;
      const hi = i < sites.length - 1 ? sites[i + 1] - 1 : head.length - 1;
      let left = s;
      while (left - 1 >= lo && head[left - 1]) left--;
      let right = s;
      while (right + 1 <= hi && head[right + 1]) right++;
      const span = Array.from({ length: right - left + 1 }, (_, k) => left + k);
      const above = rows[r - 1] ?? [];
      const titleCell = span.map((c) => text(above[c])).find(Boolean) ?? "";
      const format = span.map((c) => blockFormat(head[c])).find(Boolean) ?? blockFormat(titleCell);
      const seatCol = span.find((c) => isIn(IMC_SEATS)(head[c])) ?? -1;
      const qtyCol = span.find((c) => isIn(IMC_QTY)(head[c])) ?? -1;
      return { format, title: titleCell || (format ?? ""), left, siteCol: s, seatCol, qtyCol };
    });
    if (blocks.every((b) => b.qtyCol < 0)) continue;
    return { row: r, head, blocks };
  }
  return null;
}

/** 포맷 블록이 옆으로 나란한 IMC 표인지 (극장명 열 2개 이상 + 포스터 수 열) */
export const isImcBlocks = (rows: Grid) => !!findImcHeader(rows, 2);

/** IMC 표 → 특별관 보유(halls) + 고정 수량(qty). 블록마다 '합계' 줄에서 끝나고 그 줄과 합을 맞춰 봄 */
export function parseImcBlocks(rows: Grid, minBlocks = 1) {
  const h = findImcHeader(rows, minBlocks);
  const errors: Check[] = [];
  const halls: FormatRow[] = [];
  const qty: QtyRow[] = [];
  if (!h) {
    errors.push(check("I-E01", "error", "극장명·포스터 수 열이 있는 머리글 줄을 찾지 못했습니다 (IMC 표 양식이 아님)", ["극장명", "포스터 수"], FIX_FILE));
    return { headRow: 0, head: [] as string[], blocks: [] as ImcBlock[], halls, qty, errors, warns: [] as Check[] };
  }
  const noFmt: string[] = [], noQtyCol: string[] = [], badQty: string[] = [], badSeat: string[] = [], emptyQty: string[] = [], totalDiff: string[] = [], noTotal: string[] = [];
  const blocks: ImcBlock[] = [];
  for (const b of h.blocks) {
    const where = `${colLetter(b.left)}~${colLetter(Math.max(b.qtyCol, b.seatCol, b.siteCol))}열`;
    if (!b.format) { noFmt.push(`${where} '${b.title || h.head[b.left] || "제목 없음"}'`); continue; }
    if (b.qtyCol < 0) { noQtyCol.push(`${b.format} (${where})`); continue; }
    const blk: ImcBlock = { ...b, rows: 0, seats: 0, qty: 0, total: null };
    for (let k = h.row + 1; k < rows.length; k++) {
      const r = rows[k] ?? [];
      const line = k + 1;
      const lead = Array.from({ length: b.siteCol - b.left + 1 }, (_, i) => r[b.left + i]);
      if (lead.some(isSummary)) {
        blk.total = { line, seats: b.seatCol >= 0 ? num(r[b.seatCol]) : null, qty: num(r[b.qtyCol]) };
        break;
      }
      const site = text(r[b.siteCol]);
      if (!site) continue;
      let seats: number | null = null;
      if (b.seatCol >= 0 && !blank(r[b.seatCol])) {
        const v = num(r[b.seatCol]);
        if (v == null || v < 0) badSeat.push(`${colLetter(b.seatCol)}${line} '${text(r[b.seatCol])}'`);
        else seats = v;
      }
      halls.push({ line, site, format: b.format, screens: null, seats, note: "" });
      blk.rows++;
      blk.seats += seats ?? 0;
      const cell = r[b.qtyCol];
      if (blank(cell)) { emptyQty.push(`${b.format} ${site} (${colLetter(b.qtyCol)}${line})`); continue; }
      const v = num(cell);
      if (v == null || v < 0 || !Number.isInteger(v)) { badQty.push(`${colLetter(b.qtyCol)}${line} '${text(cell)}'`); continue; }
      qty.push({ line, site, format: b.format, qty: v, note: "" });
      blk.qty += v;
    }
    if (!blk.total) noTotal.push(blk.format!);
    else if ((blk.total.qty != null && blk.total.qty !== blk.qty) || (blk.total.seats != null && blk.seatCol >= 0 && blk.total.seats !== blk.seats)) {
      totalDiff.push(`${blk.format}: 읽은 합 포스터 ${blk.qty.toLocaleString()}·좌석 ${blk.seats.toLocaleString()} ≠ 합계 줄(${blk.total.line}줄) 포스터 ${blk.total.qty?.toLocaleString() ?? "—"}·좌석 ${blk.total.seats?.toLocaleString() ?? "—"}`);
    }
    blocks.push(blk);
  }
  const seen = new Map<string, number>();
  for (const b of blocks) seen.set(b.format!, (seen.get(b.format!) ?? 0) + 1);
  const twice = [...seen].filter(([, n]) => n > 1).map(([f]) => f);
  if (noFmt.length) errors.push(check("I-E02", "error", "블록 제목(IMAX·4DX·SX)을 찾지 못한 블록", noFmt, "블록 맨 위 칸에 포맷 이름을 넣어 주세요"));
  if (noQtyCol.length) errors.push(check("I-E03", "error", "포스터 수 열이 없는 블록", noQtyCol, FIX_FILE));
  if (twice.length) errors.push(check("I-E04", "error", "같은 포맷 블록이 두 번 나옵니다", twice, FIX_FILE));
  if (badQty.length) errors.push(check("Q-E02", "error", "포스터 수가 0 이상 정수가 아닙니다", badQty, FIX_FILE));
  if (badSeat.length) errors.push(check("F-E04", "error", "좌석 수가 숫자가 아니거나 0보다 작습니다", badSeat, FIX_FILE));
  const warns: Check[] = [];
  if (totalDiff.length) warns.push(check("I-W01", "warn", "블록 합계 줄과 읽은 합이 다릅니다 (숨긴 줄·수식 확인)", totalDiff));
  if (noTotal.length) warns.push(check("I-W02", "warn", "합계 줄이 없는 블록 (끝까지 읽음)", noTotal));
  if (emptyQty.length) warns.push(check("I-W03", "warn", "포스터 수가 비어 있음 (특별관 보유에만 넣고 고정 수량은 없음)", emptyQty));
  return { headRow: h.row, head: h.head, blocks, halls, qty, errors, warns };
}
export type ImcParsed = ReturnType<typeof parseImcBlocks>;
