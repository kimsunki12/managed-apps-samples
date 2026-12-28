# STU IQ

![Microsoft 365](https://img.shields.io/badge/Microsoft%20365-Managed%20Apps-0078D4?logo=microsoft&logoColor=white) ![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white) ![Teams](https://img.shields.io/badge/Teams-website%20tab-5059C9?logo=microsoftteams&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-4-06B6D4?logo=tailwindcss&logoColor=white)

고객 메일 · 회의에서 정리해 둔 지식(위키 · 이슈 · 거래)을 **팀이 한 화면에서 보고**, VOC를 본사 목록에 올리고, 거래 코멘트를 남기는 사내 대시보드입니다. Teams 채널의 웹사이트 탭으로 씁니다.

| 지표 | 결과 |
| --- | --- |
| 사용자 | 셀러 27명 |
| VOC 등록 | **5배** 증가 |
| 사내 해커톤 | 48팀 중 **Top 6** |

## 목차

- [개요](#개요) · [구성](#구성) · [주요 화면](#주요-화면) · [기술 스택](#기술-스택) · [폴더 구조](#폴더-구조) · [실행해 보기](#실행해-보기) · [참고](#참고)

## 개요

| 사용자 | 하는 일 |
| --- | --- |
| 팀원 | 담당 고객사의 최근 상황을 위키 한 장으로 파악 |
| VOC 담당 | 여러 고객사에서 반복되는 요구를 기간 단위로 묶어 본사 목록에 등록 |
| 거래 담당 | 고객 상황 요약을 거래 코멘트로 기록 |
| 팀 리드 | 고객사 장애 · 지원 케이스 상태 확인 |

메일 · 회의 원문을 사람이 매번 읽지 않도록, 파이프라인과 에이전트가 미리 정리한 결과를 **읽기 위주**로 보여 줍니다.

## 구성

```mermaid
flowchart LR
    SRC[메일 · 회의] --> PL[Python 파이프라인<br/>· 에이전트 정리]
    PL --> SP[(SharePoint<br/>위키 문서 · JSON)]
    TAB[Teams 웹사이트 탭] --> APP[Managed App<br/>WIKI · VOC · ISSUE · MSX]
    APP <--> SP
    APP -->|위키 질의 · VOC 정리| AG[Copilot Studio 에이전트]
    APP -->|VOC 등록| ESC[(본사 Escalation 목록)]
    APP -->|거래 코멘트| DV[(Dataverse)]
```

## 주요 화면

| 탭 | 하는 일 |
| --- | --- |
| WIKI | 그룹별 고객사 목록 → 회사 문서(현황 · 활동 · 이슈) |
| VOC | 기간 · 제품 · 고객사를 골라 요구를 제품별로 묶고, 영어로 번역해 본사 목록에 등록 |
| ISSUE | 고객사 장애 · 지원 케이스 목록 |
| MSX | 거래를 고르고 위키 현황으로 코멘트를 작성해 기록 |
| Ask 패널 | `Ctrl/Cmd + J`로 여는 위키 질의 창 |

다크 모드, 한/영 전환, **데모 모드(`?demo=1`, 가상 회사 데이터 · 쓰기 차단)**를 지원합니다.

**WIKI — 고객사 문서**

<img src="images/wiki.png" alt="WIKI — 고객사 문서" width="860">

**ISSUE — 원인이 같은 케이스를 고객사와 상관없이 한 건으로 묶기**

<img src="images/issue.png" alt="ISSUE — 원인이 같은 케이스를 고객사와 상관없이 한 건으로 묶기" width="860">

## 기술 스택

| 구분 | 사용 |
| --- | --- |
| 앱 | React 19, TypeScript 5.8, Vite 7, `@microsoft/managed-apps` |
| UI | Tailwind CSS 4, shadcn/ui (Radix), lucide, recharts |
| 상태 · 데이터 | TanStack Query · Table, zustand |
| 커넥터 | SharePoint, Dataverse, Agents (Copilot Studio) |
| 파이프라인 | Python 3 (표준 라이브러리 위주) |

## 폴더 구조

```text
d-stu-iq/
└─ code/
   ├─ app/
   │  ├─ src/          앱 본체 (pages · components/stuiq · lib · connectors · generated)
   │  ├─ check.ps1     타입 검사 → 빌드 → lint
   │  ├─ pull.ps1 · push.ps1 · _git.ps1   환경 저장소 동기화 · 배포 스크립트
   │  └─ package.json  managed-apps-cli
   └─ pipeline/        Python 파이프라인 원형
```

## 실행해 보기

```bash
cd code/app/src
npm ci
npm run dev       # 주소 끝에 ?demo=1
npm run build
```

- 실제 배포는 `ms.config.json`의 자리표시자를 바꾼 뒤 `ms app deploy`로 합니다. `push.ps1`은 타입 검사 · 빌드 · 커밋 · 배포를 한 번에 합니다.
- Teams에서는 채널 → **＋ 탭 추가 → 웹사이트**에 배포된 앱 주소를 붙여 씁니다.

## 참고

- 시스템 구성 문서(`docs/`)와 실제 데이터(메일 · 회의 원문, JSON)는 넣지 않았습니다.
