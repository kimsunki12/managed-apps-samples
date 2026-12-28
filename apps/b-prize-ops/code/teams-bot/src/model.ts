export type Status =
  | '메일수신' | '정보입력대기' | '배분중' | '배분안검수' | 'COS등록대기' | 'COS등록중'
  | '업무가이드생성중' | '업무가이드검수' | '완료' | '오류' | '보류' | '해당없음';

// statuses where a person has to act. The bot posts a card when an event enters one of these
export const HUMAN: Status[] = ['정보입력대기', '배분안검수', '업무가이드검수', '오류'];

export const STEPS = ['메일 수신', '정보 입력', '배분 계산', '배분 검수', 'COS 등록', '가이드 검수', '완료'];

const STEP_OF: Record<Status, number> = {
  메일수신: 0, 정보입력대기: 1, 배분중: 2, 배분안검수: 3, COS등록대기: 4, COS등록중: 4,
  업무가이드생성중: 5, 업무가이드검수: 5, 완료: 7, 오류: -1, 보류: -1, 해당없음: 7,
};
export const stepIndex = (s: Status) => STEP_OF[s] ?? 0;

// Events.Department (설계안 5.2). '미지정' = 메일 부서를 정하지 못한 건, 두 부서 모두에게 보인다
export const DEPTS = ['콘텐츠운영', 'IMC'] as const;
export const UNASSIGNED = '미지정';
export const isDept = (d: string | undefined) => !!d && (DEPTS as readonly string[]).includes(d);

export type EventData = {
  id: number;
  title: string;
  prize: string;
  start: string;
  end: string;
  qty: number | null;
  type: string;
  status: Status;
  mailCount: number;
  lastError: string;
  cosNo: string;
  guideUrl: string;
  // '' when the Department column is not there yet (before the department schema is applied)
  department: string;
  // Assignee (주 담당자 1명) and Assignees (함께 담당) as User Information List ids, plus any e-mails the API returned directly
  assigneeId: number | null;
  assigneeIds: number[];
  assigneeEmails: string[];
  fields: Record<string, string>;
};

export type SiteRow = {
  id: number;
  name: string;
  code: string;
  team: string;
  draft: number;
  final: number | null;
  region: string;
};

export type FieldKind = 'text' | 'num' | 'date' | 'choice' | 'bool';
export type FieldMeta = { key: string; label: string; kind: FieldKind; options?: string[]; placeholder?: string };

// same columns as the Managed App (fabrikam-prize-ops-cdx/src/data/fields.ts)
export const INPUT_FIELDS: FieldMeta[] = [
  { key: 'PrizeNo', label: '경품번호', kind: 'text', placeholder: '예) 251015001' },
  // MaxPerCustomerDaily / MaxPerCustomer: COS에서도 입력하지 않는 칸이라 공란 고정 (앱 fields.ts locked)
  { key: 'CertClub', label: '인증클럽 / 등급', kind: 'text', placeholder: '해당 없으면 비워두기' },
  { key: 'UntilExhausted', label: '소진 시까지', kind: 'bool' },
];

export const MAIL_FIELDS: FieldMeta[] = [
  { key: 'MovieTitle', label: '영화명', kind: 'text' },
  { key: 'PrizeName', label: '경품명', kind: 'text' },
  { key: 'Quantity', label: '총 수량', kind: 'num' },
  { key: 'StartDate', label: '시작일', kind: 'date' },
  { key: 'EndDate', label: '종료일', kind: 'date' },
  { key: 'Distributor', label: '배급사', kind: 'text' },
  { key: 'Shipper', label: '배송사', kind: 'text' },
  { key: 'RemainingItem', label: '잔여 처리', kind: 'choice', options: ['자체 폐기', '회수(행랑발송)', '회수(배급사 회수)'] },
];

export const EVENT_TYPES = ['전사대상', '단독개봉', '얼터'];

export const FIELD_BY_KEY: Record<string, FieldMeta> = Object.fromEntries(
  [...INPUT_FIELDS, ...MAIL_FIELDS].map((f) => [f.key, f])
);
export const labelOf = (key: string) => FIELD_BY_KEY[key]?.label ?? (key === 'EventType' ? '이벤트 유형' : key);

export const splitKeys = (v: string | undefined) =>
  (v ?? '').split(/[,\n;]/).map((s) => s.trim()).filter(Boolean);

export type Action = { label: string; next: Status };

// approve button: current status -> next status (same as flow.ts in the Managed App)
export function primaryAction(e: Pick<EventData, 'status' | 'type'>): Action | null {
  switch (e.status) {
    case '정보입력대기':
      return e.type === '얼터'
        ? { label: '승인하고 COS 등록 →', next: 'COS등록대기' }
        : { label: '승인하고 배분 시작 →', next: '배분중' };
    case '배분안검수': return { label: '승인하고 COS 등록 →', next: 'COS등록대기' };
    case '업무가이드검수': return { label: '승인하고 완료 →', next: '완료' };
    case '오류': return { label: '다시 시도', next: '배분중' };
    case '보류': return { label: '보류 해제', next: '정보입력대기' };
    default: return null;
  }
}
