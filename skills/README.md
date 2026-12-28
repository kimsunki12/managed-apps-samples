# 앱 명세서 skill과 템플릿

업무 담당자(개발 경험 없음)가 자기 업무를 말로 설명하면, 그대로 넣었을 때 Managed App이 만들어지는 **앱 명세서**를 뽑아 주는 skill과 그 양식이에요.

| 폴더 | 내용 |
|---|---|
| [`app-spec-builder/`](app-spec-builder/) | Cowork·Copilot Chat에 올리는 skill (`SKILL.md` + `references/`). 최종판 (2026-12-03) |
| [`spec-template/`](spec-template/) | 사람이 보는 빈 양식, A사 업무로 끝까지 채운 예시, 그림 4장 |

## skill이 하는 일

1. 담당자와 대화하며 업무, 불편한 점, 바꾸고 싶은 점을 묻는다 (`references/questions.md`)
2. 일을 앱 · AI 에이전트 · 자동 흐름 · SharePoint로 나눈다 (`references/tech_choices.md`)
3. 그림 4장(시스템 구성도, 업무 흐름, 단계별 상세 흐름, 지금과 바뀐 뒤)과 탭별 화면 목업(HTML)을 만들어 확인받는다
4. 명세서와 Code 탭 요청문을 낸다. `[확인 필요]`가 하나라도 남으면 완성이 아니다

## 쓰는 법

- `app-spec-builder` 폴더를 **Copilot Chat, Cowork, Copilot Studio** 중 한 곳에 skill로 올린 뒤 "우리 업무를 앱으로 만들고 싶어"처럼 말을 건다
- 앱을 만드는 곳
  - Copilot Chat에서 실행했다면: M365 Copilot 「Code」 탭에 명세서·그림·목업과 요청문을 넣는다
  - Cowork·Copilot Studio에서 실행했다면: 그 자리에서 바로 만든다
- `SKILL.md` 맨 위의 「임시 적용(확정 전 검토용)」 표시는 아직 남아 있어요. 구성(앞 5칸 + 뒤 12칸 + 18칸 + 요청문)은 확정 전이에요.

## spec-template 보는 순서

1. [`모아보기.md`](spec-template/모아보기.md): 그림 4장과 구성 설명
2. [`앱명세서_예시_A사.md`](spec-template/앱명세서_예시_A사.md): A사 업무로 끝까지 채운 예시
3. [`앱명세서_템플릿.md`](spec-template/앱명세서_템플릿.md): 빈 양식

## 검증

같은 명세서로 B사 앱을 세 가지 도구로 다시 만들어 본 결과는 [`research/tool-comparison`](../research/tool-comparison/)에 있어요. 거기서 나온 「skill에서 고칠 점」은 아직 skill에 다 반영하지 못했어요.
