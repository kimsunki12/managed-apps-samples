# Microsoft 365 Managed Apps 샘플

![Microsoft 365](https://img.shields.io/badge/Microsoft%20365-Managed%20Apps-0078D4?logo=microsoft&logoColor=white) ![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white) ![Power Platform](https://img.shields.io/badge/Power%20Platform-Automate%20%7C%20Copilot%20Studio-742774?logo=powerapps&logoColor=white) ![Status](https://img.shields.io/badge/status-sample-6E7781)

반복되는 사내 업무를 **Microsoft 365 Managed App**으로 옮긴 프로젝트 5개의 소스 코드입니다.
각 샘플은 React + Vite + TypeScript 코드 앱을 Copilot Managed Runtime에 배포하고, SharePoint · Power Automate · Copilot Studio와 연결해 실제 업무 흐름을 처리합니다.

> [!NOTE]
> - 개인 포트폴리오용 샘플입니다. Microsoft의 공식 제품이나 공식 샘플이 아니며, 있는 그대로 제공합니다.
> - 고객사와 사람 이름은 가상의 이름(Contoso, Fabrikam, Tailspin 등)과 역할 이름으로 바꿨습니다. 테넌트 · 환경 · 앱 · 연결 ID는 자리표시자입니다.
> - 앱 글꼴은 Noto Sans KR(SIL Open Font License)을, 로고는 자리표시 이미지를 씁니다.
> - 설계 문서(`docs/`)와 고객 자료는 고객 정보가 들어 있어 넣지 않았습니다. 그래서 일부 README의 `docs/` 경로는 열리지 않습니다.

## 목차

- [샘플 목록](#샘플-목록)
- [공통 구조](#공통-구조)
- [시작하기](#시작하기)
- [저장소 구성](#저장소-구성)
- [함께 들어 있는 자료](#함께-들어-있는-자료)

## 샘플 목록

| 샘플 | 업무 | 구성 | 결과 |
| --- | --- | --- | --- |
| [**기술인증 결과 통보**](apps/a-cert-result-notice/) | 시험 원본 업로드 → AI 채점 · 진단 문장 → 검수 → 개인별 결과지 PDF · 메일 발송 | App · SharePoint · Copilot Studio · Power Automate | 1인당 처리 30.4분 → 0.7분<br>수작업 15단계 → 3단계 |
| [**현장 경품 운영 (Prize Ops)**](apps/b-prize-ops/) | 이벤트 메일 접수 → 지점별 수량 배분 → 시스템 등록 · 업무 가이드 생성 | App · SharePoint · Copilot Studio · Power Automate · Teams 봇 | 업무 18단계 → 검토 · 승인 3단계<br>PoC 흐름 64개 → 7개 |
| [**Consumption Central (FinOps)**](apps/c-emea-finops/) | Copilot 크레딧 사용량 · 비용을 법인별로 모아 예산 · 선구매 · 종량제 비교 | App · SharePoint · Office Script 수집기 · Graph · Azure Cost Management | 착수 2주 만에 운영 배포 |
| [**STU IQ**](apps/d-stu-iq/) | 메일 · 회의에서 정리한 고객 지식 조회, VOC 등록, 거래 코멘트 | App · SharePoint · Dataverse · Copilot Studio · Teams 탭 | 셀러 27명 사용, VOC 등록 5배<br>사내 해커톤 48팀 중 Top 6 |
| [**주간회의 실행관리**](apps/e-weekly-meeting-ops/) | 주간 보고 취합 → 안건 · 초대장 → 회의록 지시 추출 → Action 추적 | App (샘플 데이터 데모) | 고객 제안용 데모 · 화면 가이드 46쪽 |

## 공통 구조

다섯 샘플은 같은 역할 분담을 따릅니다. **사람은 검토와 승인**, **에이전트는 판단과 문장 작성**, **흐름은 시스템 사이 연결**을 맡습니다. 연동 범위는 샘플마다 다릅니다.

```mermaid
flowchart LR
    U([업무 담당자]) -->|검토 · 승인| APP[Managed App<br/>React + Vite + TS]
    APP <--> SP[(SharePoint<br/>목록 · 문서 라이브러리)]
    APP -->|채점 · 분류 · 문장 작성| AG[Copilot Studio 에이전트<br/>Python 스킬]
    AG --> SP
    MAIL[메일] --> PA[Power Automate]
    PA --> SP
    PA --> T[Teams · Outlook 알림]
```

| 계층 | 사용 기술 |
| --- | --- |
| 앱 | React 19 + Vite + TypeScript, `@microsoft/managed-apps` SDK, `ms app deploy`로 배포 |
| 데이터 | SharePoint Online 목록 · 문서 라이브러리, Dataverse |
| AI | Copilot Studio 에이전트(Python 스킬 포함) |
| 자동화 | Power Automate 솔루션, Approvals, Office Script |
| 사용 위치 | 웹 앱, Teams 탭, Teams 봇(Adaptive Card) |

## 시작하기

### 준비물

| 항목 | 용도 |
| --- | --- |
| Node.js 22.18 이상 | 앱 실행 · 빌드 · 테스트 (테스트가 `.ts`를 바로 실행) |
| Python 3.12 | 채점 · 배분 엔진, 파이프라인 |
| Microsoft 365 테넌트 (Managed Apps 사용 가능) | 실제 배포. 화면만 볼 때는 필요 없음 |
| SharePoint 사이트 | 앱 데이터 저장 |

### 받기

경로가 길어 `core.longpaths` 옵션이 필요합니다.

```bash
git clone -c core.longpaths=true https://github.com/kimsunki12/managed-apps-samples.git
```

### 화면만 바로 보기

연결 없이 데모 데이터로 열리는 샘플입니다.

```bash
cd apps/c-emea-finops/code
npm ci
npm run dev        # 브라우저 주소 끝에 ?demo=1
```

| 샘플 | 데모로 여는 방법 |
| --- | --- |
| Consumption Central | `apps/c-emea-finops/code` → `npm run dev` → `?demo=1` |
| STU IQ | `apps/d-stu-iq/code/app/src` → `npm run dev` → `?demo=1` |
| 주간회의 실행관리 | `apps/e-weekly-meeting-ops/code` → `npm run dev` |
| 현장 경품 운영 | `apps/b-prize-ops/code/app` → `npm run dev` (연결이 없으면 예시 데이터) |

실제 테넌트에 배포하는 방법은 각 샘플 README의 **실행해 보기**를 보세요.

## 저장소 구성

```text
managed-apps-samples/
├─ apps/
│  ├─ a-cert-result-notice/   기술인증 결과 통보 (앱 · 에이전트 · Python 채점 · 발송 흐름)
│  ├─ b-prize-ops/            현장 경품 운영 (앱 · Teams 봇 · 배분 엔진 · 흐름 · 에이전트)
│  ├─ c-emea-finops/          Consumption Central (앱 · 수집기 · 샘플 데이터)
│  ├─ d-stu-iq/               STU IQ (앱 · Python 파이프라인)
│  └─ e-weekly-meeting-ops/   주간회의 실행관리 (데모 앱)
├─ skills/                    업무 설명을 앱 명세서로 정리하는 skill
├─ research/                  크레딧 과금 측정, 개발 도구 비교 실험
└─ tools/                     Viva Engage용 Copilot 플러그인
```

## 함께 들어 있는 자료

| 경로 | 내용 |
| --- | --- |
| [`skills/`](skills/) | 업무 담당자의 설명을 앱 명세서(시스템 구성도 · 업무 흐름 · 전후 비교)로 정리하는 skill과 양식 |
| [`research/billing-credits/`](research/billing-credits/) | Managed Apps 과금 방식 정리와 크레딧 사용 측정 기록 |
| [`research/tool-comparison/`](research/tool-comparison/) | 같은 앱 명세서로 현장 경품 앱을 세 가지 도구(Copilot Cowork · Copilot Chat Code 탭 · Copilot Studio 앱 빌더)로 다시 만들어 원본과 비교한 실험 |
| [`tools/viva-engage-cowork-plugin/`](tools/viva-engage-cowork-plugin/) | Copilot에서 Viva Engage 글 검색 · 게시를 돕는 플러그인 (MCP 서버 포함) |

---

<sub>Sunki Kim ([@kimsunki12](https://github.com/kimsunki12)) · 2026</sub>
