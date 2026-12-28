# 현장 경품 운영 (Prize Ops)

![Microsoft 365](https://img.shields.io/badge/Microsoft%20365-Managed%20Apps-0078D4?logo=microsoft&logoColor=white) ![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white) ![Teams](https://img.shields.io/badge/Teams-bot%20%2B%20Adaptive%20Cards-5059C9?logo=microsoftteams&logoColor=white) ![Python](https://img.shields.io/badge/Python-allocation%20engine-3776AB?logo=python&logoColor=white)

영화관 체인 Fabrikam의 **현장 경품 이벤트 운영**을 한 앱으로 묶은 샘플입니다. 배급사가 보낸 이벤트 메일을 자동으로 접수하고, 규칙에 따라 지점별 수량을 배분하고, 사내 시스템 등록과 업무 가이드 작성까지 이어 줍니다.

| 지표 | 이전 | 이후 |
| --- | --- | --- |
| 담당자 업무 단계 | 18단계 (챗봇 입력 + Excel 수정) | **필수값 1회 입력 + 승인 3회** |
| 자동화 흐름 | PoC 흐름 64개 | **워크플로 7개 (W0 ~ W6)** |

## 목차

- [개요](#개요) · [구성](#구성) · [주요 화면](#주요-화면) · [기술 스택](#기술-스택) · [폴더 구조](#폴더-구조) · [실행해 보기](#실행해-보기) · [참고](#참고)

## 개요

- 메일에서 채울 수 있는 값은 에이전트가 자동으로 채웁니다. 담당자는 **정보 · 배분 · 업무 가이드** 세 번만 승인합니다.
- 여러 영화 이벤트가 지금 어느 단계인지 현황판 한 화면에서 봅니다.
- 앱과 Teams 봇은 `Events.Status`만 바꾸고, 다음 일은 워크플로와 에이전트가 이어서 합니다.

**처리 단계** — 메일수신 → 정보입력대기 → 배분중 → 배분안검수 → 등록대기 → 등록중 → 업무가이드생성중 → 업무가이드검수 → 완료

## 구성

```mermaid
flowchart LR
    MAIL[배급사 이벤트 메일] --> W0[Power Automate<br/>메일 접수]
    W0 --> EV[(SharePoint<br/>Events 목록)]
    U([담당자]) -->|입력 · 승인| APP[Managed App<br/>현황판 · 검수]
    APP <--> EV
    EV --> WF[워크플로 W1 ~ W6]
    WF --> AG[Copilot Studio 에이전트<br/>추출 · 배분 · 가이드 스킬]
    AG --> REG[등록 도구 / API]
    AG --> DOC[(업무 가이드<br/>PDF · Word)]
    WF --> BOT[Teams 봇<br/>Adaptive Card 알림]
    BOT -->|승인 · 상태 변경| EV
```

## 주요 화면

| 화면 | 하는 일 |
| --- | --- |
| 현황판 | 영화 × 단계 보드, 내 담당 · 부서 전체 · 미지정 보기, `Ctrl K` 검색 |
| 이벤트 상세 | 메일 추출값 확인, 필수값 입력, 담당 지정 · 부서 넘기기 |
| 배분 검수 | AI 배분안 확인, 지점 추가 · 삭제, 수량 수정, 배분 경고, 근거 질문 |
| 업무 가이드 검수 | PDF 미리보기, Word로 수정, 승인하면 완료 |
| 규칙 설정 | 배분 기준 · 우선순위 · 최소 수량을 부서별로 편집하고 결과를 미리보기 |
| 기준정보 | 지점 · 운영계획 · 실적 · 특별관 · 고정 수량 · 부서 구성원 관리 (엑셀 업로드 검사 포함) |

**현황판 — 이벤트 × 처리 단계**

<img src="images/board.png" alt="현황판 — 이벤트 × 처리 단계" width="860">

**이벤트 상세 — 정정 메일을 확인해야 승인할 수 있음**

<img src="images/event.png" alt="이벤트 상세 — 정정 메일을 확인해야 승인할 수 있음" width="860">

## 기술 스택

| 구분 | 사용 |
| --- | --- |
| 앱 | React 19, Vite 8, TypeScript 6, `@microsoft/managed-apps` |
| 데이터 | SharePoint Online 커넥터 (목록 7개는 생성 서비스, 나머지는 일반 SharePoint 서비스) |
| 라이브러리 | `xlsx` (엑셀 업로드), `pdfjs-dist` (가이드 미리보기) |
| 자동화 | Copilot Studio 에이전트(스킬 3개) + 워크플로 W0 ~ W6 |
| 알림 | Teams 봇 (Teams SDK, TypeScript, Adaptive Card) |
| 배분 엔진 | Python `allocate.py` (에이전트 스킬에서 실행), 같은 로직의 TS 판 `src/lib/allocate.ts` (앱 미리보기) |

## 폴더 구조

```text
b-prize-ops/
├─ code/
│  ├─ app/                Managed App (React + Vite + TS)
│  ├─ teams-bot/          Teams 봇 (.env.example 포함)
│  └─ engine-prototype/   배분 엔진 Python 원형과 시험 코드
└─ solutions/
   ├─ power-automate/     워크플로 정의 JSON과 생성 스크립트 (W0 ~ W6)
   ├─ copilot-studio/     에이전트 내보내기 · 지시문 · 스킬
   ├─ sharepoint/         목록 생성 · 기준정보 적재 스크립트
   ├─ teams-cards/        Adaptive Card JSON · 시안
   └─ cutover/            테넌트 이관 · 등록 API 전환 스크립트
```

## 실행해 보기

**앱**

```bash
cd code/app
npm ci
npm run dev       # 연결이 없으면 예시 데이터로 동작
npm run build
```

**Teams 봇**

```bash
cd code/teams-bot
cp .env.example .env   # TENANT_ID, CLIENT_ID, CLIENT_SECRET, NOTIFY_SECRET 입력
npm ci
npm run build && npm start
```

**배분 엔진 · 스킬 시험**

```bash
python code/engine-prototype/test_allocate.py            # ALL CHECKS PASS
python solutions/copilot-studio/agent/test_skills.py     # ALL PASS
```

- 실제 배포는 `ms.config.json`의 ID 자리표시자를 바꾸고, 새 환경이면 `ms app init` 후 목록마다 `ms app add data-source`로 연결을 다시 만듭니다.

## 참고

- 설계 · 구현 문서(`docs/`)와 고객 자료(`materials/`)는 고객 정보가 들어 있어 이 저장소에 넣지 않았습니다.

