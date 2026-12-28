// 기술분야 표준명 27개와 사내 공지 기술분야 15개의 대응
// 출처: 「기술분야명 표준화 및 결과 파일명 리스트_261026.xlsx」 시트 「표준 기술분야명」 (2026-10-26 고객 담당자)
export const STD_FIELDS: readonly { std: string; notice: string }[] = [
  { std: "SW(WEB)", notice: "SW" }, { std: "SW(APP)", notice: "SW" }, { std: "SW(BA)", notice: "SW" },
  { std: "PM", notice: "PM" },
  { std: "ERP(FI)", notice: "ERP" }, { std: "ERP(CO)", notice: "ERP" }, { std: "ERP(MM)", notice: "ERP" },
  { std: "ERP(SD)", notice: "ERP" }, { std: "ERP(PP)", notice: "ERP" },
  { std: "Security(네트워크/클라우드)", notice: "Security" }, { std: "Security(보안진단/침투테스트)", notice: "Security" },
  { std: "Security(PC/서버/내부정보)", notice: "Security" }, { std: "Security(개인정보/컴플라이언스)", notice: "Security" },
  { std: "QA", notice: "QA" }, { std: "TA", notice: "TA" }, { std: "AA", notice: "AA" },
  { std: "DBA(Oracle)", notice: "DB" }, { std: "DBA(MSSQL)", notice: "DB" },
  { std: "DA", notice: "DA" },
  { std: "AI(언어)", notice: "AI" }, { std: "AI(비전)", notice: "AI" }, { std: "AI(MLOps)", notice: "AI" },
  { std: "DS", notice: "DS" }, { std: "DE", notice: "DE" }, { std: "Infra", notice: "Infra" },
  { std: "Cloud", notice: "Cloud" }, { std: "N/W", notice: "N/W" },
];

export const STD_FIELD_ORDER: string[] = STD_FIELDS.map((f) => f.std);
export const NOTICE_FIELD_ORDER: string[] = [...new Set(STD_FIELDS.map((f) => f.notice))];

/** 분야를 알 수 없는 대상자(신청분야가 빈 미응시자)를 기술분야 집계에서 묶어 부르는 이름. 실제 분야가 아니라서 목록 맨 끝에 한 줄만 둔다 */
export const UNDECIDED_FIELD = "분야 미정";

const NOTICE_OF = new Map(STD_FIELDS.map((f) => [f.std, f.notice]));

/** 표준명 → 공지 기술분야. 목록에 없는 이름은 그대로 돌려준다 */
export function noticeFieldOf(std: string): string {
  return NOTICE_OF.get(std) ?? std;
}
