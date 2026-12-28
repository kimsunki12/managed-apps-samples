# 주간회의 실행관리

![Microsoft 365](https://img.shields.io/badge/Microsoft%20365-Managed%20Apps-0078D4?logo=microsoft&logoColor=white) ![React](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white) ![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-4-06B6D4?logo=tailwindcss&logoColor=white) ![Data](https://img.shields.io/badge/data-mock%20only-6E7781)

팀 주간 보고 취합 → 회의 안건과 초대장 → 회의록에서 지시 사항(Action) 추출 · 확정 → 완료까지 추적하는 흐름을 **한 앱으로 보여 주는 제안용 데모**입니다. 커넥터 없이 샘플 데이터로 동작하므로 로그인 없이 바로 열어 볼 수 있습니다.

## 목차

- [개요](#개요) · [구성](#구성) · [주요 화면](#주요-화면) · [기술 스택](#기술-스택) · [폴더 구조](#폴더-구조) · [실행해 보기](#실행해-보기) · [참고](#참고)

## 개요

| 시점 | 누가 | 무엇을 | 화면 |
| --- | --- | --- | --- |
| 금요일 | 각 팀 보고 담당 | 표준 양식으로 주간 보고 제출, 필요하면 안건 요청 | 주간 보고 › 작성 |
| 토요일 | AI | 본부별 취합 요약, 회의 안건 추천 | 주간 보고 › 취합본 |
| 월요일 회의 전 | 회의 주관자 | 안건 확정 → Outlook 초대장 초안 | 회의 › 회의 전 |
| 월요일 회의 후 | AI → 회의 주관자 | 회의록에서 지시 후보 추출 → 수정 · 제외 · 확정 | 회의 › 회의 후 |
| 상시 | 담당자 | 상태 변경, 완료 처리, 지연 사유 | Action 원장 · 상세 |

회의 **중**은 Teams가 맡으므로 앱은 회의 **전**(안건 정리)과 **후**(지시 확정 · 추적)만 다룹니다.

## 구성

```mermaid
flowchart LR
    R[팀별 주간 보고] --> AGG[AI 취합 요약]
    AGG --> PRE[회의 전<br/>안건 확정 · 초대장]
    PRE --> M[주간 경영회의<br/>Teams]
    M --> POST[회의 후<br/>지시 후보 추출 · 확정]
    POST --> L[Action 원장<br/>상태 · 기한 추적]
    L -.->|운영 시 가정| PA[Power Automate<br/>리마인드]
```

## 주요 화면

| 탭 | 하는 일 |
| --- | --- |
| 대시보드 | 완료율 · 기한 준수율, 상태 분포, 조직별 지연, 이번 주 마감 Action, 생성 vs 완료 추이 |
| 주간 보고 | 취합본(AI 요약 · 안건 요청), 팀별 보고, 작성 |
| 회의 | 회의 전(안건 확정 · 초대장 미리보기), 회의 후(지시 후보 확정 → 원장 등록) |
| Action 원장 | 표 · 보드(끌어서 상태 변경) · 트리 보기, 일괄 상태 변경 |
| 문서 | 운영 규칙, 조직 매핑, 작성 가이드, 회의록 원문 |

`?theme=pro`(업무관리 도구 느낌)와 `?theme=soft`(문서 도구 느낌) 두 가지 톤을 고를 수 있습니다.

**대시보드**

<img src="images/dashboard.png" alt="대시보드" width="860">

**Action 원장**

<img src="images/actions.png" alt="Action 원장" width="860">

**회의 후 — 지시 후보 확정**

<img src="images/meetings.png" alt="회의 후 — 지시 후보 확정" width="860">

## 기술 스택

| 구분 | 사용 |
| --- | --- |
| 앱 | React 19, TypeScript, Vite, react-router 7, `@microsoft/managed-apps` |
| UI | Tailwind CSS 4, shadcn/ui (Radix), lucide, recharts, sonner |
| 상태 | zustand, TanStack Table |
| 끌어 놓기 | dnd-kit |

## 폴더 구조

```text
e-weekly-meeting-ops/
└─ code/
   ├─ src/
   │  ├─ routes.tsx      탭 5개
   │  ├─ lib/mock.ts     샘플 조직 · 인물 · Action · 회의 · 보고
   │  ├─ lib/store.ts    Action 상태, 지시 후보 확정, 테마
   │  ├─ components/     앱 틀 · Action 상세 · 공용 UI
   │  └─ pages/          dashboard · reports · meetings · actions · docs
   └─ ms.config.json     앱 · 환경 설정 (ID 자리표시자)
```

## 실행해 보기

```bash
cd code
npm ci
npm run dev       # http://localhost:5173
npm run build
```

## 참고

- 데이터는 모두 메모리 안 샘플이라 새로 고침하면 처음 상태로 돌아갑니다.
- Outlook 반영, 회의록 가져오기 같은 연동 버튼은 알림만 띄웁니다. 실제 운영하려면 연동 개발이 필요합니다.
- 제안 덱과 화면 가이드는 고객 정보가 들어 있어 넣지 않았습니다.
