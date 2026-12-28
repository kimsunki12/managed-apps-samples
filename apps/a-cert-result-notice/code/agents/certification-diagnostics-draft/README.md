# 진단 전용 에이전트 지침 초안

**초안입니다. 라이브(CDX·Contoso)와 동기화하지 않습니다.** 이 폴더는 Copilot Studio와 연결되어 있지 않으며, 라이브에 반영하는 것은 사용자 승인 뒤입니다.

기존 Agent 「Contoso 인증제 처리」(`agents/certification-operations/`)를 **진단 전용으로 바꿀 때 지침을 통째로 교체하는 글**입니다. 새 에이전트를 만들지 않습니다(사용자 결정).

| 파일 | 내용 |
|---|---|
| `settings.mcs.yml` | 기존 `agents/certification-operations/settings.mcs.yml`과 이름·스키마 이름·접근 정책·모델·템플릿이 같고 **`instructions` 글만 다릅니다.** 이 한 가지는 `backend/test_diag_contract.py`가 확인합니다 |

- 이 지침만으로 전환이 끝나지 않습니다. 스킬 `contoso-processing`과 SharePoint 도구는 Studio에서 따로 떼야 합니다. 절차·확인 질문·되돌리기·라이브 변경 목록: `docs/진단_에이전트_전환_계획.md`.
- 입력·출력·재시도·오류 규칙의 원본은 `docs/진단_호출_규약.md`입니다. 지침의 입력 설명과 출력 스키마는 그 문서와 같아야 하며, 한쪽을 고치면 다른 쪽도 함께 고칩니다.
- 길이·문장 수·금지 표현은 `agents/certification-operations/behaviors/contoso-processing/scripts/validate_diagnostics.py`와 `src/data/reviewPolicy.ts`가 점검합니다. 지침의 숫자가 이 둘과 어긋나면 지침을 고칩니다.
- 옛 처리 스킬(`SKILL.md` 4단계)의 문장 규칙을 짧게 옮긴 것이며, 옛 지침에 없던 것은 다음 셋입니다. ① 핵심 요약에 쓸 스킬·강점/보완 채움 여부를 앱이 미리 정해 보냅니다(`highlights`). ② 결과를 파일이 아니라 JSON 글로만 돌려줍니다. ③ 맨 앞의 「하지 않는 것」: 옛 처리 일(스킬·파일·SharePoint·runId 처리)을 하지 않고 처리 요청에는 `INPUT_INVALID`만 냅니다.
- 전환 뒤 라이브의 스키마 이름은 Studio에서 확인한 값을 앱의 에이전트 ID 상수(`DIAGNOSIS_AGENT_ID` 제안)에 씁니다.
- 새 지침이 실제로 만드는 글의 품질은 **[확인 못 함]**입니다. 시험 절차는 규약 문서 §10과 전환 계획 §4입니다.
