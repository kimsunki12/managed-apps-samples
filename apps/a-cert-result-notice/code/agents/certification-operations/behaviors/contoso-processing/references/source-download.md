# 인증된 원본 취득

Python sandbox는 외부 네트워크를 사용할 수 없다. 원본은 Work IQ `fetch_blob`으로 읽고,
base64 복원·명세 비교는 `stage_tool_outputs.py`에 맡긴다. 모델이 바이너리를 복사하지 않는다.

1. SourceManifest JSON 배열을 source-manifest.json으로 저장한다. 경로·파일명·크기·SHA256을 생략하지 않는다.
2. SharePoint 도구로 CONTOSO_Files의 실제 drive ID와 해당 batchKey/runId 폴더를 찾는다.
   실제 저장 원본 이름은 `fileName + ".bin"`이다. SharePoint 커넥터 Id를 Graph driveItem ID로 쓰지 않는다.
3. `_transport` 폴더의 `_contoso_sources_0001.zip.part.bin`부터 연속된 조각을 찾는다.
   각 조각의 실제 이름·경로·크기를 확인한다. 각 조각은 2,000,000 bytes 이하다.
4. 실제 driveId·driveItemId로 Work IQ `fetch_blob`의 `/drives/{driveId}/items/{driveItemId}/content`를 호출한다.
   도구가 자동 저장한 실제 응답 파일 경로를 사용한다. 작은 개별 XLSX 대신 전송 묶음을 읽는다.
5. tool-outputs.json에 조각별 다음 값을 기록한다.
   ```
   [{"fileName":"_contoso_sources_0001.zip.part.bin","size":실제_크기,"toolOutputPath":"실제로_반환된_응답_파일_절대경로"}]
   ```
6. 새 inputs 폴더로 원본을 복원한다.
   ```
   python3 scripts/stage_tool_outputs.py --input-dir inputs --source-manifest source-manifest.json --tool-outputs tool-outputs.json --batch-key <batchKey> --run-id <runId>
   ```

코드는 조각 재조립·정확한 파일 집합·크기·SHA256을 모두 검증한다. 누락·중복·추가 경로·암호화·
압축된 묶음·기존 폴더 덮어쓰기를 거절한다. 검증 전에 원본 폴더를 만들지 않는다.
원본은 파일당 10,000,000 bytes 미만이다. 파일을 자르거나 변환해 통과시키지 않는다.
도구 출력 파일이 없거나 인증·권한이 거절되면 오류로 종료한다. URL·인증정보·base64를 로그에 넣지 않는다.

## 원본 그대로 요청 (SourceManifest 경로에 `/CONTOSO/원천/` 포함)

앱이 변환하지 않고 원천 폴더의 원본(.xlsx·.docx)을 그대로 가리킨 요청이다. 이 경우 위 1~6단계 대신 다음을 한다.
변환 · 확인표 검사 · 크기 검사는 모두 `scripts/convert_sources.py`가 하며, 하나라도 걸리면 입력 폴더 · source-manifest.json을 만들지 않고 실패 코드와 이유를 낸다.

**왜 조각으로 읽는가.** 작은 파일(대략 수십 KB 이하)의 `fetch_blob` 응답은 파일로 저장되지 않고 대화 본문에 base64로만 온다. 그 수만 자를 모델이 옮겨 적으려다 오래 멈춘 일이 있었다. 그래서 앱은 요청할 때 원본과 규칙 파일을 한 묶음(STORED zip)으로 만들어 실행 폴더의 `_transport`에 올려 두고, 처리 Agent는 그 조각만 읽는다. 큰 응답은 도구가 파일로 자동 저장하므로 `convert_sources.py`가 그 파일을 읽는다.
묶음이 작아서 인라인으로 올 수 있으면 앱이 무압축 채움 파일(`_contoso_padding.bin`)을 넣어 묶음을 약 400,000 bytes 이상으로 만든다. 채움 파일은 복원 때 버려진다.
(**가정**: 응답이 파일로 저장되는 기준 크기는 확인하지 못했다. 알려진 것은 약 32 KB 응답은 인라인, 365,810 bytes 응답은 파일이라는 것뿐이다. PM 묶음(약 420 KB)과 채움 하한 400,000 bytes는 이 사이 값을 가정해 정했다.)

1. Run 항목의 SourceManifest(전체, 규칙 파일 포함), CriteriaVersion과 Batch 항목의 Title(batchKey) · ExamDate(적혀 있을 때만)를 읽는다. Run 항목의 Title이 runId다.
2. `CONTOSO_Files`의 `<batchKey>/<runId>/_transport` 폴더에서 `_contoso_sources_0001.zip.part.bin`부터 연속된 조각을 찾는다. 조각은 2,000,000 bytes 이하다. **`_transport` 폴더나 조각이 없으면 다른 방법을 찾지 말고 즉시 `[SOURCE_READ_FAILED]`로 끝낸다**(옛 앱이 올린 요청이거나 업로드가 끝나지 않은 것이다).
3. 조각을 **하나씩** 읽는다. 조각당 항목 조회 1회 + `fetch_blob` 1회이고, 읽은 **즉시** `bundle-outputs.json`에 `{"fileName":조각 이름,"size":실제_크기,"toolOutputPath":"도구가_자동_저장한_응답_파일_절대경로"}`를 더해 저장한다.
   - 응답이 파일 경로로 오지 않고 대화에 그대로 나오면 **읽은 것으로 치지 않는다.** 그 내용을 옮겨 적지 않고, 다시 읽지도 않고, 다른 조각으로 넘어가지도 않고, 즉시 `[SOURCE_READ_FAILED] 읽지 못한 조각: …`을 RunError로 하는 오류 처리를 한다(SKILL.md 「오류·취소」). 재시도 없음.
   - 같은 도구를 같은 인수로 연달아 부르지 않는다. base64 내용을 대화에 출력하거나 파일에 직접 적거나 줄이지 않는다. 파일 이름 · 경로 · 크기만 다룬다.
4. raw-files.json에 SourceManifest의 **모든 항목**을 `[{"fileName":…,"size":Manifest의_size,"sha256":Manifest의_sha256}]`로 쓴다(규칙 파일 포함, 임의로 빼거나 더하지 않는다). 기준 정보 통합파일은 원천 폴더에 없으면 목록에도 없고, 스킬에 들어 있는 기준표 사본을 쓴다.
5. 변환을 실행한다. `--work-dir`와 `--input-dir`는 아직 없는 새 경로여야 한다. `--batch-key`는 Run이 가리키는 회차 키로, 원본의 파일 이름에서 알아낸 연도 · 차수 · 분야와 맞는지 **교차 확인**하는 데만 쓴다(다르면 `BATCH_KEY_YEAR_MISMATCH` · `BATCH_KEY_NOT_FOUND`로 멈춘다). 키를 줄 수 없으면 생략해도 원본에서 알아낸다(분야가 하나로 정해질 때만). `--exam-date`는 Batch의 ExamDate(YYYY-MM-DD)가 **적혀 있을 때만** 넣는다. 비어 있거나 「미설정」이면 넣지 않는다 — 시험일은 결과 파일의 「시작시간」에서 스크립트가 정한다.
   ```
   python3 scripts/convert_sources.py --raw-files raw-files.json --bundle-outputs bundle-outputs.json --batch-key <batchKey> --criteria-version <Run의 CriteriaVersion> [--exam-date <시험일>] --work-dir raw-work --input-dir inputs --source-manifest source-manifest.json
   ```
   연도는 Monito 결과 파일 이름 맨 앞(「2026 기술인증제 …」)에서 읽는다. 성공 출력의 `batchKey`가 이후 `process_inputs.py`에 쓰는 회차 키이고, `keyDerived`가 true면 키를 원본에서 알아낸 것이다.
6. 성공하면 3절의 `process_inputs.py`를 그대로 이어서 실행한다. 이때 source-manifest.json은 이 스크립트가 만든 것을 쓰고 모델이 고치지 않는다.
7. 실패(종료 코드 1)면 표준 오류의 `code` · `detail`을 RunError로 하는 오류 처리를 한다. 점수 · 결과를 저장하지 않으므로 회차 키는 소진되지 않는다.
   실패 코드: `SOURCE_READ_FAILED`(조각을 읽지 못함 · 응답 파일 경로 없음) · `RAW_FILE_SET_MISMATCH`(묶음의 파일이 목록과 다름) · `RAW_FILE_TOO_LARGE` · `SOURCE_SIZE_MISMATCH` · `SOURCE_HASH_MISMATCH`(요청 뒤 파일이 바뀜) · `INVALID_SOURCE_ARCHIVE` · `UNSUPPORTED_SOURCE_ARCHIVE` · `TOOL_OUTPUT_FILE_SET_MISMATCH`(조각 번호 누락) · `YEAR_NOT_FOUND`(파일 이름에서 연도를 못 찾음) · `YEAR_AMBIGUOUS`(여러 해가 섞임) · `BATCH_KEY_YEAR_MISMATCH` · `KEY_AMBIGUOUS`(키 없이 실행했는데 분야가 둘 이상) · `BATCH_KEY_NOT_FOUND` · `CRITERIA_VERSION_MISMATCH` · `PLAN_NOT_READY` · `EXAM_DATE_AMBIGUOUS` · `EXAM_DATE_YEAR_MISMATCH` · `EXAM_DATE_MISMATCH` · `NO_PARTICIPANTS` · `CONVERTED_FILE_TOO_LARGE`.
