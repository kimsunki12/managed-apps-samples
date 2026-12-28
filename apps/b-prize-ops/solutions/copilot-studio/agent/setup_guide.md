# ④ 에이전트 설정 가이드 (Copilot Studio)

대상 환경: Copilot Studio 개발 환경 "Sunki Kim" · SharePoint 사이트: Contoso_Demo
준비물: 이 폴더의 `instructions.md`, `dist\*.zip` (스킬 4개), `cos_mock_spec.md`, `test_mails\insert_test_mails.js`

## 0. 규칙 추가 (1분)
`seed_fabrikam_master.js` 를 Contoso_Demo 에서 F12 콘솔로 다시 실행 → 규칙 3개(`REQUIRED_배분요청`, `REQUIRED_COS등록`, `DEFAULT_EVENT_TYPE`)와 구분 '입력검증' 추가. 기존 값은 덮어쓰지 않음.

## 1. 에이전트 만들기
1. Copilot Studio → 만들기 → 에이전트 → **GitHub Copilot harness** 선택
2. 이름: `Fabrikam 경품 이벤트 에이전트`
3. Instructions: `instructions.md` 의 "--- 본문 ---" 아래 붙여넣기
4. 모델: 기본값 (변경 시 한국어 추출 품질 확인)

## 2. 도구 — SharePoint MCP
1. 도구 → 도구 추가 → MCP → **SharePoint** (SharePoint MCP) → 연결 만들기
   - 인증: **최종 사용자 계정** 그대로 둔다. ('공유 계정'은 테넌트 정책상 막혀 있음. 5번의 워크플로가 자기 연결로 에이전트를 부르므로 그 계정 권한으로 실행됨)
2. **도구 권한**: 편집 도구에서 모든 도구를 "항상 허용" 으로 둔다.
3. (선택) 쓰지 않는 도구는 꺼서 실수를 줄인다. 필요한 도구:
   `getSiteByPath`, `listLists`, `listListItems`, `getListItem`, `createListItem`, `updateListItem`, `deleteListItem`,
   `listDocumentLibrariesInSite`, `getFileOrFolderMetadataByUrl`, `getFolderChildren`, `findFileOrFolder`,
   `readSmallTextFile`, `createSmallBinaryFile`, `deleteFileOrFolder`
4. 연결 확인 (테스트 창): `getSiteByPath(hostname=contoso.sharepoint.com, serverRelativePath=teams/Contoso_Demo)로 siteId를 구하고 Theaters 항목 수를 sp_items 없이 세어줘` → 179 (10/1 확인 완료)

> 참고: 지시문에 사이트 위치(hostname, path)가 "환경 설정"으로 들어 있다. 운영 사이트로 옮길 때 그 두 값만 바꾼다.
> SharePoint MCP 는 문서상 프리뷰·레거시 호환 도구다. 이름이 바뀌면 지시문과 SKILL.md 의 도구 이름만 고치면 된다.

## 3. 스킬 업로드
에이전트 → 스킬 → 업로드 → `dist` 폴더의 zip 3개 (zip 루트에 SKILL.md 가 있어야 함 — `build_skills.py` 가 그렇게 만든다. 스킬 수정 시 기존 스킬 삭제 후 다시 업로드)
| zip | 실행 조건 |
|---|---|
| fabrikam-mail-intake | "메일 {ID} 처리" |
| fabrikam-allocation | Status=배분중 (allocate.py 동봉) |
| fabrikam-cos-register | Status=COS등록대기 |


## 4. 도구 — COS Mock
`cos_mock_spec.md` 대로 Workflow `COS_판촉이벤트_등록` 을 만들고 에이전트 도구로 추가.

## 5. 트리거 — 워크플로 4개 (에이전트 자체 트리거는 쓰지 않음)
에이전트 자체 트리거는 사람 없이 돌기 때문에 도구가 '공유 계정'을 요구하는데, 테넌트 정책으로 막혀 실행이 멈춘다.
대신 Copilot Studio → 워크플로(새 디자이너)에서 SharePoint 트리거 → **에이전트 노드**(`Fabrikam 경품 이벤트 에이전트`) 로 부른다.

| 워크플로 | 트리거 (사이트 Contoso_Demo) | 조건 | 에이전트 메시지 |
|---|---|---|---|
| Fabrikam 메일 접수 | 항목이 만들어진 경우 · IntakeMails | — | `메일 @{triggerOutputs()?['body/ID']} 처리` |
| Fabrikam 이벤트 단계 진행 | 항목 또는 파일이 수정될 때 · Events | If/Else, **OR**: 단계 `Value` = 배분중 / COS등록대기 | `이벤트 @{triggerOutputs()?['body/ID']} 처리` |

- 메시지의 ID 는 ⚡ 에서 **ID** 를 고른다 (‘식별자(Identifier)’ 는 파일 경로라 틀림).
- 조건 값은 ⚡ 가 아니라 값 칸에 직접 입력한다.
- 이벤트 단계 진행의 조건이 없으면 에이전트의 수정이 다시 트리거돼 반복 실행된다. 'Else' 는 비워 둔다.
- 에이전트 노드 출력: 텍스트 응답. 실행 결과 요약은 워크플로 실행 기록의 Agent 출력(`result`)에서 볼 수 있다.

**직접 처리 워크플로 2개 (에이전트 없음, GitHub Copilot 워크플로, 스크립트로 정의 저장)**
| 워크플로 | 원본 | 트리거 |
|---|---|---|
| Fabrikam 업무가이드 생성 (W3) | `workflows/gh_graph.py word` | Events 수정 · Status=업무가이드생성중 |
| Fabrikam 경품이미지 수집 (W4) | `workflows/gh_graph.py prize` | Events 수정 · Status=정보입력대기, PrizeImageUrl 없음 |

1. 연결 준비: SharePoint 연결 + **Word Online(Business) 연결** (W3 양식 채우기·PDF 변환). 연결 참조를 `gh_graph.py` 의 `CONFIG["conn"]` 에 넣음
2. Word 양식 `guide_template.docx` 를 `GuideImages/template/` 에 올림. 사이트·라이브러리 민감도 레이블은 **암호화 없는 레이블** 이어야 함 (암호화 레이블이면 양식을 못 읽음)
3. Copilot Studio 에서 빈 워크플로를 만들고, `az login` 후 `python gh_graph.py {word|prize} --workflow-id <Dataverse workflowid>` 로 정의 저장
4. 저장 후 워크플로 끄기 → 켜기 (켜진 상태 확인). 디자이너에서 열어 경고가 없는지 확인
5. 메일 첨부 → 경품이미지가 되려면 메일 수집(Cowork)이 첨부를 **IntakeMails 항목 첨부파일**로 저장해야 함
## 6. 테스트 (앱 만들기 전)
1. Contoso_Demo 에서 `insert_test_mails.js` 실행 → 메일 4건 적재 → T1 4회
2. 확인
   - IntakeMails: 3건 '완료', 1건 '대상아님'(미팅 일정 메일)
   - Events: 3건 (군체 OT / 와일드 씽 포스터 / 와일드 씽 아트카드), 모두 '정보입력대기'
   - 군체 이벤트 MissingFields 에 "확인필요: Quantity (3000 / 2500)" — 병합 확인
3. 앱 대신 SharePoint 에서 직접: 군체 이벤트의 MissingFields 정리, PrizeNo 입력, Status → `배분중`
   → EventSites 17건, Status '배분안검수' (테스트 데이터 기준 3000이면 17곳)
4. Status → `COS등록대기` → COSEventNo `MOCK-…`, 이어서 W3 가 GuideImages 에 .docx·PDF (Word 양식, 약 20초), Status '업무가이드검수'
   - 경품이미지: 메일 항목에 이미지 첨부가 있으면 `GuideImages/prize` 에 저장되고 PDF 의 특전이미지에 표시, 없으면 MissingFields 에 '경품이미지'
5. 일부러 오류: AllocationRules 의 `ALLOC_UNIT` 제목을 바꾸고 배분중 → Status '오류', LastError 에 규칙 누락 문구 → 원복 후 Status 를 '배분중' 으로 되돌려 재시도
6. MCP 전환 후 꼭 볼 것
   - 날짜가 하루 밀리지 않았는지 (Events.StartDate ↔ COS payload ↔ 업무가이드 PDF)
   - EventSites / ActivityLog 의 `EventId`(숫자) 가 채워졌는지


## 문제 해결: 에이전트가 도구를 못 씀
증상: 워크플로 실행은 '성공'인데 Status 가 안 바뀌고, Agent 노드 결과에 "SharePoint 도구가 없다"고 나옴. 미리보기(Preview)에서는 `BotDefinitionOverride has unresolved references: 1 missing flow(s), 1 missing connection reference(s)` 오류.
- 원인: 도구 구성요소와 실제 연결·워크플로 사이의 연결고리(Dataverse 관계)가 빠짐. 이러면 에이전트가 도구를 전부 빼고 실행한다.
- 확인: `botcomponents(<도구 id>)/botcomponent_connectionreference`, `.../botcomponent_workflow` 가 비어 있으면 이 경우
- 조치: 아래 두 개를 `$ref` 로 연결한 뒤 게시
  - SharePoint MCP 도구 → 연결 참조 `…cr.shared_workiqsharepoint…` (`botcomponent_connectionreference`)
  - `cos_register_event` 도구 → 워크플로 `COS_판촉이벤트_등록` (`botcomponent_workflow`)
- 도구 편집 화면에서 연결이 "Not connected" 이면 기존 SharePoint MCP 연결을 다시 선택한다.

## 로컬 검증 (코드 수정 시)
```
$env:PYTHONIOENCODING='utf-8'
python engine\test_allocate.py      # 엔진
python agent\build_skills.py        # allocate.py 를 스킬로 복사 + zip
python agent\test_skills.py         # 스킬 스크립트 (SharePoint 응답 모양 입력)
```
allocate.py 원본은 `engine\` 한 곳뿐. 스킬 폴더의 사본은 빌드 때 덮어써진다.
