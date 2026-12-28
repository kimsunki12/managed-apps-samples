// ─────────────────────────────────────────────────────────────────────────────
// ISSUE — db/incidents.json 을 읽는다
//
//  회사 문서(wiki/companies/*.md)의 MS Status · Account Activity 에서
//  케이스 번호(TrackingID·Case·ICM·GetHelp·DCR)가 붙은 덩어리를 골라 만든 것이다.
//
//  ★ 낱말로 세지 않는다.
//     「해결」이 「해결 요청」일 수도 있고 「대기」가 딴 문장 것일 수도 있어서,
//     문맥을 읽어 상태를 가린다. 그래서 자료를 만드는 일은 agent 가 한다.
//
//  ★ 원인이 같으면 고객사가 달라도 한 건으로 묶는다.
//     8/3 과금 변경에서 갈라져 나온 Credit 건이 다섯, Opus 한도가 넷이다.
//     흩어 두면 같은 불이 여러 번 난 것처럼 보인다.
//
//  칸은 네 개로 고정한다 — 증상 · 원인 · 경과 · 조치.
//  「조치」는 상태에 따라 화면에서 이름이 바뀐다(다음 / 해결 / 결론).
//  종결인데 「조치」가 상황 설명이면 잘못 쓴 것이다. 무엇을 해서 끝났는지가 있어야 한다.
//
//  자세한 규칙은 skill/ISSUE_템플릿.md 에 있다.
// ─────────────────────────────────────────────────────────────────────────────
import { SharePointService } from "../../generated";
import { SITE, PROJECT_PATH } from "./stuiq";
import { isDemoMode } from "./demo";
import { demoIncidents } from "./demo-incidents";

/** VOC 에스컬레이션과 같은 세 가지. lib/escalation.ts 의 AREA1 과 맞춘다. */
export const INC_AREA1 = ["M365 Copilot", "M365", "Others"] as const;
export type IncArea1 = (typeof INC_AREA1)[number];

/** 진행 상태. 셋뿐이다. */
export type IncState = "열림" | "부분" | "닫힘";

/** 어떻게 닫혔나. state 가 「닫힘」일 때만 채운다. */
export type IncKind =
  | "해결"
  | "수정 배포"
  | "재현 안 됨"
  | "기각"
  | "By Design"
  | "DCR 이관"
  | "임시 종료"
  | "";

export type IncSev = "높음" | "중간" | "낮음";

/** 「조치」가 실제로 문제를 없앤 경우. 화면에서 「해결」로 적는다. */
const FIXED: IncKind[] = ["해결", "수정 배포", "재현 안 됨"];

/** 네 칸. 채울 게 없으면 「—」가 들어온다. */
export interface IncBody {
  증상: string;
  원인: string;
  경과: string[];
  조치: string;
}

/** 케이스 한 건. 번호 하나에 대응한다. */
export interface IncCase {
  id: string;
  /** 같은 건에 붙은 다른 번호. GetHelp 와 TrackingID 가 함께 도는 경우가 있다. */
  alias?: string;
  co: string;
  area1: IncArea1;
  area2: string;
  title: string;
  state: IncState;
  kind: IncKind;
  sev: IncSev;
  opened: string;
  last: string;
  /** 마지막 연락 이후 지난 날. 만들 때 셈해 둔다. */
  idle: number;
  /** 접수 이후 지난 날. */
  age: number;
  impact: string;
  body: IncBody;
  /** 어느 회사 문서에서 나왔나. */
  src: string;
}

/** 화면에 한 줄로 보이는 단위. 케이스 하나일 수도, 여럿을 묶은 것일 수도 있다. */
export interface Incident {
  key: string;
  grouped: boolean;
  title: string;
  area1: IncArea1;
  area2: string;
  companies: string[];
  state: IncState;
  kind: IncKind;
  sev: IncSev;
  opened: string;
  last: string;
  idle: number;
  age: number;
  body: IncBody;
  cases: IncCase[];
}

export interface IncidentDoc {
  generated: string;
  asOf: string;
  count: number;
  caseCount: number;
  incidents: Incident[];
}

/** 아직 안 끝난 것. 「부분」은 서비스는 살아났지만 뿌리가 남은 상태라 여기 든다. */
export const isLive = (r: { state: IncState }) => r.state !== "닫힘";

/** 연락이 끊긴 지 오래됐는가. 2주를 넘기면 챙겨야 한다. */
export const isStale = (r: Incident) => isLive(r) && r.idle >= 14;

/** 「조치」 칸을 화면에서 뭐라고 부를지. */
export function actionLabel(r: Incident): "다음" | "해결" | "결론" {
  if (isLive(r)) return "다음";
  // 묶음은 개별 케이스가 섞여 있어 대표 한 건으로 판단한다.
  const kind = r.grouped ? r.cases[0]?.kind : r.kind;
  return FIXED.includes(kind) ? "해결" : "결론";
}

export function caseActionLabel(c: IncCase): "다음" | "해결" | "결론" {
  if (c.state !== "닫힘") return "다음";
  return FIXED.includes(c.kind) ? "해결" : "결론";
}

/** 기각·By Design 처럼 「안 해준다」로 끝난 것. 해결과 달리 불만이 남는다. */
export function isRejected(kind: IncKind): boolean {
  return kind === "기각" || kind === "By Design" || kind === "DCR 이관" || kind === "임시 종료";
}

const SEV_ORDER: Record<IncSev, number> = { 높음: 0, 중간: 1, 낮음: 2 };
const STATE_ORDER: Record<IncState, number> = { 열림: 0, 부분: 1, 닫힘: 2 };

/**
 * 정렬 — 심각도 → 고객사 수 → 연락 끊긴 기간.
 *
 * 고객사 수를 심각도 다음에 두는 이유가 있다. 여러 곳이 같은 일로 막혀 있으면
 * 한 번 고쳐서 여러 곳을 살릴 수 있고, 본사에 올릴 때도 근거가 세다.
 */
export function sortIncidents(rows: Incident[]): Incident[] {
  return [...rows].sort(
    (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      SEV_ORDER[a.sev] - SEV_ORDER[b.sev] ||
      b.companies.length - a.companies.length ||
      b.idle - a.idle,
  );
}

/** 칸별로 세어 큰 것부터. 오른쪽 통계에 쓴다. */
export function countBy<T>(rows: T[], pick: (r: T) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const r of rows) m.set(pick(r), (m.get(pick(r)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

/** 고객사는 한 건에 여럿일 수 있어 따로 센다. */
export function countCompanies(rows: Incident[]): [string, number][] {
  const m = new Map<string, number>();
  for (const r of rows) for (const c of r.companies) m.set(c, (m.get(c) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

export async function loadIncidents(): Promise<IncidentDoc> {
  // 데모: 가짜 이슈 한 벌. SharePoint 를 부르지 않는다.
  if (isDemoMode()) return demoIncidents();

  const path = `${PROJECT_PATH}/db/incidents.json`;
  const r = await SharePointService.GetFileContentByPath(SITE, path, true);
  if (!r.success) {
    console.error("GetFileContentByPath 실패 (ISSUE)", r.error);
    throw new Error("이슈 자료를 읽지 못했습니다.");
  }
  if (r.data == null) throw new Error("이슈 자료가 비어 있습니다.");

  // 커넥터가 문자열로 줄 때도 있고 이미 푼 객체로 줄 때도 있다.
  const raw = r.data as unknown;
  const doc = (typeof raw === "string" ? JSON.parse(raw) : raw) as IncidentDoc;
  if (!Array.isArray(doc?.incidents)) throw new Error("이슈 자료 모양이 예상과 다릅니다.");
  return doc;
}
