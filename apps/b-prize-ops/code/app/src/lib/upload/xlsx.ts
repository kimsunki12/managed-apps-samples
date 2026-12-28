// 엑셀 첫 시트 → 칸 값 2차원 배열. CSP 때문에 blob: 워커를 못 써서 메인 스레드에서 읽음 (운영계획 0.2초, 실적 2~3초)
import { read, utils } from "xlsx";
import { parseCsvGrid } from "./csv";
import type { Grid } from "./normalize";

export interface Sheet { sheet: string; rows: Grid; ms: number }

export function readGrid(data: ArrayBuffer | Uint8Array, fileName = ""): Sheet {
  const t0 = performance.now();
  if (/\.csv$/i.test(fileName)) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    let txt = new TextDecoder("utf-8").decode(bytes);
    if (txt.includes("\uFFFD")) txt = new TextDecoder("euc-kr").decode(bytes);
    return { sheet: "CSV", rows: parseCsvGrid(txt), ms: performance.now() - t0 };
  }
  const wb = read(data, { type: "array", dense: true });
  const name = wb.SheetNames[0];
  const ws = wb.Sheets[name];
  const ref = ws["!ref"];
  const range = ref ? utils.decode_range(ref) : null;
  // 표가 B2 처럼 A1 이 아닌 곳에서 시작해도 칸 번호가 엑셀 열·행과 같도록 A1 부터 읽음
  if (range) { range.s.r = 0; range.s.c = 0; }
  const rows = utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null, blankrows: true, ...(range ? { range: utils.encode_range(range) } : {}) });
  return { sheet: name, rows, ms: performance.now() - t0 };
}

/** 원본 바이트 SHA-256 앞 16자 (같은 파일을 다시 올렸는지 확인용) */
export async function sha16(data: ArrayBuffer | Uint8Array): Promise<string> {
  const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
  const h = await crypto.subtle.digest("SHA-256", buf as BufferSource);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}
