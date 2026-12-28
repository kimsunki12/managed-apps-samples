export type EventType = "전사대상" | "단독개봉" | "얼터";

export type Status =
  | "메일수신"
  | "정보입력대기"
  | "배분중"
  | "배분안검수"
  | "COS등록대기"
  | "COS등록중"
  | "업무가이드생성중"
  | "업무가이드검수"
  | "완료"
  | "오류"
  | "보류"
  | "해당없음";

// 부서: 콘텐츠운영(일반관) · IMC(특별관). 미지정 = 메일 수신함으로 부서를 못 정한 건
export type Dept = "콘텐츠운영" | "IMC";
export type EventDept = Dept | "미지정";

export interface Person {
  name: string;
  email: string;
}

// DeptMembers 한 행 (설계안 2.3)
export interface Member {
  id?: number;
  name: string;
  email: string;
  objectId?: string;
  depts: Dept[];
  defaultDept?: Dept;
  fabrikamEmpId?: string;
  type: "구성원" | "공용메일함";
  active: boolean;
  source?: string;
  note?: string;
  modified?: string;
  editor?: string;
}

// resolveDepartments() 결과. 화면은 이 값만 봄
export interface UserInfo {
  name: string;
  email: string;
  objectId: string;
  depts: Dept[];
  defaultDept?: Dept;
  fabrikamEmpId?: string;
  memberId?: number;
}

// DeptAccessLog 등록 요청
export interface AccessRequest {
  id: number;
  name: string;
  email: string;
  objectId: string;
  dept: string;
  note: string;
  status: string;
  created: string;
}

export type Tone = "t-red" | "t-ai" | "t-amb" | "t-gray" | "t-ok";

export interface Tag {
  tone: Tone;
  text: string;
  spin?: boolean;
}

export interface PrizeEvent {
  id: number;
  title: string;
  prize: string;
  start: string;
  end: string;
  qty: number | null;
  type: EventType;
  status: Status;
  hue: number;
  mails: number;
  distributor: string;
  progress?: number;
  note?: Tag;
  // 편집 가능한 Events 컬럼 값 (SharePoint 내부 이름 → 문자열)
  fields: Record<string, string>;
  imageUrl?: string;
  guideUrl?: string;
  missing?: string[];
  lastError?: string;
  mailIds?: string[];
  dept?: EventDept;
  eventKey?: string;
  // 주 담당(Assignee) · 함께 담당(Assignees)
  assignee?: Person | null;
  assignees?: Person[];
  // IMC 특별관 포맷 (IMAX, 4DX, ULTRA 4DX, SCREENX, 기타)
  format?: string;
  intakeSource?: string;
  closeReason?: string;
  // 배분 질문 카드 (Events.AllocQuestions, 배분 스킬이 쓰는 JSON 문자열 그대로). 해석은 lib/allocate parseAllocQ
  allocQuestions?: string;
  // 배분안 검수 건의 배분 극장 수 (수량 있는 EventSites 행). 현황판 "극장 0곳" 배지용, 못 읽으면 undefined
  siteCount?: number;
  // 특별관 경품 방식 (Events.SpecialPrizeMode 가·나, data/prizeMode)
  specialPrizeMode?: string;
  // 정정 메일 (Events.CorrectionNote JSON 문자열 그대로 · CorrectionPending). 해석은 lib/correction
  correction?: string;
  correctionPending?: boolean;
}

// Theaters 리스트와 같은 구조 (capa = Capa 컬럼 XL/L/M/S)
export interface Theater {
  id?: number;
  name: string;
  code: string;
  fabrikamNo: string;
  kind: "직영" | "위탁";
  team: string;
  region: string;
  capa: string;
  op: string;
  seats: number | null;
  min: number | null;
  max: number | null;
  minEx: number | null;
  maxEx: number | null;
  note: string;
}

export interface AllocRow {
  name: string;
  ai: number | null;
  qty: number;
  reason: string;
  added?: boolean;
  code?: string;
  team?: string;
  id?: number;
  off?: boolean;
  // EventSites Origin (AI, 수동추가, 사전합의, 고정수량). 사전합의 행은 Locked = 규칙 계산이 바꾸지 않음
  origin?: string;
  locked?: boolean;
  // 배분 스킬이 매긴 순위 (EventSites Rank). 있으면 AI안에 있던 극장
  rank?: number;
}

export interface MovieRow {
  // EventMovies ID (실데이터). on=false 는 EventMovies.Excluded (COS 등록에서 제외)
  id?: number;
  on: boolean;
  code: string;
  title: string;
  format: string;
  kind: string;
  category: string;
  release: string;
}

export interface RuleRow {
  id?: number;
  key: string;
  value: string;
  group: string;
  desc: string;
  dept?: Dept;
}
export interface Mail {
  // IntakeMails 항목 ID (Events.SourceMailIds 에 들어가는 값)
  id?: number;
  // IntakeMails ProcessStatus (신규, 처리중, 완료, 대상아님, 오류)
  status?: string;
  time: string;
  subject: string;
  result: Tag;
  messageId?: string;
  sender?: string;
  attachments?: string;
  receivedAt?: string;
  dept?: EventDept;
}

export interface LogEntry {
  text: string;
  meta: string;
  from?: string;
  to?: string;
  // 빈 값 = 부서 분리 전 기록
  dept?: string;
  onBehalf?: boolean;
}
