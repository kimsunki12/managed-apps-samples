// ─────────────────────────────────────────────────────────────────────────────
// DEMO DATA — 데모 모드에서 쓰는 데이터
//
//  · 회사 이름·모회사·tpid·담당자는 **전부 가공**이다. 실제 계정이 아니다.
//    (Contoso Korea · Contoso Telecom · Northwind Telecom ·
//     Fabrikam Motors · Adventure Works · Tailspin Electronics)
//  · 그 이름에 붙는 사업 내용도 전부 지어낸 것이다 — 거래·금액·단계·마감·좌석 수·
//    인용·활동·각주 출처·VOC·MSX 코멘트·답변까지. 실제 고객 정보는 한 글자도 쓰지
//    않으며, 실제 SharePoint wiki·거래·MSX·메일을 읽어 오지 않는다.
//  · 위키 문서는 실제 파서(parseCompanyDoc)가 그대로 읽을 수 있도록
//    stuiq 마커(meta · company · msstatus · activity · footnote)와 파서가 찾는
//    한국어 토큰(기준 · 다음 · 위험 · 이어온 맥락)을 갖춘 **진짜 마크다운**으로 만든다.
//    파서를 우회하지 않는다.
//  · 2026-09-13 부터 화면과 내용 모두 한국어다. MWC Seoul 은 한국 청중 앞이라
//    영어면 읽는 데 힘이 들어간다.
// ─────────────────────────────────────────────────────────────────────────────
import type { CompanyIndexRow } from "./wiki";
import type { Deal } from "./stuiq";
import type { MsxOpp } from "./msx";
import type { EscItem } from "./escalation";

// ── 위키 문서 만들기 ─────────────────────────────────────────────────────────

interface DemoDoc {
  file: string;
  child: string;
  parent: string;
  tpid: string;
  atu: string;
  segment: string;
  updated: string;
  latest: string;
  contact: string;
  tenant: string;
  asOfCount: number;
  products: { label: string; text: string }[];
  next: string;
  risk: string;
  context: string[];
  activities: { date: string; kind: string; title: string; body: string }[];
  footnotes: { n: string; text: string }[];
}

/** DemoDoc → stuiq 마커를 갖춘 마크다운 원문. */
function buildMarkdown(d: DemoDoc): string {
  const info = [
    "### 계정",
    "",
    "| --- | --- |",
    `| 회사 | ${d.child} |`,
    `| 상위 계정 | ${d.parent} |`,
    `| 세그먼트 | ${d.atu} · ${d.segment} |`,
    `| 주 담당자 | ${d.contact} |`,
    `| 테넌트 | ${d.tenant} |`,
  ].join("\n");

  // 파서(parseStatus)는 "기준" · **다음** · **위험** · **이어온 맥락** 토큰을 찾는다.
  const statusLines: string[] = [`*${d.updated} 기준 · 최근 1개월 자료 ${d.asOfCount}건*`, ""];
  for (const p of d.products) statusLines.push(`**${p.label}** — ${p.text}`, "");
  statusLines.push(`**다음** — ${d.next}`, "");
  statusLines.push(`**위험** — ${d.risk}`, "");
  if (d.context.length) {
    statusLines.push("**이어온 맥락**");
    for (const c of d.context) statusLines.push(`- ${c}`);
  }

  const activity = d.activities
    .map((a) => `### ${a.date} · ${a.kind} · ${a.title}\n${a.body}`)
    .join("\n\n");

  const footnotes = d.footnotes.map((f) => `[^${f.n}]: ${f.text}`).join("\n");

  return [
    "<!-- stuiq:meta",
    `child_account: ${d.child}`,
    `parent_account: ${d.parent}`,
    `tpid: ${d.tpid}`,
    `atu: ${d.atu}`,
    `updated: ${d.updated}`,
    "-->",
    "",
    `# ${d.child}`,
    "",
    "<!-- stuiq:company:start -->",
    info,
    "<!-- stuiq:company:end -->",
    "",
    "## Current Status",
    "",
    "<!-- stuiq:msstatus:start -->",
    statusLines.join("\n"),
    "<!-- stuiq:msstatus:end -->",
    "",
    "## Account Activities",
    "",
    "<!-- stuiq:activity:start -->",
    activity,
    "<!-- stuiq:activity:end -->",
    "",
    "## Footnotes",
    "",
    "<!-- stuiq:footnote:start -->",
    footnotes,
    "<!-- stuiq:footnote:end -->",
    "",
  ].join("\n");
}

// ── 회사들 (이름·내용 전부 가공) ──────────────────────────────────────────────

const DOCS: DemoDoc[] = [
  {
    file: "contoso-korea.md",
    child: "Contoso Korea",
    parent: "Contoso",
    tpid: "1000001",
    atu: "Manufacturing",
    segment: "Strategic - Commercial",
    updated: "2026-08-28",
    latest: "2026-08-28",
    contact: "서다니엘 (CIO)",
    tenant: "contoso.demo.onmicrosoft.com",
    asOfCount: 4,
    products: [
      {
        label: "Microsoft 365 Copilot",
        text:
          "구매한 5,000석 중 800석을 IT·제품개발 부서부터 열었습니다. 주간 사용률은 58%이고 계속 오르고 있습니다. [^1]",
      },
      {
        label: "Copilot Studio",
        text:
          "협력사 품질 조회용 에이전트 두 개가 파일럿 중입니다. 운영팀은 문제 분류가 빨라졌다고 합니다. [^2]",
      },
    ],
    next:
      "10월에 CIO 대상 EBC 세션을 잡아 4,000석 확대 근거를 함께 검토합니다.",
    risk:
      "구매팀이 남은 라이선스를 승인하기 전에 좌석당 ROI 모델을 더 분명히 해 달라고 합니다. [^3]",
    context: [
      "갱신 기준일은 2026-12-15 입니다.",
      "올해 초 보안 검토를 마쳤고 남은 지적 사항은 없습니다.",
    ],
    activities: [
      {
        date: "2026-08-28",
        kind: "회의",
        title: "Copilot 확산 운영위원회",
        body:
          "IT 프로그램 오피스와 사용 현황을 함께 봤습니다. 다음 달에 영업 조직까지 파일럿을 넓히기로 했습니다. [^1]",
      },
      {
        date: "2026-08-21",
        kind: "메일",
        title: "좌석 확대 관련 구매팀 문의",
        body:
          "구매팀이 추가 라이선스를 승인하기 전에 좌석당 ROI 내역을 달라고 했습니다. [^3]",
      },
      {
        date: "2026-08-19",
        kind: "메일",
        title: "Copilot Studio 파일럿에 대한 운영팀 의견",
        body:
          "운영팀이 협력사 품질 조회 에이전트에 좋은 평가를 주며 두 번째 사례를 요청했습니다. [^2]",
      },
    ],
    footnotes: [
      {
        n: "1",
        text:
          "회의 「Copilot 확산 운영위원회」 2026-08-28 <!-- k:e:demo-mtg-0001 -->",
      },
      {
        n: "2",
        text: "메일 「Copilot Studio 파일럿 의견」 2026-08-19 <!-- k:e:demo-msg-0002 -->",
      },
      {
        n: "3",
        text: "메일 「좌석 확대 ROI 요청」 2026-08-21 <!-- k:e:demo-msg-0003 -->",
      },
    ],
  },
  {
    file: "northwind-telecom.md",
    child: "Northwind Telecom",
    parent: "Northwind",
    tpid: "1000002",
    atu: "Telco",
    segment: "Strategic - Commercial",
    updated: "2026-08-26",
    latest: "2026-08-26",
    contact: "김프리야 (디지털혁신 담당)",
    tenant: "northwind.demo.onmicrosoft.com",
    asOfCount: 3,
    products: [
      {
        label: "Microsoft 365 Copilot",
        text:
          "1,200석을 쓰고 있고 3,000석 확대를 협의 중입니다. 고객센터에서 통화 요약에 쓰면서 상담 후 처리 시간이 줄었습니다. [^1]",
      },
      {
        label: "Copilot Studio",
        text:
          "요금 문의 응대 에이전트가 환경 DLP 정책에 막혀 게시되지 않습니다. [^2]",
      },
    ],
    next:
      "DLP 예외 요청을 제품팀에 올리고, 확대 견적을 11월 첫 주까지 회신합니다.",
    risk:
      "DLP 건이 풀리지 않으면 Copilot Studio 파일럿 전체가 멈춥니다. [^2]",
    context: ["좌석 확대 결정은 12월 이사회 안건으로 올라가 있습니다."],
    activities: [
      {
        date: "2026-08-26",
        kind: "회의",
        title: "좌석 확대 협의",
        body:
          "3,000석 확대 조건을 논의했습니다. 단가와 교육 지원 범위를 다시 정리해 보내기로 했습니다.",
      },
      {
        date: "2026-08-20",
        kind: "메일",
        title: "요금 에이전트가 DLP 에 막힘",
        body:
          "승인된 사내 에이전트인데도 기본 DLP 정책이 커넥터를 막아 게시가 안 됩니다. 관리자 예외 설정이 필요합니다. [^2]",
      },
    ],
    footnotes: [
      { n: "1", text: "회의 「좌석 확대 협의」 2026-08-26 <!-- k:e:demo-mtg-0011 -->" },
      { n: "2", text: "메일 「요금 에이전트 DLP 차단」 2026-08-20 <!-- k:e:demo-msg-0012 -->" },
    ],
  },
  {
    file: "contoso-telecom.md",
    child: "Contoso Telecom",
    parent: "Contoso",
    tpid: "1000001",
    atu: "Telco",
    segment: "Strategic - Commercial",
    updated: "2026-08-25",
    latest: "2026-08-25",
    contact: "이한나 (네트워크운영 팀장)",
    tenant: "contoso-telecom.demo.onmicrosoft.com",
    asOfCount: 3,
    products: [
      {
        label: "Copilot Studio",
        text:
          "네트워크 운영 보조 에이전트를 파일럿 중입니다. 야간 당직자가 장애 이력을 찾는 시간이 줄었습니다. [^1]",
      },
      {
        label: "Microsoft 365 Copilot",
        text:
          "마케팅팀이 캠페인 자료 작성에 쓰려 하는데, PowerPoint Copilot 이 어떤 자료를 읽는지가 불분명해 거버넌스 승인이 멈춰 있습니다. [^2]",
      },
    ],
    next: "PowerPoint Copilot 의 데이터 소스 범위를 정리해 11월 결정 전에 전달합니다.",
    risk: "거버넌스 승인이 늦어지면 마케팅 확산이 내년으로 밀립니다. [^2]",
    context: ["Contoso Korea 와 같은 그룹이라 갱신 시점을 함께 봅니다."],
    activities: [
      {
        date: "2026-08-25",
        kind: "회의",
        title: "네트워크 운영 보조 파일럿 점검",
        body:
          "야간 당직 시나리오에서 장애 이력 조회가 빨라졌다는 의견이 나왔습니다. 적용 범위를 넓히기로 했습니다. [^1]",
      },
      {
        date: "2026-08-18",
        kind: "메일",
        title: "PowerPoint Copilot 거버넌스 승인 건",
        body:
          "어떤 데이터를 읽는지 명확하지 않아 승인 절차가 멈췄습니다. 데이터 소스 목록을 요청했습니다. [^2]",
      },
    ],
    footnotes: [
      { n: "1", text: "회의 「네트워크 운영 보조 파일럿 점검」 2026-08-25 <!-- k:e:demo-mtg-0021 -->" },
      { n: "2", text: "메일 「PowerPoint Copilot 거버넌스」 2026-08-18 <!-- k:e:demo-msg-0022 -->" },
    ],
  },
  {
    file: "fabrikam-motors.md",
    child: "Fabrikam Motors",
    parent: "Fabrikam",
    tpid: "1000003",
    atu: "Manufacturing",
    segment: "Strategic - Commercial",
    updated: "2026-08-22",
    latest: "2026-08-22",
    contact: "박준호 (정보보호 담당)",
    tenant: "fabrikam.demo.onmicrosoft.com",
    asOfCount: 3,
    products: [
      {
        label: "Microsoft 365 E5",
        text: "보안 검토가 마지막 단계입니다. 데이터 보관 위치 관련 질문 두 건이 남아 있습니다. [^1]",
      },
      {
        label: "Microsoft 365 Copilot",
        text: "연구소 대상 PoC 를 먼저 해 보고 싶다는 의사를 밝혔습니다. [^2]",
      },
    ],
    next: "데이터 보관 위치 답변을 정리해 보내고, PoC 범위를 9월 중 확정합니다.",
    risk: "권한을 반영한 검색(permission-trimmed grounding)이 되지 않으면 확대가 어렵다고 합니다. [^1]",
    context: ["규제 대응 부서가 검토에 함께 들어옵니다."],
    activities: [
      {
        date: "2026-08-22",
        kind: "회의",
        title: "E5 보안 검토 점검",
        body:
          "남은 질문은 데이터 보관 위치와 권한 반영 검색 두 가지입니다. 답변을 문서로 달라고 했습니다. [^1]",
      },
      {
        date: "2026-08-15",
        kind: "메일",
        title: "Copilot PoC 관심",
        body: "연구소 200명 규모로 먼저 해 보고 싶다는 문의가 왔습니다. [^2]",
      },
    ],
    footnotes: [
      { n: "1", text: "회의 「E5 보안 검토 점검」 2026-08-22 <!-- k:e:demo-mtg-0031 -->" },
      { n: "2", text: "메일 「Copilot PoC 관심」 2026-08-15 <!-- k:e:demo-msg-0032 -->" },
    ],
  },
  {
    file: "adventure-works.md",
    child: "Adventure Works",
    parent: "Adventure Works",
    tpid: "1000004",
    atu: "Manufacturing",
    segment: "Strategic - Commercial",
    updated: "2026-08-19",
    latest: "2026-08-19",
    contact: "최유진 (IT 기획)",
    tenant: "adventureworks.demo.onmicrosoft.com",
    asOfCount: 2,
    products: [
      {
        label: "Microsoft 365 Copilot",
        text: "현장 근무자용 파일럿 범위를 잡고 있습니다. 공용 단말 환경이라 로그인 방식을 함께 봅니다. [^1]",
      },
      {
        label: "Copilot Studio",
        text: "에이전트 관리자 권한을 어디까지 나눌 수 있는지 문의가 왔습니다. [^2]",
      },
    ],
    next: "공용 단말 로그인 방식을 정리하고, 파일럿 대상 부서를 9월 셋째 주에 확정합니다.",
    risk: "관리자 권한을 환경별로 나눌 수 없으면 보안팀 승인이 어렵습니다. [^2]",
    context: [],
    activities: [
      {
        date: "2026-08-19",
        kind: "회의",
        title: "현장 근무자 Copilot 파일럿 범위",
        body: "공용 단말에서 어떻게 쓸지가 관건입니다. 로그인 방식을 먼저 정리하기로 했습니다. [^1]",
      },
      {
        date: "2026-08-16",
        kind: "메일",
        title: "에이전트 관리자 권한 문의",
        body: "환경별로 게시 권한을 나눌 수 있는지 물어왔습니다. [^2]",
      },
    ],
    footnotes: [
      { n: "1", text: "회의 「현장 근무자 Copilot 파일럿 범위」 2026-08-19 <!-- k:e:demo-mtg-0041 -->" },
      { n: "2", text: "메일 「에이전트 관리자 권한 문의」 2026-08-16 <!-- k:e:demo-msg-0042 -->" },
    ],
  },
  {
    file: "tailspin-electronics.md",
    child: "Tailspin Electronics",
    parent: "Tailspin",
    tpid: "1000005",
    atu: "Manufacturing",
    segment: "Strategic - Commercial",
    updated: "2026-08-14",
    latest: "2026-08-14",
    contact: "정서연 (워크플레이스 담당)",
    tenant: "tailspin.demo.onmicrosoft.com",
    asOfCount: 2,
    products: [
      {
        label: "Microsoft 365 Copilot",
        text:
          "갱신을 앞두고 사용 현황을 함께 보고 있습니다. 확대 전에 Copilot Chat 의 권한 처리부터 정리해 달라고 합니다. [^1]",
      },
    ],
    next: "사용 현황 요약을 만들어 갱신 협의 자리에 가져갑니다.",
    risk: "권한을 반영하지 않은 검색 결과가 나온 적이 있어 확대를 보류하고 있습니다. [^1]",
    context: ["갱신 기준일은 2027-01-31 입니다."],
    activities: [
      {
        date: "2026-08-14",
        kind: "메일",
        title: "Copilot Chat 권한 반영 요청",
        body:
          "SharePoint 자료를 근거로 답할 때 볼 권한이 없는 내용이 섞여 나온 적이 있다고 합니다. [^1]",
      },
      {
        date: "2026-08-08",
        kind: "회의",
        title: "갱신 사전 점검",
        body: "갱신 전에 사용 현황과 확대 계획을 함께 보기로 했습니다.",
      },
    ],
    footnotes: [
      { n: "1", text: "메일 「Copilot Chat 권한 반영 요청」 2026-08-14 <!-- k:e:demo-msg-0051 -->" },
    ],
  },
];

const MARKDOWN = new Map<string, string>(DOCS.map((d) => [d.file, buildMarkdown(d)]));

/** 회사 색인(_index.json 대체). */
export function demoCompanyIndex(): CompanyIndexRow[] {
  return DOCS.map((d) => ({
    file: d.file,
    child_account: d.child,
    parent_account: d.parent,
    tpid: d.tpid,
    atu: d.atu,
    segment: d.segment,
    activity: d.activities.length,
    latest: d.latest,
    updated: d.updated,
    size: (MARKDOWN.get(d.file) ?? "").length,
  }));
}

/** 회사 문서 원문. 파서에 그대로 먹인다. 없는 파일이면 첫 회사로 대체한다. */
export function demoCompanyMarkdown(file: string): string {
  const safe = (file ?? "").trim().replace(/^\/+/, "");
  return MARKDOWN.get(safe) ?? MARKDOWN.get(DOCS[0].file)!;
}

// ── MSX 거래 (전부 가공) ─────────────────────────────────────────────────────
//  Contoso Korea 와 Contoso Telecom 은 tpid 1000001 을 공유하므로 어느 쪽을
//  골라도 두 회사의 거래가 함께 나온다 — 그룹 동작을 보여 주는 자리다.

export function demoDeals(): Deal[] {
  return [
    {
      oppid: "OPP-100101",
      opportunity: "Contoso Korea — M365 Copilot 5,000석",
      accountid: "ACC-1001",
      account: "Contoso Korea",
      tpid: "1000001",
      owner: "조던 블레이크",
      msx_owner: "조던 블레이크",
      state: "Open",
      stage: "Propose",
      close: "2026-12-15",
      value: 2.4,
    },
    {
      oppid: "OPP-100102",
      opportunity: "Contoso Telecom — Copilot Studio 네트워크 운영 보조",
      accountid: "ACC-1002",
      account: "Contoso Telecom",
      tpid: "1000001",
      owner: "조던 블레이크",
      msx_owner: "조던 블레이크",
      state: "Open",
      stage: "Qualify",
      close: "2026-11-30",
      value: 0.6,
    },
    {
      oppid: "OPP-100103",
      opportunity: "Contoso Korea — Teams Premium 갱신",
      accountid: "ACC-1001",
      account: "Contoso Korea",
      tpid: "1000001",
      owner: "조던 블레이크",
      msx_owner: "조던 블레이크",
      state: "Won",
      stage: "Closed Won",
      close: "2026-08-01",
      value: 0.9,
    },
    {
      oppid: "OPP-100201",
      opportunity: "Northwind Telecom — M365 Copilot 3,000석 확대",
      accountid: "ACC-1003",
      account: "Northwind Telecom",
      tpid: "1000002",
      owner: "미나 토레스",
      msx_owner: "미나 토레스",
      state: "Open",
      stage: "Negotiate",
      close: "2026-12-20",
      value: 1.3,
    },
    {
      oppid: "OPP-100202",
      opportunity: "Northwind Telecom — Copilot 도입 지원 서비스",
      accountid: "ACC-1003",
      account: "Northwind Telecom",
      tpid: "1000002",
      owner: "미나 토레스",
      msx_owner: "미나 토레스",
      state: "Open",
      stage: "Propose",
      close: "2026-11-10",
      value: 0.4,
    },
    {
      oppid: "OPP-100301",
      opportunity: "Fabrikam Motors — Microsoft 365 E5 갱신",
      accountid: "ACC-1004",
      account: "Fabrikam Motors",
      tpid: "1000003",
      owner: "이강우",
      msx_owner: "이강우",
      state: "Open",
      stage: "Propose",
      close: "2026-10-31",
      value: 1.8,
    },
    {
      oppid: "OPP-100401",
      opportunity: "Adventure Works — 현장 근무자 Copilot 파일럿",
      accountid: "ACC-1005",
      account: "Adventure Works",
      tpid: "1000004",
      owner: "한지수",
      msx_owner: "한지수",
      state: "Open",
      stage: "Qualify",
      close: "2026-11-20",
      value: 0.5,
    },
    {
      oppid: "OPP-100501",
      opportunity: "Tailspin Electronics — M365 Copilot 갱신",
      accountid: "ACC-1006",
      account: "Tailspin Electronics",
      tpid: "1000005",
      owner: "오세린",
      msx_owner: "오세린",
      state: "Open",
      stage: "Develop",
      close: "2027-01-31",
      value: 1.1,
    },
  ];
}

/** MSX 거래 하나의 현재 상태(읽기 대체). 데모에서는 기존 코멘트가 비어 있다. */
export function demoMsxOpp(oppid: string): MsxOpp {
  const d = demoDeals().find((x) => x.oppid === oppid);
  return {
    oppid,
    name: (d?.opportunity as string) ?? "데모 거래",
    comment: "",
    modifiedon: new Date().toISOString(),
  };
}

// ── VOC / analytics 결과 (전부 가공) ─────────────────────────────────────────

export interface DemoRunResult {
  items: EscItem[];
  companies: string[];
  activities: number;
}

/** 여러 회사에서 모은 제품별 요구 — 즉시 돌려준다. */
export function demoVocRun(): DemoRunResult {
  const items: EscItem[] = [
    {
      id: "demo-esc-1",
      area1: "M365 Copilot",
      area2: "Copilot Studio",
      featureRequest:
        "1. 승인된 사내 에이전트에 한해 관리자가 DLP 예외를 줄 수 있게 해 주세요. 2. 환경별로 게시 권한을 나눌 수 있게 해 주세요.",
      issue:
        "기본 DLP 정책이 사내 에이전트 커넥터를 막아, 승인까지 받은 협력사 품질 조회·요금 응대 에이전트를 게시하지 못합니다.",
      whyCritical:
        "고객 세 곳이 관리자 기능을 기다리며 Copilot Studio 파일럿을 멈춰 세웠습니다. 합쳐서 약 340만 달러 규모가 다음 회계연도로 밀릴 수 있습니다. 고객은 가치를 알지만 자사 거버넌스 팀을 통과하지 못하고 있습니다.",
      companies: ["Contoso Korea", "Northwind Telecom", "Adventure Works"],
      evidence: [
        { company: "Northwind Telecom", date: "2026-08-20", title: "요금 에이전트가 DLP 에 막힘" },
        { company: "Adventure Works", date: "2026-08-16", title: "에이전트 관리자 권한 문의" },
      ],
      priority: "P1",
      engStatus: "At risk",
    },
    {
      id: "demo-esc-2",
      area1: "M365 Copilot",
      area2: "Copilot Chat",
      featureRequest:
        "SharePoint 자료를 근거로 답할 때 항목별 권한을 그대로 반영해 주세요.",
      issue:
        "묻는 사람이 볼 권한이 없는 SharePoint 내용이 답변에 섞여 나오는 경우가 있습니다.",
      whyCritical:
        "갱신을 앞둔 고객이 이 문제가 풀릴 때까지 확대를 보류하고 있습니다. 규제 대응이 필요한 고객마다 보안 검토에서 반복해서 나오는 신뢰 문제입니다.",
      companies: ["Tailspin Electronics", "Fabrikam Motors"],
      evidence: [
        { company: "Tailspin Electronics", date: "2026-08-14", title: "Copilot Chat 권한 반영 요청" },
      ],
      priority: "P1",
      engStatus: "Potential risk",
    },
    {
      id: "demo-esc-3",
      area1: "M365 Copilot",
      area2: "PowerPoint",
      featureRequest:
        "PowerPoint Copilot 이 어떤 자료를 읽는지 범위를 분명히 하고 넓혀 주세요.",
      issue:
        "어떤 데이터를 읽는지 불분명해 마케팅팀이 거버넌스 승인을 받지 못하고 있습니다.",
      whyCritical:
        "11월 결정을 앞두고 검토가 멈춰 있습니다. 데이터 소스가 분명해지면 확산이 풀리고, 다른 고객에도 같은 방식으로 설명할 수 있습니다.",
      companies: ["Contoso Telecom"],
      evidence: [
        { company: "Contoso Telecom", date: "2026-08-18", title: "PowerPoint Copilot 거버넌스 승인 건" },
      ],
      priority: "P2",
      engStatus: "On Track",
    },
  ];
  return {
    items,
    companies: DOCS.map((d) => d.child),
    activities: DOCS.reduce((n, d) => n + d.activities.length, 0),
  };
}

// ── 물어보기 (canned Q&A) ────────────────────────────────────────────────────

interface Canned {
  keys: RegExp;
  answer: (company: string | null) => string;
}

const who = (company: string | null) => company ?? "Contoso Korea";

// ⚠ 발표에서 누를 세 질문(ask-panel.tsx 의 SAMPLES)과 아래 규칙이 짝을 이룬다.
//    질문 문구를 고치면 여기 keys 도 함께 고칠 것.
//      1) 이 회사 최근 한 달에 무슨 일이 있었어?   → 최근 | 무슨 일
//      2) Copilot 관련해서 진행 중인 게 뭐야?      → 진행 | copilot
//      3) 지금 막혀 있는 건 뭐고 누가 봐야 해?     → 막힌 | 막혀 | 누가
const CANNED: Canned[] = [
  // ① 최근 한 달에 무슨 일이 있었나
  {
    keys: /최근|무슨 일|한 달|happened|last month/i,
    answer: (c) =>
      `**${who(c)}** 에서 최근 한 달 사이에 있었던 일입니다.\n\n` +
      `- **2026-08-28 · 회의** — Copilot 확산 운영위원회. IT 프로그램 오피스와 사용 현황을 보고, 다음 달 영업 조직까지 파일럿을 넓히기로 했습니다.\n` +
      `- **2026-08-21 · 메일** — 구매팀이 추가 라이선스 승인 전에 좌석당 ROI 내역을 요청했습니다.\n` +
      `- **2026-08-19 · 메일** — 운영팀이 협력사 품질 조회 에이전트에 좋은 평가를 주며 두 번째 사례를 요청했습니다.\n\n` +
      `정리하면 — 도입은 잘 굴러가고 있고, 남은 건 기술이 아니라 상업 조건입니다.\n\n` +
      `_출처: ${who(c)} 문서 — 2026-08-19 ~ 2026-08-28 활동 3건_`,
  },

  // ② Copilot 관련 진행 중인 것
  {
    keys: /진행|copilot|코파일럿|in progress/i,
    answer: (c) =>
      `**${who(c)}** 에서 Copilot 관련해 진행 중인 것은 두 가지입니다.\n\n` +
      `**Microsoft 365 Copilot** — 구매한 5,000석 중 800석을 IT·제품개발 부서부터 열었습니다. 주간 사용률은 58% 정도이고 오르는 중입니다. 10월에 CIO 대상 EBC 세션을 잡아 4,000석 확대 근거를 검토할 예정입니다.\n\n` +
      `**Copilot Studio** — 협력사 품질 조회용 에이전트 두 개가 파일럿 중입니다. 운영팀은 문제 분류가 빨라졌다며 두 번째 사례를 요청했습니다.\n\n` +
      `_출처: ${who(c)} 문서 — Current Status(2026-08-28 갱신), 운영팀 의견 메일(2026-08-19)_`,
  },

  // ③ 지금 막혀 있는 것과 볼 사람
  {
    keys: /막힌|막혀|누가|위험|blocked|blocker|risk/i,
    answer: (c) =>
      `**${who(c)}** 에서 막혀 있는 건 두 가지이고, 볼 사람이 다릅니다.\n\n` +
      `**1. 좌석 확대 — 어카운트 팀이 볼 일입니다.** 구매팀이 남은 라이선스를 승인하기 전에 좌석당 ROI 모델을 더 분명히 해 달라고 합니다. 기술이 아니라 상업 조건 문제입니다.\n\n` +
      `**2. 에이전트 게시 — 제품팀이 볼 일입니다.** Copilot Studio 에이전트 하나가 환경 DLP 정책에 막혀 있습니다. 같은 요청이 다른 고객에서도 나와, 이미 VOC 목록에 한 건으로 묶여 있습니다.\n\n` +
      `_출처: ${who(c)} 문서 — 구매팀 메일(2026-08-21), Current Status 위험 항목(2026-08-28)_`,
  },

  // 아래는 즉석 질문용 보조 답변.
  {
    keys: /현황|상태|status|latest|update/i,
    answer: (c) =>
      `**${who(c)}** 의 최근 현황입니다.\n\n` +
      `- Microsoft 365 Copilot 은 구매한 5,000석 중 800석이 열려 있고, 주간 사용률은 58% 정도입니다.\n` +
      `- Copilot Studio 에이전트 두 개가 협력사 품질 조회용으로 파일럿 중입니다.\n\n` +
      `_출처: ${who(c)} 문서 — 운영위원회 기록(2026-08-28)_`,
  },
  {
    keys: /다음|해야|할 일|next|action|todo/i,
    answer: (c) =>
      `**${who(c)}** 에서 다음에 할 일입니다.\n\n` +
      `1. 10월 CIO 대상 EBC 세션을 잡습니다.\n` +
      `2. 구매팀이 요청한 좌석당 ROI 모델을 만들어 전달합니다.\n` +
      `3. 운영팀과 Copilot Studio 두 번째 사례를 정합니다.\n\n` +
      `_출처: ${who(c)} 문서 — Current Status(2026-08-28)_`,
  },
  {
    keys: /갱신|재계약|renew|renewal|expire/i,
    answer: (c) =>
      `**${who(c)}** 의 갱신 기준일은 2026-12-15 입니다.\n\n` +
      `먼저 쓰기 시작한 부서에서 사용률이 잘 나오고 있어 확대 근거로 쓸 수 있습니다. 갱신 협의 전에 사용 현황 요약을 준비해 두면 좋겠습니다.\n\n` +
      `_출처: ${who(c)} 문서 — Current Status 이어온 맥락(2026-08-28)_`,
  },
  {
    keys: /보안|규정|컴플라이언스|security|compliance|residency/i,
    answer: (c) =>
      `**${who(c)}** 의 보안 관련 사항입니다.\n\n` +
      `가장 최근 보안 검토는 남은 지적 사항 없이 끝났습니다. 다만 규제 대응이 필요한 고객들은 확대 전에 권한을 반영한 검색과 데이터 보관 위치에 대한 분명한 답을 계속 요구하고 있습니다.\n\n` +
      `_출처: ${who(c)} 문서 — 보안 검토 점검(2026-08-25)_`,
  },
];

const DEFAULT_ANSWER = (c: string | null) =>
  `${who(c)} 문서를 보면, 도입은 진행 중이고 남은 건 상업 조건(ROI 모델) 하나와 거버넌스 문제(에이전트 커넥터) 하나입니다.\n\n` +
  `**현황** · **위험** · **다음 할 일** · **갱신** · **보안** 을 물어보시면 더 자세히 답합니다.\n\n` +
  `_출처: ${who(c)} 문서, 2026-08-28 갱신_`;

/** 키워드로 골라 답한다. 없으면 기본 답. 전부 가짜 출처를 단다. */
export function demoAnswer(question: string, company: string | null): string {
  const q = question ?? "";
  for (const c of CANNED) if (c.keys.test(q)) return c.answer(company);
  return DEFAULT_ANSWER(company);
}
