---
name: fabrikam-mail-intake
description: 배급사 메일(IntakeMails 항목)을 읽어 부서(콘텐츠운영·IMC·미지정)를 정하고, Fabrikam 경품 이벤트를 만들거나 기존 이벤트에 병합한다. 트리거 메시지가 "메일 {ID} 처리" 일 때 사용한다.
---

# 메일 분석 (S1)

입력: IntakeMails 항목 ID

## 원칙
- 메일에 **없는 값은 만들지 않는다.** 확실하지 않은 값은 비워 두고 MissingFields 에 적는다. (경품설명·미소지기안내문 초안만 예외: AI 초안 작성)
- 한 메일에 이벤트가 여러 건일 수 있고, 여러 메일이 같은 이벤트일 수 있다. 둘 다 EventKey 로 처리한다.
- **이미 있는 건의 값은 절대 덮어쓰지 않는다** (모든 상태). 메일 값이 다르면 그 건에 **정정 대기**(CorrectionPending=true, CorrectionNote 에 변경 전·후)로 붙이고, 담당자가 앱에서 [정정 반영]·[무시] 를 고른다. 정정 대기 중에는 앱이 승인을 막는다.
- 빈 컬럼 채우기는 Status 가 '정보입력대기'·'메일수신' 일 때만 한다. 그 뒤 단계(‘해당없음’ 제외)는 빈 값도 정정 항목으로 묻는다 (스크립트가 나눠 준다).
- **정정 메일**(수량·날짜·경품명 변경)은 시작일·경품명이 달라져 키가 달라도 **새 건을 만들지 않는다.** 같은 건 찾기는 스크립트가 한다 (7-1).
- **부서**: 메일과 이벤트에는 부서(Department: 콘텐츠운영, IMC, 미지정)가 붙는다. 부서 판단, EventKey, 같은 건 찾기는 반드시 `scripts/intake_dept.py` 결과를 따른다. 직접 추측하지 않는다.
- 메일을 받은 사람을 담당자(Assignee, Assignees)로 넣지 않는다. 새 건은 담당자 없이 시작한다.
- 이미 있는 건의 Department 는 바꾸지 않는다 (부서 옮기기는 앱의 "우리 부서로 가져오기"·"다른 부서로 넘기기" 가 한다).

## 절차
(SharePoint 읽기·쓰기 방법은 지시문의 "SharePoint 접근" 을 따른다. 리스트 조회·검색은 `python3 scripts/sp_items.py` 로 한다. 아래 `python3 scripts/...` 는 이 스킬 폴더 기준.)
1. IntakeMails {ID} 를 `getListItem` 으로 조회. ProcessStatus 가 '신규' 가 아니면 종료. 아니면 '처리중' 으로 수정.
2. **메일 부서 정하기**
   - DeptMembers 전체를 `deptmembers.json` 으로 저장한다 (페이지가 여러 개면 `deptmembers_p2.json` …).
   - 메일 제목(Title)·본문(Body)·첨부정보(AttachmentInfo)를 그대로 `mail.txt` 로 저장한다.
   - 실행: `python3 scripts/intake_dept.py route --members deptmembers*.json --mailbox "<Mailbox>" --text mail.txt`
   - 결과의 `department` 를 이 메일의 부서(아래 `<메일부서>`)로 쓴다. `confirm`, `reason` 도 기억한다.
     (규칙: Mailbox 주소를 DeptMembers.MemberEmail 과 맞춘다. 한 부서면 그 부서. 두 부서면 특별관 단어가 있으면 IMC, 없으면 기본 부서 + 부서 확인. 못 찾으면 미지정)
3. **분류**: 극장 현장 경품(굿즈·포스터·특전 등) 증정 공지/요청 메일인가?
   - 아니면 ProcessStatus='대상아님', Department=<메일부서>, ProcessNote=판단 이유 한 줄 → 종료.
4. **추출**: 메일 본문·표·첨부정보(AttachmentInfo)에서 이벤트(경품)별로 아래 값을 뽑는다. 참고: `references/fields.md`
   - MovieTitle, PrizeName, StartDate, EndDate, Quantity, Distributor, Shipper, RemainingItem, EventType
   - 연도가 없는 날짜는 ReceivedAt 기준으로 가장 가까운 미래 날짜로 해석한다.
   - EventType: 메일에 'Fabrikam 단독', '단독 개봉' 등 단서가 있으면 '단독개봉'. 단서가 없으면 7-3 에서 그 부서 규칙 `DEFAULT_EVENT_TYPE` 값을 넣고 MissingFields 에 "EventType(추정)" 을 적는다.
   - 특별관 경품인지: 경품마다 `python3 scripts/intake_dept.py special --text "<PrizeName> <그 경품을 설명한 문장>"` 를 실행한다. `special=true` 면 SpecialFormat=`format` (format 이 비면 SpecialFormat 은 비우고 MissingFields 에 "SpecialFormat").
   - **정정 메일**(이미 보낸 내용을 바꾸는 메일: "변경", "정정", "연기", "1,000 → 1,500" 등)이면 **바뀐 뒤 값**을 위 컬럼 값으로 쓰고, 메일에 이전 시작일·이전 경품명이 적혀 있으면 따로 기억한다 (7-1 의 `--was-start`, `--was-prize`).
5. **경품별 부서** (아래 `<부서>`)
   - 한 메일에 특별관 경품과 일반 경품이 **함께** 있으면 경품별로 나눈다: 특별관 경품 → IMC, 일반 경품 → 콘텐츠운영.
   - 아니면 모든 경품 → <메일부서>.
   - MissingFields 에 "부서확인: <이유>" 한 줄을 넣는 경우 (앱 카드의 '부서 확인' 표시):
     - 2번 `confirm=true` → 이유는 route 의 `reason`
     - <메일부서> 가 미지정이 아닌데 <부서> 와 다를 때 → "<메일부서> 메일함 메일의 특별관/일반 경품이라 <부서> 로 나눔"
     - <부서> 가 콘텐츠운영인데 특별관 경품이거나, <부서> 가 IMC 인데 일반 경품일 때 → "<부서> 메일함에 온 특별관/일반 경품"
6. Events·Movies·EventMovies·AllocationRules 전체를 한 번씩 읽어 `events.json`(페이지가 여러 개면 `events_p2.json` …), `movies.json`, `eventmovies.json`, `rules.json` 으로 저장해 둔다. 이벤트마다 다시 읽지 않는다.
   규칙은 부서별로 두 벌이므로 부서별 파일을 만들어 그 파일에서만 읽는다 (미지정 건은 콘텐츠운영 규칙을 쓴다):
   ```
   python3 scripts/sp_items.py rules.json --where Department=콘텐츠운영 --unique Title --out rules_콘텐츠운영.json
   python3 scripts/sp_items.py rules.json --where Department=IMC --unique Title --out rules_IMC.json
   ```
7. 이벤트(경품)별로:
   1. **같은 건 찾기**:
      ```
      python3 scripts/intake_dept.py match --events events*.json created_*.json --dept <부서> --movie "<MovieTitle>" --start <yyyy-MM-dd> --prize "<PrizeName>" \
          --mail-id <메일 ID> --received "<ReceivedAt>" --subject "<메일 Title>" --text mail.txt \
          --set EndDate=<yyyy-MM-dd> --set Quantity=<수량> --set Distributor="<배급사>" ... [--was-start <yyyy-MM-dd>] [--was-prize "<이전 경품명>"]
      ```
      - `--set` 에는 4번에서 **메일에 실제로 있던 값만** 넣는다 (EndDate, Quantity, Distributor, Shipper, RemainingItem, SpecialFormat, 메일에 단서가 있을 때의 EventType). 기본값·추정값은 넣지 않는다.
      - EventKey = `부서|정규화(MovieTitle)|StartDate|정규화(PrizeName)`. 정규화 = 공백·특수문자 제거, 영문 소문자. 스크립트가 계산한다.
      - 결과 `same_day` 에 같은 영화이면서 **같은 경품을 가리키는 건**(약칭·괄호·띄어쓰기 차이, 예: "오리지널 티켓 (OT)" = "오리지널 티켓")이 있으면 `--also <그 ID>` 를 붙여 다시 실행한다.
      - 부서 미지정(<부서>=미지정) 메일은 스크립트가 **부서를 뺀 나머지 키가 같은 건을 모든 부서에서** 찾는다:
        정확히 1건 → 그 건에 병합 / 0건 → 미지정 새 건 / 2건 이상 → 미지정 새 건 + "확인필요: 여러 부서에 같은 건 있음 (…)".
        ('해당없음' 으로 닫힌 건은 세지 않는다. 같은 키의 미지정 건이 이미 있으면 새로 만들지 않고 그 건에 붙인다)
      - **정정 매칭** (결과 `match=correction`): 키가 같은 건이 없어도, 같은 부서(미지정 메일은 모든 부서)의 '해당없음' 아닌 건 중
        **영화가 같고 경품이 같거나(정규화 기준) `--was-prize` 와 같은 건**이 있으면 새 건을 만들지 않고 그 건에 붙인다. 시작일이 달라도 붙인다.
        - 후보가 여럿이면 `--was-start` 와 시작일이 같은 건, 그다음 시작일이 가장 가까운 건에 붙인다.
        - 근거(`reason`): 메일의 이전 시작일·이전 경품명이 그 건과 같음 / 정정 단어 / 기간 겹침.
      - **애매한 경우** (결과에 `ask` 가 있음 → 정정 항목에 질문이 붙어 담당자가 판단):
        - 같은 영화·경품 후보가 2건 이상 → "정정 대상 확인 필요: … 중 #N 에 붙임"
        - 후보 1건인데 근거가 하나도 없음 (정정 단어 없음, 기간 안 겹침 = 별도 회차일 수 있음) → "같은 건인지 확인 필요: 별도 회차면 무시 후 새 건 등록"
        - 경품명이 다른데 같은 경품인지 모르겠으면 `--also` 를 붙이지 말고 새 건으로 둔다 (스크립트가 같은 영화·같은 날 건을 `same_day` 로 보여 준다).
      - 같은 부서에 없고 다른 부서에 같은 영화·경품 건이 있으면 새 건을 만들고 확인 항목 "다른 부서에 같은 영화·경품 건 있음" 을 붙인다.
   2. 결과 `action` 대로 처리한다:
      - **create** (`createListItem`): Title="[MovieTitle] PrizeName", Department=결과 `department`, EventKey=결과 `key`, IntakeSource='메일', Status='정보입력대기', YearWeek=StartDate 의 ISO 주차("2026-W40"), SourceMailIds=메일 ID, 추출값 전부(SpecialFormat 포함). Assignee·Assignees 는 비운다.
        결과 `correctionPending=true` 면 CorrectionNote=결과 `correctionNote`, CorrectionPending=true 도 함께 넣는다 (중복 의심 확인 항목).
        만든 항목 응답을 `created_<순번>.json` 으로 저장한다 (이 메일의 다음 경품이 같은 건인지 찾을 때 함께 읽는다).
      - **merge** (`updateListItem`, 결과 `eventId`): **값을 덮어쓰지 않는다.** 한 번의 수정으로:
        - 결과 `fill` 의 컬럼만 채운다 (빈 컬럼 + 정보입력대기·메일수신일 때만 스크립트가 넣어 준다).
        - 결과 `corrections` 가 있으면 CorrectionNote=결과 `correctionNote`(기존 항목 + 새 항목, 그대로), CorrectionPending=true.
          (`corrections` 가 비면 두 컬럼은 쓰지 않는다. MovieTitle·PrizeName·StartDate·EndDate·Quantity·EventKey 는 바꾸지 않는다. 담당자가 [정정 반영] 하면 앱이 바꾼다)
        - SourceMailIds 에 메일 ID 추가. `keyChanged=true` 면 EventKey=결과 `key` 로 고친다 (부서 없는 옛 키). Department·담당자·Status 는 바꾸지 않는다.
      - **칼럼이 없을 때**: 수정 응답이 CorrectionNote·CorrectionPending 이 없다는 오류면 두 컬럼을 빼고 결과 `fallback` 줄을 MissingFields 에 추가해 다시 수정한다 (예: "확인필요: 정정 Quantity 1000 → 1500 (메일#48)").
      - 5번의 "부서확인" 줄은 MissingFields 에 추가한다 (같은 줄이 이미 있으면 생략).
      - 결과 `department` 를 이 이벤트의 부서(아래 `<건부서>`)로 기억한다.
      - merge 인데 그 건의 Status 가 '정보입력대기'·'메일수신' 이 아니면 아래 3~6 은 건너뛴다 (값 변경 금지).
   3. **규칙 부서** = <건부서> (미지정이면 콘텐츠운영). 규칙은 `rules_<규칙 부서>.json` 에서만 읽는다. EventType 이 비었으면 `DEFAULT_EVENT_TYPE` 을 넣는다 (4번).
   4. **영화 정보**: `sp_items.py movies.json --where NormalizedTitle=<정규화(MovieTitle)>` 로 찾는다.
      - 찾으면 EventMovies 에 (Title=영화명, EventId, MovieCode, FormatCode, MovieKind, Category, ReleaseDate, Excluded) 생성 (`--where EventId=<이벤트ID> --where MovieCode=<코드>` 로 이미 있으면 생략).
      - **Excluded**: 건의 SpecialFormat 이 있으면 `python3 scripts/intake_dept.py fmt --special "<SpecialFormat>" --format "<FormatCode>"` 결과 행의 `excluded` 값을 넣는다 (특별관 건은 그 포맷 상품만 선택된 상태로 시작). SpecialFormat 이 없거나 '기타'면 false. 담당자가 화면에서 체크를 바꿀 수 있다.
      - 못 찾으면 MissingFields 에 "영화코드" 추가.
   5. **초안 작성** (비어 있을 때만): PrizeDesc = 경품 구성·사양을 1~2문장, CustomerNotice = 현장 미소지기 직원이 고객에게 안내할 문구 1~2문장 (증정 조건·기간·소진 시 종료 포함).
   6. **MissingFields**: 규칙 부서의 `REQUIRED_배분요청` 와 `REQUIRED_COS등록` 에 적힌 컬럼 중 비어 있는 것 + 위에서 추가한 항목을 줄바꿈으로 저장.
   7. ActivityLog: Title='메일 분석', EventId, Department=<건부서> (미지정이면 비움: ActivityLog.Department 선택값은 콘텐츠운영·IMC·공통), Actor='Agent', ToStatus=그 건의 현재 Status (새 건은 '정보입력대기'), Detail="메일#{ID} → 생성/병합/정정 대기 (부서 <건부서>: 이유), 추출: …, 정정: Quantity 1000→1500 …, 누락: …".
8. IntakeMails {ID}: ProcessStatus='완료', Department=<메일 최종 부서>, ProcessNote="이벤트 #12 생성(IMC), #13 병합(콘텐츠운영), #2 정정 대기(StartDate) · 부서: <route reason>" 형식.
   - <메일 최종 부서> = <메일부서>. 단 <메일부서> 가 미지정이고 이 메일의 이벤트가 모두 같은 부서 X(미지정 아님)로 들어갔으면 X (다른 부서의 같은 건 1건에 붙은 경우).
9. 도중 오류: IntakeMails ProcessStatus='오류', ProcessNote=오류 내용, Department=<메일부서>(정했으면). (Events 상태는 바꾸지 않는다)
