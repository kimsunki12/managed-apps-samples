import type { BatchRound, CandidateRecord } from "./store.ts";
import { STD_FIELD_ORDER } from "../domain/fields.ts";
import { stdFieldOfCandidate } from "../domain/fromCandidate.ts";
import { GROWTH_PATHS, buildCatalog, growthPathFingerprint, type GrowthPathCatalog } from "../domain/growthPathData.ts";

// 결과지 출력(배치·계산·문구)이 바뀌면 올린다. 같은 버전이면 저장된 PDF를 다시 쓴다(sharepoint.ts findReviewedPdf)
// v3: 10-23 최종 배치. v4: 스킬 정답률 원천값, 연도 표시, 긴 스킬 목록 분할 (Codex 리뷰 612ac5b). v5: 03 성장경로 ①, 핵심 요약 머리줄. v6: 등급 막대 네 칸 같은 폭, 방사형 두 줄 이름표, 줄바꿈 keep-all
// v7: 등급 막대 점수 범위 비율 폭 + 현재 등급 칸 강조, Target 배지 달성·미달성 색 (최종 샘플 대조 13_결과지_샘플대조)
// v8: 점수 합계의 부동소수점 오차를 소수 9자리에서 지워 경계 아래 등급이 나오지 않게 함 (v10에서 십진 계산으로 대체)
// v9: 10-29 최종 결과지 시안 배치 (02 종합 진단 박스 제거, 03 ① 전문가 성장 Track·성장 가이드, 03 ② 분야별 고정 경로, 푸터 문구, Brand Sans 폰트·CI 로고)
// v10: 점수·등급·다음 등급까지 남은 점수를 처리(process_inputs.py)가 계산한 값 그대로 싣는다 (Wave 2 T1, D1). 앱이 다시 계산하던 때와 값이 다른 사람(운영 기준표 가중치·가산점이 앱 기본값과 다른 경우)의 저장된 결과지는 낡은 것이 된다
// v11: Wave 3. 등급은 반올림 없는 정확한 값으로 판정하고 점수는 소수 1자리 버림·다음 등급까지 남은 점수는 올림·스킬 정답률은 정수 버림에 라벨 75/50으로 보인다(T12·T13), 추이 배지·각주(T7), 헤더 배너를 10-29 시안 모양으로(T8)
// v12: 03 성장경로 카드 문구집 v7.2(2026-11-03). ② 카드 3장 → 2장(Path 표시·유형 칩 없음), ①·② 제목과 카드 소제목을 Contoso 공통 문구로, 하단 주석 추가.
//      01-④ 역량평가 반영: 인사 파일 6·7번 평가 대상자 중 하나라도 N이면 영역 전체를 회색 빗금으로 가림(Contoso 2026-11-03)
// v13: 결과지를 A4 한 쪽에 담는다(Contoso 요청 2026-11-06). 배치를 촘촘히 하고, 넘치면 결과지 폭을 넓혀 줄을 다시 나눈 뒤 한 쪽에 맞춰 줄인다
// v14: 한 쪽에 넘치는 결과지를 폭을 넓히거나 줄여 밀어 넣지 않고(글자가 작아져 깨져 보였다) 같은 크기로 다음 쪽에 넘긴다.
//      덩어리(상자·표 행·스킬 카드)를 가르지 않고, 둘째 쪽부터 이름·응시차수 머리줄을 붙인다. 한 쪽에 들어가는 결과지는 v13과 화소까지 같다
// v15: Contoso 11/9 시트 2 No.1~5. 01-① ▼ 꼭짓점을 본인 등급 칸 안 점수 위치에·구간 글자 범위 표기, 01-② 산식 상자 3단 정렬,
//      01-③ 막대 색을 등급 × 역량평가 반영 여부로, 01-④ 등급별 반영 기준 4줄 한 줄 배치
// v16: Contoso 11/9 시트 1-3. Case별 01-③ 카드 · 태그(멀티스킬 +1 · 미취득 · 불인정), 01-④ 점선 원 · +1 배지, 우측 패널 상자, 각주 띠,
//      역량평가 미대상자(Case C) 음영을 01-④ 상자에 더해 01-③ 반영 태그 · 각주에도 덮는다.
//      02 핵심스킬별 진단 두 단 배치(왼쪽 태그 · 방사형 · 범례 38% · 오른쪽 카드 62%, 방사형 확대 · 꼭짓점 점 · 범례 「내 정답률」, 2_결과지 레이아웃 7번)도 함께 싣는다.
//      02 핵심 요약 잘한 점 2개 고정(부재 문장 제거, 2_결과지 6번)
//      SW(BA) 일반 양식(J69, 바이브 박스 · 부제 없음)
// v17: J109(Contoso 11/30 메일 2). 01-① 등급 막대 구간 글자를 시작점만(0~ / 60~ / 75~ / 90~), 03 ① 성장경로 무등급 「~59점」 → 「0점~」.
//      v16으로 저장된 PDF는 옛 구간 글자라 다시 쓰지 않는다(메일 발송 게이트에서 「PDF 없음」, 검수 화면에서 다시 만든다)
// v18: J111(Contoso 12/1 카드 문구집 v7.3 전문가 반영). 03 ② 카드 문구(ERP·N/W·AI·DS·DE)가 바뀌고 주요 업무 예시가 최대 3개(AI(비전)·AI(MLOps) Path A).
//      카드 문구는 reportSourceText에 들어가지 않아 버전을 올려야 v17로 저장된 PDF를 다시 쓰지 않는다
// v19: J113(Contoso 12/2 메일 3 · 4번). 최종점수를 소수 첫째 자리에서 반올림한 정수로(등급도 그 값으로), 01-② 최종점수 아래 「(소수점 첫째자리 반올림)」
//      (100점으로 잘리면 「(최대 100점)」만), 01-① 막대 구간 글자를 범위(0~59 / 60~74 / 75~89 / 90~100)로 되돌림, 03 성장경로 가이드가
//      쪽 경계에 걸리면 제목 · ① · ②를 통째로 다음 쪽에. v18로 저장된 PDF는 옛 점수 · 배치라 다시 쓰지 않는다
// (J114, 버전 그대로) 03 ② 카드가 1개인 분야도 그린다. 카드 2개 분야의 결과지는 v19와 같다. 카드 문구는 이제 분야별 지문으로 원본 지문에 들어가므로
//      (reportSourceText · GROWTH_PATH_PDF_BASELINE) 카드를 고칠 때 버전을 올리지 않는다. 카드가 바뀐 분야 응시자의 PDF만 낡은 것이 된다
export const PDF_TEMPLATE_VERSION = "contoso-report-image-v19";
/** v19 결과지가 그린 03 ② 카드의 분야별 지문(growthPathFingerprint, 카드 문구집 v7.3 = J111 growthPaths.json). 바꾸지 않는다.
 *  지금 카드가 이와 같은 분야는 원본 지문에 카드가 들어가지 않아 v19로 저장한 PDF를 그대로 쓰고, 다른 분야(카드 문구 · 개수가 바뀐 분야)만 PDF를 다시 만든다.
 *  여기에 없는 분야(표준 분야가 아니거나 빈 분야)는 「카드 없음」이 기준이다 */
export const GROWTH_PATH_PDF_BASELINE: Readonly<Record<string, string>> = {
  "SW(WEB)": "bb11156f181c94dd", "SW(APP)": "974cc4e580c6db76", "SW(BA)": "e854d0dc4ab180b6", "PM": "bff0afca535c7cbe",
  "ERP(FI)": "3eefdfc3746aecee", "ERP(CO)": "3741e267eabfc34b", "ERP(MM)": "e1830993b8b0db96", "ERP(SD)": "ee50332588531bc0", "ERP(PP)": "5dd37f0b7337cd87",
  "Security(네트워크/클라우드)": "720f909bed08c853", "Security(보안진단/침투테스트)": "8520cf320ace0027",
  "Security(PC/서버/내부정보)": "6afbf2e3419ab6fd", "Security(개인정보/컴플라이언스)": "5ebf511cccafd800",
  "QA": "9a4e84c3825e99d2", "TA": "04ac4906ca4d30f8", "AA": "ff8e932b55edeef3", "DBA(Oracle)": "55db3f5e6cded367", "DBA(MSSQL)": "c159148cd11b3b00",
  "DA": "4a89a8fd51d0601f", "AI(언어)": "0dd167920fa5c1a2", "AI(비전)": "910d5bce04204bc0", "AI(MLOps)": "8d5487872b34887a",
  "DS": "516c8e9e77ff6d61", "DE": "24b7c3e77aa445f0", "Infra": "150f954cbdbea0c6", "Cloud": "32bb416e41babec4", "N/W": "4c4c5af48c6f1ca3",
};
const NO_CARDS_MARK = growthPathFingerprint("", buildCatalog({ fields: {} }));
/** 원본 지문에 넣을 그 분야의 카드 지문. 기준(GROWTH_PATH_PDF_BASELINE)과 같으면 null이라 원본 지문이 J114 전과 같다 */
export function growthPathPdfMark(stdField: string, catalog: GrowthPathCatalog = GROWTH_PATHS): string | null {
  const now = growthPathFingerprint(stdField, catalog);
  return now === (Object.hasOwn(GROWTH_PATH_PDF_BASELINE, stdField) ? GROWTH_PATH_PDF_BASELINE[stdField] : NO_CARDS_MARK) ? null : now;
}
/** 카드가 v19 기준과 달라 PDF를 다시 만들어야 하는 분야(표준 분야 순서, 그다음 카드 데이터에만 있는 분야). 배포 전 확인용 */
export function growthPathPdfChangedFields(catalog: GrowthPathCatalog = GROWTH_PATHS): string[] {
  const names = [...new Set([...STD_FIELD_ORDER, ...Object.keys(GROWTH_PATH_PDF_BASELINE), ...catalog.fields.keys()])];
  return names.filter((name) => growthPathPdfMark(name, catalog) !== null);
}
export const MAX_PDF_BYTES = 5_000_000;
/** 결과지를 그리는 폭(px). 넘쳐도 이 폭(글자 크기) 그대로 다음 쪽으로 넘긴다 */
export const PDF_WIDTH = 1040;
/** A4(210×297mm) 한 쪽 안쪽 여백(mm) */
export const PDF_MARGIN_MM = 6;
/** 여백을 뺀 A4 영역의 높이 ÷ 폭. 결과지 높이 ÷ 폭이 이보다 작거나 같으면 한 쪽 폭을 다 쓰고도 들어간다 */
export const PDF_PAGE_ASPECT = (297 - 2 * PDF_MARGIN_MM) / (210 - 2 * PDF_MARGIN_MM);
export interface PdfSource {
  batch: BatchRound;
  candidate: CandidateRecord;
  runId: string;
  sourceHash: string;
  diagnosticVersion: string;
  reviewedBy: string;
  reviewedAt: string;
}
export interface SavedPdf {
  /** 이번 저장에서 대상자 폴더 읽기 권한을 준 주소. 재조회한 PDF에는 없다 */
  sharedWith?: string;
  templateVersion: string;
  batchKey: string;
  runId: string;
  employeeId: string;
  sourceHash: string;
  diagnosticVersion: string;
  serverRelativePath: string;
  sha256: string;
  bytes: number;
  pages: number;
  createdAt: string;
  /** 만들 때의 모드(테스트 모드면 시험 열람 계정에만 권한이 있다). 예전 이력에는 없고, 그때 빌드 상수로 본다 (domain/noticeMode.ts pdfMadeInTestMode) */
  testMode?: boolean;
}
/** 결과지 PDF 원본 글. 이 글의 지문(sourceHash)이 바뀌면 저장된 PDF는 낡은 것이 된다.
 *  응시자 분야의 03 ② 카드가 v19 기준과 다를 때만 growthPaths(카드 지문)를 더한다(J114). 그래서 카드를 고친 분야 응시자의 PDF만 다시 만든다 */
export function reportSourceText(batch: BatchRound, candidate: CandidateRecord, runId: string, diagnosticVersion: string,
  catalog: GrowthPathCatalog = GROWTH_PATHS) {
  const { emailStatus: delivery, emailSentAt: sent, emailError: error, ...report } = candidate;
  void delivery; void sent; void error;
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object")
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, canonical(entry)]));
    return value;
  };
  const growthPaths = growthPathPdfMark(stdFieldOfCandidate(candidate), catalog);
  return JSON.stringify(canonical({ version: PDF_TEMPLATE_VERSION, runId, diagnosticVersion, report,
    batch: { id: batch.id, year: batch.year, round: batch.round, examDate: batch.examDate }, ...(growthPaths ? { growthPaths } : {}) }));
}
/** 기본 폭 그대로 A4 한 쪽(여백 안)에 담기는 결과지 높이(px). 이보다 길면 글자를 줄이지 않고 다음 쪽으로 넘긴다 */
export const PDF_PAGE_HEIGHT = PDF_WIDTH * PDF_PAGE_ASPECT;
/** 저장 이력이 받는 가장 많은 쪽 수 (sharepoint.ts storeReviewedPdf) */
export const PDF_MAX_PAGES = 20;
/** 결과지 안의 덩어리(결과지 위에서 잰 px). section은 결과지 바로 아래 덩어리(제목·상자·상자 묶음), 아니면 나누지 않을 작은 덩어리(줄·카드·표 행).
 *  whole은 여러 큰 덩어리를 묶은 것(03 성장경로 가이드의 제목 · ① · ②, J113)으로, 한 쪽에 들어가면 가르지 않고 통째로 다음 쪽에 넘긴다 */
export interface PdfBlock { top: number; bottom: number; section: boolean; heading: boolean; whole?: boolean }
export interface PdfSlice { top: number; bottom: number }
/** 제목 바로 아래(이만큼 안)에서는 쪽을 나누지 않는다. 제목만 앞 쪽에 홀로 남지 않게 한다 */
const HEADING_KEEP_PX = 16;
/**
 * 결과지(높이 height px)를 쪽으로 나눈다. 첫 쪽은 firstRoom, 다음 쪽은 nextRoom(이어지는 머리줄을 뺀 높이)까지 담는다.
 * 나누는 자리는 덩어리의 위쪽 경계다. 작은 덩어리를 가로지르지 않고, 제목 바로 뒤가 아니어야 한다.
 * 걸친 큰 덩어리(section)가 새 쪽에 통째로 들어가면 그 덩어리 앞에서 나누고, 새 쪽보다 크면 그 안의 작은 덩어리 경계에서 나눈다.
 * 묶음(whole)은 새 쪽에 통째로 들어갈 때만 작은 덩어리처럼 가르지 않는다(J113: 03 성장경로 가이드). 새 쪽보다 크면 묶음이 없는 것과 같다.
 * 어디서도 나눌 수 없을 때만 쪽 높이에서 자른다.
 */
export function pdfPageSlices(height: number, firstRoom: number, nextRoom: number, blocks: readonly PdfBlock[]): PdfSlice[] {
  if (!Number.isFinite(height) || height <= 0) throw new Error("성적표 높이가 PDF 지원 범위를 벗어났습니다.");
  if (!(firstRoom > 0 && nextRoom > 0)) throw new Error("PDF 쪽 높이가 올바르지 않습니다.");
  const keep = blocks.filter(b => !b.section && (!b.whole || b.bottom - b.top <= nextRoom)),
    headings = blocks.filter(b => b.heading), sections = blocks.filter(b => b.section);
  const slices: PdfSlice[] = [];
  let start = 0;
  while (height - start > (slices.length ? nextRoom : firstRoom) + .5) {
    const limit = start + (slices.length ? nextRoom : firstRoom);
    const valid = (y: number) => y > start + 1 && y <= limit + .5 &&
      !keep.some(b => b.top < y - .5 && b.bottom > y + .5) &&
      !headings.some(h => h.top < y - .5 && h.bottom > y - HEADING_KEEP_PX);
    const best = (list: readonly PdfBlock[]) => list.map(b => b.top).filter(valid).reduce<number | undefined>((a, y) => a === undefined || y > a ? y : a, undefined);
    const straddling = sections.find(s => s.top < limit && s.bottom > limit + .5);
    const whole = best(sections);
    const cut = whole !== undefined && (!straddling || straddling.bottom - straddling.top <= nextRoom) ? whole : best(blocks) ?? limit;
    slices.push({ top: start, bottom: cut });
    start = cut;
    if (slices.length >= PDF_MAX_PAGES) throw new Error(`성적표가 ${PDF_MAX_PAGES}쪽을 넘어 PDF로 만들 수 없습니다.`);
  }
  slices.push({ top: start, bottom: height });
  return slices;
}
/** 결과지 이미지(폭·높이 px)를 여백 안쪽에 비율을 지켜 담는 배율(pt/px)과 위치. 가로는 가운데, 세로는 위에 붙인다 */
export function pdfPagePlacement(width: number, height: number) {
  const pt = 72 / 25.4, pageWidth = 210 * pt, pageHeight = 297 * pt, margin = PDF_MARGIN_MM * pt;
  const scale = Math.min((pageWidth - 2 * margin) / width, (pageHeight - 2 * margin) / height);
  return { pageWidth, pageHeight, scale, x: (pageWidth - width * scale) / 2, y: pageHeight - margin - height * scale };
}
export function pdfPixelRatio(width: number, height: number) {
  const ratio = Math.min(3, 16000 / height, 16000 / width, Math.sqrt(32_000_000 / (width * height)));
  if (!Number.isFinite(ratio) || ratio < 2) throw new Error("고해상도 PDF를 만들기에 성적표가 너무 깁니다.");
  return ratio;
}
export function assertPdfBytes(bytes: Uint8Array) {
  if (bytes.length < 100 || bytes.length >= MAX_PDF_BYTES)
    throw new Error("PDF 파일은 100 bytes 이상, 5,000,000 bytes 미만이어야 합니다.");
  const beginning = String.fromCharCode(...bytes.subarray(0, 8));
  const ending = String.fromCharCode(...bytes.subarray(Math.max(0, bytes.length - 1024)));
  if (!beginning.startsWith("%PDF-") || !ending.includes("%%EOF")) throw new Error("유효한 PDF 파일 서명이 없습니다.");
}
