# 시험 B: GitHub Copilot 방식 에이전트를 워크플로 에이전트 노드로 부를 수 있나

- 시각: 2026-12-03 16:38~16:52 (KST)
- 환경: Contoso (default) `Default-<ID>`. 관리형 환경이 아니고 환경 그룹이 없어 ACP가 걸리지 않음.
- 계정: admin@<CDX-tenant>.onmicrosoft.com
- 정책, 원본 흐름, 원본 앱, 원본 에이전트는 바꾸지 않았습니다. 원본 에이전트는 부르지 않았습니다.

## 결론
**정책이 없는 환경에서는 GitHub Copilot 방식(cliagent-1.0.0) 에이전트를 워크플로 에이전트 노드(shared_agentnode InvokeAgent)로 문제없이 부를 수 있습니다.** 게시와 실행이 모두 성공했고, 에이전트 답도 돌아왔습니다.
→ 1203C에서 막힌 원인은 에이전트 종류가 아닙니다. **MOD 환경에 걸린 Advanced Connector Policy(환경 그룹 정책)** 가 원인이라는 판단이 뒷받침됩니다.

## 결과표

| 단계 | 결과 | 원문 | 화면 |
|---|---|---|---|
| 1. 에이전트 만들기 | 성공 | 홈 「에이전트」 카드(크레딧 기반) → 이름 `TEST_1203_harness`, 안내 「입력 문장을 그대로 돌려주세요」 | shots\61_에이전트_만들기.png, 62_에이전트_입력.png |
| 2. 에이전트 게시 | 성공 | 「에이전트가 저장되었습니다.」 → 상태 「Published」 | 65_게시_결과.png, 66_게시_완료.png |
| 3. template 값 확인 | cliagent-1.0.0 | Dataverse bots(<ID>): `"template":"cliagent-1.0.0"`. 에이전트 목록 표시: 「GitHub Copilot / 이 에이전트는 GitHub Copilot을 사용합니다. Copilot 크레딧을 사용합니다.」 | 81_에이전트_목록.png |
| 4. 워크플로 만들기 | 성공 | `TEST_1203_flow` = 수동 트리거 → 「에이전트」 노드. 에이전트 드롭다운에서 TEST_1203_harness 선택, 메시지 「안녕하세요 1203 시험입니다」 | 69_에이전트노드_추가.png, 70_에이전트_선택목록.png, 71_에이전트_선택됨.png |
| 5. 노드 종류 확인 | shared_agentnode / InvokeAgent | 워크플로 정의: `"apiId":"/providers/Microsoft.PowerApps/apis/shared_agentnode","operationId":"InvokeAgent"`, `"body/agentId":"crf9c_test_1203_harness_ftMTXM"`. 연결: 「Copilot Studio Agent」(Connected) | (네트워크 응답 기록) |
| 6. 워크플로 게시 | 성공(정책 경고 없음) | 상태 「게시됨」. 1203C·MOD 환경에서 나왔던 「정책 'Advanced Connector Policy'이(가) Agent 커넥터를 차단합니다」 같은 문구 없음 | 74_흐름_게시_결과.png |
| 7. 한 번 실행 | 성공(17초) | 활동: 「12. 3. 오후 4:46」 성공, 에이전트 노드 17.32초. 출력 응답 「안녕하세요 1203 시험입니다」, 대화 ID <ID>, 「0.13 credits estimated」 | 76_실행_결과.png, 77_에이전트노드_출력.png |
| 8. 시험 자원 삭제 | 완료 | 워크플로 「TEST_1203_flow을(를) 삭제하시겠습니까?」→ 삭제 → 목록 0건. 에이전트 「"TEST_1203_harness"을(를) 삭제하시겠습니까?」→ 삭제 → 목록 0건 | 80_흐름_삭제후.png, 82_에이전트_삭제확인.png, 83_에이전트_삭제후.png |

## 함께 확인한 것
- **원본 「Fabrikam 경품 이벤트 에이전트」도 목록에서 「GitHub Copilot」 방식으로 표시됩니다**(읽기만 함). 예전 내보내기 파일(settings.mcs.yml)에는 template `default-2.0.1`이 적혀 있었습니다. 그런데 지금 화면에는 GitHub Copilot 방식으로 나옵니다. 즉 **원본과 1203C 에이전트는 같은 종류**입니다. 정확한 template 값은 Dataverse에서 다시 읽어야 확정할 수 있습니다(추측 포함).
- Microsoft 문서에서는 이 방식을 「Microsoft Copilot harness」라고 부르기도 합니다. 화면 표기는 「GitHub Copilot」입니다. https://learn.microsoft.com/en-us/microsoft-copilot-studio/guidance/choose-harness
- 같은 노드의 에이전트 선택 목록에는 원본 에이전트, Contoso 에이전트 2개, 시험 에이전트, 표준 에이전트 2개(「에이전트 열기」 표시), 「Agent from another environment」가 보였습니다.

## 남은 것
- 워크플로가 쓴 연결 참조 `new_sharedagentnode_2f65beea`와 「Copilot Studio Agent」 연결(b2b9a1cb…)은 지우지 않았습니다. 다른 흐름이 같은 연결을 쓸 수 있어서입니다. 필요하면 나중에 정리합니다.
