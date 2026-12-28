---
name: fabrikam-cos-register
description: 승인된 Fabrikam 경품 이벤트를 내부 전산(COS)에 등록한다. Events 항목의 Status가 'COS등록대기'일 때 사용한다.
---

# COS 등록 (S3)

입력: Events 항목 ID

## 원칙
- COS 호출은 **`cos_register_event` 도구 1회**로만 한다. 이 도구는 Fabrikam COS DEV API 를 실제로 부른다. DEV 에 만든 이벤트는 지울 수 없으므로 **결과가 실패여도 같은 실행에서 다시 부르지 않는다.**
- COS 극장번호는 Theaters 의 `FabrikamSiteNo` 만 쓴다. 앱 극장코드(SiteCode)를 대신 넣거나 앞자리 0 을 붙이지 않는다. 극장번호가 빈 극장이 하나라도 있으면 도구가 API 를 부르지 않고 ok=false 와 "COS 극장번호 없는 극장 N곳: …" 을 돌려준다 (7번 오류로 처리).
- 기본값은 AllocationRules 의 `COS_` 로 시작하는 규칙에서만 가져온다. 값을 지어내지 않는다.
- 규칙은 **부서별로 두 벌**(콘텐츠운영, IMC)이다. 항상 이벤트의 `Department` 조건과 `--unique Title` 을 붙여 읽는다. Department 가 '미지정'이거나 비어 있으면 7번 오류 ("부서 미지정: 부서를 먼저 정해 주세요").
- COS 담당자 ID 는 **event 의 `CosChrgrEmpId`**(앱이 COS 등록 승인 때 주 담당자 월드ID 또는 공용 ID 를 넣음)를 먼저 쓴다. 비어 있으면 주 담당자(Assignee)의 Fabrikam 월드ID(DeptMembers.FabrikamEmpId), 그것도 없으면 **공용 ID `ab0000`** (Fabrikam 확정: 월드ID 없는 담당자는 공용 ID 로 등록). 메일 주소나 이름을 대신 넣지 않는다.
- **대상영화는 `Excluded` 가 아닌 행만** 보낸다 (담당자가 화면에서 체크 해제한 상품, 특별관 건의 다른 포맷 상품은 Excluded=true).
- **정정 대기 건은 등록하지 않는다.** event 의 `CorrectionPending` 이 참(true·"true"·"예")이면 7번 오류. 칼럼이 없거나 비어 있으면 통과.
- **얼터(EventType='얼터')**: 배분 단계를 건너뛰므로 EventSites 가 없다. 대상 극장(sites)이 없으면 COS 에 보내지 않는다 (COS API 는 대상극장이 필수). 극장 목록·극장별 수량·얼터용 COS 코드를 지어내지 않는다 (4번 얼터 분기).

## 절차
(SharePoint 읽기·쓰기 방법은 지시문의 "SharePoint 접근" 을 따른다.)
1. Events {ID} 를 `getListItem` 으로 조회해 `event.json` 저장. Status 가 'COS등록대기' 가 아니면 종료. event 의 `Department` 를 확인한다 (아래 `<부서>`).
   `CorrectionPending` 이 참이면 7번 오류: LastError="[COS] 정정 메일 확인 전: 처리 화면에서 [정정 반영] 또는 [무시] 후 다시 시도해 주세요".
2. 즉시 Status='COS등록중' 으로 수정 (잠금. 중복 실행 방지).
3. AllocationRules 전체를 `rules.json` 으로 저장하고, 그 부서의 `REQUIRED_COS등록` 컬럼이 모두 채워졌는지 확인. 비었으면 7번 오류.
   ```
   python3 scripts/sp_items.py rules.json --where Department=<부서> --where Title=REQUIRED_COS등록 --unique Title --select Title,RuleValue
   ```
4. EventSites·EventMovies 전체를 읽어 저장한 뒤 거른다:
   ```
   python3 scripts/sp_items.py eventsites*.json --where EventId={ID} --where FinalQty>0 --sort Rank --out sites.json
   python3 scripts/sp_items.py theaters_p*.json --out theaters.json
   python3 scripts/cos_site_no.py sites.json theaters.json --out sites.json
   python3 scripts/sp_items.py eventmovies*.json --where EventId={ID} --where Excluded!=true --out movies.json
   python3 scripts/sp_items.py rules.json --where Department=<부서> --where RuleGroup=COS기본값 --unique Title --select Title,RuleValue --out cosdefaults.json
   python3 scripts/sp_items.py event.json --out event_flat.json
   ```
   (`theaters_p1.json …` 는 Theaters 리스트 전체. 179건 내외이므로 nextPageCursor 끝까지 읽는다. `cos_site_no.py` 가 극장마다 `FabrikamSiteNo` 를 붙이고 "번호 없음 N곳" 을 알려 준다. 번호가 없어도 여기서 멈추지 않고 5번으로 넘긴다)
   sites.json 이 0건이거나 `--unique` 가 "2건 이상" 오류를 내면 7번 오류.
   - **얼터 분기**: event 의 `EventType` 이 '얼터' 이고 sites.json 이 0건이면 COS 를 부르지 않고 7번 오류로 멈춘다. 이때 LastError="[COS] 얼터 진행 극장 없음: 얼터 극장 목록 기준 미정 · 유형을 바꿔 배분하거나 COS에 직접 등록해 주세요", ActivityLog 의 FromStatus='정보입력대기' 로 남긴다 (앱 [다시 시도] 가 같은 COS 오류를 되풀이하지 않고 정보 입력 단계로 돌아가게).
     얼터라도 EventSites 에 FinalQty>0 행이 있으면 (담당자가 극장을 지정한 경우) 아래 5번을 그대로 진행한다.
   - 담당자 이메일: event 의 `AssigneeLookupId` 가 있으면, `listLists` 결과에 'User Information List' 가 있을 때 그 항목을 `getListItem` 으로 읽어 `EMail` 을 쓴다.
   - **COS 담당자 ID** (아래 `<담당자ID>`): 다음 순서로 처음 나온 값.
     1. event 의 `CosChrgrEmpId` (앞뒤 공백 제거)
     2. DeptMembers 의 주 담당자 FabrikamEmpId: DeptMembers 전체를 `deptmembers.json` 으로 저장하고, 위 이메일을 **소문자로 바꿔** 찾는다.
        ```
        python3 scripts/sp_items.py deptmembers*.json --where MemberEmail=<소문자 이메일> --where IsActive=true --select Title,MemberEmail,FabrikamEmpId
        ```
     3. 공용 ID `ab0000`
     담당자 ID 가 없다는 이유로 오류를 내지 않는다. 3번(공용 ID)을 썼으면 `<공용>`=예.
5. 아래 JSON 을 만들어 **문자열로** `cos_register_event` 도구의 `Payload`(text) 입력에 넘긴다. 값은 4번에서 만든 파일(KST 날짜)에서 가져온다.
   ```json
   {
     "event": {
       "name": "<Title>", "onlineName": "<Title>", "onlineVisible": false,
       "startDate": "<StartDate>", "endDate": "<EndDate>", "untilExhausted": <UntilExhausted>,
       "description": "<Title>", "prizeImageUrl": "<PrizeImageUrl>", "assignee": "<Assignee 이메일>",
       "assigneeEmpId": "<담당자ID>"
     },
     "prize": {
       "name": "<PrizeName>", "prizeNo": "<PrizeNo>", "remainingItem": "<잔여 처리 코드>",
       "certClub": "<CertClub>", "maxPerCustomer": null, "maxPerCustomerDaily": null,
       "description": "<PrizeDesc>", "customerNotice": "<CustomerNotice>",
       "defaults": { "<COS_ 를 뗀 규칙키>": "<RuleValue>", "...": "..." }
     },
     "sites":  [ { "no": 1, "siteCode": "<SiteCode>", "name": "<Title>", "start": "<StartDate>", "end": "<EndDate>",
                   "initialQty": <FinalQty>, "dailyMaxQty": <FinalQty>, "firstCome": "<FirstCome ? Y : N>",
                   "fabrikamSiteNo": "<FabrikamSiteNo>" } ],
     "movies": [ { "movieCode": "<MovieCode>", "name": "<Title>", "formatCode": "<FormatCode>",
                   "kind": "<MovieKind>", "category": "<Category>", "releaseDate": "<ReleaseDate>" } ]
   }
   ```
   (초기지급수량 = 일최대지급수량 = FinalQty : Fabrikam 필드정의서 규칙. `assigneeEmpId` 는 COS API 의 담당자 ID `evntChrgrID` 로 들어간다. 월드ID는 받은 그대로 문자열로 보낸다. movies 는 movies.json 그대로 (0건이면 빈 배열))
   (`<잔여 처리 코드>` 는 COS 잔여경품 처리방법 코드 `remnFrgiftProcMthCd`: RemainingItem 이 '자체 폐기'면 "01", '회수(행랑발송)'이면 "02", '회수(배급사 회수)'이면 "03". 예전 값 '폐기'는 "01", '회수'는 "03". 비어 있으면 "03")
   (고객별 최대 지급·고객별 일 최대 지급은 COS 에서도 넣지 않는 칸이라 항상 null 로 보낸다 (Fabrikam 12/01 요청). Events 에 값이 남아 있어도 쓰지 않는다)
6. 도구 출력은 ok("true"/"false"), eventno(COS 이벤트번호), message 세 가지다. ok 가 true 이고 eventno 가 있으면 성공. 아니면 7번.
   성공 시 Events {ID} 를 한 번에 수정: COSEventNo=응답 이벤트 번호, CosChrgrEmpId=보낸 <담당자ID>, Status='업무가이드생성중', LastError 비움.
   ActivityLog: Title='COS 등록', EventId={ID}, Department=<부서>, FromStatus='COS등록대기', ToStatus='업무가이드생성중', Detail="COS #번호, 극장 N개, 합계 X, 대상영화 M개(제외 K개), 담당 월드ID <담당자ID>" (`<공용>`=예면 "담당 공용 ID ab0000"). K = EventId={ID} 인 EventMovies 중 Excluded=true 행 수.
7. 오류: Status='오류', LastError="[COS] " + 도구의 message (도구를 부르기 전 멈춘 경우는 위에 적은 사유). 응답이 담당자·임직원 확인 오류면 사유를 "월드ID 확인 필요: <응답 문구>" 로 적는다. ActivityLog 에 EventId={ID}, Department=<부서>, FromStatus='COS등록대기' (얼터 극장 없음만 '정보입력대기'), ToStatus='오류' (앱의 '재시도'는 마지막 오류 로그의 FromStatus 로 되돌린다).
