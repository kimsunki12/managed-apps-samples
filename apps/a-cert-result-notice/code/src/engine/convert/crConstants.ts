// convert_real_inputs.py 맨 위(1~135줄)의 상수. 이 폴더의 변환기 모듈이 모두 여기서 가져다 쓴다.
// 정규식은 Python str 패턴과 같게 \s 를 PY_WS_CLASS로 풀어 쓴다.
import { PyDate, PY_WS_CLASS } from "./pyvalue.ts";
import { ALL_SITTINGS } from "./standardNames.ts";

const WS = `[${PY_WS_CLASS}]`;

export const DEFAULT_HISTORY_DATE = new PyDate(2025, 10, 13);
export const HISTORY_VALID_YEARS = 2;
export const APP_CRITERIA_VERSION = "DEMO-NOT-CUSTOMER-APPROVED-v1";

// 파일 이름 패턴(대소문자 · 띄어쓰기 무시, crSources.matchesPattern). 매핑은 「핵심스킬매핑」·「핵심스킬 매핑」 모두 찾는다
export const HR_PATTERN = "*인사기본사항*.xlsx";
export const MAPPING_PATTERN = "*핵심스킬매핑*.xlsx";
// 「핵심스킬 정의」·「핵심스킬정의」 모두 찾는다(J113: Contoso 12/2 정의 파일 이름은 「핵심스킬정의_261026_최종_1202.xlsx」).
// 이름에 「매핑」이 든 파일과, 시트 형식이 다른 옛 정의 파일(「'26년 기술인증제_핵심스킬정의.xlsx」)은 뺀다
export const CORE_SKILLS_PATTERN = "*핵심스킬 정의*.xlsx";
export const CORE_SKILLS_EXCLUDE: readonly string[] = ["매핑", "기술인증제_핵심스킬정의"];
export const CRITERIA_PATTERN = "*기술인증제 및 기준 정보 통합파일*.xlsx";
// (패턴, 뺄 낱말) 쌍
export const SHARED_PATTERNS: ReadonlyArray<readonly [string, readonly string[]]> = [
  [HR_PATTERN, []],
  [MAPPING_PATTERN, []],
  [CORE_SKILLS_PATTERN, CORE_SKILLS_EXCLUDE],
  [CRITERIA_PATTERN, []],
];
export const DOCUMENT_EXTENSIONS: readonly string[] = [".xlsx", ".xls", ".xlsm", ".csv", ".docx", ".doc"];
export const LISTED_LIMIT = 20;
export const UNRELATED_LISTED = 50;
export const EMPTY_FIELD = "(비어 있음)";

export const APPLIED_MARKS: ReadonlySet<string> = new Set(["O", "○", "◯", "Y"]);
export const NOT_APPLIED_MARKS: ReadonlySet<string> = new Set(["X", "×", "✕", "✗", "N"]);
export const APPLIED = "applied";
export const NOT_APPLIED = "notApplied";
export const UNCONFIRMED = "unconfirmed";
export const NOT_APPLIED_SHEET = "NotApplied";
export const NOT_APPLIED_COLUMNS: readonly string[] = ["이메일", "성명", "부서", "직급", "직무분야", "리더여부"];
export const SUMMARY_NAME = "변환요약.json";
// std.SITTINGS(label → Sitting, Map)의 키 순서. 표준 이름 순서: 오프라인이 온라인보다 앞
export const SITTING_ORDER: ReadonlyMap<string, number> = new Map([...ALL_SITTINGS.keys()].map((label, index) => [label, index] as [string, number]));
// 오류 문구의 가린 이메일(ab***@도메인)을 찾는 패턴. replace에 쓰므로 g 플래그가 있다
export const MASKED_EMAIL = new RegExp(`[^${PY_WS_CLASS}]{0,2}\\*\\*\\*@[A-Za-z0-9.\\-]+`, "g");

export const POINTS: Readonly<Record<string, number>> = { 서술형: 20 };
export const DEFAULT_POINTS = 5;
export const SKILL_ROW_KEYS: ReadonlySet<string> = new Set(["핵심스킬", "표준핵심스킬", "출제영역", "핵심스킬(출제영역)"]);
export const AREA_ROW_PREFIX = "출제영역";
// 「영역 > 세부 항목(난이도: 중)」. 이름 그룹: area · detail · level
export const AREA_VALUE = new RegExp(
  `^(?<area>[^\\n]+?)${WS}*>${WS}*(?<detail>[^\\n]+?)${WS}*(?:\\(${WS}*난이도${WS}*:${WS}*(?<level>[상중하])${WS}*\\))?${WS}*$`,
);
export const MIN_MATCH_KEY = 3;
export const RANK_CODES: Readonly<Record<string, string>> = { KGP: "Professional", KGS: "Specialist", KGJ: "Jr.Specialist", KGA: "Associate" };
export const CLASSIFICATION = "customer-local-only";

export const HR_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  이메일: ["전자 메일 주소", "전자메일 주소", "전자메일주소"],
  성명: ["성명"],
  부서: ["부서"],
  직급: ["직급"],
  신청분야: ["26년 신청 분야"],
  신청차수: ["신청차수"],
  "25년응시": ["25년 응시여부"],
  "25년기술분야": ["25년 기술분야"],
  "25년세부분야": ["25년 세부분야"],
  "25년점수": ["25년 점수"],
  "25년등급": ["25년 등급", "3. 25년 등급"],
  리더여부: ["리더 해당여부", "리더여부"],
  사번: ["사번", "사원번호"],
  바이브응시: ["바이브코딩진단 응시 여부", "바이브코딩진단 응시여부"],
  바이브점수: ["바이브코딩 점수"],
  // J98(Contoso 고객 담당자 11-18): 자격증 가점은 이 두 열로만 정한다(자격명 · 취득일 · 가점표 판정 없음). 열 이름으로 찾고 위치는 상관없다
  "자격증 가점 여부": ["자격증 가점 여부", "자격증 가점여부"],
  "가점 반영 자격증": ["가점 반영 자격증"],
};
export const BONUS_COLUMNS: readonly string[] = ["자격증 가점 여부", "가점 반영 자격증"];
export const HR_REQUIRED: readonly string[] = ["이메일", "성명", "부서", "직급", "신청분야", ...BONUS_COLUMNS];
// 「자격증 가점 여부」에서 O(+5점) 말고도 알리지 않고 0점으로 보는 값(빈칸은 늘 0점). X를 빈칸과 같이 본다는 것은 Contoso 확인(고객 담당자 11-19 Teams, J98 · J100)
export const BONUS_ZERO_MARKS: readonly string[] = ["X"];
// 2026-11-03 Contoso 인사 파일에 새로 생긴 열. 없는 예전 파일도 그대로 읽으므로 없어도 경고하지 않는다.
// 경력경로: 'Manager'면 리더(열이 있으면 리더 해당여부 열보다 먼저 본다. Contoso 11/9 요청서 1-1 A3).
// 26년평가대상자 · 26년기술인증제평가대상자: 판정 ② 평가 대상 여부(둘 다 Y). 하나라도 N이면 결과지 01-④(역량평가 반영)를 음영으로 가린다.
// 주기술분야(인사 「기술분야」) · 주직무신청여부: 판정 ③(Contoso 11/9 요청서 00 · 1-1). 두 열이 있어야 Case 판정(src/domain/caseJudging.ts)을 한다
export const HR_OPTIONAL: Readonly<Record<string, readonly string[]>> = {
  경력경로: ["경력경로"],
  "26년평가대상자": ["6.26년 평가 대상자", "26년 평가 대상자"],
  "26년기술인증제평가대상자": ["7.26년 기술인증제 평가 대상자", "26년 기술인증제 평가 대상자"],
  주기술분야: ["기술분야"],
  주직무신청여부: ["주 직무 신청여부", "주직무 신청여부", "주 직무 신청 여부"],
};
// Case 판정 재료로 hr · NotApplied 시트와 처리 결과(profile)에 넘기는 열 (주직무신청여부 열이 있을 때만)
export const JUDGING_COLUMNS: readonly string[] = [
  "경력경로", "주기술분야", "주직무신청여부", "25년기술분야", "25년세부분야", "25년등급", "응시분야", "25년점수", "25년응시",
];
// 인사 파일 「자격증 가점 여부」가 O인데 「가점 반영 자격증」이 빈 사람에게 넣는 자격증 행의 이름(J98 전 처리 결과에는 O인 사람 모두 이 이름).
// 결과지에는 이 이름 대신 「가점 자격증 보유」로 보인다(src/domain/fromCandidate.ts)
export const HR_BONUS_CERT = "자격증 가점 대상(인사 정보)";
// 인사 파일의 Excel 오류값(#N/A 등)은 빈 칸으로 본다
export const EXCEL_ERROR = /^#(N\/A|VALUE!|REF!|DIV\/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!)$/i;
export const HR_PERSON_COLUMNS: readonly string[] = ["성명", "부서", "직급", "신청분야", "신청차수", "25년점수", "25년등급", "사번", "바이브응시", "바이브점수"];
export const PROFILE: Readonly<Record<string, readonly string[]>> = {
  회사: ["회사"],
  인사영역명: ["인사영역명"],
  하위영역명: ["하위영역명"],
  포지션: ["포지션"],
  직군: ["직군"],
  기술인증제대상여부: ["기술인증제 대상여부", "1.기술인증제 대상여부", "1. 기술인증제 대상여부"],
  "26년신청여부": ["26년 신청여부", "4. 26년 신청여부"],
};
