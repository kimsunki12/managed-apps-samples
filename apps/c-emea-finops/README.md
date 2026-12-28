# Consumption Central (FinOps)

![Microsoft 365](https://img.shields.io/badge/Microsoft%20365-Managed%20Apps-0078D4?logo=microsoft&logoColor=white) ![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white) ![Azure](https://img.shields.io/badge/Azure-Cost%20Management-0078D4?logo=microsoftazure&logoColor=white) ![Office Scripts](https://img.shields.io/badge/Office%20Scripts-collector-217346?logo=microsoftexcel&logoColor=white)

Copilot 크레딧 사용량과 비용을 **법인(Entity)별로 모아 보여 주고**, 예산 · 선구매(P3) · 종량제(PAYG) 단가를 비교하는 FinOps 앱입니다. 유럽 권역 본사와 18개 법인이 쓰도록 만들었고, **착수 2주 만에 운영에 배포**했습니다.

## 목차

- [개요](#개요) · [구성](#구성) · [주요 화면](#주요-화면) · [기술 스택](#기술-스택) · [폴더 구조](#폴더-구조) · [실행해 보기](#실행해-보기) · [참고](#참고)

## 개요

| 사용자 | 보는 범위 | 목적 |
| --- | --- | --- |
| 본사 FinOps 담당 | 전체 조직 + 법인별 | 권역 전체 크레딧 · 비용 · 예산 소진 추적, 법인 간 비교 |
| 법인 담당자 | 자기 법인 | 예산 대비 사용량, 사용자 · 정책별 사용 확인 |
| 관리자 | Setup 탭 | SharePoint 목록 준비, 법인 표 관리 |

- 관리 센터만으로는 "법인별로 얼마 썼고, 예산 대비 어디쯤이며, 선구매와 종량제 중 무엇이 나은지"를 보기 어렵습니다. 이 앱이 그 부분을 채웁니다.
- 볼 수 있는 범위는 **SharePoint 목록 권한**으로 정합니다. 앱이 따로 권한을 관리하지 않습니다.

## 구성

```mermaid
flowchart LR
    SCH[매일 예약 실행] --> AF[Copilot Studio<br/>에이전트 플로]
    AF --> OS[Excel Office Script<br/>수집기]
    OS --> API[(Microsoft Graph<br/>Azure Cost Management<br/>Retail Prices)]
    OS --> SP[(SharePoint 목록)]
    U([FinOps · 법인 담당자]) --> APP[Managed App]
    APP <--> SP
```

## 주요 화면

| 탭 | 내용 |
| --- | --- |
| Consumption | 월별 크레딧 · 비용 · 예산 소진율 · P3 사용량 · 활성 사용자, 일별 차트, 정책 · 법인 · 사용자 표 |
| Budget Planning | 연간 예산, P3 계획, PAYG 단가 · 할인율, **PAYG vs P3 시뮬레이터** |
| Setup | SharePoint 사이트 지정, 법인 표 편집, 목록 생성 · 점검 |

USD / EUR 통화 전환, 지출 정책에 여러 법인이 섞였을 때 경고, 사용자 이름 가림 옵션을 지원합니다.

**전체 조직 — Consumption**

<img src="sample-data/demo-html/screenshots/allorg_consumption.png" alt="전체 조직 Consumption" width="860">

**전체 조직 — Budget Planning**

<img src="sample-data/demo-html/screenshots/allorg_budget_planning.png" alt="Budget Planning" width="860">

**법인 — 사용자별 사용량**

<img src="sample-data/demo-html/screenshots/entity_consumption_by_user.png" alt="법인 사용자별 사용량" width="860">

<sub>화면의 법인 · 사람 이름은 모두 가상 데이터입니다.</sub>

## 기술 스택

| 구분 | 사용 |
| --- | --- |
| 앱 | React 19, Vite 8, TypeScript 6, `@microsoft/managed-apps` |
| 데이터 | SharePoint 커넥터 (SSO) |
| 수집기 | Copilot Studio 에이전트 플로 + Excel Office Script (Node CLI로도 실행 가능) |
| 외부 API | Microsoft Graph (사용자 · Copilot 비용 관리 · 그룹), Azure Resource Manager (구독 · Cost Management · 예약), Azure Retail Prices |
| 테스트 | `node --test`, ESLint |

## 폴더 구조

```text
c-emea-finops/
├─ code/
│  ├─ src/              앱 (tabs · components · domain · data · hooks)
│  ├─ collector/        수집 로직 (Node 실행용 + Office Script 생성 원본)
│  ├─ office-scripts/   빌드된 Office Script
│  ├─ docs/             수집기 · 목록 스키마 · 운영 배포 문서
│  ├─ tests/  tools/
│  └─ README.md         개발자용 상세 문서 (영문)
└─ sample-data/
   ├─ ops-mock/         3개월 합성 데이터 생성기와 결과
   └─ demo-html/        가상 법인 데모 HTML · 스크린샷
```

## 실행해 보기

```bash
cd code
npm ci
npm run dev                  # 주소 끝에 ?demo=1 → 내장 샘플 데이터
npm test
npm run build

npm run build:office-scripts # collector → office-scripts/collector-script.ts
```

- 실제 배포: `ms app init` → `ms app add data-source --connector sharepointonline --as action --use-sso` → `ms app deploy`. 배포 후 Setup 탭에서 *Run setup* → *Check* 순서로 목록을 만듭니다.
- 운영 배포 절차는 [`code/docs/`](code/docs/)를 보세요.

## 참고

- 개발자용 상세 설명: [`code/README.md`](code/README.md)
- 빌드 가이드 · ERD · API 명세 같은 납품 문서는 고객 정보가 들어 있어 넣지 않았습니다.
