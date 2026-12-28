// 기술인증제 Case 판정 (Contoso 2026-11-09 최종 요청서: 시트 00 「핵심 기준」 · 시트 1-1 「판정 로직 · Case별 결과」)
// 인사기본사항 전 구성원을 판정 ①~⑤ 순서대로 8개 Case로 나눈다. 결과지 · 대시보드 · 다운로드 파일은 모두 이 모듈이 낸 CaseJudgment를 쓴다.
// 순수 함수만 둔다. 한 사람의 판정 재료(JudgingFacts)는 fromCandidate.ts(factsOfCandidate · factsOfNotTaken)가 응시자(CandidateRecord) · 미응시자(notTaken)에서 만든다.
// 필드 설명과 다음 단계(1-2 점수 · 1-3 표시)가 연결할 자리는 docs/판정결과_필드.md
//
//   ①   응시 여부        Monito 결과 파일 3종 중 하나에 이메일이 있으면 응시 (변환 단계가 Monito 결과를 붙인 사람 = 응시자)
//   ②   평가 대상 여부    「6.26년 평가 대상자」 · 「7.26년 기술인증제 평가 대상자」 모두 Y. 미응시자: 대상 → D2, 아니면 D1 / 응시자: 아니면 C
//   ③-0 직무변경 예외     사번이 예외 목록(관리 탭 「판정 예외」 설정)에 있으면 E. 사번은 코드에 적지 않는다
//                         E 반영 등급은 A와 같이 25년 등급과 26년 응시 분야 최종 등급 중 높은 것(같으면 26년) (J116, Contoso 12/4. 전에는 26년만)
//   ③   주 직무 신청여부  YES → A (Contoso 실제 파일 값 OK도 YES로 본다, 사용자 임시 기준 2026-11-09), NO → ④
//   ④   Target 달성       25년 주 기술분야 등급 ≥ Target 등급 → ⑤, 아니면 B2 (25년 등급이 없거나 #N/A면 무등급)
//   ⑤   멀티스킬 취득     26년 응시 분야 최종 등급 ≥ Advanced → B1-1(멀티스킬 +1), 아니면(Basic · 무등급) B1-2 (J113, Contoso 12/2 요청 5. 전에는 ≥ Basic)
//                         26년 등급은 반올림한 최종점수로 정한 등급이다(J113 요청 3: 74.5 → 75 → Advanced → B1-1)
// 리더 = 인사 「경력경로」가 Manager (직급보다 먼저 본다). Target 등급: Jr.Specialist · Specialist = Basic, Professional · 리더 = Advanced.
// 판정에 필요한 값이 비었거나 알 수 없는 값이면 Case를 붙이지 않고 판정 보류(status "held") + 사유(holdReasons)를 남긴다
import { GRADE_ORDER, MULTISKILL_MIN_GRADE, rankGroupOf, targetGrade, type Grade, type RankGroup } from "./certRules.ts";

export type CaseCode = "A" | "B1-1" | "B1-2" | "B2" | "E" | "C" | "D2" | "D1";
/** 요청서 1-1 C 표의 순서 */
export const CASE_CODES: readonly CaseCode[] = ["A", "B1-1", "B1-2", "B2", "E", "C", "D2", "D1"];
export const CASE_LABEL: Readonly<Record<CaseCode, string>> = {
  A: "주 기술분야 응시자",
  "B1-1": "타분야 응시 · 멀티스킬 취득",
  "B1-2": "타분야 응시 · 멀티스킬 미취득",
  B2: "타분야 응시 · 불인정",
  E: "직무변경 예외",
  C: "역량평가 비대상 응시자",
  D2: "평가 대상 미응시자",
  D1: "비대상 미응시자",
};
export const HELD_LABEL = "판정 보류";
/** 화면 · 다운로드 열 이름 (요청서 3번 시트 A208) */
export const PMDS_LABEL = "역량평가(PMDS) 반영 여부";
/** 역량평가(PMDS) 반영 여부 (1-1 C 표 「역량평가 반영」 = PMDS 전송. Contoso 확인: PMDS = 역량평가. 표기는 요청서 3번 시트 A208) */
export const CASE_PMDS: Readonly<Record<CaseCode, "O" | "X">> = { A: "O", "B1-1": "O", "B1-2": "O", B2: "O", E: "O", C: "X", D2: "O", D1: "X" };
/** 결과지 발송 여부 (1-1 C 표 「결과지 발송 · 표시 유형」). D1 · D2는 결과지를 만들지 않고 다운로드 파일에만 넣는다 */
export const CASE_SENDS_REPORT: Readonly<Record<CaseCode, boolean>> = { A: true, "B1-1": true, "B1-2": true, B2: true, E: true, C: true, D2: false, D1: false };

/** 한 사람의 판정 재료. 문자열은 인사기본사항의 원래 값(빈 칸 · Excel 오류값은 "")이다 */
export interface JudgingFacts {
  /** 시행 연도 (예: 2026). 반영 등급의 연도(25년 = year - 1)를 적는 데 쓴다 */
  year: number;
  /** ① Monito 결과 파일 3종 중 하나에 이메일이 있으면 true */
  tookExam: boolean;
  /** 사번 (③-0 직무변경 예외). 없으면 "" */
  employeeNo: string;
  /** 직급(변환) */
  rank: string;
  /** 인사 「경력경로」. 열 자체가 없으면 null이고 그때만 leaderFlag를 쓴다 */
  careerPath: string | null;
  /** 인사 「리더 해당여부」(예전 파일). 경력경로 열이 없을 때만 쓴다. 값이 없으면 null */
  leaderFlag: boolean | null;
  /** 「6.26년 평가 대상자」 */
  evalTarget: string;
  /** 「7.26년 기술인증제 평가 대상자」 */
  certEvalTarget: string;
  /** 평가 대상 두 열이 인사 파일에 있었는가. false면 두 칸이 빈 것을 「평가 비대상」으로 보지 않는다(생략하면 있는 것으로 본다) */
  evalColumnsPresent?: boolean;
  /** 주 기술분야: 인사 「기술분야」 */
  mainField: string;
  /** 인사 「주 직무 신청여부」 (요청서는 YES/NO, 실제 파일은 OK/NO) */
  mainJobApplied: string;
  /** 응시 분야: 인사 「26년 신청 분야」 */
  appliedField: string;
  /** 인사 「25년 기술분야」 · 「25년 세부분야」 */
  field25: string;
  detail25: string;
  /** 인사 「3. 25년 등급」 = 25년 주 기술분야 등급 (요청서 1-1 A 표) */
  grade25: string;
  /** 26년 응시 분야 최종 등급. 응시자만 있다 */
  grade26: Grade | null;
}

export interface JudgingSettings {
  /** 직무변경 예외 사번 (관리 탭 「판정 예외」에서 정한다) */
  jobChangeEmployeeNos: readonly string[];
  /** 설정 파일 버전. 저장한 적이 없으면 null */
  version: number | null;
  /** 설정을 실제로 읽었는가. false면 예외 없이 판정하고 해당자에게 경고를 남긴다 */
  loaded: boolean;
}
export const NO_JUDGING_SETTINGS: JudgingSettings = Object.freeze({ jobChangeEmployeeNos: [], version: null, loaded: false });

/** 반영 등급의 출처. previous = 25년 주 기술분야 등급(인사 「3. 25년 등급」), current = 26년 응시 결과 등급 */
export type ReflectedSource = "previous" | "current";
export type LeaderSource = "경력경로" | "리더여부" | "없음";

export interface CaseJudgment {
  status: "decided" | "held";
  /** 판정 보류면 null */
  caseCode: CaseCode | null;
  /** CASE_LABEL 또는 「판정 보류」 */
  caseLabel: string;
  holdReasons: string[];
  /** 거쳐 온 판정 단계 (검수 화면 표시용) */
  steps: string[];

  /** ① 응시 여부 */
  tookExam: boolean;
  /** ② 평가 대상 여부. 값이 없으면 null */
  evalTarget: boolean | null;
  /** ③-0 직무변경 예외 목록에 있음 */
  jobChangeException: boolean;
  /** ③ 주 직무 신청여부 YES = true, NO = false, 빈 칸 · 알 수 없는 값 = null */
  mainJobApplied: boolean | null;

  /** 주 기술분야 (인사 「기술분야」) */
  mainField: string;
  /** 응시 분야 (인사 「26년 신청 분야」) */
  appliedField: string;
  /** 분야 비교용 묶음 이름 (fieldGroupOf). 경고에만 쓰고 Case를 정하는 데는 쓰지 않는다 */
  mainFieldGroup: string;
  appliedFieldGroup: string;
  /** 25년 기술분야(/세부분야) 표시 */
  field25: string;
  /** 25년 기술분야가 주 기술분야와 같은 묶음인가. 어느 한쪽이 비면 null */
  field25MatchesMain: boolean | null;

  /** 리더 여부와 그 근거 (경력경로 Manager가 먼저) */
  isLeader: boolean;
  leaderSource: LeaderSource;
  /** 직급 구분 (junior = Jr.Specialist · Specialist, professional, leader) */
  rankGroup: RankGroup;
  /** Target 등급 */
  targetGrade: Grade;

  /** 25년 주 기술분야 등급. 없거나 #N/A면 무등급 */
  grade25: Grade;
  grade25Missing: boolean;
  /** ④ 25년 주 기술분야 등급 ≥ Target 등급 */
  target25Achieved: boolean;
  /** 26년 응시 분야 최종 등급 (응시자만) */
  grade26: Grade | null;
  /** 26년 타 분야 등급: 주 직무 신청여부 NO인 응시자(B 계열)의 응시 분야 등급. 그 밖에는 null */
  otherFieldGrade26: Grade | null;
  /** 타 분야 등급이 멀티스킬 기준(MULTISKILL_MIN_GRADE = Advanced) 이상인가. B 계열이 아니면 null */
  otherFieldMultiskillGrade: boolean | null;
  /** 멀티스킬 +1 대상 (Case B1-1). 점수 가산은 1-2(점수표)가 한다 */
  multiskillEligible: boolean;

  /** 역량평가 반영 등급 · 연도 · 출처. 반영하지 않는 Case(C · D1)와 판정 보류는 null */
  reflectedGrade: Grade | null;
  reflectedYear: number | null;
  reflectedSource: ReflectedSource | null;
  /** 반영 등급 ≥ Target 등급 */
  reflectedTargetAchieved: boolean | null;

  /** 역량평가(PMDS) 반영 여부. 판정 보류는 null */
  pmds: "O" | "X" | null;
  /** 결과지를 만들어 보내는가. 판정 보류면 응시자만 true(결과지는 만들되 검수에서 확인) */
  sendReport: boolean;
  /** 결과지 01-④ 음영 (② 평가 대상이 아님: C, D1) */
  hatched: boolean;
  /** 평가 대상이 아닌 까닭 (결과지 각주 사유 문구, Contoso 11/17 회신). 평가 대상이거나 판정 보류면 null */
  notTargetReason: NotTargetReason | null;

  /** Case는 정했지만 확인이 필요한 점 (Contoso 확인 필요 등) */
  warnings: string[];
  /** 판정에 쓴 직무변경 예외 목록의 버전 (저장한 적 없으면 null) · 실제로 읽었는지 */
  exceptionsVersion: number | null;
  exceptionsLoaded: boolean;
}

const clean = (value: string | null | undefined): string =>
  (value ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim().replace(/^#(N\/A|VALUE!|REF!|DIV\/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!)$/iu, "");
const upper = (value: string | null | undefined): string => clean(value).toUpperCase();

/** 「주 직무 신청여부」: YES · Y · OK · O → true, NO · N · X → false, 빈 칸 → null, 그 밖의 값 → "invalid" */
export function yesNoOf(value: string | null | undefined): boolean | null | "invalid" {
  const v = upper(value);
  if (!v) return null;
  if (["YES", "Y", "OK", "O"].includes(v)) return true;
  if (["NO", "N", "X"].includes(v)) return false;
  return "invalid";
}

/** 평가 대상 여부 칸: Y · O → true, N · X → false, 그 밖(빈 칸 포함) → null */
function flagOf(value: string): boolean | null {
  const v = upper(value);
  return v === "Y" || v === "O" ? true : v === "N" || v === "X" ? false : null;
}

/** 평가 비대상 까닭: eval = 6번(역량평가 대상자)만, cert = 7번(기술인증제 평가 대상자)만, both = 둘 다(두 칸 모두 N이거나 모두 빈칸) */
export type NotTargetReason = "eval" | "cert" | "both";

/** 6 · 7번 값(true · false · null)으로 비대상 까닭을 정한다 (Contoso 11/17 회신 표). 비대상이 아니면(대상 · 판정 보류) null */
export function notTargetReasonOf(a: boolean | null, b: boolean | null, unlisted: boolean): NotTargetReason | null {
  if (unlisted || (a === false && b === false)) return "both";
  if (a === false) return "eval";
  if (b === false) return "cert";
  return null;
}

/** 25년 등급: 빈 칸 · #N/A → 무등급(missing), 등급 이름(대소문자 무시) → 그 등급, 그 밖 → null(알 수 없음) */
export function grade25Of(value: string | null | undefined): { grade: Grade; missing: boolean } | null {
  const v = clean(value);
  if (!v || v === "-") return { grade: "무등급", missing: true };
  const found = GRADE_ORDER.find((g) => g.toUpperCase() === v.toUpperCase().replace(/\s+/gu, ""));
  return found ? { grade: found, missing: false } : null;
}

const atLeast = (grade: Grade, floor: Grade) => GRADE_ORDER.indexOf(grade) >= GRADE_ORDER.indexOf(floor);

/**
 * 분야 비교용 묶음 이름. 인사 「기술분야」(SW(SE) · ERP · Security …)와 「26년 신청 분야」(SW(SE)(Web 개발) · ERP-FI · Security(개인정보) …),
 * 「25년 기술분야 + 세부분야」(SW + WEB, Data Engineering …)는 표기가 달라 같은 묶음 이름으로 맞춰 비교한다. 모르는 이름은 그대로 돌려준다
 */
export function fieldGroupOf(field: string, detail = ""): string {
  const name = clean(field);
  if (!name) return "";
  const k = name.replace(/\s+/gu, "").toUpperCase();
  const d = clean(detail).replace(/\s+/gu, "").toUpperCase();
  if (k === "SW" || k === "SW개발") return d === "BA" ? "SW(BA)" : d === "WEB" || d === "APP" || k === "SW개발" ? "SW(SE)" : "SW";
  if (k.startsWith("SW(BA)") || k === "BA") return "SW(BA)";
  if (k.startsWith("SW(SE)") || k.startsWith("SW(WEB)") || k.startsWith("SW(APP)")) return "SW(SE)";
  if (k.startsWith("ERP")) return "ERP";
  if (k.startsWith("SECURITY") || k.startsWith("보안")) return "Security";
  if (k.startsWith("AI")) return "AI";
  if (k.startsWith("DBA") || k === "DBARCHITECT") return "DBA";
  if (k === "NETWORK" || k === "N/W" || k === "NW") return "N/W";
  if (k === "DE" || k === "DATAENGINEERING") return "DE";
  if (k === "DA" || k === "DATAARCHITECT") return "DA";
  if (k === "DS" || k.startsWith("DS(") || k === "DATASCIENCE") return "DS";
  return name;
}
const sameGroup = (a: string, b: string): boolean | null => (a && b ? a.toUpperCase() === b.toUpperCase() : null);

/** 사번 비교용: 앞뒤 공백 · 숫자 사이 공백을 빼고, 숫자만이면 앞의 0을 뗀다 (Excel이 숫자로 읽은 값과 글자로 적은 값을 같게 본다) */
export function employeeNoKey(value: string | number | null | undefined): string {
  const v = String(value ?? "").normalize("NFKC").replace(/\s+/gu, "").replace(/\.0+$/u, "");
  return /^\d+$/u.test(v) ? v.replace(/^0+(?=\d)/u, "") : v.toUpperCase();
}

function leaderOfFacts(f: JudgingFacts): { isLeader: boolean; source: LeaderSource } {
  if (f.careerPath !== null) return { isLeader: upper(f.careerPath) === "MANAGER", source: "경력경로" };
  if (f.leaderFlag !== null) return { isLeader: f.leaderFlag, source: "리더여부" };
  return { isLeader: false, source: "없음" };
}

/** 한 사람의 Case 판정. 같은 재료 · 같은 설정이면 언제나 같은 답이다 */
export function judgeCase(f: JudgingFacts, settings: JudgingSettings = NO_JUDGING_SETTINGS): CaseJudgment {
  const steps: string[] = [];
  const holdReasons: string[] = [];
  const warnings: string[] = [];
  const leader = leaderOfFacts(f);
  const rankGroup = rankGroupOf(f.rank, leader.isLeader);
  const target = targetGrade(rankGroup);
  const g25 = grade25Of(f.grade25);
  const grade25 = g25?.grade ?? "무등급";
  const mainField = clean(f.mainField);
  const appliedField = clean(f.appliedField);
  const mainFieldGroup = fieldGroupOf(mainField);
  const appliedFieldGroup = fieldGroupOf(appliedField);
  const field25Group = fieldGroupOf(f.field25, f.detail25);
  const field25 = [clean(f.field25), clean(f.detail25)].filter(Boolean).join("/");
  const mainJob = yesNoOf(f.mainJobApplied);
  const a = flagOf(f.evalTarget);
  const b = flagOf(f.certEvalTarget);
  // 평가 대상 두 칸(6 · 7번)이 모두 비면 평가 대상이 아니다 (Contoso 11/9 회신 7번 · J72). 한 칸만 비었거나 Y · N이 아닌 값은 지금처럼 판정 보류
  const unlisted = f.evalColumnsPresent !== false && clean(f.evalTarget) === "" && clean(f.certEvalTarget) === "";
  const evalTarget = unlisted ? false : a === false || b === false ? false : a === true && b === true ? true : null;
  const notTargetStep = unlisted ? "② 평가 비대상(6·7번 빈칸, Contoso 회신 7번)" : "② 평가 비대상";
  const employeeNo = employeeNoKey(f.employeeNo);
  const exception = !!employeeNo && settings.jobChangeEmployeeNos.some((no) => employeeNoKey(no) === employeeNo);
  const grade26 = f.tookExam ? f.grade26 : null;

  let caseCode: CaseCode | null = null;
  const hold = (reason: string) => { holdReasons.push(reason); };
  const need25 = () => {
    if (!g25) hold(`25년 등급 값 「${clean(f.grade25)}」을(를) 등급으로 읽지 못했습니다`);
    return !!g25;
  };

  steps.push(f.tookExam ? "① 응시" : "① 미응시");
  if (evalTarget === null) {
    hold("평가 대상 여부(「6.26년 평가 대상자」 · 「7.26년 기술인증제 평가 대상자」)가 비어 있거나 Y · N이 아닙니다");
  } else if (!f.tookExam) {
    steps.push(evalTarget ? "② 평가 대상" : notTargetStep);
    if (!evalTarget) caseCode = "D1";
    else if (need25()) caseCode = "D2";
  } else if (!evalTarget) {
    steps.push(notTargetStep);
    caseCode = "C";
  } else {
    steps.push("② 평가 대상");
    if (!settings.loaded) warnings.push("직무변경 예외 목록을 읽지 못해 예외 없이 판정했습니다");
    else if (!employeeNo) warnings.push("사번이 없어 직무변경 예외 여부를 확인하지 못했습니다");
    if (exception) {
      steps.push("③-0 직무변경 예외");
      if (grade26 === null) hold("26년 응시 분야 최종 등급이 없습니다");
      else if (need25()) caseCode = "E";
    } else if (mainJob === null) {
      hold("주 직무 신청여부가 비어 있습니다");
    } else if (mainJob === "invalid") {
      hold(`주 직무 신청여부 값 「${clean(f.mainJobApplied)}」을(를) YES · NO로 읽지 못했습니다`);
    } else if (mainJob) {
      steps.push("③ 주 직무 신청여부 YES");
      if (grade26 === null) hold("26년 응시 분야 최종 등급이 없습니다");
      else if (need25()) caseCode = "A";
    } else {
      steps.push("③ 주 직무 신청여부 NO");
      if (need25()) {
        if (!atLeast(grade25, target)) {
          steps.push(`④ 25년 ${grade25} < Target ${target}`);
          caseCode = "B2";
        } else {
          steps.push(`④ 25년 ${grade25} ≥ Target ${target}`);
          if (grade26 === null) hold("26년 응시 분야 최종 등급이 없습니다");
          else {
            const multiskill = atLeast(grade26, MULTISKILL_MIN_GRADE);
            steps.push(`⑤ 26년 응시 분야 ${grade26} ${multiskill ? "≥" : "<"} ${MULTISKILL_MIN_GRADE}`);
            caseCode = multiskill ? "B1-1" : "B1-2";
          }
        }
      }
    }
  }

  const bSeries = caseCode === "B1-1" || caseCode === "B1-2" || caseCode === "B2";
  let reflectedGrade: Grade | null = null;
  let reflectedSource: ReflectedSource | null = null;
  // E도 A와 같이 25 · 26년 중 높은 등급, 같으면 26년 (J116, Contoso 고객 담당자 12/4: 26년 응시 분야 등급을 유효하게 보고 전년도 최종 등급과 비교)
  if ((caseCode === "A" || caseCode === "E") && grade26) {
    reflectedSource = GRADE_ORDER.indexOf(grade25) > GRADE_ORDER.indexOf(grade26) ? "previous" : "current";
    reflectedGrade = reflectedSource === "previous" ? grade25 : grade26;
  } else if (bSeries || caseCode === "D2") {
    reflectedSource = "previous";
    reflectedGrade = grade25;
  }

  const usesGrade25 = caseCode === "A" || bSeries || caseCode === "D2";
  const field25MatchesMain = sameGroup(field25Group, mainFieldGroup);
  if (caseCode && caseCode !== "C" && caseCode !== "D1") {
    if (f.tookExam && !mainField && caseCode !== "E") warnings.push("주 기술분야(인사 「기술분야」)가 비어 있습니다");
    if (usesGrade25 && g25 && !g25.missing && field25MatchesMain === false) {
      warnings.push(`25년 기술분야(${field25})가 주 기술분야(${mainField})와 달라도 「3. 25년 등급」을 주 기술분야 등급으로 썼습니다 (Contoso 확인 필요)`);
    }
    // E는 주 기술분야가 바뀐 사람이라 주 기술분야가 아닌 응시 분야와 견준다 (Contoso가 말한 E: 25년 PM → 26년 응시 PM)
    if (caseCode === "E" && g25 && !g25.missing && sameGroup(field25Group, appliedFieldGroup) === false) {
      warnings.push(`25년 기술분야(${field25})가 응시 분야(${appliedField})와 달라도 「3. 25년 등급」을 26년 응시 분야 등급과 비교했습니다 (Contoso 확인 필요)`);
    }
  }
  const groupsMatch = sameGroup(mainFieldGroup, appliedFieldGroup);
  if (f.tookExam && caseCode === "A" && groupsMatch === false) {
    warnings.push(`주 직무 신청여부가 YES인데 응시 분야(${appliedField})가 주 기술분야(${mainField})와 다릅니다`);
  }
  if (f.tookExam && bSeries && groupsMatch === true) {
    warnings.push(`주 직무 신청여부가 NO인데 응시 분야(${appliedField})가 주 기술분야(${mainField})와 같은 분야로 보입니다`);
  }

  const decided = caseCode !== null && holdReasons.length === 0;
  const code = decided ? caseCode : null;
  return {
    status: decided ? "decided" : "held",
    caseCode: code,
    caseLabel: code ? CASE_LABEL[code] : HELD_LABEL,
    holdReasons,
    steps,
    tookExam: f.tookExam,
    evalTarget,
    jobChangeException: exception,
    mainJobApplied: mainJob === "invalid" ? null : mainJob,
    mainField,
    appliedField,
    mainFieldGroup,
    appliedFieldGroup,
    field25,
    field25MatchesMain,
    isLeader: leader.isLeader,
    leaderSource: leader.source,
    rankGroup,
    targetGrade: target,
    grade25,
    grade25Missing: g25?.missing ?? false,
    target25Achieved: atLeast(grade25, target),
    grade26,
    otherFieldGrade26: f.tookExam && mainJob === false && !exception ? grade26 : null,
    otherFieldMultiskillGrade: f.tookExam && mainJob === false && !exception && grade26 ? atLeast(grade26, MULTISKILL_MIN_GRADE) : null,
    multiskillEligible: code === "B1-1",
    reflectedGrade: code ? reflectedGrade : null,
    reflectedYear: code && reflectedSource ? (reflectedSource === "previous" ? f.year - 1 : f.year) : null,
    reflectedSource: code ? reflectedSource : null,
    reflectedTargetAchieved: code && reflectedGrade ? atLeast(reflectedGrade, target) : null,
    pmds: code ? CASE_PMDS[code] : null,
    sendReport: code ? CASE_SENDS_REPORT[code] : f.tookExam,
    hatched: evalTarget === false,
    notTargetReason: evalTarget === false ? notTargetReasonOf(a, b, unlisted) : null,
    warnings,
    exceptionsVersion: settings.version,
    exceptionsLoaded: settings.loaded,
  };
}

export type CaseCounts = Record<CaseCode | "held", number>;
/** Case별 인원 (판정 보류는 held) */
export function caseCounts(judgments: Iterable<CaseJudgment>): CaseCounts {
  const counts = Object.fromEntries([...CASE_CODES, "held"].map((k) => [k, 0])) as CaseCounts;
  for (const j of judgments) counts[j.caseCode ?? "held"] += 1;
  return counts;
}

/** 예외 목록의 사번 중 인사 자료(판정한 전 구성원)에 없는 것. 오타 확인용 (관리 화면에만 보인다) */
export function unmatchedExceptions(settings: JudgingSettings, employeeNos: Iterable<string>): string[] {
  const known = new Set([...employeeNos].map(employeeNoKey).filter(Boolean));
  return settings.jobChangeEmployeeNos.filter((no) => !known.has(employeeNoKey(no)));
}

/** 검수 화면 한 줄 요약: 「Case B1-1 · 타분야 응시 · 멀티스킬 취득 · 반영 등급 Advanced(2025년) · 역량평가(PMDS) 반영 O」 / 「판정 보류 · 사유」 */
export function judgmentSummary(j: CaseJudgment): string {
  if (!j.caseCode) return `${HELD_LABEL} · ${j.holdReasons.join(" · ")}`;
  const reflected = j.reflectedGrade ? ` · 반영 등급 ${j.reflectedGrade}(${j.reflectedYear}년)` : " · 역량평가 미반영";
  return `Case ${j.caseCode} · ${j.caseLabel}${reflected} · 역량평가(PMDS) 반영 ${j.pmds}${j.sendReport ? "" : " · 결과지 미발송"}`;
}
