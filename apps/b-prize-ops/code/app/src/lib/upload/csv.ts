// CSV 읽기·쓰기 (RFC 4180: 따옴표, "" 이스케이프, 따옴표 안 줄바꿈)
export type CsvVal = string | number | null | undefined;

export function parseCsvGrid(text: string): string[][] {
  const s = text.replace(/^\uFEFF+/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      cell += ch; i++; continue;
    }
    if (ch === '"') { quoted = true; i++; continue; }
    if (ch === ",") { row.push(cell); cell = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(cell); rows.push(row); row = []; cell = "";
      i += ch === "\r" && s[i + 1] === "\n" ? 2 : 1;
      continue;
    }
    cell += ch; i++;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/** 머리글 행 + 데이터 행 → 객체 배열 (값 앞뒤 공백 제거) */
export function parseCsvObjects(text: string): Record<string, string>[] {
  const g = parseCsvGrid(text);
  if (!g.length) return [];
  const head = g[0].map((h) => h.trim());
  return g.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])));
}

const q = (v: CsvVal) => {
  const s = v == null ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** UTF-8 BOM 붙은 CSV 텍스트 (엑셀에서 한글이 깨지지 않게) */
export function toCsv(head: string[], rows: CsvVal[][]): string {
  return "\uFEFF" + [head, ...rows].map((r) => r.map(q).join(",")).join("\r\n") + "\r\n";
}

/** 파이썬 '%g' 와 같은 표기 (유효숫자 6자리, 끝 0 제거) */
export function fmtG(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return "0";
  const exp = Math.floor(Math.log10(Math.abs(v)));
  if (exp < -4 || exp >= 6) {
    const [m, e] = v.toExponential(5).split("e");
    const mm = m.includes(".") ? m.replace(/0+$/, "").replace(/\.$/, "") : m;
    const n = Number(e);
    return `${mm}e${n < 0 ? "-" : "+"}${String(Math.abs(n)).padStart(2, "0")}`;
  }
  return String(Number(v.toPrecision(6)));
}

/** 파이썬 round(x, 2) 와 같은 반올림 (정확히 반인 경우 짝수 쪽) */
export function round2(v: number): number {
  const exact = v.toFixed(60);
  const dot = exact.indexOf(".");
  const tail = exact.slice(dot + 3);
  if (/^50*$/.test(tail)) {
    const base = Number(exact.slice(0, dot + 3));
    const last = Number(exact[dot + 2]);
    if (last % 2 === 0) return base;
  }
  return Number(v.toFixed(2));
}

/** 유니코드 코드 포인트 순 비교 (파이썬 sorted 와 같은 순서) */
export function cmpCp(a: string, b: string): number {
  if (a === b) return 0;
  const A = [...a], B = [...b];
  const n = Math.min(A.length, B.length);
  for (let i = 0; i < n; i++) {
    const x = A[i].codePointAt(0)!, y = B[i].codePointAt(0)!;
    if (x !== y) return x - y;
  }
  return A.length - B.length;
}
