// 샘플 데이터 — 가상 그룹. 실제 조직·인물·내용 아님. 기준일 2026-12-08(월).
export const TODAY = "2026-12-08";

export type Status = "대기" | "진행" | "완료" | "지연";
export const STATUSES: Status[] = ["대기", "진행", "지연", "완료"];
export type Priority = "상" | "중" | "하";
export type LinkType = "막힘" | "선행" | "관련";
export type Division = "경영지원본부" | "사업본부" | "기술본부";

export const ORG: Record<Division, string[]> = {
  경영지원본부: ["인사팀", "재무팀", "총무팀"],
  사업본부: ["영업1팀", "영업2팀", "마케팅팀"],
  기술본부: ["개발팀", "인프라팀"],
};
export const DIVISIONS = Object.keys(ORG) as Division[];
/** 본부 색 토큰 이름 (Tailwind: bg-org-1 등) */
export const DIV_TOKEN: Record<Division, "org-1" | "org-2" | "org-3"> = {
  경영지원본부: "org-1",
  사업본부: "org-2",
  기술본부: "org-3",
};
export const divOf = (team: string): Division =>
  DIVISIONS.find((d) => ORG[d].includes(team)) ?? "경영지원본부";

export interface Person { name: string; team: string; title: string }
export const PEOPLE: Person[] = [
  { name: "박서준", team: "인사팀", title: "팀장" },
  { name: "이하린", team: "인사팀", title: "매니저" },
  { name: "최민호", team: "재무팀", title: "팀장" },
  { name: "정유나", team: "총무팀", title: "팀장" },
  { name: "강도윤", team: "영업1팀", title: "팀장" },
  { name: "윤서연", team: "영업2팀", title: "팀장" },
  { name: "한지우", team: "개발팀", title: "팀장" },
  { name: "오태민", team: "인프라팀", title: "팀장" },
  { name: "서민재", team: "마케팅팀", title: "팀장" },
  { name: "김가은", team: "개발팀", title: "매니저" },
];
export const personOf = (name: string) => PEOPLE.find((p) => p.name === name);

export interface Action {
  key: string;
  title: string;
  status: Status;
  owner: string;
  team: string;
  due: string; // YYYY-MM-DD
  priority: Priority;
  parent: string | null;
  by: string; // 지시자
  meeting: string; // 회의 id
  quote: string; // 원본 회의록 발언
  desc: string;
  created: string;
  updated: string;
}

const A = (
  key: string, title: string, status: Status, owner: string, due: string, priority: Priority,
  parent: string | null, by: string, meeting: string, quote: string, desc = "",
): Action => ({
  key, title, status, owner, team: personOf(owner)!.team, due: `2026-${due}`, priority, parent, by, meeting, quote,
  desc: desc || `${by} 지시. ${meetingDate(meeting)} 주간 경영회의에서 확정된 Action. 기한 내 결과 공유, 지연 시 사유 입력.`,
  created: `2026-${meetingDate(meeting)}`,
  updated: status === "완료" ? `2026-${due}` : "2026-12-05",
});
function meetingDate(m: string) { return m === "M-1124" ? "11-24" : m === "M-1201" ? "12-01" : m === "M-1117" ? "11-17" : "12-08"; }

export const ACTIONS: Action[] = [
  A("ACT-101", "하반기 채용 계획 확정", "진행", "박서준", "12-12", "상", null, "대표이사", "M-1201", "하반기 채용 계획은 다음 주까지 확정해서 보고해 주세요."),
  A("ACT-102", "직무별 채용 인원 산정", "완료", "박서준", "12-05", "중", "ACT-101", "대표이사", "M-1201", "직무별로 몇 명 필요한지부터 정리하고요."),
  A("ACT-103", "채용 공고 일정 수립", "진행", "이하린", "12-10", "중", "ACT-101", "대표이사", "M-1201", "공고 일정도 같이 잡아 주세요."),
  A("ACT-104", "면접관 교육 운영", "대기", "이하린", "12-19", "하", "ACT-101", "대표이사", "M-1201", "면접관 교육도 이번 달 안에 한 번 하죠."),
  A("ACT-110", "4분기 비용 절감 방안 보고", "지연", "최민호", "12-03", "상", null, "대표이사", "M-1124", "4분기 비용 절감 방안을 다음 회의 전까지 보고 바랍니다."),
  A("ACT-111", "부서별 예산 집행률 점검", "완료", "최민호", "11-28", "중", "ACT-110", "대표이사", "M-1124", "부서별 집행률부터 먼저 보고요."),
  A("ACT-112", "외주 계약 재검토", "지연", "정유나", "12-04", "상", "ACT-110", "대표이사", "M-1124", "외주 계약은 전부 한 번 재검토해 주세요."),
  A("ACT-113", "법인카드 사용 기준 개정", "완료", "최민호", "12-02", "하", "ACT-110", "대표이사", "M-1124", "법인카드 기준도 손볼 때가 됐습니다."),
  A("ACT-120", "신규 고객사 제안서 제출", "진행", "강도윤", "12-11", "상", null, "사업본부장", "M-1201", "A사 제안서는 11일까지 반드시 제출합시다."),
  A("ACT-121", "고객사 요구사항 정리", "완료", "강도윤", "12-02", "중", "ACT-120", "사업본부장", "M-1201", "요구사항부터 빠르게 정리하고요."),
  A("ACT-122", "견적·가격 정책 검토", "진행", "윤서연", "12-09", "상", "ACT-120", "사업본부장", "M-1201", "견적·가격 정책 검토 건은 12-09까지 진행 상황 공유 바랍니다."),
  A("ACT-123", "기술 구성안 작성", "진행", "한지우", "12-10", "중", "ACT-120", "사업본부장", "M-1201", "기술 구성안은 개발팀이 맡아 주세요."),
  A("ACT-124", "제안 발표 리허설", "대기", "강도윤", "12-10", "중", "ACT-120", "사업본부장", "M-1201", "제출 전에 리허설 한 번 하죠."),
  A("ACT-130", "연말 프로모션 결과 공유", "대기", "서민재", "12-18", "중", null, "사업본부장", "M-1208", "프로모션 결과는 다음 회의 때 한번 보죠."),
  A("ACT-131", "2027 브랜드 캠페인 기획안", "진행", "서민재", "12-22", "중", null, "사업본부장", "M-1201", "내년 캠페인 방향도 초안 잡아 오세요."),
  A("ACT-140", "사내 시스템 보안 점검", "진행", "오태민", "12-15", "상", null, "기술본부장", "M-1124", "사내 시스템 보안 점검 15일까지 마무리합시다."),
  A("ACT-141", "취약 계정 정리", "지연", "오태민", "12-05", "상", "ACT-140", "기술본부장", "M-1124", "취약 계정 건은 수요일까지 정리하고 보고 바랍니다."),
  A("ACT-142", "백업 정책 문서화", "대기", "김가은", "12-17", "하", "ACT-140", "기술본부장", "M-1124", "백업 정책도 문서로 남겨 주세요."),
  A("ACT-143", "접근 권한 재검토", "완료", "김가은", "12-04", "중", "ACT-140", "기술본부장", "M-1124", "접근 권한도 같이 재검토하죠."),
  A("ACT-150", "사무 공간 재배치 계획", "대기", "정유나", "12-22", "하", null, "경영지원본부장", "M-1208", "사무 공간 재배치안도 검토해 주세요."),
  A("ACT-151", "협력사 정산 프로세스 개선", "진행", "최민호", "12-16", "중", null, "경영지원본부장", "M-1201", "협력사 정산이 늦다는 얘기가 계속 나옵니다."),
  A("ACT-160", "고객 문의 응답 시간 단축", "완료", "윤서연", "11-28", "중", null, "사업본부장", "M-1117", "응답 시간 목표를 24시간 안으로 잡읍시다."),
];

export interface ActionLink { type: LinkType; target: string; note: string }
export const LINKS: Record<string, ActionLink[]> = {
  "ACT-122": [{ type: "막힘", target: "ACT-112", note: "외주 계약 재검토 결과에 따라 가격 확정" }],
  "ACT-112": [{ type: "선행", target: "ACT-122", note: "가격 정책 확정의 선행 작업" }],
  "ACT-123": [{ type: "관련", target: "ACT-140", note: "보안 점검 기준을 구성안에 반영" }],
  "ACT-140": [{ type: "관련", target: "ACT-123", note: "제안 기술 구성안에 점검 기준 공유" }],
  "ACT-124": [{ type: "막힘", target: "ACT-123", note: "기술 구성안 확정 후 리허설" }],
};

export interface Activity { who: string; at: string; kind: "comment" | "status" | "system" | "reminder"; text: string; from?: Status; to?: Status }
export function activityOf(a: Action): Activity[] {
  const list: Activity[] = [
    { who: a.by, at: `${a.created.slice(5)} 11:40`, kind: "system", text: "회의에서 확정, 원장 등록" },
  ];
  if (a.status !== "대기") list.push({ who: a.owner, at: "12-02 10:12", kind: "status", text: "상태 변경", from: "대기", to: "진행" });
  list.push({ who: "Power Automate", at: "12-04 09:00", kind: "reminder", text: "기한 D-1 리마인드 발송 (Teams)" });
  if (a.status === "지연") list.push({ who: "Power Automate", at: "12-06 09:00", kind: "reminder", text: `기한 경과 → 지시자(${a.by})에게 알림` });
  if (a.status === "완료") list.push({ who: a.owner, at: `${a.updated.slice(5)} 17:30`, kind: "status", text: "상태 변경", from: "진행", to: "완료" });
  list.push({ who: a.owner, at: "12-05 14:20", kind: "comment", text: a.status === "지연" ? "선행 작업 지연으로 일정 조정 필요, 12-10까지 완료 예정" : "진행 상황 공유드립니다. 일정대로 진행 중입니다." });
  return list.reverse();
}

// ---------------- 회의 ----------------
export interface Candidate { id: string; title: string; owner: string; due: string; quote: string; confidence: number; state: "pending" | "accepted" | "dismissed"; acceptedKey?: string }
export interface Meeting {
  id: string; title: string; date: string; host: string; attendees: string[]; duration: string;
  agenda: { title: string; source: string }[];
  summary: string[]; decisions: string[];
  candidates: Candidate[]; confirmed: number;
}
export const MEETINGS: Meeting[] = [
  {
    id: "M-1208", title: "주간 경영회의", date: "2026-12-08", host: "대표이사", duration: "09:00–10:10 · 70분",
    attendees: ["대표이사", "경영지원본부장", "사업본부장", "기술본부장", "박서준", "최민호", "정유나", "강도윤", "윤서연", "오태민"],
    agenda: [
      { title: "비용 절감 방안 보고 지연 (ACT-110)", source: "재무팀 주간 보고 · 주의" },
      { title: "외주 계약 재검토 → 가격 정책 병목", source: "영업2팀 주간 보고 · 주의" },
      { title: "취약 계정 정리 지연 (ACT-141)", source: "인프라팀 주간 보고 · 주의" },
      { title: "신규 고객사 A 제안 준비 현황", source: "사업본부 취합본" },
    ],
    summary: [
      "외주 계약 재검토가 2주째 지연되며 영업 가격 정책 확정이 막혀 있음. 이번 주 안에 결론을 내기로 함.",
      "A사 제안서는 12-11 마감 유지. 기술 구성안은 보안 점검 기준을 반영해 12-10까지 확정.",
      "취약 계정 정리는 수요일(12-10)까지 완료 후 보고.",
      "연말 프로모션 결과는 다음 회의에서 공유, 채용 관련 면접관 교육 일정 공지 필요.",
    ],
    decisions: ["A사 제안 마감 12-11 유지", "외주 계약 재검토 결론 12-12까지", "보안 점검 범위에 협력사 계정 포함"],
    candidates: [
      { id: "C1", title: "외주 계약 재검토 결과를 이번 주 내 공유", owner: "정유나", due: "2026-12-12", quote: "외주 계약은 이번 주 안에 결론 내서 영업 쪽에 공유해 주세요.", confidence: 0.94, state: "pending" },
      { id: "C2", title: "가격 정책 확정 후 고객사 A 견적 회신", owner: "윤서연", due: "2026-12-11", quote: "가격 정책 정해지면 바로 A사에 견적 보내도록 하고요.", confidence: 0.91, state: "pending" },
      { id: "C3", title: "취약 계정 정리 완료 보고", owner: "오태민", due: "2026-12-10", quote: "취약 계정 건은 수요일까지 정리하고 보고 바랍니다.", confidence: 0.88, state: "pending" },
      { id: "C4", title: "면접관 교육 일정 공지", owner: "이하린", due: "2026-12-15", quote: "면접관 교육 일정도 미리 공지해 주시고요.", confidence: 0.76, state: "pending" },
      { id: "C5", title: "연말 프로모션 결과 경영회의 공유", owner: "서민재", due: "2026-12-15", quote: "프로모션 결과는 다음 회의 때 한번 보죠.", confidence: 0.62, state: "pending" },
    ],
    confirmed: 0,
  },
  { id: "M-1201", title: "주간 경영회의", date: "2026-12-01", host: "대표이사", duration: "09:00–10:00 · 60분", attendees: ["대표이사", "경영지원본부장", "사업본부장", "기술본부장"], agenda: [], summary: ["A사 제안 준비 착수, 채용 계획 확정 일정 논의."], decisions: ["A사 제안 마감 12-11"], candidates: [], confirmed: 9 },
  { id: "M-1124", title: "주간 경영회의", date: "2026-11-24", host: "대표이사", duration: "09:00–10:20 · 80분", attendees: ["대표이사", "경영지원본부장", "사업본부장", "기술본부장"], agenda: [], summary: ["4분기 비용 절감, 보안 점검 착수."], decisions: ["보안 점검 12-15 완료"], candidates: [], confirmed: 7 },
  { id: "M-1117", title: "주간 경영회의", date: "2026-11-17", host: "대표이사", duration: "09:00–09:50 · 50분", attendees: ["대표이사", "사업본부장"], agenda: [], summary: ["고객 응대 품질 개선."], decisions: [], candidates: [], confirmed: 3 },
];

// ---------------- 주간 보고 ----------------
export type ReportStatus = "정상" | "주의" | "위험" | "미제출";
export interface TeamReport { team: string; status: ReportStatus; done: string; risk: string; next: string; author: string; submitted: string | null; toAgenda: boolean }
export const WEEK_LABEL = "12월 2주차 · 12-08 ~ 12-12";
export const REPORTS: TeamReport[] = [
  { team: "인사팀", status: "정상", done: "직무별 채용 인원 산정 완료", risk: "면접관 일정 확보 필요", next: "채용 공고 일정 확정", author: "박서준", submitted: "12-05 16:20", toAgenda: false },
  { team: "재무팀", status: "주의", done: "부서별 예산 집행률 점검 완료", risk: "비용 절감 방안 보고 지연", next: "절감 방안 초안 보고", author: "최민호", submitted: "12-05 17:02", toAgenda: true },
  { team: "총무팀", status: "미제출", done: "", risk: "", next: "", author: "정유나", submitted: null, toAgenda: false },
  { team: "영업1팀", status: "정상", done: "신규 고객사 A 제안 착수, 요구사항 정리 완료", risk: "제안 일정 촉박 (12-11 마감)", next: "제안서 초안 완성, 내부 리뷰", author: "강도윤", submitted: "12-05 15:40", toAgenda: false },
  { team: "영업2팀", status: "주의", done: "기존 고객 재계약 2건 완료", risk: "가격 정책 확정 지연 — 외주 계약 재검토 결과 대기", next: "견적 확정, 고객 회신", author: "윤서연", submitted: "12-05 16:55", toAgenda: true },
  { team: "마케팅팀", status: "정상", done: "연말 프로모션 집행, 유입 18% 증가", risk: "", next: "결과 리포트 작성", author: "서민재", submitted: "12-05 14:10", toAgenda: false },
  { team: "개발팀", status: "정상", done: "제안용 기술 구성안 1차 작성", risk: "보안 점검 기준 반영 필요", next: "구성안 확정", author: "한지우", submitted: "12-05 17:30", toAgenda: false },
  { team: "인프라팀", status: "위험", done: "보안 점검 60% 진행", risk: "취약 계정 정리 지연, 협력사 계정 범위 미확정", next: "점검 완료, 결과 공유", author: "오태민", submitted: "12-05 18:05", toAgenda: true },
];
export const AI_ROLLUP: Record<Division, string[]> = {
  사업본부: [
    "신규 고객사 A 제안이 핵심 과제. 12-11 마감 대비 견적·가격 정책 확정이 병목",
    "가격 정책은 총무팀 외주 계약 재검토(ACT-112, 지연)와 연결 — 주간회의 안건 추천",
    "마케팅 연말 프로모션 유입 18% 증가, 결과 공유 예정",
  ],
  경영지원본부: [
    "채용 계획은 정상 진행, 면접관 일정 확보 필요",
    "비용 절감 방안 보고·외주 계약 재검토 지연 — 주간회의 안건 추천",
    "총무팀 보고 미제출 (마감 12-05 17:00 경과)",
  ],
  기술본부: [
    "보안 점검 60% 진행, 취약 계정 정리 지연 — 주간회의 안건 추천",
    "개발팀 기술 구성안은 보안 기준 반영 후 확정 예정",
  ],
};
export const PAST_REPORTS = [
  { week: "12월 1주차", status: "정상" as ReportStatus, submitted: "11-28 16:10" },
  { week: "11월 4주차", status: "주의" as ReportStatus, submitted: "11-21 17:40" },
  { week: "11월 3주차", status: "정상" as ReportStatus, submitted: "11-14 15:22" },
];

// ---------------- 대시보드 추이 ----------------
export const WEEKLY_TREND = [
  { week: "11-10", created: 6, done: 4, onTime: 82 },
  { week: "11-17", created: 8, done: 6, onTime: 80 },
  { week: "11-24", created: 7, done: 7, onTime: 84 },
  { week: "12-01", created: 9, done: 8, onTime: 81 },
  { week: "12-08", created: 5, done: 3, onTime: 78 },
];

// ---------------- 문서 ----------------
export interface DocPage { id: string; title: string; folder: "운영" | "양식" | "회의록 보관"; status: "초안" | "검토 중" | "확정"; author: string; updated: string; emoji?: string }
export const DOC_PAGES: DocPage[] = [
  { id: "rule", title: "운영 규칙 · 주간회의 실행관리", folder: "운영", status: "확정", author: "박서준", updated: "12-05" },
  { id: "org", title: "조직 매핑", folder: "운영", status: "검토 중", author: "정유나", updated: "12-03" },
  { id: "form", title: "보고 양식 · 팀 주간 보고", folder: "양식", status: "확정", author: "박서준", updated: "11-28" },
  { id: "act", title: "Action 입력 양식", folder: "양식", status: "확정", author: "한지우", updated: "11-27" },
  { id: "m1208", title: "12-08 주간 경영회의 회의록", folder: "회의록 보관", status: "초안", author: "대표이사", updated: "12-08" },
  { id: "m1201", title: "12-01 주간 경영회의 회의록", folder: "회의록 보관", status: "확정", author: "대표이사", updated: "12-01" },
];

// ---------------- 헬퍼 ----------------
export const mmdd = (d: string) => d.slice(5);
export const isOverdue = (a: Action) => a.status !== "완료" && a.due < TODAY;
export const daysLeft = (d: string) => Math.round((new Date(d).getTime() - new Date(TODAY).getTime()) / 86400000);
