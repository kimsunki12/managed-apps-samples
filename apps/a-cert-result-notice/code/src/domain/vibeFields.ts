// 바이브코딩 진단 대상 분야의 표기와 판정을 한 곳에 둔다 (Wave 2 T6).
//
// 같은 분야를 두 가지로 부르는 자료가 있었다.
//  - Contoso 표(표준 기술분야명): 대상은 SW(SE)와 AA이고, SW(SE)는 SW(WEB)·SW(APP)을 합친 이름이다. SW(BA)는 대상이 아니다(J66을 J69가 되돌림, Contoso 10/19 · 11/9 요청서 2번 E7)
//  - 받은 앱 처리(process_inputs.py): 신청정보의 직무분야 열 이름이 바이브 대상 목록(DEFAULT_VIBE_TRACKS, 예전 이름은 LEGACY_VIBE_TRACKS)에 있으면 대상이다.
//    예전 입력은 「SW개발」, 「AA」로 적는다. Wave 3 G4 이후 처리의 기본 목록은 표준 이름(SW(WEB)·SW(APP)·AA)이고 「SW개발」은 예전 이름으로 따로 받는다
// 아래 표의 한 줄이 대상 분야 하나이고, 어느 표기로 불러도 같은 답이 나온다.
//
// 후보자에 isVibeTrack이 있으면 그 값이 정답이다. 처리가 그 회차 운영 기준표(Settings.vibe_tracks)로 정한 값이라
// 이 기본 표와 다를 수 있다. 이 모듈은 후보자가 없는 곳(규칙 기본값, 후보자 없이 계산하는 폴백, 안내 문구)에서만 쓴다.
// 이 파일은 import가 없어야 한다: rules.ts·certRules.ts가 가져가고, 테스트가 .ts로 바로 읽는다.

export interface VibeFieldRow {
  /** process_inputs.py가 쓰는 직무분야 열 표기 */
  track: string;
  /** Contoso 표에서 부르는 이름 */
  contosoName: string;
  /** 앱이 쓰는 표준 기술분야명. 첫 번째가 대표 이름이다 */
  standard: readonly string[];
}

export const VIBE_FIELD_TABLE: readonly VibeFieldRow[] = [
  { track: "SW개발", contosoName: "SW(SE)", standard: ["SW(WEB)", "SW(APP)"] },
  { track: "AA", contosoName: "AA", standard: ["AA"] },
];

/** 신청정보 직무분야 열의 바이브 대상 표기 (SW개발, AA). 처리 원문과 같은지는 테스트가 맞춰 본다 (G4 이후 처리의 기본 목록은 표준 이름이고 SW개발은 LEGACY_VIBE_TRACKS) */
export const PYTHON_VIBE_TRACKS: readonly string[] = VIBE_FIELD_TABLE.map((row) => row.track);

/** 표준 기술분야명으로 펼친 대상 (SW(SE) = SW(WEB)·SW(APP), AA) */
export const VIBE_FIELDS: readonly string[] = VIBE_FIELD_TABLE.flatMap((row) => row.standard);

/** 화면 문구용 이름. Contoso 표의 표기를 따른다 */
export const VIBE_TARGET_LABEL: string = VIBE_FIELD_TABLE.map((row) => row.contosoName).join("·");

const ROW_BY_NAME = new Map<string, VibeFieldRow>(
  VIBE_FIELD_TABLE.flatMap((row) => [row.track, row.contosoName, ...row.standard].map((name): [string, VibeFieldRow] => [name, row])),
);

function rowOf(name: string): VibeFieldRow | null {
  return ROW_BY_NAME.get(name.trim()) ?? null;
}

/** 직무분야 열 표기·Contoso 표 이름·표준 기술분야명 중 어느 것으로 불러도 같게 판정한다 */
export function isVibeField(name: string): boolean {
  return rowOf(name) !== null;
}

// ── 연도별 켜고 끄기 (결정기록 J73) ──
// Contoso 11/9: 「바이브코딩 대상자는 금년도에만 내부 사정으로 비대상자와 동일하게 취급해서 레포트 제작. 내년에는 이전에 설계했던 것과 동일한 로직」.
// 아래 목록에 있는 연도는 SW(SE)(SW(WEB)·SW(APP))·AA도 비대상과 같다: 본진단 100%, 바이브 점수 없음, 일반 결과지 · 안내 메일.
// 목록에 없는 연도(2027년~)는 위 표대로 바이브를 반영한다. 연도를 더하거나 빼는 곳은 여기와 처리 원본(process_inputs.py VIBE_OFF_YEARS) 두 곳이며,
// 두 값이 같은지는 tests/fixtures/vibeYearCases.json을 TS · Python 시험이 함께 읽어 맞춘다

/** 바이브코딩을 반영하지 않는 시행 연도 */
export const VIBE_OFF_YEARS: readonly number[] = [2026];

/** 그 연도에 바이브코딩을 반영하는가. 2026 → false, 2027 → true */
export function vibeEnabledInYear(year: number): boolean {
  return !VIBE_OFF_YEARS.includes(year);
}

/** 그 연도에 바이브 대상인 분야인가. 바이브를 반영하지 않는 연도면 어느 분야든 false. 대시보드 다운로드 등 후보자가 없는 곳은 이 함수를 쓴다 */
export function isVibeFieldInYear(name: string, year: number): boolean {
  return vibeEnabledInYear(year) && isVibeField(name);
}

/** 바이브를 반영하지 않는 연도인데 처리 결과가 바이브 대상(isVibeTrack true)으로 남아 있는가 (결정기록 J83).
 *  지금 처리는 그런 연도에 isVibeTrack을 늘 false로 내보내므로, true면 J73 이전 빌드로 처리해 바이브 가중이 들어간 옛 결과다.
 *  2027년~(바이브를 반영하는 연도)은 늘 false */
export function staleVibeScore(isVibeTrack: unknown, year: number): boolean {
  return !vibeEnabledInYear(year) && isVibeTrack === true;
}

/** 그런 옛 처리 결과로 결과지 PDF를 만들려 할 때의 거절 문구 (PDF 준비 · 그리기 두 곳이 같은 말을 한다, J83) */
export const STALE_VIBE_PDF_BLOCK = "바이브코딩을 반영하지 않는 연도(2026)인데 바이브 가중 점수가 저장된 옛 처리 결과라 결과지 PDF를 만들지 않았습니다. 회차를 지금 빌드로 다시 처리한 뒤 다시 하세요 (결정기록 J83).";

/** 그 연도의 바이브 대상 표준 기술분야명. 바이브를 반영하지 않는 연도면 빈 목록 */
export function vibeFieldsForYear(year: number): readonly string[] {
  return vibeEnabledInYear(year) ? VIBE_FIELDS : [];
}

/** 바이브 대상 분야의 표준 기술분야명. 이미 표준명이면 그대로, 직무분야·Contoso 표 이름이면 대표 표준명으로 바꾼다. 대상이 아니면 null */
export function standardVibeField(name: string): string | null {
  const row = rowOf(name);
  if (!row) return null;
  const trimmed = name.trim();
  return row.standard.includes(trimmed) ? trimmed : row.standard[0];
}
