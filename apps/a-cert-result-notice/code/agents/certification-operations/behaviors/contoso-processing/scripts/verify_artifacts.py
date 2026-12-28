"""Verify complete result files read back from SharePoint before publication."""

import argparse
import json
import sys
from pathlib import Path

from result_payloads import result_rows, same_json
from validate_diagnostics import review_targets, validate
from process_inputs import REVIEW_LIMIT


class UploadError(ValueError):
    """결과 파일이 저장소에 올라갔다는 것을 확인하지 못했다."""


def document(path, kind):
    def unpack(value):
        if isinstance(value, str):
            return unpack(json.loads(value))
        if kind == "normalized" and isinstance(value, dict) and value.get("schemaVersion") == "contoso-processing-v1":
            return value
        if kind == "diagnostics" and isinstance(value, list) and value and all(
            isinstance(item, dict) and "employeeId" in item for item in value
        ):
            return value
        if isinstance(value, dict):
            if value.get("truncated") is True:
                raise ValueError("Truncated stored artifact response.")
            for key in ("structuredContent", "body", "text", "content", "result"):
                if key in value:
                    return unpack(value[key])
        if isinstance(value, list) and len(value) == 1:
            return unpack(value[0])
        raise ValueError(f"Unsupported complete {kind} artifact response.")
    return unpack(json.loads(Path(path).read_text(encoding="utf-8-sig")))


def verify(normalized, diagnostics, stored_normalized, stored_diagnostics, run_id, batch_key):
    if normalized.get("runId") != run_id or normalized.get("batchKey") != batch_key:
        raise ValueError("Run/batch identity mismatch.")
    result_rows(normalized)
    validate(normalized, diagnostics)
    if not same_json(normalized, stored_normalized) or not same_json(diagnostics, stored_diagnostics):
        raise ValueError("Stored result files differ from complete local calculation/diagnostics.")
    validate(stored_normalized, stored_diagnostics)
    targets = review_targets(normalized, diagnostics)
    if len(targets) > REVIEW_LIMIT:
        return {
            "Step": 5, "ResultStorageVersion": "files-v1", "ResultCount": len(normalized["candidates"]),
            "RunError": f"[REVIEW_LIMIT_EXCEEDED] 검수 대상 {len(targets)}건이 기준 {REVIEW_LIMIT}건을 넘어 보류했습니다. 입력 파일과 규칙을 먼저 확인하세요.",
        }
    return {
        "Step": 3, "ResultStorageVersion": "files-v1", "ResultCount": len(normalized["candidates"]),
        "RunError": "",
    }


def stored_must_be_remote(local, stored, name):
    """되읽은 응답이 로컬 파일을 그대로 가리키거나 다른 파일의 응답이면 거절한다(로컬 검증으로 대체 금지)."""
    local_path, stored_path = Path(local), Path(stored)
    if stored_path.resolve() == local_path.resolve() or (
            stored_path.exists() and local_path.exists() and stored_path.samefile(local_path)):
        raise UploadError(f"{name}: 되읽은 응답 파일이 로컬 계산 파일과 같은 파일입니다. 저장소에서 다시 읽은 응답이 필요합니다.")
    try:
        raw = json.loads(stored_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return
    while isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except json.JSONDecodeError:
            return
    payload = raw.get("structuredContent") if isinstance(raw, dict) else None
    if isinstance(payload, dict) and isinstance(payload.get("blobName"), str):
        if payload["blobName"].replace("\\", "/").rsplit("/", 1)[-1] != name:
            raise UploadError(f"{name}: 응답의 파일 이름이 저장한 파일과 다릅니다.")


def fail(code, detail):
    print(json.dumps({"status": "failed", "code": code, "detail": detail}, ensure_ascii=False), file=sys.stderr)
    return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("normalized", "diagnostics", "stored-normalized", "stored-diagnostics", "run-id", "batch-key", "output"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    try:
        stored_must_be_remote(args.normalized, args.stored_normalized, "normalized.json")
        stored_must_be_remote(args.diagnostics, args.stored_diagnostics, "diagnostics.json")
        receipt = verify(
            document(args.normalized, "normalized"), document(args.diagnostics, "diagnostics"),
            document(args.stored_normalized, "normalized"), document(args.stored_diagnostics, "diagnostics"),
            args.run_id, args.batch_key,
        )
    except UploadError as error:
        return fail("RESULT_UPLOAD_FAILED", str(error))
    except ValueError as error:
        return fail("RESULT_VERIFY_FAILED", str(error))
    Path(args.output).write_text(json.dumps(receipt, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    print(f"OK: {receipt['ResultCount']} people; complete stored files verified; publication pending.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
