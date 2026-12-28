"""Convert raw Contoso source files (Monito results, Word questions, HR Excel, ...) into the standard input files.

Raw mode of the contoso-processing skill: the originals are read one by one from SharePoint (Work IQ fetch_blob tool
outputs), converted here with the same converter the app uses, and the result is written as `inputs/` plus a
`source-manifest.json` that `process_inputs.py` verifies. Nothing is sent anywhere and no SharePoint state is changed;
on any problem the script stops with a Korean reason so the caller can fail the run without using up the round key.
"""

import argparse
import base64
import binascii
import contextlib
import hashlib
import io
import json
import re
import shutil
import sys
import unicodedata
from pathlib import Path
from zipfile import BadZipFile, ZIP_STORED, ZipFile

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from process_inputs import InputError, require, verify_source_manifest  # noqa: E402

MAX_FILE_BYTES = 10_000_000  # 변환 결과 한도. process_inputs.py 원본 한도와 같다 (J97)
MAX_RAW_FILE_BYTES = 3_000_000
BUNDLE_PADDING = "_contoso_padding.bin"
MAX_PADDING_BYTES = 1_000_000
KEY_PATTERN = r"[0-9]{4}-[1-5]-[A-Z0-9]+(?:_[A-Z0-9]+)*"
RAW_NAME = re.compile(r"(?:[^\\/:*?\"<>|\x00-\x1f]{1,180}\.(?:xlsx|docx)|contoso-rules\.json)", re.IGNORECASE)
RULES_FILE = "contoso-rules.json"
YEAR_IN_NAME = re.compile(r"^(\d{4}) 기술인증제 ")


def detect_year(names):
    """Monito 결과 파일 이름 맨 앞의 「2026 기술인증제 …」에서 연도를 알아낸다. 하나로 정해지지 않으면 멈춘다."""
    years = set()
    for name in names:
        found = YEAR_IN_NAME.match(unicodedata.normalize("NFKC", name))
        if found:
            years.add(int(found.group(1)))
    require(years, "YEAR_NOT_FOUND",
            "파일 이름 맨 앞의 「2026 기술인증제 …」에서 연도를 찾지 못했습니다. Monito 결과 파일 이름을 확인해 주세요.")
    require(len(years) == 1, "YEAR_AMBIGUOUS",
            f"서로 다른 연도의 파일이 섞여 있습니다: {', '.join(map(str, sorted(years)))}. 연도별로 나눠 올려 주세요.")
    return years.pop()


def usable_output(path):
    """도구가 자동 저장한 응답 파일이 실제로 있고 비어 있지 않은지만 본다."""
    try:
        return path is not None and path.is_absolute() and path.is_file() and not path.is_symlink() and path.stat().st_size > 0
    except OSError:
        return False


def read_list(path, what):
    """원본 목록·도구 출력 매핑 JSON을 읽는다. 파일이 없거나 JSON이 아니면 읽기 실패로 바로 끝낸다."""
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as error:
        raise InputError("SOURCE_READ_FAILED", f"{what} 파일이 없거나 읽을 수 없습니다. 원본을 읽은 즉시 기록해야 합니다.") from error
    try:
        return json.loads(text)
    except json.JSONDecodeError as error:
        raise InputError("SOURCE_READ_FAILED", f"{what} 파일이 올바른 JSON이 아닙니다.") from error


def expected_raw(files):
    require(isinstance(files, list) and files, "RAW_FILE_SET_MISMATCH", "원본 파일 목록이 필요합니다.")
    expected = {}
    for entry in files:
        name = entry.get("fileName") if isinstance(entry, dict) else None
        size = entry.get("size") if isinstance(entry, dict) else None
        require(isinstance(name, str) and RAW_NAME.fullmatch(name) and name not in {".", ".."},
                "INVALID_RAW_MANIFEST", "원본 이름이 올바르지 않습니다(xlsx · docx, 규칙 파일만 허용).")
        digest = entry.get("sha256")
        require(digest is None or (isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest)),
                "INVALID_RAW_MANIFEST", f"{name}: SHA256 형식이 올바르지 않습니다.")
        require(type(size) is int and 0 < size <= MAX_RAW_FILE_BYTES, "RAW_FILE_TOO_LARGE",
                f"{name}: 원본이 {MAX_RAW_FILE_BYTES:,} 바이트를 넘어 한 번에 읽을 수 없습니다.")
        require(name.casefold() not in expected, "RAW_FILE_DUPLICATE", f"{name}: 같은 이름이 둘 이상입니다.")
        expected[name.casefold()] = (name, size, digest)
    return expected


def restore_bundle(raw_dir, files, outputs):
    """앱이 올린 전송 묶음(_transport 조각)의 도구 출력 파일에서 원본을 한 번에 복원하고 크기 · SHA256을 대조한다.

    조각 하나당 fetch_blob 1회로 읽은 응답 파일만 쓴다. 응답 파일 경로가 없으면(대화에 그대로 나온 응답 포함) 다시 시도하지 않고 바로 멈춘다.
    크기를 채우려고 앱이 넣는 채움 파일(_contoso_padding.bin)은 내용을 보지 않고 버린다.
    """
    from stage_tool_outputs import read_transport_parts

    expected = expected_raw(files)
    require(isinstance(outputs, list) and outputs, "SOURCE_READ_FAILED",
            "전송 묶음 조각의 도구 출력 매핑(bundle-outputs.json)이 비어 있습니다. 조각을 읽은 즉시 기록해야 합니다.")
    unread = []
    for item in outputs:
        raw_path = item.get("toolOutputPath") if isinstance(item, dict) else None
        name = item.get("fileName") if isinstance(item, dict) else None
        if not usable_output(Path(raw_path) if isinstance(raw_path, str) and raw_path.strip() else None):
            unread.append(str(name))
    require(not unread, "SOURCE_READ_FAILED",
            f"전송 묶음 조각 {len(unread)}개의 응답 파일 경로가 없거나 파일이 비어 있습니다: {', '.join(unread)}. "
            "응답 내용을 직접 옮겨 적지 말고, 같은 호출을 반복하지 말고, 이 실행을 오류로 마치세요.")
    try:
        joined = read_transport_parts(outputs)
    except InputError as error:
        if error.code in {"INVALID_TOOL_OUTPUT_FILE", "INVALID_TOOL_OUTPUT_JSON", "INVALID_TOOL_OUTPUT_PAYLOAD", "TOOL_OUTPUT_DOWNLOAD_FAILED"}:
            raise InputError("SOURCE_READ_FAILED", f"전송 묶음 조각의 응답을 읽지 못했습니다: {error}") from error
        raise
    by_name = {unicodedata.normalize("NFC", value[0]).casefold(): value for value in expected.values()}
    found = {}
    try:
        with ZipFile(io.BytesIO(joined)) as archive:
            members = archive.infolist()
            padding = [member for member in members if member.filename == BUNDLE_PADDING]
            real = [member for member in members if member.filename != BUNDLE_PADDING]
            require(len(padding) <= 1 and all(member.file_size <= MAX_PADDING_BYTES for member in padding),
                    "UNSUPPORTED_SOURCE_ARCHIVE", "전송 묶음의 채움 파일이 올바르지 않습니다.")
            keys = [unicodedata.normalize("NFC", member.filename).casefold() for member in real]
            require(len(keys) == len(set(keys)) and set(keys) == set(by_name), "RAW_FILE_SET_MISMATCH",
                    "전송 묶음의 원본 목록이 요청의 원본 목록과 다릅니다.")
            for member, key in zip(real, keys):
                name, size, digest = by_name[key]
                require(not member.is_dir() and member.compress_type == ZIP_STORED and not member.flag_bits & 1,
                        "UNSUPPORTED_SOURCE_ARCHIVE", "암호화 · 압축 · 폴더 없는 전송 묶음이 필요합니다.")
                require(member.file_size == size, "SOURCE_SIZE_MISMATCH", f"{name}: 묶음의 원본 크기가 목록과 다릅니다.")
                with archive.open(member) as source:
                    data = source.read(size + 1)
                require(len(data) == size, "SOURCE_SIZE_MISMATCH", f"{name}: 실제 크기가 다릅니다.")
                require(digest is None or hashlib.sha256(data).hexdigest() == digest, "SOURCE_HASH_MISMATCH",
                        f"{name}: 묶음의 원본이 처리 요청 때의 파일과 다릅니다(SHA256).")
                found[name] = data
    except BadZipFile as error:
        raise InputError("INVALID_SOURCE_ARCHIVE", "전송 묶음이 잘못되었거나 조각이 누락 · 손상되었습니다.") from error
    raw_dir.mkdir(parents=True, exist_ok=False)
    for name, data in found.items():
        with (raw_dir / name).open("xb") as target:
            target.write(data)
    return sorted(found)


def restore_raw(raw_dir, files, outputs):
    """fetch_blob 도구 출력(JSON)에서 원본을 한 파일씩 복원하고 크기를 대조한다(묶음을 쓰지 않는 예전 방식)."""
    expected = expected_raw(files)
    require(isinstance(outputs, list) and outputs, "SOURCE_READ_FAILED", "읽은 원본의 도구 출력 매핑(tool-outputs.json)이 비어 있습니다. 읽은 즉시 기록해야 합니다.")
    mapped = {}
    for item in outputs:
        require(isinstance(item, dict) and set(item) == {"fileName", "toolOutputPath", "size"},
                "INVALID_TOOL_OUTPUT_MAPPING", "파일명 · 크기 · 도구 출력 파일 경로가 필요합니다.")
        name = item["fileName"]
        require(isinstance(name, str) and name.casefold() in expected and name.casefold() not in mapped,
                "RAW_FILE_SET_MISMATCH", f"{name}: 원본 목록에 없거나 중복입니다.")
        raw_path = item["toolOutputPath"]
        path = Path(raw_path) if isinstance(raw_path, str) and raw_path.strip() else None  # null · 빈 값 = 읽기 실패 기록
        mapped[name.casefold()] = (name, path, item["size"])
    unread = [expected[key][0] for key in expected if key not in mapped or not usable_output(mapped[key][1])]
    require(not unread, "SOURCE_READ_FAILED",
            f"원본 {len(unread)}개를 읽지 못했거나 응답 파일 경로가 없습니다: {', '.join(unread)}. "
            "같은 호출을 반복하지 말고 이 실행을 오류로 마치세요.")
    raw_dir.mkdir(parents=True, exist_ok=False)
    for key, (name, path, size) in mapped.items():
        require(size == expected[key][1], "SOURCE_SIZE_MISMATCH", f"{name}: 도구 메타데이터 크기가 목록과 다릅니다.")
        require(path.stat().st_size <= 24_000_000, "TOOL_OUTPUT_TOO_LARGE", f"{name}: 도구 출력 크기가 비정상입니다.")
        try:
            result = json.loads(path.read_text(encoding="utf-8"))
        except (UnicodeError, json.JSONDecodeError) as error:
            raise InputError("SOURCE_READ_FAILED", f"{name}: 응답 파일이 도구 출력 JSON이 아닙니다. 응답을 직접 옮겨 적지 말고 이 실행을 오류로 마치세요.") from error
        payload = result.get("structuredContent") if isinstance(result, dict) else None
        require(isinstance(payload, dict) and isinstance(payload.get("base64Content"), str),
                "SOURCE_READ_FAILED", f"{name}: 응답에 structuredContent.base64Content가 없습니다(읽기 실패 응답일 수 있습니다).")
        require(result.get("isError") is False and payload.get("statusCode") == 200,
                "SOURCE_READ_FAILED", f"{name}: 원본 읽기 성공을 확인하지 못했습니다.")
        require(payload.get("sizeBytes") == size, "SOURCE_SIZE_MISMATCH", f"{name}: 도구가 알려 준 크기가 다릅니다.")
        encoded = payload["base64Content"]
        require(len(encoded) == 4 * ((size + 2) // 3), "SOURCE_SIZE_MISMATCH", f"{name}: 읽은 내용이 잘렸거나 길이가 다릅니다.")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise InputError("INVALID_TOOL_OUTPUT_BASE64", f"{name}: 바이너리 인코딩이 잘못되었습니다.") from error
        require(len(data) == size, "SOURCE_SIZE_MISMATCH", f"{name}: 실제 크기가 다릅니다.")
        digest = expected[key][2]
        require(digest is None or hashlib.sha256(data).hexdigest() == digest, "SOURCE_HASH_MISMATCH",
                f"{name}: 읽은 원본이 처리 요청 때의 파일과 다릅니다(SHA256). 요청 뒤에 파일이 바뀌었을 수 있습니다.")
        with (raw_dir / name).open("xb") as target:
            target.write(data)
    return sorted(name for name, _, _ in mapped.values())


def run_quiet(main, argv):
    log = io.StringIO()
    with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
        try:
            code = main(argv)
        except SystemExit as stop:
            code = stop.code
    return (0 if code in (None, 0) else 1), log.getvalue()


def has_criteria(names):
    """원본에 기준 정보 통합파일이 있는지. 띄어쓰기는 보지 않는다(변환기 matches_pattern과 같다 · J113)."""
    import convert_real_inputs as converter
    mark = converter.compact_name("기술인증제 및 기준 정보 통합파일")
    return any(mark in converter.compact_name(name) for name in names)


def has_core_skills(names):
    """원본에 핵심스킬 정의 파일이 있는지. 변환기가 정의 파일을 찾는 규칙 그대로다(띄어쓰기 무시 · 「매핑」과 옛 정의 파일 제외 · J113)."""
    import convert_real_inputs as converter
    return any(converter.matches_pattern(name, converter.CORE_SKILLS_PATTERN, converter.CORE_SKILLS_EXCLUDE) for name in names)


def convert(raw_dir, work_dir, batch_key, criteria_version, criteria_fallback, expected_exam_date, core_fallback=None):
    import convert_real_inputs as converter
    import intake_plan

    year = detect_year(path.name for path in raw_dir.iterdir())
    require(batch_key is None or int(batch_key[:4]) == year, "BATCH_KEY_YEAR_MISMATCH",
            f"회차 「{batch_key}」의 연도와 파일 이름의 연도({year})가 다릅니다.")
    previous_year = converter.YEAR
    converter.YEAR = year  # 변환기 · 확인표는 이 연도의 표준 이름만 알아본다(기본 2026)
    try:
        return convert_year(converter, intake_plan, raw_dir, work_dir, batch_key, criteria_version, criteria_fallback, expected_exam_date, core_fallback)
    finally:
        converter.YEAR = previous_year


def convert_year(converter, intake_plan, raw_dir, work_dir, batch_key, criteria_version, criteria_fallback, expected_exam_date, core_fallback=None):
    out_dir, plan_path = work_dir / "converted", work_dir / "plan.json"
    extra = []
    if criteria_fallback and not has_criteria(path.name for path in raw_dir.iterdir()):
        extra = ["--criteria-file", str(criteria_fallback)]
    # 실제 PM 원본은 핵심스킬 정의표가 없으면 문항의 핵심스킬을 정하지 못한다. 원본에 없을 때만 묶음 안 사본을 쓴다
    if core_fallback and not has_core_skills(path.name for path in raw_dir.iterdir()):
        extra += ["--core-skills-file", str(core_fallback)]
    # 엄격 신청 규칙(--strict-application)은 쓰지 않는다: 신청여부가 O가 아니어도 Monito 응시를 마친 사람은 응시자다 (11/9 요청서 · J76)
    code, log = run_quiet(converter.main, ["--input-dir", str(raw_dir), "--output", str(out_dir), "--keyed-batches",
                                          "--criteria-version", criteria_version, *extra])
    require(code == 0, "CONVERSION_FAILED", f"변환기가 실패했습니다. {log.strip()[-900:]}")
    code, log = run_quiet(intake_plan.main, ["--input-dir", str(raw_dir), "--output", str(plan_path), *extra])
    require(code == 0, "PLAN_FAILED", f"확인표를 만들지 못했습니다. {log.strip()[-900:]}")
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    summary = json.loads((out_dir / "변환요약.json").read_text(encoding="utf-8"))
    # 확인표에는 인사 파일에 신청자만 있는 분야 · 차수의 빨간 줄도 들어 있다. 회차를 알아낼 때는 Monito 결과 파일이 하나라도 있는 줄만 본다
    known = [item["key"] for item in plan["sittings"] if not all(kind in item["missing"] for kind in converter.std.MONITO_KINDS)]
    if batch_key is None:
        require(len(known) == 1, "KEY_AMBIGUOUS",
                f"원본에서 회차가 하나로 정해지지 않습니다: {', '.join(known) or '없음'}. 분야별로 나눠 올려 주세요.")
        batch_key = known[0]
        require(re.fullmatch(KEY_PATTERN, batch_key), "INVALID_BATCH", f"원본에서 알아낸 회차 키 「{batch_key}」의 형식이 올바르지 않습니다.")
    row = next((item for item in plan["sittings"] if item["key"] == batch_key), None)
    require(row is not None, "BATCH_KEY_NOT_FOUND",
            f"원본에서 요청한 회차 「{batch_key}」를 알아보지 못했습니다. 원본에서 알아본 회차: {', '.join(known) or '없음'}")
    require(plan.get("criteriaVersion") == criteria_version, "CRITERIA_VERSION_MISMATCH",
            "원본 확인표의 기준표 버전이 실행 요청과 다릅니다.")
    require(row["ready"] and not row["issues"] and not row["missing"], "PLAN_NOT_READY",
            f"원본이 처리 준비 상태가 아닙니다. 빠진 파일: {', '.join(row['missing']) or '없음'}; "
            f"문제: {' / '.join(map(str, row['issues'])) or '없음'}")
    dates = list(row["examDates"])
    require(len(dates) == 1 and dates[0] == row["examDate"], "EXAM_DATE_AMBIGUOUS",
            f"시험일이 하나로 정해지지 않습니다: {', '.join(dates) or '없음'}")
    require(row["examDate"][:4] == batch_key[:4], "EXAM_DATE_YEAR_MISMATCH", "시험일의 연도가 회차 키의 연도와 다릅니다.")
    if expected_exam_date:
        require(row["examDate"] == expected_exam_date, "EXAM_DATE_MISMATCH",
                f"원본의 시험일({row['examDate']})이 회차의 시험일({expected_exam_date})과 다릅니다.")
    require(row["participants"] and row["participants"] > 0, "NO_PARTICIPANTS", "응시자가 없습니다.")
    sitting = next((item for item in summary["sittings"] if item["field"] == row["field"] and item["round"] == row["round"]
                    and bool(item["online"]) == bool(row["online"])), None)
    require(sitting is not None, "CONVERTED_OUTPUT_MISSING", "변환 결과에서 해당 회차를 찾지 못했습니다.")
    return row, out_dir / sitting["slug"], summary


def build_inputs(source, inputs_dir, rules_file=None):
    require(not inputs_dir.exists(), "INPUT_DIRECTORY_EXISTS", "새 원본 폴더가 필요합니다. 기존 파일을 덮어쓰지 않습니다.")
    inputs_dir.mkdir(parents=True)
    manifest = []
    paths = sorted(path for path in source.iterdir() if path.is_file())
    if rules_file is not None:
        paths.append(rules_file)  # 요청 때 고정한 운영 규칙은 변환하지 않고 그대로 채점 입력에 넣는다
    for path in paths:
        data = path.read_bytes()
        require(0 < len(data) < MAX_FILE_BYTES, "CONVERTED_FILE_TOO_LARGE",
                f"{path.name}: 변환 결과가 {MAX_FILE_BYTES:,} 바이트 미만이어야 합니다 ({len(data):,}).")
        shutil.copyfile(path, inputs_dir / path.name)
        manifest.append({"fileName": path.name, "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})
    require(manifest, "CONVERTED_OUTPUT_EMPTY", "변환 결과 파일이 없습니다.")
    return manifest


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--raw-files", type=Path, required=True, help="[{fileName,size,sha256}] 원본 목록 JSON(Manifest 전체)")
    sources = parser.add_mutually_exclusive_group(required=True)
    sources.add_argument("--bundle-outputs", type=Path, help="[{fileName,toolOutputPath,size}] 전송 묶음 조각(_contoso_sources_NNNN.zip.part.bin)의 도구 출력 매핑 JSON. 원본 그대로 요청의 표준 방식")
    sources.add_argument("--tool-outputs", type=Path, help="[{fileName,toolOutputPath,size}] 원본 파일별 도구 출력 매핑 JSON(예전 방식)")
    parser.add_argument("--batch-key", help="회차 키(교차 확인용). 없으면 원본의 연도 · 차수 · 분야에서 알아낸다")
    parser.add_argument("--criteria-version", required=True)
    parser.add_argument("--work-dir", type=Path, required=True, help="새 작업 폴더(없어야 한다)")
    parser.add_argument("--input-dir", type=Path, required=True, help="새 채점 입력 폴더(없어야 한다)")
    parser.add_argument("--source-manifest", type=Path, required=True, help="쓸 source-manifest.json 경로")
    parser.add_argument("--core-skills-fallback", type=Path, default=HERE / "core_skills_fallback.xlsx",
                        help="원본에 기술분야별 핵심스킬 정의가 없을 때 쓰는 묶음 안 사본")
    parser.add_argument("--criteria-fallback", type=Path, default=HERE / "criteria_fallback.xlsx",
                        help="원본에 기준 정보 통합파일이 없을 때 쓰는 묶음 안 사본")
    parser.add_argument("--exam-date", help="회차에 적힌 시험일(YYYY-MM-DD). 주면 원본의 시험일과 같아야 한다")
    args = parser.parse_args(argv)
    try:
        require(args.batch_key is None or re.fullmatch(KEY_PATTERN, args.batch_key), "INVALID_BATCH", "회차 키는 YYYY-N-분야(예: 2026-1-PM) 형식이어야 합니다.")
        require(not args.work_dir.exists(), "WORK_DIRECTORY_EXISTS", "새 작업 폴더가 필요합니다.")
        files = read_list(args.raw_files, "raw-files.json")
        raw_dir = args.work_dir / "raw"
        if args.bundle_outputs is not None:
            names = restore_bundle(raw_dir, files, read_list(args.bundle_outputs, "bundle-outputs.json"))
        else:
            names = restore_raw(raw_dir, files, read_list(args.tool_outputs, "tool-outputs.json"))
        fallback = args.criteria_fallback if args.criteria_fallback.is_file() else None
        core_fallback = args.core_skills_fallback if args.core_skills_fallback.is_file() else None
        row, source, summary = convert(raw_dir, args.work_dir, args.batch_key, args.criteria_version, fallback, args.exam_date, core_fallback)
        rules = raw_dir / RULES_FILE
        manifest = build_inputs(source, args.input_dir, rules if rules.is_file() else None)
        args.source_manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        verify_source_manifest(args.input_dir, manifest)
    except InputError as error:
        print(json.dumps({"status": "failed", "code": error.code, "detail": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1
    except (OSError, UnicodeError, json.JSONDecodeError, KeyError) as error:
        print(json.dumps({"status": "failed", "code": "CONVERT_IO_ERROR", "detail": f"원본 읽기 · 변환 · 저장 중 오류: {type(error).__name__}"},
                         ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps({"status": "converted", "batchKey": row["key"], "keyDerived": args.batch_key is None, "examDate": row["examDate"],
                      "participants": row["participants"], "rawFiles": names, "files": manifest,
                      "criteriaFromBundle": bool(fallback and not has_criteria(names)),
                      "coreSkillsFromBundle": bool(core_fallback and not has_core_skills(names))},
                     ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
