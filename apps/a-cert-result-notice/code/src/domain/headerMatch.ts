// 원천 Excel 열 이름 맞추기. Contoso 실제 인사 파일(2026-11-03)은 열 이름이 7행에 있고(1–6행은 제목·안내),
// 「4. 26년 신청여부」처럼 앞에 번호가 붙거나 「1.기술인증제 대상여부\n(직군,직무분류)」처럼 줄바꿈이 섞이며, 「직급(변환)」처럼 뒤에 설명이 붙는다.

/** 비교용 열 이름: 호환 정규화 → 앞 번호(「4.」「3)」) 떼기 → 공백·줄바꿈 모두 빼기 → 소문자 */
export function headerKey(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return text.normalize("NFKC").replace(/^\s*\d{1,2}\s*[.)]\s*/u, "").replace(/\s+/gu, "").toLowerCase();
}

/** 실제 열 이름이 찾는 이름과 같거나(비교용 이름 기준) 찾는 이름으로 시작하면 참 (예: 「직급(변환)」 ← 「직급」) */
export function headerMatches(actual: unknown, wanted: string): boolean {
  const a = headerKey(actual);
  const w = headerKey(wanted);
  return w !== "" && (a === w || a.startsWith(w));
}

/** 열 이름 행을 찾을 때 보는 위쪽 행 수 */
export const HEADER_SCAN_ROWS = 20;
/** 인사 파일의 열 이름 행을 알아보는 열(이 중 둘 이상이 같은 행에 있어야 한다) */
export const HR_ANCHORS: readonly string[] = ["전자 메일 주소", "전자메일 주소", "성명", "26년 신청 분야", "직급"];

/**
 * 열 이름 행의 위치. 첫 행이 이미 열 이름이면(예전 파일) 0, 아니면 위쪽 HEADER_SCAN_ROWS행 안에서
 * anchors 중 둘 이상과 정확히(비교용 이름 기준) 맞는 칸이 있는 첫 행. 못 찾으면 0(예전처럼 첫 행)
 */
export function headerRowIndex(rows: ReadonlyArray<ReadonlyArray<unknown>>, anchors: readonly string[] = HR_ANCHORS): number {
  const keys = new Set(anchors.map(headerKey));
  const hits = (row: ReadonlyArray<unknown>) => new Set(row.map(headerKey).filter(key => keys.has(key))).size;
  if (!rows.length || hits(rows[0]) >= 2) return 0;
  const limit = Math.min(rows.length, HEADER_SCAN_ROWS);
  for (let index = 1; index < limit; index++) if (hits(rows[index]) >= 2) return index;
  return 0;
}
