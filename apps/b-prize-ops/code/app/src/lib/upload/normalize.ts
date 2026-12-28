// 엑셀 칸 값 정리·날짜·이름 맞추기 도우미. 규칙은 fabrikam_master\parse_preview.py 와 같음.
export type Cell = unknown;
export type Grid = Cell[][];

export const SUMMARY_WORDS = ["합계", "소계", "총계"];

export const blank = (v: Cell) => v == null || (typeof v === "string" && !v.trim());

/** 숫자 칸 → 숫자 (쉼표·% 제거). 숫자가 아니면 null */
export function num(v: Cell): number | null {
  if (blank(v) || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return null;
  const s = String(v).replace(/,/g, "").trim().replace(/%$/, "").trim();
  if (!s || !/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return null;
  return Number(s);
}

/** 글자 칸 → 공백 하나로 정리한 문자열 (3.0 → "3") */
export function text(v: Cell): string {
  if (v == null) return "";
  const s = v instanceof Date ? ymd(v) : String(v);
  return s.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

export const isSummary = (v: Cell) => typeof v === "string" && SUMMARY_WORDS.some((w) => v.includes(w));

export function colLetter(i: number): string {
  let s = "";
  let n = i + 1;
  while (n) {
    const r = (n - 1) % 26;
    n = Math.floor((n - 1) / 26);
    s = String.fromCharCode(65 + r) + s;
  }
  return s;
}

// ---------- 날짜 ('YYYY-MM-DD' 문자열로 다룸) ----------
const p2 = (n: number) => String(n).padStart(2, "0");
const fromUtc = (d: Date) => `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
const utc = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
export const ymd = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const addDays = (s: string, n: number) => fromUtc(new Date(utc(s) + n * 86400000));
export const diffDays = (a: string, b: string) => Math.round((utc(b) - utc(a)) / 86400000);
export const compact = (s: string) => s.replace(/-/g, "");

const DATE_PATTERNS = [
  /^(\d{4})-(1[0-2]|0[1-9]|[1-9])-(3[01]|[12]\d|0[1-9]|[1-9])$/,
  /^(\d{4})\.(1[0-2]|0[1-9]|[1-9])\.(3[01]|[12]\d|0[1-9]|[1-9])$/,
  /^(\d{4})\/(1[0-2]|0[1-9]|[1-9])\/(3[01]|[12]\d|0[1-9]|[1-9])$/,
  /^(\d{4})(1[0-2]|0[1-9]|[1-9])(3[01]|[12]\d|0[1-9]|[1-9])$/,
];

/** 엑셀 날짜 숫자, Date, '2026-10-07'·'2026.10.07'·'20261007' → 'YYYY-MM-DD' */
export function toDate(v: Cell): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : ymd(v);
  if (typeof v === "number") return Number.isFinite(v) ? addDays("1899-12-30", Math.trunc(v)) : null;
  const s = text(v).slice(0, 10);
  for (const re of DATE_PATTERNS) {
    const m = re.exec(s);
    if (!m) continue;
    const [y, mo, d] = [+m[1], +m[2], +m[3]];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d) return fromUtc(dt);
  }
  return null;
}

/** ISO 주차 'YYYY-Www' */
export function isoWeek(s: string): string {
  const t = utc(s);
  const wd = (new Date(t).getUTCDay() + 6) % 7; // 월=0
  const thu = new Date(t + (3 - wd) * 86400000);
  const y = thu.getUTCFullYear();
  const wk = 1 + Math.floor((thu.getTime() - Date.UTC(y, 0, 1)) / 86400000 / 7);
  return `${y}-W${p2(wk)}`;
}

/** 'YYYY-Www' → [월요일, 일요일] */
export function weekRange(yw: string): [string, string] | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(yw.trim());
  if (!m) return null;
  const y = +m[1], w = +m[2];
  const jan4 = Date.UTC(y, 0, 4);
  const mon = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * 86400000 + (w - 1) * 7 * 86400000;
  const a = fromUtc(new Date(mon));
  return [a, addDays(a, 6)];
}

/** 운영계획 기준일 다음 주 = 적용 주차 (예: 2026-11-05 목 → 2026-W46, 11/9~11/15) */
export const nextWeekOf = (planDate: string) => isoWeek(addDays(planDate, 7));

/** 파일명 안의 날짜 (20YYMMDD) */
export function dateInName(name: string): string | null {
  const m = /(20\d{6})/.exec(name);
  return m ? toDate(m[1]) : null;
}

// ---------- 영화 제목 ----------
const VERSION_WORDS =
  /더빙|자막|[234]D|4DX|SCREENX|IMAX|ULTRA|DOLBY|ATMOS|SOUNDX|LASER|특가|무대인사|GV|시사회|CC|LIVE|비상설|프리미어|상영회|굿즈|패키지|톡|대관|\d+분|^\s*S\s*$/i;

/** 앞쪽 [반값특가]·(비상설) 머리말과 끝쪽 (더빙)·(자막, 4DX 2D) 버전 표시를 뗀 기본 제목 */
export function baseTitle(v: Cell): string {
  let s = text(v);
  for (;;) {
    const m = /^(\[[^\]]*\]|\([^)]*\))\s*(.+)$/.exec(s);
    if (!m) break;
    s = m[2];
  }
  for (;;) {
    const m = /^(.+?)\s*\(([^()]*)\)$/.exec(s);
    if (!m || !VERSION_WORDS.test(m[2])) break;
    s = m[1];
  }
  return s.trim();
}

export const titleKey = (v: Cell) => baseTitle(v).toLowerCase().replace(/[^0-9a-z가-힣]/g, "");

/** 상품명 앞 표시 (S)·[반값특가] 등 */
export function productTag(v: Cell): string {
  const m = /^\s*[[(]([^\])]+)[\])]/.exec(text(v));
  return m ? m[1].trim() : "";
}

export const FORMAT_GROUPS = ["일반", "IMAX", "4DX", "ULTRA 4DX", "SCREENX"] as const;

/** 실적 영화종류 → 포맷 묶음 (IMAX LASER → IMAX, 4DX SOUNDX → 4DX, ULTRA 4DX 는 따로) */
export function formatGroup(kind: Cell): string {
  const k = text(kind).toUpperCase();
  if (k.includes("ULTRA 4DX")) return "ULTRA 4DX";
  for (const g of ["IMAX", "4DX", "SCREENX"]) if (k.includes(g)) return g;
  return "일반";
}

/** 특별관 종류 (영화종류 글자에 들어 있으면 보유로 봄). DOLBY ATMOS → DOLBY */
export const HALL_TYPES: [string, string][] = [
  ["IMAX", "IMAX"], ["4DX", "4DX"], ["ULTRA 4DX", "ULTRA 4DX"], ["SCREENX", "SCREENX"], ["DOLBY ATMOS", "DOLBY"], ["SOUNDX", "SOUNDX"],
];

// ---------- 극장 이름 ----------
export function siteKey(name: Cell, strip: string[]): string {
  let s = text(name);
  for (const tok of strip) if (tok) s = s.split(tok).join("");
  return s.trim();
}

/** 규칙 SITE_NAME_STRIP 값 → 토큰 (배분 엔진처럼 공백 토큰을 살림) */
export const stripTokens = (rule: string | undefined) => (rule || "Fabrikam, ").split(",");

/** difflib.SequenceMatcher.ratio 와 같은 유사도 */
export function similarity(a: string, b: string): number {
  const A = [...a], B = [...b];
  if (!A.length && !B.length) return 1;
  const match = (alo: number, ahi: number, blo: number, bhi: number): number => {
    let bi = alo, bj = blo, bk = 0;
    let len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (let j = blo; j < bhi; j++) {
        if (A[i] !== B[j]) continue;
        const k = (len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bk) { bi = i - k + 1; bj = j - k + 1; bk = k; }
      }
      len = next;
    }
    if (!bk) return 0;
    return bk + match(alo, bi, blo, bj) + match(bi + bk, ahi, bj + bk, bhi);
  };
  return (2 * match(0, A.length, 0, B.length)) / (A.length + B.length);
}

/** difflib.get_close_matches 와 같은 비슷한 이름 후보 */
export function closeMatches(word: string, options: string[], n = 2, cutoff = 0.5): string[] {
  return options
    .map((o) => [similarity(word, o), o] as const)
    .filter(([s]) => s >= cutoff)
    .sort((x, y) => y[0] - x[0] || (x[1] < y[1] ? 1 : x[1] > y[1] ? -1 : 0))
    .slice(0, n)
    .map(([, o]) => o);
}

export interface SiteRef { code: string; name: string; op: string; aliases?: string[] }
export type MatchHow = "원문 일치" | "별칭 일치" | "규칙 일치";
export interface SiteMatch { how: MatchHow | null; site: SiteRef | null; near: SiteRef[] }

/** Fabrikam 현업 자료에 나오는 줄임 이름 → 앱 극장 이름 (극장 별칭 칸이 비어 있어도 연결) */
export const BUILTIN_ALIASES: Record<string, string> = { "청주지웰": "청주지웰시티" };
const NOTE_TAIL = /\s*[([]\s*(추가|신규|예정|오픈\s*예정|신설|변경)\s*[)\]]\s*$/;
/** '인천 (추가)' → '인천'. '청주(서문)'처럼 이름의 일부인 괄호는 남김 */
export const stripNoteTail = (s: string) => s.replace(NOTE_TAIL, "").trim();

/** 파일의 극장 이름 → 앱 극장. 원문 그대로 → 별칭 → 규칙(Fabrikam·공백 제거) → 꼬리말 제거 → 기본 별칭 순서 */
export function siteMatcher(theaters: SiteRef[], strip: string[]) {
  const byRaw = new Map<string, SiteRef>();
  const byKey = new Map<string, SiteRef>();
  const byAlias = new Map<string, SiteRef>();
  for (const t of theaters) {
    byRaw.set(text(t.name), t);
    byKey.set(siteKey(t.name, strip), t);
  }
  for (const t of theaters) for (const a of t.aliases ?? []) {
    if (!a.trim()) continue;
    byAlias.set(text(a), t);
    if (!byAlias.has(siteKey(a, strip))) byAlias.set(siteKey(a, strip), t);
  }
  const find = (name: string): SiteMatch | null => {
    const k = siteKey(name, strip);
    if (byRaw.has(name)) return { how: "원문 일치", site: byRaw.get(name)!, near: [] };
    if (byAlias.has(name) || byAlias.has(k)) return { how: "별칭 일치", site: byAlias.get(name) ?? byAlias.get(k)!, near: [] };
    if (byKey.has(k)) return { how: "규칙 일치", site: byKey.get(k)!, near: [] };
    return null;
  };
  const cache = new Map<string, SiteMatch>();
  return (name: string): SiteMatch => {
    const hit = cache.get(name);
    if (hit) return hit;
    const bare = stripNoteTail(text(name));
    const builtin = BUILTIN_ALIASES[siteKey(bare, strip)];
    let r = find(name);
    if (!r && bare && bare !== name) { const b = find(bare); if (b) r = { ...b, how: "규칙 일치" }; }
    if (!r && builtin) { const b = find(builtin); if (b) r = { ...b, how: "별칭 일치" }; }
    if (!r) r = { how: null, site: null, near: closeMatches(siteKey(name, strip), [...byKey.keys()], 2, 0.5).map((x) => byKey.get(x)!) };
    cache.set(name, r);
    return r;
  };
}
export type SiteMatcher = ReturnType<typeof siteMatcher>;

/** 극장 별칭 컬럼 값 (줄바꿈·쉼표·세미콜론 구분) */
export const splitAliases = (s: string | null | undefined) =>
  (s ?? "").split(/[\r\n;,]+/).map((x) => x.trim()).filter(Boolean);
