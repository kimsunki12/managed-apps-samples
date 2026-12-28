# 추출 필드 참고

배급사 표준 메일 양식 (Fabrikam 기획서 '배급사 이메일 템플릿'): 영화명 / 경품내용 / 진행기간 / 수량 / 배송사 / 연락처 / 회수·폐기
실제 메일은 양식을 지키지 않는 경우가 많다. 표, 문장, 첨부 설명 어디에 있든 의미로 찾는다.

| Events 컬럼 | 의미 | 메일 표현 예 | 형식 |
|---|---|---|---|
| MovieTitle | 영화명 | 영화명, 작품명, 『군체』 | 문자열 (괄호·따옴표 제거) |
| PrizeName | 경품명 | 경품내용, 특전, 굿즈, 포스터, 아트카드 | 문자열. 주차별로 경품이 다르면 이벤트를 나눈다 |
| StartDate / EndDate | 증정 기간 | 진행기간, 증정기간, 10/1(수)~10/7(화) | yyyy-MM-dd. 하루짜리면 둘 다 같은 날 |
| Quantity | 총 수량 | 수량, 총 3,000매, 3천개 | 정수 |
| Distributor | 배급사 | 서명, 발신 회사명 | 문자열 |
| Shipper | 배송사·연락처 | 배송사, 택배, 담당자 연락처 | "배송사 / 이름 010-…" 한 줄 |
| RemainingItem | 잔여 경품 처리 | 회수, 반납, 행랑, 폐기, 자체 폐기 | '자체 폐기', '회수(행랑발송)', '회수(배급사 회수)' 중 하나. 메일에 '행랑'이 있으면 '회수(행랑발송)', 그 밖의 회수·반납은 '회수(배급사 회수)', 폐기는 '자체 폐기' |
| EventType | 이벤트 유형 | Fabrikam 단독, 단독 개봉 → 단독개봉 | '전사대상' 또는 '단독개봉' |
| SpecialFormat | 특별관 포맷 | IMAX 포스터, 4DX 특전, 스크린X 아트카드 | 'IMAX', '4DX', 'ULTRA 4DX', 'SCREENX', '기타'. `intake_dept.py special` 결과를 쓴다. 일반 경품이면 비운다 |

## 시스템이 정하는 값 (메일에서 뽑지 않음)
| 컬럼 | 정하는 방법 |
|---|---|
| Department (Events, IntakeMails) | `intake_dept.py route`(메일함 → DeptMembers.MemberEmail) 와 경품별 특별관 여부. 값: '콘텐츠운영', 'IMC', '미지정' |
| EventKey | `intake_dept.py match` 의 `key`. 형식 `부서|정규화(MovieTitle)|StartDate|정규화(PrizeName)` |
| IntakeSource | 메일로 만든 건은 '메일' |
| CorrectionPending | 예/아니요. 정정·확인 항목 중 '대기' 가 있으면 예 (`match` 의 `correctionPending`). 앱은 예인 동안 승인을 막는다 |
| CorrectionNote | 여러 줄 텍스트, JSON 배열 (`match` 의 `correctionNote` 를 그대로). 항목: `{"field","before","after","mailId","receivedAt","subject","status":"대기\|반영\|무시\|확인","ask"?,"by"?,"at"?}`. `field` 가 없는 항목은 확인 질문(`ask`)만 있는 항목. 앱이 [정정 반영]·[무시] 결과로 status 를 바꾼다 |

정정 항목에 쓰는 field 이름은 위 Events 컬럼 내부 이름 그대로 (Quantity, StartDate, EndDate, PrizeName …).
CorrectionPending·CorrectionNote 칼럼이 아직 없으면 `match` 의 `fallback` 줄을 MissingFields 에 넣는다 (SKILL 7-2).

## 특별관 단어 (`intake_dept.py special`, Fabrikam 확인 필요)
| 단어 (대소문자·띄어쓰기 무시) | SpecialFormat |
|---|---|
| ULTRA 4DX, 울트라4DX | ULTRA 4DX |
| SCREENX, 스크린X, 스크린엑스 | SCREENX |
| IMAX, 아이맥스 | IMAX |
| 4DX, 포디엑스 | 4DX |
| 특별관 | (포맷 모름 → 비우고 MissingFields 에 "SpecialFormat") |

- 특별관 경품 → IMC, 일반 경품 → 콘텐츠운영 (한 메일에 둘이 섞였을 때 경품별로 나누는 기준).
- 경품명이 아니라 상영 안내 문장(예: "IMAX 포함 전 포맷 상영")에만 단어가 나오면 그 경품의 특별관 여부로 보지 않는다. `special --text` 에는 그 경품을 설명한 문장만 넣는다.

추출하지 않는 값 (실무자 입력 또는 시스템): PrizeNo, MaxPerCustomer, MaxPerCustomerDaily, CertClub, UntilExhausted, PrizeImageUrl, Assignee, Assignees, COSEventNo, CosChrgrEmpId.

특별 상영회차(GV·무대인사 등 극장·회차가 지정된 메일)는 현재 범위 밖으로 가정한다 → '대상아님' (Fabrikam 확인 필요).
