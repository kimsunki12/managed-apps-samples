import type { AccessRequest, AllocRow, Dept, Mail, Member, MovieRow, PrizeEvent, RuleRow, Theater, UserInfo } from "../types";
import { makeEventKey } from "../lib/deptKey";
import { THEATERS } from "./theaters_mock";

export const TODAY = "2026-10-02";

export { THEATERS };
export const THEATER_BY_NAME: Record<string, Theater> = Object.fromEntries(THEATERS.map((m) => [m.name, m]));

// 목업 부서 구성원. 로그인 사용자 = 이데모(두 부서 소속)
const LEE = { name: "이데모", email: "lee.demo@mock.local" };
const PARK = { name: "박샘플", email: "park.sample@mock.local" };
const YOON = { name: "윤데모", email: "yoon.demo@mock.local" };
const CHOI = { name: "최샘플", email: "choi.sample@mock.local" };

export const MOCK_USER: UserInfo = { ...LEE, objectId: "mock-oid-lee", depts: ["콘텐츠운영", "IMC"], defaultDept: "콘텐츠운영", fabrikamEmpId: "10012345", memberId: 1 };

export const MOCK_MEMBERS: Member[] = [
  { id: 1, ...LEE, objectId: "mock-oid-lee", depts: ["콘텐츠운영", "IMC"], defaultDept: "콘텐츠운영", fabrikamEmpId: "10012345", type: "구성원", active: true, source: "수동", modified: "10/01 10:20", editor: "이데모" },
  { id: 2, ...PARK, depts: ["콘텐츠운영"], fabrikamEmpId: "", type: "구성원", active: true, source: "수동", note: "Fabrikam 월드ID 확인 중", modified: "10/01 10:21", editor: "이데모" },
  { id: 3, ...YOON, objectId: "mock-oid-yoon", depts: ["콘텐츠운영"], fabrikamEmpId: "10034567", type: "구성원", active: true, source: "수동", modified: "10/01 10:22", editor: "이데모" },
  { id: 4, ...CHOI, objectId: "mock-oid-choi", depts: ["IMC"], fabrikamEmpId: "10023456", type: "구성원", active: true, source: "수동", modified: "10/01 10:23", editor: "최샘플" },
  { id: 5, name: "콘텐츠운영 공용메일함", email: "contents.ops@mock.local", depts: ["콘텐츠운영"], type: "공용메일함", active: true, source: "수동", modified: "10/01 10:24", editor: "이데모" },
  { id: 6, name: "정예시", email: "jung.example@mock.local", depts: ["IMC"], fabrikamEmpId: "10045678", type: "구성원", active: false, source: "수동", note: "인사이동(10/01)", modified: "10/01 11:00", editor: "최샘플" },
];

export const MOCK_REQUESTS: AccessRequest[] = [
  { id: 101, name: "홍길동(데모)", email: "hong.demo@mock.local", objectId: "mock-oid-hong", dept: "IMC", note: "IMC 신규 입사", status: "대기", created: "10/02 09:12" },
];

// 목업 정정 예시: 수량 정정 메일이 군체 건에 '정정 대기'로 붙음 (Events.CorrectionNote)
const CORR_1 = JSON.stringify([{ field: "Quantity", before: "1000", after: "1500", mailId: "mock-1-1", receivedAt: "2026-10-02T14:30:00+09:00", subject: "RE: 군체 수량 변경 (1,000 → 1,500) · 쇼박스", status: "대기" }]);

const RAW: Omit<PrizeEvent, "fields">[] = [
  { id: 1, title: "군체", prize: "오리지널 티켓", start: "2026-10-15", end: "2026-10-21", qty: 1000, type: "전사대상", status: "정보입력대기", hue: 355, mails: 2, distributor: "쇼박스", dept: "콘텐츠운영", assignee: LEE, assignees: [PARK], correction: CORR_1, correctionPending: true },
  { id: 2, title: "보통의 가족", prize: "A3 포스터", start: "2026-10-22", end: "2026-10-28", qty: 1200, type: "전사대상", status: "정보입력대기", hue: 320, mails: 1, distributor: "Contoso ENM", dept: "콘텐츠운영", assignee: PARK },
  { id: 3, title: "세븐틴 라이브 뷰잉", prize: "포토카드", start: "2026-10-18", end: "2026-10-19", qty: null, type: "얼터", status: "정보입력대기", hue: 40, mails: 1, distributor: "하이브", note: { tone: "t-red", text: "확인 후 승인" }, dept: "콘텐츠운영" },
  { id: 4, title: "귀멸의 칼날", prize: "필름마크", start: "2026-10-15", end: "2026-10-28", qty: 3000, type: "전사대상", status: "배분중", hue: 265, mails: 2, distributor: "바른손", progress: 55, note: { tone: "t-ai", text: "계산 중 · 6분 남음", spin: true }, dept: "콘텐츠운영", assignee: LEE },
  { id: 5, title: "보스", prize: "포토카드", start: "2026-10-08", end: "2026-10-14", qty: 2400, type: "단독개봉", status: "배분안검수", hue: 215, mails: 1, distributor: "하이브미디어코프", note: { tone: "t-red", text: "12개 극장 검수" }, dept: "콘텐츠운영", assignee: YOON },
  { id: 6, title: "F1 더 무비", prize: "스티커팩", start: "2026-10-22", end: "2026-10-28", qty: 2000, type: "전사대상", status: "COS등록중", hue: 150, mails: 1, distributor: "워너브러더스", progress: 75, dept: "콘텐츠운영", assignee: PARK },
  { id: 7, title: "어쩔수가없다", prize: "A3 포스터", start: "2026-10-01", end: "2026-10-07", qty: 1500, type: "전사대상", status: "업무가이드검수", hue: 30, mails: 1, distributor: "Contoso ENM", dept: "콘텐츠운영", assignee: LEE, assignees: [YOON] },
  { id: 8, title: "얼굴", prize: "배지", start: "2026-09-17", end: "2026-09-23", qty: 800, type: "단독개봉", status: "완료", hue: 200, mails: 1, distributor: "플러스엠", note: { tone: "t-ok", text: "COS 2026-0917" }, dept: "콘텐츠운영", assignee: PARK },
  { id: 9, title: "좀비딸", prize: "오리지널 티켓", start: "2026-09-24", end: "2026-09-30", qty: 2200, type: "전사대상", status: "완료", hue: 170, mails: 2, distributor: "NEW", note: { tone: "t-ok", text: "COS 2026-0924" }, dept: "콘텐츠운영", assignee: PARK },
  { id: 10, title: "나의 아저씨", prize: "렌티큘러", start: "2026-10-29", end: "2026-11-04", qty: 1000, type: "전사대상", status: "오류", hue: 5, mails: 1, distributor: "롯데엔터테인먼트", note: { tone: "t-amb", text: "⚠ 실적·운영계획에 영화 없음 · 영화명 확인 필요" }, dept: "콘텐츠운영" },
  { id: 11, title: "프로젝트 Y", prize: "엽서 세트", start: "2026-11-05", end: "2026-11-11", qty: 600, type: "단독개봉", status: "보류", hue: 285, mails: 1, distributor: "NEW", note: { tone: "t-gray", text: "보류 · 배급사 회신 대기" }, dept: "콘텐츠운영", assignee: LEE },
  // IMC(특별관) 건. 12·13은 같은 영화의 콘텐츠운영 건(1·6)과 "다른 부서에도 있음" 라벨로 연결됨
  { id: 12, title: "군체", prize: "IMAX 오리지널 티켓", start: "2026-10-15", end: "2026-10-21", qty: 800, type: "전사대상", status: "정보입력대기", hue: 205, mails: 1, distributor: "쇼박스", dept: "IMC", format: "IMAX", assignee: CHOI },
  { id: 13, title: "F1 더 무비", prize: "4DX 포스터", start: "2026-10-22", end: "2026-10-28", qty: 1500, type: "전사대상", status: "배분안검수", hue: 120, mails: 1, distributor: "워너브러더스", dept: "IMC", format: "4DX", assignee: LEE },
  // 메일 수신함으로 부서를 못 정한 건 → 두 부서 현황판에 "부서 미지정"
  { id: 14, title: "극장판 하이큐", prize: "필름마크", start: "2026-11-01", end: "2026-11-07", qty: 2000, type: "전사대상", status: "정보입력대기", hue: 25, mails: 1, distributor: "소니픽쳐스", dept: "미지정" },
  { id: 15, title: "아바타: 불과 재", prize: "IMAX 포스터", start: "2026-10-15", end: "2026-10-21", qty: 500, type: "전사대상", status: "해당없음", hue: 190, mails: 1, distributor: "디즈니", dept: "콘텐츠운영", closeReason: "특별관(IMAX) 경품이라 IMC에서 처리" },
];

  const pastInput = (s: PrizeEvent["status"]) => !["정보입력대기", "메일수신"].includes(s);

  export const EVENTS: PrizeEvent[] = RAW.map((e) => ({
    ...e,
    fields: {
      MovieTitle: e.title,
      PrizeName: e.prize,
      Quantity: e.qty == null ? "" : String(e.qty),
      StartDate: e.start,
      EndDate: e.end,
      Distributor: e.distributor,
      Shipper: "Contoso대한통운",
      RemainingItem: "회수(배급사 회수)",
      PrizeNo: pastInput(e.status) ? (e.dept === "IMC" ? "0225070007397" : "0225070007400") : "",
      MaxPerCustomerDaily: "",
      MaxPerCustomer: "",
      CertClub: "",
      UntilExhausted: "true",
      PrizeDesc: `영화 '${e.title}' ${e.prize}`,
      CustomerNotice: `${e.title} 관람 고객 대상 1인 2매 한정 선착순 증정. 소진 시 조기 종료될 수 있습니다.`,
    },
    missing: e.id === 2 ? ["경품이미지"] : [],
    imageUrl: e.id === 2 ? undefined : `${e.title}.jpg`,
    guideUrl: [7, 8, 9].includes(e.id) ? `업무가이드_${e.title}.pdf` : undefined,
    mailIds: Array.from({ length: e.mails }, (_, i) => `mock-${e.id}-${i}`),
    eventKey: makeEventKey(e.dept ?? "콘텐츠운영", e.title, e.start, e.prize),
    intakeSource: "메일",
  }));

// AllocationRules 목업 (seed_fabrikam_master.js 와 같은 값. 실데이터 모드에서는 리스트에서 읽음)
const BASE_RULES: RuleRow[] = [
  {"key":"ELIGIBLE_EVENT_OP","value":"O","group":"사이트선정","desc":"후보 극장의 경품운영 값 (쉼표로 여러 개 지정. 예: O,△)"},
  {"key":"REQUIRE_SALES","value":"Y","group":"사이트선정","desc":"해당 영화 실적이 있는 극장만 후보로 사용 (Y/N)"},
  {"key":"SITE_NAME_STRIP","value":"Fabrikam, ","group":"사이트선정","desc":"실적 데이터 극장명 매칭 시 제거할 단어 (쉼표 구분. 공백 포함 가능)"},
  {"key":"SITE_COUNT_DIVISOR","value":"3.2","group":"사이트선정","desc":"사이트 수 n = int(√총수량 / 값)"},
  {"key":"SALES_TEAM_PRIORITY","value":"서울경기1:2,서울경기2:2,충청호남:1,영남:1","group":"사이트선정","desc":"영업팀별 우선 선정 수 (영업팀:개수)"},
  {"key":"RANK_PRIMARY","value":"발매수량","group":"사이트선정","desc":"전주 실적 정렬 1순위 (발매수량/객석률/좌석수)"},
  {"key":"RANK_TIEBREAK","value":"객석률","group":"사이트선정","desc":"동점 시 2순위 (발매수량/객석률/좌석수)"},
  {"key":"QTY_FIELDS_전사대상","value":"MinQty,MaxQuantity","group":"수량배분","desc":"전사대상 이벤트에 쓰는 극장 최소/최대 수량 컬럼"},
  {"key":"QTY_FIELDS_단독개봉","value":"MinQtyExclusive,MaxQtyExclusive","group":"수량배분","desc":"단독개봉 이벤트에 쓰는 극장 최소/최대 수량 컬럼"},
  {"key":"MIN_QTY_전사대상","value":"100","group":"수량배분","desc":"사이트당 최소 수량 (전사 대상)"},
  {"key":"MIN_QTY_단독개봉","value":"150","group":"수량배분","desc":"사이트당 최소 수량 (단독 개봉)"},
  {"key":"MIN_QTY_POLICY","value":"큰값","group":"수량배분","desc":"극장 최소수량과 규칙 최소수량 중 적용값 (큰값/극장우선/규칙우선)"},
  {"key":"WEIGHT_BASIS","value":"발매수량","group":"수량배분","desc":"잔여 수량 비례 배분 기준 (발매수량/객석률/좌석수)"},
  {"key":"ALLOC_UNIT","value":"10","group":"수량배분","desc":"배분 단위"},
  {"key":"REMAINDER_POLICY","value":"1위가산","group":"수량배분","desc":"배분 후 남는 수량 처리 (1위가산/미배분)"},
  {"key":"SIMILAR_ORDER","value":"시리즈,감독,출연,장르","group":"유사영화","desc":"유사영화 탐색 순서"},
  {"key":"SIMILAR_GENRE_TOPN","value":"3","group":"유사영화","desc":"장르 기준 최근 N편"},
  {"key":"COS_구매인정매출유형","value":"발매","group":"COS기본값","desc":""},
  {"key":"COS_구매인정일구분","value":"상영일","group":"COS기본값","desc":""},
  {"key":"COS_공휴일구매인정","value":"인정","group":"COS기본값","desc":""},
  {"key":"COS_구매인정요일","value":"일,월,화,수,목,금,토","group":"COS기본값","desc":""},
  {"key":"COS_동일회차지급제한","value":"8","group":"COS기본값","desc":""},
  {"key":"COS_발권티켓수_최소","value":"1","group":"COS기본값","desc":""},
  {"key":"COS_발권티켓수_최대","value":"99","group":"COS기본값","desc":""},
  {"key":"COS_무료티켓여부","value":"YES","group":"COS기본값","desc":""},
  {"key":"COS_이벤트지급구분","value":"판매번호","group":"COS기본값","desc":""},
  {"key":"REQUIRED_배분요청","value":"MovieTitle,EventType,Quantity,StartDate,EndDate","group":"입력검증","desc":"'배분 요청' 전에 채워져 있어야 하는 Events 컬럼 (쉼표 구분)"},
  {"key":"REQUIRED_배분요청_얼터","value":"MovieTitle,EventType,StartDate,EndDate","group":"입력검증","desc":"얼터 이벤트의 배분 요청 전 필수 컬럼"},
  {"key":"REQUIRED_COS등록","value":"PrizeName,PrizeNo,RemainingItem,StartDate,EndDate","group":"입력검증","desc":"'배분안 승인(COS 등록)' 전에 채워져 있어야 하는 Events 컬럼 (쉼표 구분)"},
  {"key":"DEFAULT_EVENT_TYPE","value":"전사대상","group":"입력검증","desc":"메일에 이벤트 유형 단서가 없을 때 넣을 초기값 (전사대상/단독개봉)"},
];

// 설계안 5.4 새 규칙 (06_rule_split.js 와 같은 값). 콘텐츠운영 7개, IMC 9개
const NEW_RULES: Record<Dept, RuleRow[]> = {
  콘텐츠운영: [
    { key: "ALLOC_MODE", value: "규칙계산", group: "고정수량", desc: "배분 방식 (규칙계산/고정수량)" },
    { key: "CANDIDATE_SOURCE", value: "실적", group: "사이트선정", desc: "후보 극장을 고르는 자료 (실적/운영계획/운영계획+실적)" },
    { key: "PLAN_SITE_FLAG", value: "사이트", group: "사이트선정", desc: "운영계획에서 볼 Y/N 칸 (본사/사이트)" },
    { key: "RANK_FALLBACK", value: "운영계획비중", group: "사이트선정", desc: "실적 없는 신작의 순위 기준 (운영계획비중/없음)" },
    { key: "SALES_FORMAT_SCOPE", value: "전체", group: "사이트선정", desc: "실적에서 쓸 포맷 행 (전체/건포맷)" },
    { key: "SALES_EXCLUDE_TAGS", value: "", group: "사이트선정", desc: "실적에서 뺄 상품명 앞 표시 (쉼표로 구분. 예: 시사회,대관,GV,무대인사)" },
    { key: "PREAGREED_FIRST", value: "Y", group: "수량배분", desc: "사전 합의 수량을 먼저 고정 (Y/N)" },
  ],
  IMC: [
    { key: "ALLOC_MODE", value: "고정수량", group: "고정수량", desc: "배분 방식 (규칙계산/고정수량)" },
    { key: "CANDIDATE_SOURCE", value: "실적", group: "사이트선정", desc: "후보 극장을 고르는 자료 (실적/운영계획/운영계획+실적)" },
    { key: "PLAN_SITE_FLAG", value: "사이트", group: "사이트선정", desc: "운영계획에서 볼 Y/N 칸 (본사/사이트)" },
    { key: "SALES_FORMAT_SCOPE", value: "건포맷", group: "사이트선정", desc: "실적에서 쓸 포맷 행 (전체/건포맷)" },
    { key: "SALES_EXCLUDE_TAGS", value: "", group: "사이트선정", desc: "실적에서 뺄 상품명 앞 표시 (쉼표로 구분. 예: 시사회,대관,GV,무대인사)" },
    { key: "FORMAT_GROUPS", value: "따로", group: "사이트선정", desc: "ULTRA 4DX를 4DX와 같은 포맷으로 볼지 (따로/합침)" },
    { key: "FIXED_QTY_MISMATCH", value: "비례조정", group: "고정수량", desc: "고정 수량 합계가 경품 수량과 다를 때 (경고만/비례조정)" },
    { key: "FIXED_QTY_MISSING", value: "제외", group: "고정수량", desc: "보유 극장인데 고정 수량이 없을 때 (제외/최소수량)" },
    { key: "SX_WEIGHTS", value: "용산아이파크몰:2.5, 영등포:1.5, 왕십리:1.5, 홍대:1.5", group: "고정수량", desc: "SCREENX 콘텐츠 배분 때 좌석수에 곱할 극장별 가중치. 극장명:배수, 쉼표로 구분. 없는 극장은 1배" },
    { key: "PREAGREED_FIRST", value: "Y", group: "수량배분", desc: "사전 합의 수량을 먼저 고정 (Y/N)" },
  ],
};

// 질문 카드 규칙 (설계 결정 4~6). 배분안은 늘 이 값으로 먼저 만들고, Q_ASK 에 있는 항목만 검수 때 카드로 물어봄
const Q_RULES: RuleRow[] = [
  { key: "Q_FEW_SALES", value: "운영계획으로", group: "질문 카드", desc: "다음 주 상영 극장 중 실적 있는 곳이 필요한 극장 수보다 적을 때 (운영계획으로/실적대로)" },
  { key: "Q_NEW_RANK", value: "좌석x비율", group: "질문 카드", desc: "실적 없는 신작을 운영계획으로 고를 때 극장 순서 기준 (좌석x비율/비율)" },
  { key: "Q_ASK", value: "Q_FEW_SALES,Q_NEW_RANK", group: "질문 카드", desc: "애매할 때 검수 화면에서 물어볼 항목 (쉼표로 구분. 없음 = 묻지 않고 규칙대로)" },
];

// 부서별 규칙 한 벌씩 (기존 29개 복사 + 새 규칙). 목업 ID는 음수로 부서별로 겹치지 않게
export const MOCK_RULES: RuleRow[] = (["콘텐츠운영", "IMC"] as Dept[]).flatMap((dept, d) =>
  [...BASE_RULES, ...NEW_RULES[dept], ...Q_RULES].map((r, i) => ({ ...r, dept, id: -(d * 1000 + i + 1) })),
);
export const mockRulesOf = (dept: Dept) => MOCK_RULES.filter((r) => r.dept === dept);

// 화면 미리보기 기본값은 콘텐츠운영 규칙 (같은 키가 부서마다 있으므로 한 부서만)
export const MOCK_RULE_VALUES: Record<string, string> = Object.fromEntries(mockRulesOf("콘텐츠운영").map((r) => [r.key, r.value]));

export const MAILS: Mail[] = [
  { time: "15:02", subject: "[워너] F1 더 무비 4DX 포스터 증정 안내", result: { tone: "t-ok", text: "신규 · 전사" }, dept: "IMC" },
  { time: "14:30", subject: "RE: 군체 수량 변경 (1,000 → 1,500) · 쇼박스", result: { tone: "t-amb", text: "군체에 병합 · 정정 대기" }, dept: "콘텐츠운영" },
  { time: "13:20", subject: "[소니] 극장판 하이큐 필름마크 증정", result: { tone: "t-amb", text: "부서 미지정" }, dept: "미지정" },
  { time: "11:05", subject: "[하이브] 세븐틴 라이브 뷰잉 특전 안내", result: { tone: "t-ok", text: "신규 · 얼터" }, dept: "콘텐츠운영" },
  { time: "10:47", subject: "[Contoso ENM] 보통의 가족 A3 포스터 증정", result: { tone: "t-ok", text: "신규 · 전사" }, dept: "콘텐츠운영" },
  { time: "10:12", subject: "[바른손] 귀멸의 칼날 필름마크 · 수량 정정", result: { tone: "t-ai", text: "귀멸의 칼날에 병합" }, dept: "콘텐츠운영" },
  { time: "09:40", subject: "[NEW] 프로젝트 Y 엽서 세트 진행 문의", result: { tone: "t-ok", text: "신규 · 단독" }, dept: "콘텐츠운영" },
  { time: "09:15", subject: "10월 정산 자료 송부 · 롯데컬처웍스", result: { tone: "t-gray", text: "이벤트 무관" }, dept: "콘텐츠운영" },
  { time: "08:58", subject: "(광고) 극장 사이니지 신제품 안내", result: { tone: "t-gray", text: "이벤트 무관" }, dept: "콘텐츠운영" },
];

// fabrikam-allocation 스킬이 EventSites 에 쓰는 Reason 형식과 동일
export const ALLOC_DRAFT: AllocRow[] = [
  { name: "용산아이파크몰", ai: 190, qty: 190, reason: "서울경기1 우선배정 (전체 1위)" },
  { name: "판교", ai: 140, qty: 140, reason: "서울경기2 우선배정 (전체 2위)" },
  { name: "영등포타임스퀘어", ai: 140, qty: 140, reason: "서울경기1 우선배정 (전체 3위)" },
  { name: "강남", ai: 130, qty: 130, reason: "서울경기2 우선배정 (전체 4위)" },
  { name: "대전터미널", ai: 120, qty: 120, reason: "충청호남 우선배정 (전체 5위)" },
  { name: "의정부", ai: 120, qty: 120, reason: "실적순위 6위" },
  { name: "천안터미널", ai: 110, qty: 110, reason: "실적순위 7위" },
  { name: "울산삼산", ai: 110, qty: 110, reason: "영남 우선배정 (전체 8위)" },
  { name: "왕십리", ai: 110, qty: 110, reason: "실적순위 9위" },
  { name: "홍대", ai: 110, qty: 110, reason: "실적순위 10위" },
  { name: "인천", ai: 110, qty: 110, reason: "실적순위 11위" },
  { name: "대구한일", ai: 110, qty: 110, reason: "실적순위 12위" },
];

export function mockMovies(title: string, release: string): MovieRow[] {
  const m = (on: boolean, code: string, t: string, format: string, kind: string, category: string): MovieRow => ({ on, code, title: t, format, kind, category, release });
  return [
    m(true, "20261015", title, "2D", "일반", "영화"),
    m(true, "20261016", `${title} (IMAX)`, "IMAX", "특별관", "영화"),
    m(true, "20261017", `${title} (4DX)`, "4DX", "특별관", "영화"),
    m(true, "20261031", `${title}(프리미어DAY)`, "2D", "특별상영", "이벤트"),
    m(false, "20261044", `${title}(티셔츠굿즈패키지)`, "2D", "패키지", "굿즈패키지"),
  ];
}
export const SIM_ROWS: [string, number, number][] = [
  ["용산아이파크몰", 4820, 92],
  ["영등포타임스퀘어", 3910, 88],
  ["센텀시티", 2640, 81],
  ["왕십리", 2380, 79],
  ["판교", 1950, 74],
];
