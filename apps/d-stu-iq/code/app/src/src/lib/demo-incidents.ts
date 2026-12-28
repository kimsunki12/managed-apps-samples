// ─────────────────────────────────────────────────────────────────────────────
// DEMO DATA · ISSUE — 데모 모드에서 쓰는 이슈 자료
//
//  · 회사 이름은 demo-data.ts 와 같은 가공 이름을 쓴다.
//    (Contoso Korea · Contoso Telecom · Northwind Telecom ·
//     Fabrikam Motors · Adventure Works · Tailspin Electronics)
//  · 케이스 번호·날짜·수치·증상·조치는 전부 지어낸 것이다.
//    실제 고객 정보는 한 글자도 쓰지 않는다.
//  · 다만 **모양은 진짜와 똑같이** 만든다 — 네 칸(증상·원인·경과·조치),
//    묶음·단독, Area 1/2, 상태·종결 종류까지. 화면을 우회하지 않는다.
//  · 날짜는 asOf(2026-09-16) 기준으로 idle·age 를 미리 계산해 박아 둔다.
//    데모는 시점이 고정이라 그 편이 흔들리지 않는다.
// ─────────────────────────────────────────────────────────────────────────────
import type { Incident, IncCase, IncidentDoc } from "./incidents";

const AS_OF = "2026-09-16";

/** asOf 기준으로 며칠 지났나. 데모 값이 어긋나지 않게 여기서 한 번에 센다. */
function days(from: string): number {
  const a = new Date(`${from}T00:00:00Z`).getTime();
  const b = new Date(`${AS_OF}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86400000);
}

type CaseSeed = Omit<IncCase, "idle" | "age">;

function mkCase(c: CaseSeed): IncCase {
  return { ...c, idle: days(c.last), age: days(c.opened) };
}

// ── 케이스 ──────────────────────────────────────────────────────────────────

const C = {
  // 묶음 G1 — 모델 한도
  quotaA: mkCase({
    id: "TrackingID#2608260070001101",
    co: "Fabrikam Motors",
    area1: "M365 Copilot",
    area2: "M365 Copilot Chat",
    title: "고급 모델 우선 접근 제한 — 사전 안내 없이 적용",
    state: "열림",
    kind: "",
    sev: "높음",
    opened: "2026-08-26",
    last: "2026-09-14",
    impact: "국내 최대 도입 고객 · 임원 에스컬레이션",
    body: {
      증상: "고급 모델을 고르면 한도 소진 오류가 나고 사전 공지가 없었음",
      원인: "주 단위 배분 · 월요일 00:00 UTC 초기화의 정상 동작 — 변경 고지 누락",
      경과: [
        "8/26 고객이 계약 위반 가능성을 언급하며 임원 통화 요청",
        "9/10 본사가 정리한 설명문을 한국 리더십 통해 전달하기로 함",
        "9/14 사과 문안 회람 시작",
      ],
      조치: "사과문 발송 후 confidence call 개최",
    },
    src: "Fabrikam Motors.md",
  }),
  quotaB: mkCase({
    id: "TrackingID#2608130070000490",
    co: "Fabrikam Components",
    area1: "M365 Copilot",
    area2: "M365 Copilot Chat",
    title: "고급 모델 검색 오류 (한도 소진)",
    state: "닫힘",
    kind: "DCR 이관",
    sev: "중간",
    opened: "2026-08-13",
    last: "2026-08-31",
    impact: "그룹 내 다른 테넌트에서도 동일",
    body: {
      증상: "고급 모델 사용 중 검색 오류 메시지",
      원인: "하루 40턴 · 주 75턴 제한 · 토큰이 아닌 Turn 기준",
      경과: [
        "8/18 고객이 제한 기준·해제 시점·확인 방법 문의",
        "8/27 자동 선택 모드에서는 우선 접근이 차감되지 않음을 확인",
      ],
      조치:
        "한도를 다 써도 자동 선택이나 다른 모델로 계속 쓸 수 있다고 안내해 케이스를 닫음. 테넌트 단위 한도 조절과 셀프 모니터링은 DCR 2건으로 신규 케이스를 열어 이관",
    },
    src: "Fabrikam Components.md",
  }),
  quotaC: mkCase({
    id: "TrackingID#2609030070002150",
    co: "Adventure Works",
    area1: "M365 Copilot",
    area2: "M365 Copilot Chat",
    title: "앱·웹 실행 오류",
    state: "열림",
    kind: "",
    sev: "중간",
    opened: "2026-09-03",
    last: "2026-09-07",
    impact: "제한 기준 미공개로 분쟁",
    body: {
      증상: "Copilot 앱과 웹에서 간헐적으로 실행이 되지 않음",
      원인: "미규명 — 사용량 제한 상황의 오류 메시지가 모호",
      경과: ["9/7 지원 담당 인계"],
      조치: "사용량 제한 기준과 우선 접근 배분 기준 회신",
    },
    src: "Adventure Works.md",
  }),

  // 묶음 G2 — 크레딧
  creditA: mkCase({
    id: "TrackingID#2608140070000947",
    co: "Contoso Telecom",
    area1: "Others",
    area2: "AI Builder",
    title: "기본 환경 Credit 소모 과다",
    state: "열림",
    kind: "",
    sev: "낮음",
    opened: "2026-08-14",
    last: "2026-08-14",
    impact: "회차당 2천 건",
    body: {
      증상: "텍스트 분류 자동화 플로우의 크레딧 소모가 예상보다 큼",
      원인: "건당 입력 1만 2천 자 · 출력 2천 자를 회차당 2천 건 처리",
      경과: ["8/14 토큰 과금 방식·캐싱 여부·대안 구조·잔량 확인 경로 문의"],
      조치: "이 번호로는 회신 기록 없음 — 종결 여부 확인 필요",
    },
    src: "Contoso Telecom.md",
  }),
  creditB: mkCase({
    id: "TrackingID#2609010070002057",
    co: "Contoso Korea",
    area1: "Others",
    area2: "AI Builder",
    title: "Credit 절감 방안",
    state: "닫힘",
    kind: "해결",
    sev: "낮음",
    opened: "2026-09-01",
    last: "2026-09-07",
    impact: "—",
    body: {
      증상: "개발 환경 플로우의 크레딧 소모 과다",
      원인: "소비율이 높은 모델을 쓰는 플로우",
      경과: ["9/2 세 가지 절감 방안 안내", "9/7 고객이 전환을 예고하며 종료 동의"],
      조치:
        "활동 기록을 표로 내려받아 소모 큰 플로우·모델을 식별하게 함. 소비율 낮은 경량 모델 전환과, 표준 에이전트를 경유해 플로우를 실행하는 구성을 안내",
    },
    src: "Contoso Korea.md",
  }),
  creditC: mkCase({
    id: "TrackingID#2608070070000684",
    co: "Fabrikam Components",
    area1: "Others",
    area2: "Power Platform",
    title: "저작 도구의 AI 기능 차단 방법",
    state: "닫힘",
    kind: "해결",
    sev: "낮음",
    opened: "2026-08-07",
    last: "2026-08-14",
    impact: "—",
    body: {
      증상: "업무 앱 편집기에서 AI 기능을 끄고 싶은데 방법이 없음",
      원인: "8월 출시된 에이전트가 라이선스와 무관하게 사용량 기반 과금",
      경과: ["8/13 유예 기간과 과금 시점 안내", "8/14 고객이 UI 차단 버튼을 요청"],
      조치:
        "환경별 크레딧 관리, 테넌트 여유 용량 끌어쓰기 해제, 에이전트별 월 한도와 자동 중지 설정을 안내. 고객이 문의 내용이 모두 해결됐다며 종료 동의",
    },
    src: "Fabrikam Components.md",
  }),

  // 묶음 G3 — 참조자료
  refA: mkCase({
    id: "TrackingID#2608210070001840",
    co: "Northwind Bank",
    area1: "M365 Copilot",
    area2: "Copilot Studio",
    title: "참조자료 검색 불가",
    state: "열림",
    kind: "",
    sev: "높음",
    opened: "2026-08-21",
    last: "2026-09-15",
    impact: "운영계 한정 · 차주 고객사 방문 예정",
    body: {
      증상: "에이전트에 등재한 참조자료가 검색되지 않음",
      원인: "주소 인코딩 처리 문제로 봤으나 재검증 중 — 파일 자체 원인 가능성",
      경과: [
        "제품팀이 설정 변경 적용",
        "9/10 완화된 것으로 안내하고 고객에 재테스트 요청",
        "9/15 담당자 교체 + 테스트 환경에서도 동일 재현",
      ],
      조치: "원인 재규명 — 월요일 리드 동반 고객사 방문",
    },
    src: "Northwind Bank.md",
  }),
  refB: mkCase({
    id: "TrackingID#2608250070000270",
    co: "Northwind Bank",
    area1: "M365 Copilot",
    area2: "Copilot Studio",
    title: "보호 해제 레이블 적용 불가",
    state: "열림",
    kind: "",
    sev: "높음",
    opened: "2026-08-25",
    last: "2026-09-15",
    impact: "운영계 한정",
    body: {
      증상: "문서를 참조자료로 연결하면 권한 오류가 남",
      원인: "미규명 — 같은 인시던트로 함께 조사",
      경과: ["운영 테넌트에서만 발생", "9/15까지 원인 미확정"],
      조치: "원인 규명 — 월요일 고객사 방문",
    },
    src: "Northwind Bank.md",
  }),
  refC: mkCase({
    id: "TrackingID#2607130070002168",
    co: "Northwind Holdings",
    area1: "M365 Copilot",
    area2: "Copilot Studio",
    title: "프롬프트 실행 시 인증 오류",
    state: "열림",
    kind: "",
    sev: "중간",
    opened: "2026-07-13",
    last: "2026-08-07",
    impact: "내부 감사 과제 정지",
    body: {
      증상: "에이전트 흐름에서 프롬프트를 실행하면 401",
      원인: "미규명",
      경과: [
        "8/7 지원팀 요청 네 시나리오(단독 실행·신규 생성·타 계정·타 환경) 모두 재현",
        "파일 내용 인식 안 됨 · 작업 추적 ID 제출",
      ],
      조치: "8/7 이후 회신 없음 — 지원팀 후속 필요",
    },
    src: "Northwind Holdings.md",
  }),

  // 단독
  conn: mkCase({
    id: "TrackingID#2607090070000509",
    co: "Tailspin Electronics",
    area1: "Others",
    area2: "Power Apps",
    title: "저장소 커넥터 Resource Not Found",
    state: "열림",
    kind: "",
    sev: "높음",
    opened: "2026-07-09",
    last: "2026-08-31",
    impact: "앱 운영 중단",
    body: {
      증상: "업무 앱에서 파일 저장소 연결 시 Resource Not Found",
      원인: "미규명 — 커넥터 팀이 수정 작업 중",
      경과: [
        "7월 초 접수 후 두 달째 진전 없음",
        "커넥터 팀이 고치면 앱 플랫폼 팀이 이어받는 구조 → 배포 날짜 미정",
        "8/31 고객이 대응 방안 공식 요청",
      ],
      조치: "배포 일정을 확정받아 고객에게 전달",
    },
    src: "Tailspin Electronics.md",
  }),
  retention: mkCase({
    id: "TrackingID#2607290070006062",
    co: "Adventure Works",
    area1: "M365",
    area2: "SharePoint",
    title: "보존 정책 미적용 — 사이트 1,144곳",
    state: "열림",
    kind: "",
    sev: "높음",
    opened: "2026-07-29",
    last: "2026-09-02",
    impact: "494만 건 · 15TB 방치",
    body: {
      증상: "‘15개월 경과 파일 삭제’ 정책이 사이트 1만 곳 중 1,144곳에서 미동작",
      원인: "미규명 — 백엔드 로그상 정책 배포·평가는 정상",
      경과: [
        "잔존 494만 건 · 15TB",
        "정리 작업을 수동 재실행",
        "break-fix 소관이라 원인 보고서 미제공",
        "9/2 고객이 3주 이상 무소식 항의",
      ],
      조치: "제품 그룹 회신 확보",
    },
    src: "Adventure Works.md",
  }),
  creditPool: mkCase({
    id: "Case#2608280070002501",
    alias: "ICM#21000001851491",
    co: "Contoso Telecom",
    area1: "M365 Copilot",
    area2: "Cowork",
    title: "Credit 풀 소진으로 전 사용자 차단",
    state: "부분",
    kind: "",
    sev: "높음",
    opened: "2026-08-28",
    last: "2026-09-01",
    impact: "Sev 2 · 고객 감정 최악",
    body: {
      증상: "크레딧 공유 풀이 0 이 되어 전 사용자 접근 차단",
      원인: "과금 동기화 결함 — 무상 크레딧 회수 후 구매분에 사용량 소급 차감",
      경과: [
        "8/28 오후부터 소비 불가 · Sev 2 인시던트 개설",
        "환경 할당 축소 + 임시 충전 반영",
        "8/30 서비스 복구 · 고객이 확인",
      ],
      조치:
        "되돌려받은 크레딧을 일부 제품에 쓸 수 없어 팩 재배분으로 임시 대응 중 — 포털 표시와 백엔드 인식 불일치 해소 필요",
    },
    src: "Contoso Telecom.md",
  }),
  cloudpc: mkCase({
    id: "TrackingID#2608050070004675",
    co: "Contoso Korea",
    area1: "Others",
    area2: "Power Apps",
    title: "가상 데스크톱에서 앱 접속 불가",
    state: "열림",
    kind: "",
    sev: "중간",
    opened: "2026-08-05",
    last: "2026-08-06",
    impact: "가상 데스크톱 사용자 차단",
    body: {
      증상: "가상 데스크톱 환경에서만 업무 앱에 접속되지 않음",
      원인: "미규명",
      경과: ["8/5 접수", "8/6 고객이 네트워크 기록 제출"],
      조치: "분석 결과 회신 — 8/6 이후 기록 없음",
    },
    src: "Contoso Korea.md",
  }),
  toggle: mkCase({
    id: "TrackingID#2608110070002184",
    co: "Tailspin Electronics",
    area1: "M365 Copilot",
    area2: "Copilot Studio",
    title: "신규 환경 토글 관리자 차단 불가",
    state: "닫힘",
    kind: "기각",
    sev: "높음",
    opened: "2026-08-11",
    last: "2026-09-08",
    impact: "계약 직후 과금 변경 · 반발 큼",
    body: {
      증상: "관리자가 신규 환경 토글을 강제로 끌 수 없음",
      원인: "8월 초 새 편집 화면과 에이전트가 예고 없이 노출되고 사용량 과금이 붙음",
      경과: ["9/4 제품 개선 요청 4건 전부 미수용"],
      조치:
        "9/8 강제 차단 요청도 크레딧 기반 운영모델·권한 구조와 상충한다는 이유로 최종 미수용. 대안으로 환경별 크레딧 분리, 한도 도달 시 자동 중지, 개별 사용자 비활성화만 제시. 조직 단위 차단은 로드맵에도 없음",
    },
    src: "Tailspin Electronics.md",
  }),
  forms: mkCase({
    id: "TrackingID#2609090070000480",
    co: "Adventure Works",
    area1: "M365",
    area2: "Forms",
    title: "내부 전용 설정에도 타 테넌트 응답 가능",
    state: "닫힘",
    kind: "By Design",
    sev: "낮음",
    opened: "2026-09-09",
    last: "2026-09-15",
    impact: "—",
    body: {
      증상: "내부 사용자 전용으로 지정해도 외부 조직 사용자가 응답 가능",
      원인: "게스트로 정상 인증된 사용자는 비익명 설문에 응답할 수 있는 동작",
      경과: [],
      조치:
        "공개 문서에 명시돼 있지는 않으나 현재까지 의도된 동작으로 확인해 안내하고 종료. 향후 권한 처리 방식이 바뀔 수 있어 공지 모니터링을 권고",
    },
    src: "Adventure Works.md",
  }),
  storage: mkCase({
    id: "TrackingID#2609020070001056",
    co: "Northwind Telecom",
    area1: "M365",
    area2: "OneDrive",
    title: "저장 용량 증설",
    state: "닫힘",
    kind: "해결",
    sev: "낮음",
    opened: "2026-09-02",
    last: "2026-09-15",
    impact: "—",
    body: {
      증상: "개인 저장소 용량 부족",
      원인: "스토리지 정책 변경 — 공식 채널로 이미 안내된 사항",
      경과: [],
      조치:
        "장기 미사용 데이터를 아카이브로 옮겨 사용량을 줄이는 쪽과 용량을 추가 구매하는 쪽, 두 가지를 제시하고 종료",
    },
    src: "Northwind Telecom.md",
  }),
  teams: mkCase({
    id: "TrackingID#2605270070004375",
    co: "Fabrikam Components",
    area1: "M365",
    area2: "Teams",
    title: "모바일에서 프로필 오표시",
    state: "닫힘",
    kind: "수정 배포",
    sev: "중간",
    opened: "2026-05-27",
    last: "2026-08-20",
    impact: "—",
    body: {
      증상: "모바일 그룹 채팅에서 프로필이 잘못 표시됨",
      원인: "특정 모바일 운영체제 전용 제품 버그",
      경과: ["조치 예정일이 7월 중순에서 8월 중순으로 연기 후 배포"],
      조치:
        "수정본 배포 완료. 8/20 고객 환경과 엔지니어 랩 모두에서 재현되지 않음을 확인하고 종료",
    },
    src: "Fabrikam Components.md",
  }),
} as const;

// ── 이슈 ────────────────────────────────────────────────────────────────────

type Seed = Omit<Incident, "idle" | "age" | "opened" | "last">;

function mk(s: Seed): Incident {
  const live = s.cases.filter((c) => c.state !== "닫힘");
  const pool = live.length ? live : s.cases;
  return {
    ...s,
    opened: s.cases.map((c) => c.opened).sort()[0],
    last: s.cases.map((c) => c.last).sort().slice(-1)[0],
    idle: Math.min(...pool.map((c) => c.idle)),
    age: Math.max(...s.cases.map((c) => c.age)),
  };
}

const ISSUES: Incident[] = [
  mk({
    key: "G1",
    grouped: true,
    title: "고급 모델 우선 접근 한도 — 사전 안내 없이 적용",
    area1: "M365 Copilot",
    area2: "M365 Copilot Chat",
    companies: ["Fabrikam Motors", "Fabrikam Components", "Adventure Works"],
    state: "열림",
    kind: "",
    sev: "높음",
    body: {
      증상: "고급 모델 우선 접근이 한도 소진으로 막히고 사전 안내가 없었음",
      원인: "주 단위 배분 · 월요일 초기화의 정상 동작 — 변경 고지가 누락됨",
      경과: [
        "같은 시기에 세 고객사가 같은 증상으로 케이스 개설",
        "한 건의 본문에 그룹 내 다른 테넌트에서도 동일 발생 명시",
        "본인 사용량 조회 기능이 없어 예측 불가",
      ],
      조치: "사과문 발송 후 confidence call · 테넌트 단위 한도 조절 DCR 결과 확보",
    },
    cases: [C.quotaA, C.quotaC, C.quotaB],
  }),
  mk({
    key: "G3",
    grouped: true,
    title: "에이전트가 참조자료를 읽지 못함",
    area1: "M365 Copilot",
    area2: "Copilot Studio",
    companies: ["Northwind Bank", "Northwind Holdings"],
    state: "열림",
    kind: "",
    sev: "높음",
    body: {
      증상: "문서를 참조자료로 붙이면 권한 오류 · 검색 불가 · 인증 오류",
      원인: "주소 인코딩 처리 문제로 봤으나 재검증 중 — 파일 자체 원인 가능성",
      경과: [
        "세 건 모두 파일 내용을 읽지 못하는 동일 증상",
        "같은 인시던트로 묶여 조사",
        "제품팀 설정 변경 후 9/10 완화 안내",
        "9/15 담당자 교체 + 테스트 환경 재현으로 뒤집힘",
      ],
      조치: "원인 재규명 — 월요일 리드 동반 고객사 방문",
    },
    cases: [C.refA, C.refB, C.refC],
  }),
  mk({
    key: C.conn.id,
    grouped: false,
    title: C.conn.title,
    area1: C.conn.area1,
    area2: C.conn.area2,
    companies: [C.conn.co],
    state: C.conn.state,
    kind: C.conn.kind,
    sev: C.conn.sev,
    body: C.conn.body,
    cases: [C.conn],
  }),
  mk({
    key: C.retention.id,
    grouped: false,
    title: C.retention.title,
    area1: C.retention.area1,
    area2: C.retention.area2,
    companies: [C.retention.co],
    state: C.retention.state,
    kind: C.retention.kind,
    sev: C.retention.sev,
    body: C.retention.body,
    cases: [C.retention],
  }),
  mk({
    key: C.creditPool.id,
    grouped: false,
    title: C.creditPool.title,
    area1: C.creditPool.area1,
    area2: C.creditPool.area2,
    companies: [C.creditPool.co],
    state: C.creditPool.state,
    kind: C.creditPool.kind,
    sev: C.creditPool.sev,
    body: C.creditPool.body,
    cases: [C.creditPool],
  }),
  mk({
    key: C.cloudpc.id,
    grouped: false,
    title: C.cloudpc.title,
    area1: C.cloudpc.area1,
    area2: C.cloudpc.area2,
    companies: [C.cloudpc.co],
    state: C.cloudpc.state,
    kind: C.cloudpc.kind,
    sev: C.cloudpc.sev,
    body: C.cloudpc.body,
    cases: [C.cloudpc],
  }),
  mk({
    key: "G2",
    grouped: true,
    title: "AI 기능 · 크레딧 소모 과다",
    area1: "Others",
    area2: "AI Builder",
    companies: ["Contoso Telecom", "Contoso Korea", "Fabrikam Components"],
    state: "열림",
    kind: "",
    sev: "낮음",
    body: {
      증상: "자동화 플로우와 에이전트의 크레딧 소모가 예상보다 큼",
      원인: "8월 과금 변경 — 에이전트가 라이선스와 무관하게 사용량 기반 과금",
      경과: [
        "같은 질문이 세 테넌트에서 반복 접수",
        "지원팀이 동일한 답변 제공",
        "닫힌 2건은 소모 큰 플로우 식별 → 경량 모델 전환으로 해결",
      ],
      조치: "남은 1건에 이미 나온 답을 그대로 적용해 회신",
    },
    cases: [C.creditA, C.creditB, C.creditC],
  }),
  mk({
    key: C.toggle.id,
    grouped: false,
    title: C.toggle.title,
    area1: C.toggle.area1,
    area2: C.toggle.area2,
    companies: [C.toggle.co],
    state: C.toggle.state,
    kind: C.toggle.kind,
    sev: C.toggle.sev,
    body: C.toggle.body,
    cases: [C.toggle],
  }),
  mk({
    key: C.teams.id,
    grouped: false,
    title: C.teams.title,
    area1: C.teams.area1,
    area2: C.teams.area2,
    companies: [C.teams.co],
    state: C.teams.state,
    kind: C.teams.kind,
    sev: C.teams.sev,
    body: C.teams.body,
    cases: [C.teams],
  }),
  mk({
    key: C.forms.id,
    grouped: false,
    title: C.forms.title,
    area1: C.forms.area1,
    area2: C.forms.area2,
    companies: [C.forms.co],
    state: C.forms.state,
    kind: C.forms.kind,
    sev: C.forms.sev,
    body: C.forms.body,
    cases: [C.forms],
  }),
  mk({
    key: C.storage.id,
    grouped: false,
    title: C.storage.title,
    area1: C.storage.area1,
    area2: C.storage.area2,
    companies: [C.storage.co],
    state: C.storage.state,
    kind: C.storage.kind,
    sev: C.storage.sev,
    body: C.storage.body,
    cases: [C.storage],
  }),
];

/** 데모용 이슈 한 벌. 실제 SharePoint 를 부르지 않는다. */
export function demoIncidents(): IncidentDoc {
  return {
    generated: `${AS_OF}T09:30:00+09:00`,
    asOf: AS_OF,
    count: ISSUES.length,
    caseCount: ISSUES.reduce((n, i) => n + i.cases.length, 0),
    incidents: ISSUES,
  };
}
