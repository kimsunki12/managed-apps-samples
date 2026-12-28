---
name: contoso-processing
description: Contoso 인증제 실행 한 건의 원본을 검증·채점하고 AI 진단 초안과 결과 파일을 저장한다.
---

# 인증제 원본 처리

입력: `runId`, `workflowClaimed=true`. 명령은 이 스킬 폴더 기준으로 `python3`를 사용한다.
사이트: `contoso.sharepoint.com/sites/Contoso_Demo`.
원본·결과 폴더: `CONTOSO_Files` 라이브러리의 `CONTOSO/{batchKey}/{runId}`.
SharePoint 쓰기의 fields는 실제 도구 스키마의 `[{Key, Value}]`이며 열 내부 이름을 쓴다.
Update list item에는 방금 읽은 항목의 실제 etag를 반드시 전달한다. `*`나 생략은 금지이며 충돌하면 덮어쓰지 않고 중단한다.

## 절차

1. **요청 확인**
   - getSiteByPath·listLists로 실제 사이트·목록 ID를 찾는다.
   - CONTOSO_Runs에서 Title=runId인 최신 항목을 읽고 BatchKey를 확인한다.
   - Workflow가 선점한 Running / Step 1이고, 해당 회차의 PendingRunId가 runId일 때만 처리한다.
   - 취소·실패·완료 상태, 다른 회차, 중복 항목은 처리하지 않는다.

2. **원본 읽기**
   - [원본 취득 방법](references/source-download.md)에 따라 실제 바이트를 가져와 해시 검증한다.
   - **원본 읽기 규칙(원본 그대로 요청)**: 원본은 파일마다 읽지 않는다. 실행 폴더의 `_transport` 조각(`_contoso_sources_0001.zip.part.bin`부터)만 조각당 `fetch_blob` 1회로 읽고, 읽은 즉시 `bundle-outputs.json`에 그 조각의 응답 파일 경로를 기록한다. **응답이 파일 경로로 오지 않고 대화에 그대로 나오면 읽은 것으로 치지 않는다** — 그 내용을 옮겨 적거나 줄이지 말고, 다시 시도하지도 말고, 즉시 `[SOURCE_READ_FAILED]`로 「오류·취소」 절의 오류 처리를 한다(`_transport`가 없거나 조각이 없을 때도 같다). 같은 호출을 거듭하지 않는다. 자세한 규칙은 source-download.md의 「원본 그대로 요청」 절이다.
   - SourceManifest 경로에 `/CONTOSO/원천/`이 있으면(원본 그대로 요청) 같은 문서의 「원본 그대로 요청」 절에 따라 `scripts/convert_sources.py --bundle-outputs`로 변환하고 이 절과 3절의 `scripts/process_inputs.py` 입력을 그 결과로 쓴다. 회차 키와 시험일은 사람이 입력하지 않았어도 된다: 변환 스크립트가 파일 이름(연도 · 차수 · 분야)과 결과 파일의 시작시간으로 스스로 정하고, 요청에 회차 키가 있으면 맞는지 대조만 한다. 3절의 `<batchKey>`는 요청의 BatchKey가 아니라 변환 결과의 `batchKey`를 쓴다. 변환이 실패하면(연도·분야가 하나로 정해지지 않음, 파일 이름과 시험일이 맞지 않음 등) 3절로 가지 말고 「오류·취소」 절의 오류 처리를 한다(회차 키는 다시 쓸 수 있다).
   - 성공하면 CONTOSO_ValidationLogs에 Stage=1, Severity=Info, Code=SOURCE_FILES_VERIFIED를 기록한다.

3. **추출·검증·채점**
   ```
   python3 scripts/process_inputs.py --input-dir inputs --source-manifest source-manifest.json --batch-key <batchKey> --run-id <runId> --output normalized.json --compact-output
   ```
   - 코드가 실패하면 오류 처리한다. 점수·등급·이력·자격증 수치를 직접 만들거나 고치지 않는다.
   - 업로드에 contoso-rules.json이 있으면 코드가 그 규칙(가중치·등급 하한·가산점·유지 기간)과 규칙 버전을 적용한다. 없으면 운영 기준표를 쓴다.
   - 총점 불일치·바이브 기록 누락은 중단하지 않고 해당 응시자의 review.reasons에 기록된다. 이 값을 고치거나 지우지 않는다.
   - normalized.json에 선택 키 `warnings`·`notTaken`이 있으면 아래 「선택 결과 키」 절의 방식으로 다룬다. 없으면 그대로 진행한다.
   - 성공하면 Stage=3, Severity=Info, Code=DETERMINISTIC_PROCESSING_COMPLETED와 실제 건수(응시자 수, `notTaken`이 있으면 reason별 건수)를 기록한다.
   - `warnings`가 있으면 항목마다 Stage=3, Severity=Warning, Code=그 항목의 `code`, Detail=`message`와 건수(`count`)를 더 기록한다. Title은 `runId:경고코드`다. 경고는 처리를 멈추지 않는다.

4. **AI 진단 작성**
   - normalized.json의 diagnosticEvidence(문항 응답·해설)와 candidates의 finalGrade·nextGradeName·targetGrade·targetAchieved·yearlyTrend·skills를 읽는다.
   - diagnostics.json 배열에 employeeId, summary(성장 가이드), strengths, weaknesses, skills를 작성한다. skills는 title, comment, evidenceQuestionKeys이며 근거는 그 사람·그 스킬의 문항만 사용한다.
   - 글자 수는 공백 포함·`**` 제외다. 핵심 요약(strengths·weaknesses 각 0~2개, 아래 규칙으로 정한 개수)은 항목마다 2문장·80~115자, 스킬 코멘트는 3문장(그 스킬 문항을 모두 맞혔거나 모두 놓쳤으면 2문장)·110~180자, 성장 가이드는 3문장·220~300자다.
   - 공통: 격려하는 존댓말로 쓰고 "~로 보입니다·~기대됩니다"처럼 단정하지 않는다. 미흡·부족·취약·못함·실패("취약점"도)는 쓰지 않는다.
     자격증·가점, 점수 산식, 타인 비교·순위, 난이도, 사내 교육과정명, 문항 내용(지문·보기·정답), 바이브코딩 결과, [예비] 문항도 쓰지 않는다(바이브코딩 대상자도 구성은 같다). 문제 제목·구성요소명은 인용하지 않고 풀어 쓴다.
   - 핵심 요약: 항목마다 핵심스킬 하나, 첫 문장에 그 스킬 이름을 쓴다(진단문장 가이드 v13 + Contoso 11/9 요청 2_결과지 6번). 잘한 점은 스킬이 2개 이상이면 늘 2개이고 강점(득점/배점 75% 이상) → 보완(50~75%) → 집중 보완(50% 미만) 순으로 채운다. 같은 단계에서는 rate 높은 순, 같으면 맞힌 문항 수(correctCount) 많은 순이다. 강점이 아닌 스킬로 채운 잘한 점은 맞힌 문항이 다룬 범위만 근거로 "○○ 영역에서는 ~은 갖추고 계십니다 / ~의 기본은 이해하고 계십니다"로 쓰고, 탄탄·빈틈없음·뛰어남·강점·비교적 안정적 같은 강점 표현과 "~이 없습니다" 같은 부재·부정 문장은 쓰지 않는다. 보완할 점은 잘한 점에 쓰지 않은 스킬 가운데 강점이 아닌 스킬을 놓친 점수(max−earned) 큰 순(같으면 rate 낮은 순)으로 최대 2개다. 강점이 아닌 스킬이 모자라면 남은 강점 스킬로 채우되 "○○은 강점이지만 더 다지면 좋을 영역입니다"로 낮춰 쓴다. 한 스킬은 잘한 점과 보완할 점 중 한쪽에만 쓴다. 검증기가 개수(ITEM_COUNT)와 스킬(HIGHLIGHT_SKILL·HIGHLIGHT_CONFLICT)과 강점 표현(HIGHLIGHT_OVERPRAISE)을 점검하고, 맞힌 문항이 없는 스킬이 잘한 점에 들어가면 검수 대상(HIGHLIGHT_NO_EVIDENCE)으로 남긴다.
     첫 문장(30자 안팎)은 "○○ 영역이 가장 탄탄합니다 / ○○ 영역도 탄탄합니다(강점 스킬만) / ○○ 영역이 가장 먼저 보완할 영역입니다 / ○○ 영역도 함께 보완할 영역입니다"다. 둘째 문장(60~75자)은 할 줄 아는 것·더 채울 것을 쉬운 말 한 구절로 묶어 업무 의미로 맺는다. 숫자·문항 수·기술 용어·연습 방법은 쓰지 않는다.
   - 스킬 코멘트(문장당 85자 이내): ① 맞힌 내용 ② 놓친 내용 ③ 놓친 내용에 이어지는 실무 행동 하나("~이 필요합니다·~해 보시기를 권합니다"). 모두 맞혔으면 ①(모두 정확히 이해)과 ③(넓혀 볼 역할 권고)만 쓴다. 모두 놓쳤으면 ①「~을 다루는 문항은 이번에 새로 다져 갈 부분으로 보입니다」와 ③(쉬운 첫걸음, "~부터 차례로 정리할 필요가 있습니다")만 쓴다.
     사실만 담백하게("~1문항을 놓치셨습니다") 쓴다. 정답률·%·분수·점수, 총평, 다른 스킬·등급, 결과를 약속하는 문구, 한 문항으로 영역 전체를 일반화하는 표현은 쓰지 않는다("N문항"은 쓸 수 있다).
     ①②의 내용은 normalized.json의 `skillDefinitions[트랙]`에서 그 스킬의 구성요소(name·note·description)를 읽고, 문항이 다룬 내용을 그 설명에 맞춰 풀어 쓴다(기술 용어는 1~2개까지). 구성요소 이름·문제 제목·문항 키는 인용하지 않는다. `skillDefinitions`가 없으면 `diagnosticEvidence`만으로 쓴다.
   - 성장 가이드(문장당 100자 이내, 점수·남은 점수·문항 수 등 숫자는 하나도 쓰지 않는다):
     ① 현재 등급(finalGrade이며 effectiveGrade가 아님)과 직급 Target 달성 여부. 직급 Target은 직접 계산하지 않고 candidate의 `targetGrade`·`targetAchieved`를 그대로 따른다(코드가 리더·직급으로 이미 계산했다).
        `targetAchieved`가 true이면 "직급의 Target 등급을 이미 달성하셨으며"처럼 달성했다고 쓴다. 달성이면 Target 등급을 「눈앞」·「앞두」라고 쓰지 않는다(다음 목표 등급은 ②에서 따로 쓴다).
        달성이든 아니든 `targetGrade`와 다른 등급을 Target 등급이라고 쓰지 않는다(예: Target이 Basic이면 "Target 등급인 Advanced"는 틀린 문장이다).
        false이면 달성했다고 쓰지 않는다. `targetGrade`가 nextGradeName과 같으면 "직급의 Target 등급인 ○○을 눈앞에 두고 있으며"라고 쓰고, Target이 다음 목표 등급보다 높으면(예: 현재 무등급인데 Target이 Advanced) 「눈앞」도 쓰지 않고 "직급의 Target 등급인 ○○을 향해 차근차근 나아가고 계시며"라고 쓴다.
        Target 등급 이름에는 `**`를 붙이지 않는다. 두 값이 candidate에 없으면 Target은 언급하지 않는다.
        전년 대비는 yearlyTrend의 직전 기록과 견주어 오름·유지·내림만 쓰고 직전 기록이 없으면 생략한다.
     ② 핵심 요약의 잘한 점 역량을 바탕으로 보완할 점(스킬명까지만)를 채우면 다음 목표 등급(nextGradeName)에 도달할 수 있다는 방향.
     ③ Expert까지의 성장 전망과 전문가로서 할 수 있는 일 한 구절. Tech Master 이후·전문위원, 구성요소·기술 용어, 등급 정의 문구는 쓰지 않는다.
     현재·목표 등급은 `**Advanced 등급**`·`**무등급**`처럼 `**…**`로 한 번씩 감싼다(목표가 Basic·Advanced이면 ③의 `**Expert 등급**`도 가능). 현재가 Expert이면 목표가 없으니 현재 등급만 감싼다. 그 밖의 `**`는 쓰지 않는다.
   - 예시(공백 포함 글자 수):
     - 보완할 점(94자): 시스템 보안 영역이 가장 먼저 보완할 영역입니다. 기본 원칙은 갖추고 계셔서, 실제 운영 환경에서의 위험 판단까지 더하시면 현업 대응력이 한층 높아질 것으로 기대됩니다.
     - 스킬 코멘트(115자): 기본 조회와 GROUP BY 집계는 정확히 이해하고 계십니다. 여러 테이블을 연결한 뒤 집계하는 조인 1문항을 놓치셨습니다. ERD의 PK·FK 연결을 먼저 따라가 본 뒤 쿼리를 작성하는 연습이 필요합니다.
     - 성장 가이드(239자): 현재 **Advanced 등급**으로 직급의 Target 등급을 이미 달성하셨고, 지난해보다 한 단계 올라선 안정적인 흐름을 보이고 계십니다. 강점인 데이터 역량을 바탕으로 보완이 필요한 네트워크 보안과 시스템 보안을 채워 나가신다면, 다음 목표인 **Expert 등급**에 충분히 도달하실 수 있습니다. Expert 등급에 오르시면 분야 전문가로서 프로젝트의 핵심 기술 판단을 이끌고, 후배 구성원의 성장까지 함께 도우실 수 있을 것입니다.
   ```
   python3 scripts/validate_diagnostics.py --normalized normalized.json --diagnostics diagnostics.json --output reviewed-draft.json
   ```
   - 표준 출력의 `textCheck.count`가 0이 아니면 `textCheck.targets`의 employeeId와 flags(field·code)가 가리키는 응시자·항목만 다시 써서 같은 명령으로 재검증한다.
     최대 2회이며(목록은 50명까지라 나머지는 재검증 때 나온다), 그래도 남으면 그대로 다음 단계로 진행한다. 규칙을 어긴 응시자는 배치를 멈추지 않고 사람 검수 대상이 된다.

5. **두 결과 파일 저장·확인**
   - 최신 Run과 Batch를 다시 읽는다. Running과 현재 PendingRunId가 아니면 결과를 저장하거나 상태를 바꾸지 않고 종료한다.
   - 실행 폴더에 normalized.json과 diagnostics.json **전체 내용**을 Create small text file로 신규 저장한다.
   - 여섯 업무 목록에 행을 만들지 않는다. 기존 원본·결과 파일을 덮어쓰지 않는다.
   - Read small text file로 두 파일을 실제 재조회해 remote-normalized.json과 remote-diagnostics.json으로 저장한다.
     도구가 응답을 파일로 저장하면 그 실제 파일을 사용한다. 쓰기 입력을 조회 응답으로 대신하지 않는다.
   - **업로드·되읽기 실패 규칙(거짓 완료 금지)**: 저장하지 못했거나(도구 오류·크기·토큰 한도 초과 포함) 되읽은 응답이 파일로 오지 않았거나 `verify_artifacts.py`가 실패하면, 로컬 파일을 저장된 것처럼 쓰거나 「로컬 검증으로 대체」하지 않는다. `publication.json`을 만들지 않고 Run 행의 Step·ResultStorageVersion·ResultCount를 쓰지 않으며 `PREPARED_ARTIFACTS_VERIFIED`도 기록하지 않는다. Stage=4, Severity=Error, Code=`RESULT_UPLOAD_FAILED`와 어느 파일이 왜 실패했는지를 기록하고 「오류·취소」 절의 오류 처리를 한다(RunError는 `[RESULT_UPLOAD_FAILED] …`).
   ```
   python3 scripts/verify_artifacts.py --normalized normalized.json --diagnostics diagnostics.json --stored-normalized remote-normalized.json --stored-diagnostics remote-diagnostics.json --run-id <runId> --batch-key <batchKey> --output publication.json
   ```
   - 검증 성공 후 최신 Run을 다시 읽고 여전히 Running일 때만 publication.json의 Step, ResultStorageVersion, ResultCount, RunError를 해당 Run에 함께 기록한다.
     검수 대상(데이터 이상·진단 문장 점검 실패)이 100건을 넘으면 코드가 Step=5와 `[REVIEW_LIMIT_EXCEEDED]` RunError를 돌려준다. 그대로 기록하고 Workflow가 보류 처리하도록 둔다.
   - Stage=4, Severity=Info, Code=PREPARED_ARTIFACTS_VERIFIED를 기록한다.
   - "결과 파일 저장·검증 완료, Workflow 공개 대기"로 종료한다.
     normalized.json에 `warnings`가 있으면 이 문구 뒤에 코드별 건수를 한 줄로 덧붙이고(예: `경고: VIBE_ROW_IGNORED 2건`), `notTaken`이 있으면 미응시자 건수(NOT_APPLIED·NO_RESULT)도 적는다. 이메일·성명은 쓰지 않는다.
     AwaitingReview·Step 4·ActiveRunId·PendingRunId는 Workflow가 조건부 갱신한다.

## 선택 결과 키: `warnings` · `notTaken`

normalized.json 최상위의 선택 키다. 알릴 내용이 있을 때만 생기고 없으면 키 자체가 없다. 고치거나 지우거나 직접 만들지 않는다.

- `warnings`: 배열이며 항목은 `code`·`message`·`count`다. 같은 코드는 한 항목에 건수를 합쳐 담는다. status·점수·등급은 경고와 무관하게 그대로이며 경고만으로 멈추거나 실패 처리하지 않는다.
- `notTaken`: 이번 회차에 응시 결과가 없는 사람 목록이다. 항목은 `email`·`name`·`dept`·`rank`·`track`·`leader`·`reason` 7개 키다. `reason`은 `NOT_APPLIED`(신청하지 않음, 신청정보 파일의 선택 시트 `NotApplied`에 있는 사람) 또는 `NO_RESULT`(신청했으나 응시 결과가 없음)다. 응시자(candidates)가 아니므로 diagnostics.json에 넣지 않고 진단도 쓰지 않는다. 이메일·성명이 들어 있으니 기록과 종료 문구에는 건수만 쓴다.
- `NotApplied` 시트는 선택이다. `이메일`·`성명` 열이 필수이고 `부서`·`직급`·`직무분야`·`리더여부`는 비어도 된다. 헤더 행은 있어야 하고, 시트가 있으면 운영 기준표 ExpectedRows에 행 수를 등재한다(등재하지 않으면 경고만 나오고 행 수는 확인하지 않는다. 등재했는데 시트가 없으면 `MISSING_SOURCE`로 중단된다).

경고 코드:

| 코드 | 뜻 | `count` |
|---|---|---|
| `APPLICANT_WITHOUT_RESULT` | 신청정보에는 있으나 응시 결과가 없어 채점하지 않고 `NO_RESULT`로 내보낸 신청자가 있다 | 사람 수 |
| `NOT_APPLIED_OVERLAP` | `NotApplied` 시트의 이메일이 신청정보나 응시자에도 있어 그 행은 `notTaken`에 넣지 않았다 | 행 수 |
| `NOT_APPLIED_UNREGISTERED` | `NotApplied` 시트가 운영 기준표 ExpectedRows에 없어 행 수를 확인하지 못했다. 있는 행은 읽었다 | 1 |
| `TRACK_WITHOUT_PARTICIPANTS` | 직무 기준(Tracks)에 있으나 응시자가 한 명도 없는 직무분야가 있다. 그 분야의 결과는 만들어지지 않는다 | 분야 수 |
| `VIBE_ROW_IGNORED` | 바이브 비대상 직무분야 신청자의 바이브 행을 무시했다(바이브를 반영하지 않는 연도는 모든 바이브 행). 점수에는 영향이 없다 | 무시한 행 수 |
| `VIBE_OFF_YEAR` | 바이브코딩을 반영하지 않는 연도(2026, Contoso 결정)인데 운영 기준표·점수 규칙에 바이브 설정(바이브대상·본진단 가중치 0.8 등)이 남아 있어 무시하고 모든 직무를 본진단 100%로 계산했다. 멈추지 않는다 | 그런 직무분야 수 |
| `SPARE_QUESTION_SKIPPED` | 제목이 `[예비]`로 시작하는 문항(Word 표·응답 행)을 채점에서 제외했다 | 건너뛴 표와 응답 행의 합 |
| `ROUNDING_SETTING_OVERRIDDEN` | 기준표의 rounding=ROUND_HALF_UP은 쓰이지 않는다(중간 점수는 버림, 최종점수만 소수 첫째 자리 반올림 · J113). 그 설정이었다면 점수나 등급이 달라질 응시자가 있다 | 그런 응시자 수 |
| `SKILL_BANDS_NONSTANDARD` | 운영 기준표의 스킬 진단 구간(`skill_strength_min`·`skill_focus_min`)이 Contoso 안내 75·50과 다르다. level 전송값이 앱 화면 라벨과 어긋날 수 있다. 목업 기준(`demo_only`)에서는 나오지 않는다 | 1 |

## 오류·취소

- Python 오류 코드·실제 도구 실패와 한국어 사유를 CONTOSO_ValidationLogs에 기록한다.
  열: Title=`runId:오류코드`, RunId, BatchKey, Stage, Severity=Error, Code, Detail.
- 최신 Run이 여전히 Running일 때만 Status=Failed, RunError=`[코드] 한국어 사유`, FinishedAt=실제 UTC 시각으로 함께 바꾼다.
- Batch를 다시 읽어 여전히 해당 요청을 대기할 때만 그 etag로 상태를 복구한다. 기존 ActiveRun이 Completed면 Confirmed, AwaitingReview면 Review, 없으면 Failed다.
  ActiveRunId·PendingRunId·기존 결과는 바꾸지 않는다.
- CancelRequested·Cancelled가 보이면 후속 처리·저장·상태 변경 없이 종료한다.
- 인증·권한·저장 자체가 실패하면 그 사실을 호출자에게 명시한다. 권한 거절을 다른 도구로 우회하지 않는다.
- 샘플 결과 대체, 사람 검수 확정, PDF·메일 발송·GHR 등록은 하지 않는다.
