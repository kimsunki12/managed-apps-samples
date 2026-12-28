# COS_판촉이벤트_등록 — Mock 도구 명세

Fabrikam COS API 가 나오기 전까지 쓰는 가짜 도구. **이름과 입출력을 실제 API 연동 때도 그대로 유지**하면 에이전트·스킬은 수정하지 않아도 된다.

## Copilot Studio 에서 만들기 (Workflow → 에이전트 도구로 추가)
- 이름: `COS_판촉이벤트_등록`
- 설명: "승인된 경품 이벤트를 COS(내부 전산)에 등록하고 COS 이벤트 번호를 돌려준다."
- 입력: `payload` (Text) — fabrikam-cos-register 스킬이 만든 JSON 문자열
- 처리 (Mock):
  1. `payload` 를 JSON 파싱 (실패 시 ok=false, message="payload JSON 오류")
  2. `sites` 가 비었으면 ok=false, message="대상극장 없음"
  3. eventNo = `concat('MOCK-', formatDateTime(utcNow(),'yyyyMMddHHmmss'))`
  4. (선택) payload 원문을 SharePoint `SalesData` 가 아닌 별도 폴더/리스트에 저장해 두면 나중에 API 개발 시 샘플로 쓸 수 있음
- 출력 (새 Workflow 디자이너의 "Respond to the agent" 는 텍스트 출력만 쓰므로 ok 도 텍스트 "true"):
  | 이름 | 타입 | 예 |
  |---|---|---|
  | ok | Text | "true" |
  | eventNo | Text | MOCK-20261001093012 |
  | message | Text | "등록 완료 (Mock)" |

> 구현 확인 (10/1): 환경 Sunki Kim(org4b7e141e), Workflow ID <ID_079>, 켜짐.
> 트리거 "When an agent calls the flow"(입력 Payload) → 변수 eventNo → Respond to the agent(ok, eventno, message).
> 현재 Mock 은 payload 검증(1·2번)을 하지 않음 — 검증은 fabrikam-cos-register 스킬이 호출 전에 수행.

## 실제 API 로 교체할 때
1. Fabrikam 가 제공하는 API 로 커스텀 커넥터 생성
2. 위 Workflow 의 3번을 커넥터 호출로 바꾸고, 응답의 이벤트 번호를 `eventNo` 로 매핑
3. payload → API 요청 필드 매핑만 Workflow 안에서 처리 (필드 대응표: 기획서 '필드정의서' 시트)
