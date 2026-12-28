// backend/name_aliases.json 의 기본 내용(저장소에 들어 있던 파일 그대로). 런타임에 디스크를 읽지 않고 이 상수를 쓴다.
// 호출자가 별칭표 파일(SourceFile)을 넘기면 nameAliases.load 가 그 파일을 읽는다.
export const DEFAULT_ALIAS_LABEL = "backend/name_aliases.json";

export const DEFAULT_ALIAS_DATA: Record<string, unknown> = {
  "설명": "인사 파일의 표기를 표준 이름·가점표 표기로 맞추는 별칭표입니다. 표준 분야 이름·가점표 이름과 대소문자·띄어쓰기(자격증은 하이픈·밑줄·마침표도)만 다른 표기는 적지 않아도 됩니다. 고치는 방법은 docs/변환기_사용법.md의 「별칭표」와 「자격증 이름」 절을 봅니다. 신청분야 표기는 Contoso 회신(2026-11-03, 「1_인사기본사항」 분야 표기 변환표)과 실제 인사 파일에서 확인한 값입니다. 자격증의 별칭·패턴·가점표 분야는 실제 가점표에서 본 표기 차이를 바탕으로 우리가 정한 기본값입니다(모두 Contoso 확인 전).",
  "신청분야": {
    "SW(WEB)": ["SW(SE)(Web 개발)"],
    "SW(APP)": ["SW(SE)(App 개발)"],
    "ERP(FI)": ["ERP-FI"],
    "ERP(CO)": ["ERP-CO"],
    "ERP(MM)": ["ERP-MM"],
    "ERP(SD)": ["ERP-SD"],
    "ERP(PP)": ["ERP-PP"],
    "Security(네트워크/클라우드)": ["Security(네트워크)"],
    "Security(보안진단/침투테스트)": ["Security(보안진단)"],
    "Security(PC/서버/내부정보)": ["Security(PC,서버,내부정보)"],
    "Security(개인정보/컴플라이언스)": ["Security(개인정보)"],
    "AI(언어)": ["AI Eng (언어 AI)"],
    "AI(비전)": ["AI Eng (비전 AI)"],
  },
  "자격증": {
    "별칭": [
      ["PCCP 3", "PCCP Lv.3"],
      ["AWS Certified Solutions Architect - Professional", "AWS Solutions Architect - Professional"],
      ["AWS Certified DevOps Engineer - Professional", "AWS DevOps Engineer - Professional", "AWS DevOps"],
      ["GCP Professional Cloud Architect", "GCP 클라우드 설계자 - Professional", "Google Cloud Certified Professional Cloud Architect"],
      ["GCP Cloud DevOps Engineer - Professional", "Google Cloud Certified Professional Cloud DevOps Engineer"],
      ["Microsoft Azure 인프라 솔루션 디자인", "Designing Microsoft Azure Infrastructure Solutions"],
      ["Microsoft Certified: DevOps 엔지니어 전문가", "Microsoft Certified: DevOps Engineer Expert"],
    ],
    "패턴": [
      { "분야": "ERP", "단어": ["SAP"] },
    ],
    "가점표 분야": {
      "QA": ["QA(DevOps)"],
      "Security": ["SEC"],
      "N/W": ["NW"],
      "DB": ["DBA"],
    },
  },
};
