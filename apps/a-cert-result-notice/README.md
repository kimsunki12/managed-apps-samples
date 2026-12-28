# 기술인증 결과 통보

![Microsoft 365](https://img.shields.io/badge/Microsoft%20365-Managed%20Apps-0078D4?logo=microsoft&logoColor=white) ![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white) ![Python](https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white) ![Copilot Studio](https://img.shields.io/badge/Copilot%20Studio-agent%20%2B%20skill-742774)

기술인증 시험 원본을 올리면 **에이전트가 채점하고 진단 문장을 쓰고**, 담당자는 검수만 한 뒤 **개인별 결과지 PDF와 안내 메일**까지 한 앱에서 보내는 샘플입니다. 가상 고객사 Contoso의 사내 기술인증 제도를 기준으로 만들었습니다.

| 지표 | 이전 | 이후 |
| --- | --- | --- |
| 1인당 처리 시간 | 30.4분 | **0.7분** |
| 담당자 수작업 단계 | 15단계 · 6개 시스템 | **업로드 · 검수 · 승인 3단계** |

## 목차

- [개요](#개요) · [구성](#구성) · [주요 화면](#주요-화면) · [기술 스택](#기술-스택) · [폴더 구조](#폴더-구조) · [실행해 보기](#실행해-보기) · [참고](#참고)

## 개요

| 사용자 | 하는 일 |
| --- | --- |
| 인사 · 교육 담당자 | 회차를 열고 원본(결과 파일, 인사 정보, 문항, 매핑 등)을 올린 뒤 검수 · 확정 |
| 승인자 | Approvals에서 테스트 메일을 확인하고 본 발송을 승인 |
| 응시자 | 안내 메일로 본인 결과지 PDF, 정오답, 해설 링크 확인 |
| 리더 | 결과 대시보드에서 분야 · 조직별 결과를 보고 「AI 질문」 패널로 질의 |

- **점수는 Python이 정확하게 계산**하고, AI는 **진단 문장만** 씁니다. 같은 점수 규칙을 앱(TypeScript)에도 두고 테스트로 두 쪽 결과가 같은지 확인합니다.
- 사람은 데이터 이상 · 판정 불가 · 문장 규칙 위반처럼 **검수가 필요한 사람만** 봅니다.

## 구성

```mermaid
flowchart LR
    HR([담당자]) -->|원본 업로드| APP[Managed App]
    APP --> LIB[(SharePoint<br/>문서 라이브러리)]
    LIB --> WF[처리 워크플로]
    WF --> AG[Copilot Studio 에이전트<br/>Python 채점 · 진단 스킬]
    AG -->|점수 · 진단 문장| LIST[(SharePoint 목록)]
    LIST --> APP
    APP -->|검수 · 확정| PDF[(개인별 결과지 PDF)]
    APP -->|발송 목록| PA[Power Automate<br/>FL-M01 ~ FL-M05]
    PA --> APV[Approvals]
    PA --> MAIL[Outlook 안내 메일]
```

| 처리 단계 | 담당 |
| --- | --- |
| 1. 원본 업로드 · 원천 현황판 점검 | 앱 |
| 2. 추출 · 검증 · 채점 | 에이전트의 Python 스킬 |
| 3. 진단 문장 작성 · 규칙 점검 | 에이전트 + `validate_diagnostics.py` |
| 4. 검수 · 확정 | 담당자 (앱) |
| 5. 결과지 PDF 생성 · 개인 폴더 저장 | 앱 (브라우저에서 PDF 생성) |
| 6. 테스트 발송 → 승인 → 본 발송 · 반송 추적 | Power Automate |

## 주요 화면

| 화면 | 내용 |
| --- | --- |
| 회차 · 원본 업로드 | 필요한 파일과 대조해 빠진 파일 · 열 이름 오류를 보여 주는 원천 현황판 |
| 처리 현황 | 업로드 → 자동 처리 → 채점 → AI 진단 → 저장 · 검증 → 검수 6단계 진행 표시 |
| 성적표 · 검수 | 검수 대상만 골라 진단 문장을 고치고 확정 |
| 결과지 PDF | 개인별 PDF를 한 명씩 또는 일괄 생성, 본인에게만 읽기 권한 부여 |
| 메일 미리보기 | 바로 발송 / 예약 발송 선택, 검증 → 테스트 발송 → 승인 요청 |
| 결과 대시보드 | 분야 · 조직별 점수와 등급 분포, 「AI 질문」 패널 |
| 운영 현황 | 발송 · 반송 · 실패 건수, 「재발송 준비」 |


## 기술 스택

| 영역 | 사용 |
| --- | --- |
| 앱 | React 19, Vite 8, TypeScript 6, `@microsoft/managed-apps` |
| PDF | pdf-lib, pdfjs-dist, html-to-image, Noto Sans KR |
| 데이터 | SharePoint Online 목록 13개 · 문서 라이브러리 1개 |
| 처리 | Copilot Studio 에이전트 + Python 스킬(openpyxl, python-docx) + 처리 워크플로 |
| 메일 | Power Automate 솔루션 `HRResultNotice` (FL-M01 ~ FL-M05), Outlook, Approvals |
| 테스트 | `node --test` (앱), `pytest` (Python) |

## 폴더 구조

```text
a-cert-result-notice/
├─ code/
│  ├─ src/          화면 · 컴포넌트 · 도메인 규칙 · SharePoint 연동 · PDF 엔진
│  ├─ agents/       Copilot Studio 에이전트 정의 (처리 + Python 스킬, 대시보드 질문, 진단 초안)
│  ├─ backend/      SharePoint 스키마 · 워크플로 생성기 · 변환기 · Python 테스트
│  ├─ public/       가상 인물 데모 입력 파일
│  ├─ tests/        앱 테스트와 고정 기대값
│  └─ README.md     개발자용 상세 문서
└─ solutions/
   ├─ HRResultNotice_*.zip          메일 발송 솔루션
   ├─ HRResultNotice_workflows/     발송 흐름 정의 JSON
   ├─ CONTOSOProcessing_*.zip       처리 에이전트 · 흐름 솔루션
   └─ README.md
```

## 실행해 보기

```bash
cd code
npm ci
npm test          # 앱 테스트
npm run build     # tsc -b && vite build

cd backend
pip install openpyxl python-docx pyyaml jsonschema
python -m pytest  # 채점 · 흐름 생성기 테스트
```

- `npm run dev`로 화면을 띄울 수 있지만, Managed Apps 연결(SharePoint · 에이전트)이 없으면 데이터 호출은 실패합니다.
- 실제 배포는 `ms.config.json`의 `<APP_ID>` 등 자리표시자와 `src/data/environment.ts`의 사이트 · 라이브러리 · 사서함 값을 바꾼 뒤 `ms app deploy`로 합니다.
- 발송 흐름은 `solutions/` 솔루션 ZIP을 Power Platform 환경에 가져와 연결 참조를 붙입니다. 자세한 내용은 [`solutions/README.md`](solutions/README.md)에 있습니다.

## 참고

- 개발자용 상세 설명: [`code/README.md`](code/README.md)
- 요구사항 · 결정 기록 · 인수인계서 같은 `docs/` 문서는 고객 정보가 들어 있어 이 저장소에 넣지 않았습니다.
- 점수 규칙은 고객 확정본이 아닌 데모 규칙입니다.
