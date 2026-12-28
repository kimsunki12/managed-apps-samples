// Events 편집 컬럼 정의. 처리 화면(Drawer)과 건 추가(NewEvent)가 같이 씀. 키는 SharePoint 내부 이름 (REQUIRED_* 규칙 값과 같은 이름)
// prizeNo: 텍스트 컬럼이지만 부서별 경품번호 목록(data/prizeNo)에서 고름
export type FieldKind = "text" | "num" | "date" | "choice" | "bool" | "area" | "prizeNo";

export interface FieldMeta {
  key: string;
  label: string;
  kind: FieldKind;
  options?: string[];
  placeholder?: string;
  full?: boolean;
  // COS 화면에서도 입력 불가인 칸: 회색 공란으로만 보여 주고 저장·COS 전송 안 함
  locked?: boolean;
}

const F = (key: string, label: string, kind: FieldKind, extra: Partial<FieldMeta> = {}): FieldMeta => ({ key, label, kind, ...extra });

export const INPUT_FIELDS: FieldMeta[] = [
  F("PrizeNo", "경품번호", "prizeNo"),
  F("MaxPerCustomerDaily", "고객별 일 최대 지급", "num", { placeholder: "공란 (COS 입력 불가)", locked: true }),
  F("MaxPerCustomer", "고객별 최대 지급", "num", { placeholder: "공란 (COS 입력 불가)", locked: true }),
  F("CertClub", "인증클럽 / 등급", "text", { placeholder: "해당 없으면 비워두기" }),
  F("UntilExhausted", "소진 시까지", "bool"),
];

export const MAIL_FIELDS: FieldMeta[] = [
  F("MovieTitle", "영화명", "text"),
  F("PrizeName", "경품명", "text"),
  F("Quantity", "총 수량", "num"),
  F("StartDate", "시작일", "date"),
  F("EndDate", "종료일", "date"),
  F("Distributor", "배급사", "text"),
  F("Shipper", "배송사", "text"),
  // COS 잔여경품처리방법 코드 01·02·03 순서
  F("RemainingItem", "잔여 처리", "choice", { options: ["자체 폐기", "회수(행랑발송)", "회수(배급사 회수)"] }),
];

export const TEXT_FIELDS: FieldMeta[] = [
  F("PrizeDesc", "경품 설명", "area", { full: true }),
  F("CustomerNotice", "미소지기 고객 안내문", "area", { full: true }),
];

export const ALL_FIELDS = [...INPUT_FIELDS, ...MAIL_FIELDS, ...TEXT_FIELDS];
export const FIELD_BY_KEY: Record<string, FieldMeta> = Object.fromEntries(ALL_FIELDS.map((f) => [f.key, f]));
export const labelOf = (key: string) => FIELD_BY_KEY[key]?.label ?? (key === "EventType" ? "이벤트 유형" : key);

// 규칙 값 "A,B,C" → 키 목록
export const splitKeys = (v: string | undefined) => (v ?? "").split(/[,\n;]/).map((s) => s.trim()).filter(Boolean);
