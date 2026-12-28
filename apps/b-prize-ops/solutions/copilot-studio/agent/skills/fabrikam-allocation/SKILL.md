---
name: fabrikam-allocation
description: Fabrikam 경품 이벤트의 극장 선정·수량 배분안을 만든다. Events 항목의 Status가 '배분중'일 때 사용한다. 배분 계산은 반드시 동봉된 Python 스크립트로 하고, 직접 계산하지 않는다.
---

# 배분안 생성 (S2)

입력: Events 항목 ID (트리거 메시지 "이벤트 {ID} 처리" 에서 확인)

## 원칙
- 수량 계산은 **반드시 `scripts/run_allocation.py`** 로 한다. 직접 계산하거나 결과 숫자를 바꾸지 않는다.
- 배분 정책(사이트 수, 우선순위, 최소수량 등)은 모두 AllocationRules 리스트에 있다. 스크립트가 읽으므로 지시문에 정책을 적거나 추측하지 않는다.
- IMC 부서 규칙이 `ALLOC_MODE=고정수량` 이면 극장·수량은 **IMC 고정 수량 표(IMCFixedQty) 그대로**다. 메일 수량이 표 합계와 다르면 스크립트가 표 비율로 맞춘다. 표 극장은 그 주 운영계획에서 상영하지 않아도 모두 지급한다(경고만 남김).
- 특별관(IMAX·4DX·SCREENX) 건은 특별관 보유 극장(TheaterFormats)에서만 계산한다.
- 규칙은 **부서별로 두 벌**(콘텐츠운영, IMC)이다. 규칙은 항상 이벤트의 `Department` 조건을 붙여 읽는다. Department 가 '미지정'이거나 비어 있으면 배분하지 않고 6번 오류 처리 (LastError: "부서 미지정: 부서를 먼저 정해 주세요").

## 절차
(SharePoint 읽기·쓰기 방법은 지시문의 "SharePoint 접근" 을 따른다. 아래 `python3 scripts/...` 는 이 스킬 폴더 기준.)
1. Events 항목 {ID} 를 `getListItem` 으로 다시 조회해 `event.json` 으로 저장한다. Status가 '배분중'이 아니면 아무것도 하지 않고 종료한다 (중복 실행 방지). event 의 `Department` 를 확인한다 (아래 `<부서>`).
2. 필수값 확인: AllocationRules 전체를 `rules.json` 으로 저장하고, 그 부서의 `REQUIRED_배분요청` 값(쉼표 구분 컬럼명)이 event 에 모두 채워졌는지 본다. 비어 있으면 6번 오류 처리 (LastError: "필수값 누락: …").
   ```
   python3 scripts/sp_items.py rules.json --where Department=<부서> --where Title=REQUIRED_배분요청 --unique Title --select Title,RuleValue
   ```
   (`--unique` 가 "2건 이상" 오류를 내면 규칙 데이터가 잘못된 것이다. 6번 오류 처리, LastError 에 그 문구)
3. 나머지 데이터를 샌드박스 파일로 저장한다 (응답 그대로, 페이지가 여러 개면 모두).
   - `theaters_p1.json …` : Theaters 리스트 전체 (179건 내외. 실행 후 사이트 수가 이상하면 페이지 누락 여부부터 확인)
   - `sales.csv` : 실적 파일 (**이벤트 주차 기준**. 가장 최근 파일이 아님)
     1. SalesData 라이브러리를 `listListItems` 로 읽어 `salesdata.json` 으로 저장 → `python3 scripts/pick_files.py salesdata.json --kind 실적 --start <event StartDate>` 로 **이벤트 시작일 전날까지 끝나는 실적 중 가장 늦은 파일**을 고른다 (`FILE 이름 webUrl`). 이름에 sample·test 가 든 시험 파일은 스크립트가 뺀다. 직접 다른 파일을 고르지 않는다. `WARN` 줄이 나오면 적어 두었다가 5번 Detail 에 남긴다.
     2. 그 항목의 `webUrl` 로 `getFileOrFolderMetadataByUrl` → 파일 ID 와 라이브러리 ID(parentReference.driveId) 확인.
     3. `readSmallTextFile` 로 내용을 받아 `sales.csv` 로 저장한다 (5MB 이하만 가능).
     4. 그 파일의 `webUrl` 을 적어 둔다 (4번 `--sales-ref`).
   - `plan.csv` : 이벤트 주차 운영계획 파일 (경품은 그 주 이 영화를 상영하는 극장에만 보내므로 꼭 필요)
     1. 같은 `salesdata.json` 에서 `python3 scripts/pick_files.py salesdata.json --kind 운영계획 --start <event StartDate>` 로 **시작일이 든 주차 파일**을 고른다.
     2. `NONE` 이면 plan.csv 없이 4번을 실행한다. 스크립트가 극장 0곳으로 멈추고 "다음 주 운영계획 파일 없음 → 배분 멈춤" 경고를 남긴다 (IMC 고정 수량 건은 표대로 배분하고 경고만 남긴다). 오류 처리하지 말고 5번대로 저장한다 (앱이 "운영계획을 올려 주세요" 안내를 보여 준다).
     3. 있으면 sales.csv 와 같은 방법으로 받아 `plan.csv` 로 저장하고, `webUrl` 을 적어 둔다 (4번 `--plan-ref`).
   - event 에 `SpecialFormat`(IMAX·4DX·SCREENX)이 있으면:
     - `imcfixedqty.json` : IMCFixedQty 리스트 전체 (ALLOC_MODE=고정수량 이면 꼭 필요. 없으면 스크립트가 "IMC 고정 수량 표 없음 → 배분 멈춤" 경고를 남긴다)
     - `theaterformats.json` : TheaterFormats 리스트 전체
   - `locks.json` : EventSites 전체를 읽어 `eventsites*.json` 으로 저장하고 `python3 scripts/sp_items.py eventsites*.json --where EventId={ID} --out locks.json` 로 이 이벤트의 기존 행을 모은다 (재배분 대비). 스크립트가 AI안이 아닌 행(사전 합의·직접 추가 등)만 그대로 두고 나머지 수량만 계산한다.
4. 실행:
   ```
   python3 scripts/sp_items.py theaters_p*.json --out theaters.json
   python3 scripts/run_allocation.py --event event.json --theaters theaters.json --rules rules.json --sales sales.csv --plan plan.csv --sales-ref "<실적 webUrl>" --plan-ref "<운영계획 webUrl>" --department <부서> --fixed imcfixedqty.json --halls theaterformats.json --locks locks.json --today <오늘 YYYY-MM-DD> --out result.json
   ```
   - 운영계획 파일이 없으면 `--plan`, `--plan-ref` 를 빼고 실행한다. 특별관 건이 아니면 `--fixed`, `--halls` 를 뺀다.
   - `--locks` 의 사전 합의·직접 추가 행 극장은 다시 계산하지 않고, 메일 수량에서 그 합계를 뺀 나머지만 나눈다 (`LOCKED / TARGET / UNALLOCATED` 줄).
   - `--rules` 에는 AllocationRules 전체(rules.json)를 그대로 넣는다. 스크립트가 `--department` 부서 행만 쓰고, 같은 규칙 이름이 두 번 나오면 오류를 낸다.
   - 실패(ok=false)하면 6번 오류 처리 (LastError 에 error 문구 그대로).
   - 극장을 고르는 방식(실적 기준 / 운영계획 기준)과 애매한 선택은 스크립트가 부서 규칙(질문 카드 묶음 `Q_*`)대로 정한다. 직접 바꾸거나 실무자에게 묻지 않는다. 물어볼 항목은 앱의 질문 카드가 보여 준다.
5. 결과 저장 (`result.json`):
   1. `locks.json` 행 중 **AI안 행만** (`Origin` 이 'AI' 이거나 비었고 `Locked` 가 true 가 아닌 행, 그리고 FinalQty 0 행) `deleteListItem` 한다. 사전 합의·직접 추가 행은 지우지 않는다.
   2. `sites` 의 각 행을 EventSites 에 `createListItem` 한다.
      | EventSites 컬럼(Key) | 값 |
      |---|---|
      | Title | Title (극장명) |
      | EventId | {ID} |
      | SiteCode, SalesTeam, Rank | 그대로 |
      | DraftQty | DraftQty |
      | FinalQty | DraftQty (실무자가 앱에서 수정) |
      | FirstCome | true |
      | Origin | AI |
      | Reason | Reason **그대로** (스크립트가 수치까지 붙여 만든 최종 문구. 고치거나 숫자를 붙이거나 % 를 다시 계산하지 않는다). 예: "서울경기1 우선 (전체 1위) · 발매 3,634 / 객석률 9.8%", "운영계획 3위 · 다음 주 상영 비율 18% / 점수 74.2" |
   3. Events {ID} 를 한 번에 `updateListItem`: Status='배분안검수', LastError='', AllocQuestions=`result.json` 의 `alloc_questions` 문자열 그대로 (고치거나 다시 만들지 않는다).
   4. ActivityLog 생성: Title='배분안 생성', EventId={ID}, Department=<부서>, Actor='Agent', FromStatus='배분중', ToStatus='배분안검수', Detail="사이트 N개 / 합계 X / 기준 <mode> / 확인할 질문 K개 / 경고: …(warnings 전부)". K = `questions.ask` 개수.
6. 오류 처리: Events {ID} 를 Status='오류', LastError="[배분] 사유" 로 수정하고, ActivityLog 에 EventId={ID}, Department=<부서>, FromStatus='배분중', ToStatus='오류', Detail=사유 를 남긴다.

## 경고(warnings) 해석
- "'영화' 전주 실적 없음": 개봉 전 영화. 운영계획(좌석수 × 확정 비율)으로 극장을 고른다. 유사작 실적은 쓰지 않는다.
- "남은 N개 미배분", "최소수량 합계가 총수량보다 많아 하위 K곳 제외", "최소수량을 채우려고 사이트 수를 N곳으로 줄임", "후보 A곳 < 필요 B곳": 그대로 Detail 에 남긴다. 실무자가 앱에서 본다. 메일 수량을 넘겨 배분하지 않는다.
- "실적 마지막 날 … 오래됨 (COS D-1 기준)": 배분일 전날까지의 실적이 아니다. 그대로 Detail 에 남긴다.
- "앱에서 올린 실적이 없어 <파일명>으로 계산 · 기준정보에서 실적을 올려 주세요": 기간을 아는 실적 파일이 없어 그 파일로 계산했다 (멈추지 않음). 그대로 Detail 에 남긴다.
- "제목 '…' → 실적/운영계획 '…'로 맞춤 (확인)", "…와 비슷한 제목 N개 … → 못 맞춤 (영화명 확인)": 영화명이 달라 맞춘 결과다. 그대로 Detail 에 남긴다.
- "사이트 미확정 극장 N곳은 상영으로 안 봄": 운영계획 Showing '미확정' 행은 상영으로 세지 않는다 (규칙 PLAN_STATUS_INCLUDE 에 01 이 있으면 본사 값으로 셈).
- IMC 고정 수량: "메일 수량 T ≠ 표 합계 S → 표 비율로 맞춤", "이번 주 미상영 극장 N곳 포함", "경품운영 대상이 아닌 표 극장 N곳도 표 수량 그대로 지급", "극장 기준정보에 없는 표 극장", "특별관 보유인데 표에 없는 극장 N곳 제외": 표대로 처리한 결과다. 그대로 Detail 에 남긴다.
- "IMC 고정 수량 표 없음 → 배분 멈춤", "IMC 고정 수량 표에 '포맷' 극장 없음 → 배분 멈춤", "특별관 보유 극장 목록에 '포맷' 없음 → 배분 멈춤": 극장 0곳이다. 오류 처리하지 않고 5번대로 저장하고, Detail 앞에 "기준정보 필요"를 적는다.
- "고정 행 N곳 S개는 그대로 두고 나머지 T개만 계산": 사전 합의 등 기존 행을 뺀 결과다.
- "신작 방식: 다음 주 운영계획으로 극장 선정", "다음 주 미상영 극장 K곳 제외": 규칙대로 처리한 결과다. 그대로 Detail 에 남긴다.
- "다음 주 운영계획 파일 없음 → 배분 멈춤", "운영계획에 '영화' 없음 → 배분 멈춤": 상영 극장을 알 수 없어 극장 0곳이다. 오류 처리하지 않고 5번대로 저장하고, Detail 에 "운영계획 필요"를 앞에 적는다.
