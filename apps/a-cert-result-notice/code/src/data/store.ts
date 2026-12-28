export type Grade = "Expert" | "Advanced" | "Basic" | "무등급";
export type SkillLevel = "강점" | "집중 보완" | "최우선 보완";

export interface BatchRound {
  id: string; // e.g., "2026-1", "2025-2"
  year: number;
  round: 1 | 2 | 3 | 4 | 5;
  examDate: string;
  status: string;
  totalCandidates: number;
  activeRunId?: string;
  pendingRunId?: string;
}

export interface SkillDiag {
  /** 정의 파일의 스킬 순서대로 A, B, C … (분야마다 개수가 다르다. 예: SW(WEB) 5개) */
  code: string;
  title: string;
  earned: number;
  max: number;
  correctCount: number;
  totalCount: number;
  rate: number;
  level: SkillLevel;
  correctQuestions: string[];
  wrongQuestions: string[];
  /** 문항 유형별 내역(객·단 맞힌 개수/개수, 서술형 득점/배점). 해설지가 모든 문항의 유형을 알려 줄 때만 처리가 싣는다 */
  breakdown?: SkillBreakdown;
  aiComment: string;
}

export interface SkillBreakdown {
  objCorrect: number;
  objTotal: number;
  essayEarned: number;
  essayMax: number;
}

export interface CertEntry {
  name: string;
  recognized: boolean;
  bonusPoints: number;
  note: string;
  acquiredDate?: string; // YYYY-MM-DD. 인사기본사항 취득일 (있을 때만)
}

export interface YearlyTrendItem {
  year: number;
  score: number;
  grade: Grade;
}

export interface CandidateRecord {
  /** 사람 식별 키. 이메일(소문자·공백 제거)에서 만든 불투명 ID이며 SharePoint EmployeeId·결과 파일 키와 같다 */
  id: string;
  /** 사번. 인사파일에 사번 열이 있을 때만 들어온다 (식별에는 쓰지 않음) */
  employeeNo?: string;
  name: string;
  dept: string;
  rank: string;
  email: string;
  track: string;
  isVibeTrack: boolean; // 바이브 대상 분야(src/domain/vibeFields.ts: 처리 쪽 기본 SW(WEB)·SW(APP)·AA, 옛 이름 SW개발)일 때만 true. 처리가 정한 값이 정답이다
  examDate: string;
  mainExamRaw: number;
  mainExamWeighted: number;
  vibeRaw: number | null; // 인사파일은 20점 환산값만 주므로 새로 처리한 데이터는 항상 null
  vibeConverted: number | null;
  vibeStatus: "응시완료" | "미진행" | "해당없음";
  combinedScore: number;
  certBonus: number;
  rawTotalBeforeCap: number;
  finalScore: number; // capped at 100
  finalGrade: Grade;
  effectiveGrade: Grade; // 2-year validity higher-grade retention
  retentionNote?: string;
  nextGradeName: string | null;
  pointsToNextGrade: number | null;
  /** 직급 Target 등급(Basic·Advanced)과 현재 등급(finalGrade)의 달성 여부. 처리(process_inputs.py)가 결과지 Target 칸과 같은 규칙으로 계산해 넣으며, 옛 결과에는 없다 */
  targetGrade?: "Basic" | "Advanced";
  targetAchieved?: boolean;
  totalQuestions: number;
  correctQuestionsCount: number;
  correctRate: number;
  aiStatus: "초안" | "검수완료";
  review?: { required: boolean; reasons: { code: string; kind: string; detail: string }[] };
  aiSummaryComment: string;
  strengthBullets: string[];
  weaknessBullets: string[];
  skills: SkillDiag[];
  certificates: CertEntry[];
  yearlyTrend: YearlyTrendItem[];
  recommendedCourse: string;
  monitoUrl: string;
  emailStatus: "발송대기" | "발송완료" | "발송실패";
  /** 결과 테이블용 인사 열(회사·인사영역명·하위영역명·포지션·직군·기술인증제대상여부·26년신청여부·리더여부). 입력에 있을 때만 */
  profile?: Record<string, string>;
  emailSentAt?: string;
  emailError?: string;
}

export interface DataSourceItem {
  id: string;
  name: string;
  fileName: string;
  sourceOrg: string;
  joinKey: string;
  rowCount: string;
  ruleNote: string;
  /** 저장된 원본의 서버 상대 경로(/sites/…). 「열기」 주소를 만든다. 샘플 등 실제 파일이 아니면 없음 */
  path?: string;
  status: "검증완료" | "대조전용" | "원본 저장" | "실패";
}

export interface QuestionStat {
  track: string;
  skillName: string;
  questionTitle: string;
  points: number;
  correctRate: number;
}

export interface AgentLog {
  time: string;
  agent: string;
  action: string;
  detail: string;
  status: "done" | "wait";
}

export const INITIAL_BATCHES: BatchRound[] = [
  {
    id: "2026-1",
    year: 2026,
    round: 1,
    examDate: "2026.10.17",
    status: "읽기 전용 샘플",
    totalCandidates: 6,
  },
];

const CANDIDATES_2026_1: CandidateRecord[] = [
  {
    id: "Pe8dd31850c5d848c",
    name: "홍길동",
    dept: "인프라솔루션담당 · 클라우드운영팀",
    rank: "Specialist",
    email: "gildong.hong@contoso.net",
    track: "Cloud",
    isVibeTrack: false, // 본진단 100% 직무
    examDate: "2026.10.17",
    mainExamRaw: 50,
    mainExamWeighted: 50,
    vibeRaw: null,
    vibeConverted: null,
    vibeStatus: "해당없음",
    combinedScore: 50,
    certBonus: 5,
    rawTotalBeforeCap: 55,
    finalScore: 55,
    finalGrade: "무등급",
    effectiveGrade: "무등급",
    nextGradeName: "Basic",
    pointsToNextGrade: 5,
    totalQuestions: 20,
    correctQuestionsCount: 10,
    correctRate: 50,
    aiStatus: "검수완료",
    aiSummaryComment:
      "홍길동 님은 핵심스킬 A의 기본 운영 역량이 안정적입니다. 핵심스킬 D와 핵심스킬 B를 보완하면 다음 회차 Basic 등급 진입이 기대됩니다.",
    strengthBullets: [
      "핵심스킬 A 20/25점 → 득점률 80%, 4개 핵심스킬 중 최고",
      "systemd 서비스 관리 · 커널 파라미터 튜닝 등 4문항 정답",
    ],
    weaknessBullets: [
      "핵심스킬 D 5/20점 · 핵심스킬 B 10/25점",
      "오답 10문항 중 핵심스킬 D 3문항 · 핵심스킬 B 3문항",
    ],
    skills: [
      {
        code: "A",
        title: "핵심스킬 A (리눅스/OS 시스템 운영)",
        earned: 20,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 80,
        level: "강점",
        correctQuestions: [
          "systemd 서비스 관리",
          "커널 파라미터 튜닝",
          "디스크 I/O 모니터링",
          "LVM 볼륨 온라인 확장",
        ],
        wrongQuestions: ["메모리 swap 정책"],
        aiComment:
          "systemd 서비스 관리 · 커널 파라미터 튜닝 · 디스크 I/O 모니터링 등 4문항을 정확히 이해하고 있습니다. 반면 메모리 swap 정책 1문항을 놓쳤습니다. 메모리·스토리지 등 자원 부족 상황에서의 커널 동작까지 익히면 Expert 수준에 도달할 수 있습니다.",
      },
      {
        code: "B",
        title: "핵심스킬 B (고가용성/DR 아키텍처 설계)",
        earned: 10,
        max: 25,
        correctCount: 2,
        totalCount: 5,
        rate: 40,
        level: "집중 보완",
        correctQuestions: ["로드밸런서 헬스체크", "SPOF 식별"],
        wrongQuestions: ["RTO/RPO 설계", "N+1 가용성 계산", "DR 사이트 구성"],
        aiComment:
          "로드밸런서 헬스체크 · SPOF 식별 2문항은 정확히 이해하고 있습니다. 반면 RTO/RPO 설계 · N+1 가용성 계산 · DR 사이트 구성 3문항을 놓쳤습니다. 요구 가용성을 수치로 환산해 서버 대수·복제 방식·DR 유형을 결정하는 설계 연습이 가장 시급합니다.",
      },
      {
        code: "C",
        title: "핵심스킬 C (클라우드 네트워킹·보안·스토리지)",
        earned: 15,
        max: 30,
        correctCount: 3,
        totalCount: 6,
        rate: 50,
        level: "집중 보완",
        correctQuestions: ["IAM 최소 권한", "S3 스토리지 클래스", "ELB 유형 비교"],
        wrongQuestions: ["VPC 서브넷 설계", "RDS Multi-AZ", "Auto Scaling 정책"],
        aiComment:
          "IAM 최소 권한 · S3 스토리지 클래스 · ELB 유형 비교 3문항은 정확히 이해하고 있습니다. 반면 VPC 서브넷 설계 · RDS Multi-AZ · Auto Scaling 정책 3문항을 놓쳤습니다. 개별 서비스 개념을 넘어 여러 서비스를 조합해 가용성과 확장성을 설계하는 관점이 필요합니다.",
      },
      {
        code: "D",
        title: "핵심스킬 D (AI 기반 클라우드 운영 자동화)",
        earned: 5,
        max: 20,
        correctCount: 1,
        totalCount: 4,
        rate: 25,
        level: "최우선 보완",
        correctQuestions: ["프롬프트 설계 원칙"],
        wrongQuestions: [
          "AI 생성 결과 검증",
          "운영 자동화 스크립트 생성",
          "LLM 환각 대응",
        ],
        aiComment:
          "프롬프트 설계 원칙 1문항은 정확히 이해하고 있습니다. 반면 AI 생성 결과 검증 · 운영 자동화 스크립트 생성 · LLM 환각 대응 3문항을 놓쳤습니다. AI 결과물을 검증 절차·적용 범위 통제와 함께 실무에 적용해 보는 경험이 필요합니다.",
      },
    ],
    certificates: [
      {
        name: "AWS Certified Solutions Architect - Professional",
        recognized: true,
        bonusPoints: 5,
        note: "반영",
      },
      {
        name: "정보처리기사",
        recognized: false,
        bonusPoints: 0,
        note: "가점 목록 외",
      },
    ],
    yearlyTrend: [
      { year: 2025, score: 52, grade: "무등급" },
      { year: 2026, score: 55, grade: "무등급" },
    ],
    recommendedCourse: "[러닝라운지] Cloud 엔지니어를 위한 생성형 AI 운영 자동화 실전",
    monitoUrl: "https://monito.io/report/contoso/20210412",
    emailStatus: "발송완료",
    emailSentAt: "2026.11.04 14:10",
  },
  {
    id: "P1f40c89cdf2b67b6",
    name: "김서연",
    dept: "디지털서비스담당 · 커머스플랫폼팀",
    rank: "Senior",
    email: "seoyeon.kim@contoso.net",
    track: "SW개발",
    isVibeTrack: true, // 바이브 대상 분야만 바이브코딩 20% 합산
    examDate: "2026.10.17",
    mainExamRaw: 85,
    mainExamWeighted: 68, // 85 * 0.8
    vibeRaw: null,
    vibeConverted: 19, // 20점 만점 중 19점
    vibeStatus: "응시완료",
    combinedScore: 87, // 68 + 19
    certBonus: 5,
    rawTotalBeforeCap: 92,
    finalScore: 92,
    finalGrade: "Expert",
    effectiveGrade: "Expert",
    nextGradeName: null,
    pointsToNextGrade: null,
    totalQuestions: 20,
    correctQuestionsCount: 17,
    correctRate: 85,
    aiStatus: "검수완료",
    aiSummaryComment:
      "김서연 님은 본진단(68/80점)과 바이브코딩 실습(19/20점) 모두 최상위권 역량을 보여주셨으며, 자격증 가점(+5점)을 더해 최종 Expert 등급(92점)을 달성하셨습니다.",
    strengthBullets: [
      "핵심스킬 A(MSA/백엔드 설계) 25/25점 만점 · 바이브코딩 실습 19/20점",
      "분산 트랜잭션 Saga 패턴 · 비동기 이벤트 브로커 설계 등 고난도 문항 전원 정답",
    ],
    weaknessBullets: [
      "핵심스킬 C(성능 프로파일링) 20/25점 (GC 튜닝 심화 1문항 오답)",
      "대규모 트래픽 스파이크 시 JVM 메모리 누수 덤프 분석 실습 보완 권장",
    ],
    skills: [
      {
        code: "A",
        title: "핵심스킬 A (클린 아키텍처 & MSA 백엔드 설계)",
        earned: 25,
        max: 25,
        correctCount: 5,
        totalCount: 5,
        rate: 100,
        level: "강점",
        correctQuestions: [
          "분산 트랜잭션 Saga 패턴",
          "도메인 이벤트 발행",
          "API Gateway 라우팅",
          "서킷브레이커 격리",
          "멱등성 키 설계",
        ],
        wrongQuestions: [],
        aiComment:
          "분산 트랜잭션 Saga 패턴 · 도메인 이벤트 발행 등 5문항 전원을 완벽히 정답 처리하셨습니다.",
      },
      {
        code: "B",
        title: "핵심스킬 B (데이터 액세스 & 쿼리 최적화)",
        earned: 22,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 88,
        level: "강점",
        correctQuestions: [
          "복합 인덱스 카디널리티",
          "N+1 페치 조인",
          "낙관적 락 동시성 제어",
          "파티셔닝 전략",
        ],
        wrongQuestions: ["분산 캐시 스탬피드 방지"],
        aiComment:
          "복합 인덱스 카디널리티 · N+1 페치 조인 등 4문항을 정확히 이해하고 있습니다. 반면 분산 캐시 스탬피드 방지 1문항을 놓쳤습니다.",
      },
      {
        code: "C",
        title: "핵심스킬 C (런타임 성능 프로파일링 & 보안 코딩)",
        earned: 20,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 80,
        level: "강점",
        correctQuestions: [
          "OWASP SQLi 방어",
          "OAuth2 PKCE 플로우",
          "스레드풀 병목 진단",
          "CORS 보안 정책",
        ],
        wrongQuestions: ["G1GC Pause Time 튜닝"],
        aiComment:
          "OAuth2 PKCE 플로우 · 스레드풀 병목 진단 등 4문항을 정확히 이해하고 있습니다. 반면 G1GC Pause Time 튜닝 1문항을 놓쳤습니다.",
      },
      {
        code: "D",
        title: "핵심스킬 D (AI 페어 프로그래밍 & 테스트 자동화)",
        earned: 18,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 72,
        level: "집중 보완",
        correctQuestions: [
          "Copilot 단위테스트 생성",
          "리팩토링 프롬프트 구조화",
          "보안 취약점 정적 검증",
          "코드리뷰 자동화",
        ],
        wrongQuestions: ["레거시 모듈 의존성 분리 프롬프트"],
        aiComment:
          "구름(Goorm) 바이브코딩 실습에서 92점(환산 19/20점)을 기록하며 탁월한 AI 활용 구현력을 입증하셨습니다.",
      },
    ],
    certificates: [
      {
        name: "정보처리기사",
        recognized: true,
        bonusPoints: 5,
        note: "반영",
      },
    ],
    yearlyTrend: [
      { year: 2025, score: 81, grade: "Advanced" },
      { year: 2026, score: 92, grade: "Expert" },
    ],
    recommendedCourse: "[러닝라운지] 대규모 트래픽 환경을 위한 JVM & 분산 캐시 아키텍처 마스터",
    monitoUrl: "https://monito.io/report/contoso/20200819",
    emailStatus: "발송완료",
    emailSentAt: "2026.11.04 14:10",
  },
  {
    id: "P250f2a7f0e66f71a",
    name: "박준혁",
    dept: "엔터프라이즈아키텍처팀",
    rank: "Manager",
    email: "junhyuk.park@contoso.net",
    track: "AA (애플리케이션 아키텍트)",
    isVibeTrack: true, // 바이브 대상 분야 — 바이브코딩 미응시('미진행') 케이스
    examDate: "2026.10.17",
    mainExamRaw: 80,
    mainExamWeighted: 64, // 80 * 0.8
    vibeRaw: null,
    vibeConverted: 0,
    vibeStatus: "미진행",
    combinedScore: 64,
    certBonus: 5,
    rawTotalBeforeCap: 69,
    finalScore: 69,
    finalGrade: "Basic",
    effectiveGrade: "Advanced",
    retentionNote:
      "2025년 취득 Advanced 등급 유효기간(2년) 내 재응시 — 하위 등급 취득 시에도 기존 상위 등급(Advanced) 유지 정책 적용",
    nextGradeName: "Advanced",
    pointsToNextGrade: 6,
    totalQuestions: 20,
    correctQuestionsCount: 16,
    correctRate: 80,
    aiStatus: "초안",
    aiSummaryComment:
      "박준혁 님은 본진단에서 80점(환산 64/80점)의 우수한 성적을 거두셨으나, 구름(Goorm) 바이브코딩 실습 미응시('미진행')로 종합 64점(가점 합산 최종 69점, 당해 Basic)을 기록하셨습니다. 단, 기술인증제 유효기간(2년) 규정에 따라 기존 보유 상위 등급인 Advanced 등급이 유지됩니다.",
    strengthBullets: [
      "본진단 정답률 80%(16/20문항) — 핵심스킬 A·B 아키텍처 설계 역량 우수",
      "2025년 취득 Advanced 등급 유효기간(2년) 보장으로 불이익 없이 기존 등급 유지",
    ],
    weaknessBullets: [
      "구름(Goorm) 바이브코딩 실습 미응시('미진행' 0점 처리)로 20% 배점 구간 미확보",
      "차기 응시 시 바이브코딩 실습만 정상 응시해도 즉시 Expert 진입 가능",
    ],
    skills: [
      {
        code: "A",
        title: "핵심스킬 A (전사 표준 아키텍처 & 거버넌스)",
        earned: 22,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 88,
        level: "강점",
        correctQuestions: [
          "참조 아키텍처 수립",
          "비기능 요구사항 정의",
          "멀티테넌시 격리",
          "아키텍처 품질속성 평가",
        ],
        wrongQuestions: ["클라우드 네이티브 성숙도 모델"],
        aiComment: "참조 아키텍처 수립 · 비기능 요구사항 정의 등 핵심 설계 문항을 안정적으로 해결하셨습니다.",
      },
      {
        code: "B",
        title: "핵심스킬 B (대용량 분산 시스템 통합 설계)",
        earned: 20,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 80,
        level: "강점",
        correctQuestions: ["이벤트 소싱", "CQRS 분리", "CDC 데이터 파이프라인", "배치 청크 최적화"],
        wrongQuestions: ["글로벌 멀티리전 액티브-액티브 동기화"],
        aiComment: "이벤트 소싱 · CQRS 분리 등 분산 통합 아키텍처 역량이 매우 우수합니다.",
      },
      {
        code: "C",
        title: "핵심스킬 C (성능·장애 복원력 엔지니어링)",
        earned: 20,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 80,
        level: "강점",
        correctQuestions: ["카오스 엔지니어링", "벌크헤드 패턴", "백프레셔 제어", "분산 트레이싱"],
        wrongQuestions: ["커넥션풀 고갈 연쇄장애 분석"],
        aiComment: "카오스 엔지니어링 · 벌크헤드 패턴 등 장애 격리 설계 이해도가 높습니다.",
      },
      {
        code: "D",
        title: "핵심스킬 D (AI 네이티브 아키텍처 & 바이브코딩)",
        earned: 18,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 72,
        level: "집중 보완",
        correctQuestions: ["RAG 파이프라인 아키텍처", "벡터 DB 인덱싱", "LLM 게이트웨이", "가드레일 설계"],
        wrongQuestions: ["에이전틱 워크플로우 오케스트레이션"],
        aiComment:
          "이론 문항 득점(18/25점)은 양호하나, 구름 바이브코딩 실습이 '미진행' 처리되었습니다. 차기 회차 실습 응시를 권장합니다.",
      },
    ],
    certificates: [
      {
        name: "정보관리기술사",
        recognized: true,
        bonusPoints: 5,
        note: "반영",
      },
    ],
    yearlyTrend: [
      { year: 2025, score: 79, grade: "Advanced" },
      { year: 2026, score: 69, grade: "Basic" },
    ],
    recommendedCourse: "[러닝라운지] AA 직무를 위한 구름(Goorm) 바이브코딩 실습 온보딩",
    monitoUrl: "https://monito.io/report/contoso/20190305",
    emailStatus: "발송대기",
  },
  {
    id: "P91e02efe68e6202e",
    name: "이민지",
    dept: "AI빅데이터담당 · 데이터엔지니어링팀",
    rank: "Specialist",
    email: "minji.lee@contoso.net",
    track: "Data / AI",
    isVibeTrack: false, // 본진단 100% 직무
    examDate: "2026.10.17",
    mainExamRaw: 78,
    mainExamWeighted: 78,
    vibeRaw: null,
    vibeConverted: null,
    vibeStatus: "해당없음",
    combinedScore: 78,
    certBonus: 5, // 자격증 2개 보유이나 최대 +5점 캡 적용
    rawTotalBeforeCap: 83,
    finalScore: 83,
    finalGrade: "Advanced",
    effectiveGrade: "Advanced",
    nextGradeName: "Expert",
    pointsToNextGrade: 7,
    totalQuestions: 20,
    correctQuestionsCount: 16,
    correctRate: 80,
    aiStatus: "검수완료",
    aiSummaryComment:
      "이민지 님은 Data 파이프라인 설계와 ML 모델링 역량이 고르게 우수하여 Advanced 등급(83점)을 취득하셨습니다. MLOps 드리프트 모니터링 영역을 보완하면 Expert(90점+) 승급이 충분히 가능합니다.",
    strengthBullets: [
      "핵심스킬 A(데이터 레이크하우스 설계) 23/25점 · 핵심스킬 B(피처 엔지니어링) 21/25점",
      "인정 자격증 2종( 빅데이터분석기사 · SQLP ) 보유 → 최대 가점 상한(+5점) 반영",
    ],
    weaknessBullets: [
      "핵심스킬 D(MLOps 배포·드리프트 감지) 15/25점 (득점률 60%)",
      "모델 데이터 드리프트 통계 검정 및 카나리 배포 롤백 조건 문항 오답",
    ],
    skills: [
      {
        code: "A",
        title: "핵심스킬 A (데이터 레이크하우스 & 파이프라인)",
        earned: 23,
        max: 25,
        correctCount: 5,
        totalCount: 5,
        rate: 92,
        level: "강점",
        correctQuestions: ["Delta Lake 트랜잭션", "Spark 셔플 최적화", "Airflow DAG 멱등성", "스키마 에볼루션", "카프카 컨슈머 리밸런싱"],
        wrongQuestions: [],
        aiComment: "Delta Lake · Spark 셔플 최적화 등 데이터 엔지니어링 핵심 문항을 완벽히 이해하고 있습니다.",
      },
      {
        code: "B",
        title: "핵심스킬 B (분석 SQL & 피처 엔지니어링)",
        earned: 21,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 84,
        level: "강점",
        correctQuestions: ["윈도우 함수 최적화", "결측치 다중대체", "타겟 인코딩 누수 방지", "차원 축소 PCA"],
        wrongQuestions: ["시계열 피처 롤링 윈도우 지연 처리"],
        aiComment: "윈도우 함수 최적화 · 타겟 인코딩 누수 방지 등 실무 분석 역량이 뛰어납니다.",
      },
      {
        code: "C",
        title: "핵심스킬 C (딥러닝 & LLM 파인튜닝/RAG)",
        earned: 19,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 76,
        level: "집중 보완",
        correctQuestions: ["LoRA 어댑터 학습", "하이브리드 검색 리랭킹", "청킹 전략 설계", "프롬프트 인젝션 방어"],
        wrongQuestions: ["양자화(AWQ/GPTQ) 정밀도 손실 분석"],
        aiComment: "LoRA 학습 및 RAG 하이브리드 검색 설계 역량이 안정적입니다.",
      },
      {
        code: "D",
        title: "핵심스킬 D (MLOps 파이프라인 & 모델 거버넌스)",
        earned: 15,
        max: 25,
        correctCount: 3,
        totalCount: 5,
        rate: 60,
        level: "집중 보완",
        correctQuestions: ["모델 레지스트리 버전관리", "피처 스토어 정합성", "A/B 테스트 유의성 검정"],
        wrongQuestions: ["PSI 데이터 드리프트 임계치 설정", "챔피언-챌린저 자동 롤백"],
        aiComment: "운영 환경 배포 후 PSI 드리프트 감지 및 자동 롤백 아키텍처 학습을 권장합니다.",
      },
    ],
    certificates: [
      {
        name: "빅데이터분석기사",
        recognized: true,
        bonusPoints: 5,
        note: "반영",
      },
      {
        name: "SQL 전문가 (SQLP)",
        recognized: true,
        bonusPoints: 0,
        note: "반영 (최대 +5점 상한 적용)",
      },
    ],
    yearlyTrend: [
      { year: 2025, score: 71, grade: "Basic" },
      { year: 2026, score: 83, grade: "Advanced" },
    ],
    recommendedCourse: "[러닝라운지] 실전 MLOps 파이프라인 구축 및 모델 드리프트 모니터링",
    monitoUrl: "https://monito.io/report/contoso/20220114",
    emailStatus: "발송완료",
    emailSentAt: "2026.11.04 14:11",
  },
  {
    id: "Pee57037078772556",
    name: "정우성",
    dept: "정보보안센터 · 사이버방어팀",
    rank: "Specialist",
    email: "woosung.jung@contoso.net",
    track: "정보보안",
    isVibeTrack: false, // 본진단 100% 직무 + 100점 상한 캡 적용 사례
    examDate: "2026.10.17",
    mainExamRaw: 97,
    mainExamWeighted: 97,
    vibeRaw: null,
    vibeConverted: null,
    vibeStatus: "해당없음",
    combinedScore: 97,
    certBonus: 5,
    rawTotalBeforeCap: 102,
    finalScore: 100, // 100점 상한 캡 적용
    finalGrade: "Expert",
    effectiveGrade: "Expert",
    nextGradeName: null,
    pointsToNextGrade: null,
    totalQuestions: 20,
    correctQuestionsCount: 19,
    correctRate: 95,
    aiStatus: "검수완료",
    aiSummaryComment:
      "정우성 님은 본진단 97점과 CISSP 자격증 가점(+5점)으로 합산 102점이나, 최종점수 상한(100점 캡) 기준에 따라 100점 만점(Expert 등급)을 달성하셨습니다.",
    strengthBullets: [
      "4대 핵심스킬 전 영역 90% 이상 득점 (19/20문항 정답)",
      "합산 102점(본진단 97 + 가점 5) → 최종점수 상한 규정(100점 캡) 적용 만점 달성",
    ],
    weaknessBullets: [
      "핵심스킬 D(클라우드 제로트러스트) 중 eBPF 커널 센서 런타임 탐지 1문항 오답",
    ],
    skills: [
      {
        code: "A",
        title: "핵심스킬 A (애플리케이션 & 네트워크 침해대응)",
        earned: 25,
        max: 25,
        correctCount: 5,
        totalCount: 5,
        rate: 100,
        level: "강점",
        correctQuestions: ["WAF 우회 패킷 분석", "EDR 행위 기반 탐지", "MITRE ATT&CK 매핑", "메모리 포렌식", "SIEM 상관분석 룰"],
        wrongQuestions: [],
        aiComment: "침해사고 분석 및 SIEM 상관분석 5문항 전원을 완벽히 해결하셨습니다.",
      },
      {
        code: "B",
        title: "핵심스킬 B (클라우드 보안 아키텍처 & CSPM)",
        earned: 25,
        max: 25,
        correctCount: 5,
        totalCount: 5,
        rate: 100,
        level: "강점",
        correctQuestions: ["IAM 권한 경계(Permission Boundary)", "KMS 봉투 암호화", "VPC 트래픽 미러링", "컨테이너 이미지 서명", "CSPM 컴플라이언스 자동화"],
        wrongQuestions: [],
        aiComment: "클라우드 보안 통제 및 암호화 키 관리 영역에서 만점을 기록하셨습니다.",
      },
      {
        code: "C",
        title: "핵심스킬 C (개인정보보호 & 보안 거버넌스/ISMS-P)",
        earned: 25,
        max: 25,
        correctCount: 5,
        totalCount: 5,
        rate: 100,
        level: "강점",
        correctQuestions: ["가명정보 결합절차", "ISMS-P 인증기준", "접근통제 감사로그", "공급망 보안 SBOM", "제로데이 취약점 패치 정책"],
        wrongQuestions: [],
        aiComment: "ISMS-P 및 개인정보보호 법규·기술적 보호조치 전 문항 정답입니다.",
      },
      {
        code: "D",
        title: "핵심스킬 D (AI 보안 & 제로트러스트 아키텍처)",
        earned: 22,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 88,
        level: "강점",
        correctQuestions: ["LLM 프롬프트 인젝션 가드레일", "SDP 마이크로세그멘테이션", "mTLS 서비스메시 인증", "SOAR 플레이북 자동화"],
        wrongQuestions: ["eBPF 기반 컨테이너 런타임 커널 탐지"],
        aiComment: "AI 보안 및 제로트러스트 영역에서도 88%의 높은 득점률을 기록하셨습니다.",
      },
    ],
    certificates: [
      {
        name: "CISSP (국제공인정보시스템보안전문가)",
        recognized: true,
        bonusPoints: 5,
        note: "반영 (합산 102점 → 최종 100점 상한 캡 적용)",
      },
    ],
    yearlyTrend: [
      { year: 2025, score: 88, grade: "Advanced" },
      { year: 2026, score: 100, grade: "Expert" },
    ],
    recommendedCourse: "[러닝라운지] 클라우드 네이티브 eBPF 런타임 보안 심화",
    monitoUrl: "https://monito.io/report/contoso/20230521",
    emailStatus: "발송완료",
    emailSentAt: "2026.11.04 14:11",
  },
  {
    id: "P2a17c24cf6b145f9",
    name: "최유진",
    dept: "물류시스템담당 · 스마트풀필먼트팀",
    rank: "Specialist",
    email: "yujin.choi@contoso.net",
    track: "SW개발",
    isVibeTrack: true,
    examDate: "2026.10.17",
    mainExamRaw: 70,
    mainExamWeighted: 56, // 70 * 0.8
    vibeRaw: null,
    vibeConverted: 16, // 16/20
    vibeStatus: "응시완료",
    combinedScore: 72,
    certBonus: 0,
    rawTotalBeforeCap: 72,
    finalScore: 72,
    finalGrade: "Basic",
    effectiveGrade: "Basic",
    nextGradeName: "Advanced",
    pointsToNextGrade: 3,
    totalQuestions: 20,
    correctQuestionsCount: 14,
    correctRate: 70,
    aiStatus: "초안",
    aiSummaryComment:
      "최유진 님은 본진단 56점(70점×80%)과 바이브코딩 실습 16점(20% 만점 기준)을 합산해 최종 72점(Basic 등급)을 취득하셨습니다. Advanced 등급까지 단 3점이 남았으므로 인정 자격증 취득(+5점) 또는 핵심스킬 B 보완 시 즉시 승급 가능합니다.",
    strengthBullets: [
      "바이브코딩 실습 76점(환산 16/20점)으로 안정적인 AI 코드 생성·디버깅 역량 보유",
      "Advanced(75점) 등급까지 불과 3점 차이로 차기 회차 승급 유력",
    ],
    weaknessBullets: [
      "핵심스킬 B(데이터 액세스 & 쿼리 최적화) 12/25점 (득점률 48%)",
      "GHR 등록 자격증 중 SW개발 가점 인정 자격증 미보유 (컴퓨터활용능력 1급은 가점 목록 외)",
    ],
    skills: [
      {
        code: "A",
        title: "핵심스킬 A (클린 아키텍처 & MSA 백엔드 설계)",
        earned: 20,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 80,
        level: "강점",
        correctQuestions: ["도메인 이벤트 발행", "API Gateway 라우팅", "서킷브레이커 격리", "멱등성 키 설계"],
        wrongQuestions: ["분산 트랜잭션 Saga 패턴"],
        aiComment: "API Gateway · 서킷브레이커 등 MSA 핵심 패턴을 잘 이해하고 계십니다.",
      },
      {
        code: "B",
        title: "핵심스킬 B (데이터 액세스 & 쿼리 최적화)",
        earned: 12,
        max: 25,
        correctCount: 2,
        totalCount: 5,
        rate: 48,
        level: "최우선 보완",
        correctQuestions: ["N+1 페치 조인", "파티셔닝 전략"],
        wrongQuestions: ["복합 인덱스 카디널리티", "낙관적 락 동시성 제어", "분산 캐시 스탬피드 방지"],
        aiComment: "복합 인덱스 실행계획 분석 및 동시성 락 제어 실습이 가장 시급합니다.",
      },
      {
        code: "C",
        title: "핵심스킬 C (런타임 성능 프로파일링 & 보안 코딩)",
        earned: 18,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 72,
        level: "집중 보완",
        correctQuestions: ["OWASP SQLi 방어", "OAuth2 PKCE 플로우", "CORS 보안 정책", "스레드풀 병목 진단"],
        wrongQuestions: ["G1GC Pause Time 튜닝"],
        aiComment: "애플리케이션 보안 코딩 원칙을 충실히 숙지하고 계십니다.",
      },
      {
        code: "D",
        title: "핵심스킬 D (AI 페어 프로그래밍 & 테스트 자동화)",
        earned: 20,
        max: 25,
        correctCount: 4,
        totalCount: 5,
        rate: 80,
        level: "강점",
        correctQuestions: ["Copilot 단위테스트 생성", "리팩토링 프롬프트 구조화", "보안 취약점 정적 검증", "코드리뷰 자동화"],
        wrongQuestions: ["레거시 모듈 의존성 분리 프롬프트"],
        aiComment: "바이브코딩 실습(16/20점)과 이론 모두 우수한 성적을 거두셨습니다.",
      },
    ],
    certificates: [
      {
        name: "컴퓨터활용능력 1급",
        recognized: false,
        bonusPoints: 0,
        note: "가점 목록 외",
      },
    ],
    yearlyTrend: [
      { year: 2025, score: 64, grade: "Basic" },
      { year: 2026, score: 72, grade: "Basic" },
    ],
    recommendedCourse: "[러닝라운지] 대용량 주문/물류 DB 인덱싱 및 동시성 제어 실무",
    monitoUrl: "https://monito.io/report/contoso/20210988",
    emailStatus: "발송실패",
    emailError: "수신자 사서함 용량 초과 (Exchange 552 5.2.2) — 검수완료 후 단건 재발송 필요",
  },
];

export const DEFAULT_CANDIDATES: Record<string, CandidateRecord[]> = {
  "2026-1": CANDIDATES_2026_1,
};

const PREVIEW_QUESTIONS: QuestionStat[] = [
  {
    track: "Cloud",
    skillName: "핵심스킬 D (AI 운영 자동화)",
    questionTitle: "LLM 환각 대응 및 운영 스크립트 검증",
    points: 5,
    correctRate: 28.6,
  },
  {
    track: "Cloud",
    skillName: "핵심스킬 B (고가용성/DR 설계)",
    questionTitle: "RTO/RPO 수치 환산 및 DR 사이트 구성",
    points: 5,
    correctRate: 35.7,
  },
  {
    track: "Cloud",
    skillName: "핵심스킬 C (클라우드 네트워킹)",
    questionTitle: "VPC 서브넷 설계 및 RDS Multi-AZ 구성",
    points: 5,
    correctRate: 46.4,
  },
  {
    track: "SW개발",
    skillName: "핵심스킬 B (쿼리 최적화)",
    questionTitle: "복합 인덱스 카디널리티 및 분산 캐시 스탬피드 방지",
    points: 5,
    correctRate: 42.9,
  },
  {
    track: "AA",
    skillName: "핵심스킬 D (AI 네이티브 아키텍처)",
    questionTitle: "에이전틱 워크플로우 오케스트레이션 설계",
    points: 5,
    correctRate: 55.0,
  },
  {
    track: "Cloud",
    skillName: "핵심스킬 A (리눅스/OS 운영)",
    questionTitle: "systemd 서비스 관리 및 커널 파라미터 튜닝",
    points: 5,
    correctRate: 82.1,
  },
];

export const DEFAULT_QUESTIONS: Record<string, QuestionStat[]> = {
  "2026-1": PREVIEW_QUESTIONS,
};
