"""결과 파일(normalized.json · diagnostics.json)을 작은 조각으로 나누고, 읽어 온 조각을 합쳐 원본과 같은지 검증한다.

split : 결과 두 파일을 UTF-8 기준 60,000바이트 이하 글자 조각과 명세(result-chunks.json)로 나눈다.
merge : 저장소에서 다시 읽어 온 조각들을 명세대로 합쳐 SHA-256까지 맞으면 remote-*.json 으로 쓴다.
명세는 모든 조각을 올린 뒤 마지막에 올린다. 명세가 있다는 것은 조각이 모두 올라갔다는 표시다.
"""

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from uuid import UUID

from process_inputs import InputError, require

SCHEMA = "contoso-result-chunks-v1"
MANIFEST_NAME = "result-chunks.json"
KINDS = ("normalized", "diagnostics")
DEFAULT_MAX_BYTES = 60_000
MIN_MAX_BYTES = 4_096
WRAPPER_KEYS = ("structuredContent", "body", "text", "content", "result", "value")


def sha256_text(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def part_name(kind, index):
    return f"{kind}.part{index:04d}.txt"


def split_text(text, max_bytes=DEFAULT_MAX_BYTES):
    """글자를 자르지 않고 UTF-8 max_bytes 이하로 나눈다."""
    require(isinstance(max_bytes, int) and max_bytes >= MIN_MAX_BYTES, "INVALID_CHUNK_SIZE",
            f"조각 크기는 {MIN_MAX_BYTES}바이트 이상이어야 합니다.")
    require(text, "EMPTY_RESULT", "빈 결과 파일은 나눌 수 없습니다.")
    parts, start = [], 0
    while start < len(text):
        end = min(len(text), start + max_bytes)
        while len(text[start:end].encode("utf-8")) > max_bytes:
            end -= max(1, (end - start) // 16)
        parts.append(text[start:end])
        start = end
    return parts


def review_target_count(normalized):
    """알림 흐름의 검수 대상 규칙(검수 필요 · 바이브 트랙 · 인증 가산점 있음)과 같다."""
    count = 0
    for candidate in normalized.get("candidates", []):
        review = candidate.get("review")
        bonus = candidate.get("certBonus")
        if (isinstance(review, dict) and review.get("required") is True) or candidate.get("isVibeTrack") is True \
                or (isinstance(bonus, (int, float)) and bonus > 0):
            count += 1
    return count


def split(normalized_path, diagnostics_path, run_id, batch_key, output_dir, max_bytes=DEFAULT_MAX_BYTES):
    try:
        valid_run = str(UUID(run_id)) == run_id
    except (ValueError, AttributeError, TypeError):
        valid_run = False
    require(valid_run, "INVALID_RUN_ID", "실제 실행 UUID가 필요합니다.")
    require(isinstance(batch_key, str) and batch_key, "INVALID_BATCH", "회차 키가 필요합니다.")
    output = Path(output_dir)
    require(not output.exists() or not any(output.iterdir()), "OUTPUT_DIRECTORY_EXISTS", "비어 있는 새 폴더가 필요합니다.")
    texts = {}
    for kind, path in zip(KINDS, (normalized_path, diagnostics_path)):
        texts[kind] = Path(path).read_text(encoding="utf-8")
        json.loads(texts[kind])
    normalized = json.loads(texts["normalized"])
    require(normalized.get("runId") == run_id and normalized.get("batchKey") == batch_key,
            "IDENTITY_MISMATCH", "결과 파일의 회차·실행이 요청과 다릅니다.")
    files = {}
    chunks = {}
    for kind in KINDS:
        pieces = split_text(texts[kind], max_bytes)
        files[kind] = {
            "size": len(texts[kind].encode("utf-8")), "sha256": sha256_text(texts[kind]),
            "parts": [{"name": part_name(kind, index + 1), "size": len(piece.encode("utf-8")), "sha256": sha256_text(piece)}
                      for index, piece in enumerate(pieces)],
        }
        chunks[kind] = pieces
    manifest = {
        "schemaVersion": SCHEMA, "runId": run_id, "batchKey": batch_key, "files": files,
        "summary": {"candidateCount": len(normalized.get("candidates", [])), "reviewTargetCount": review_target_count(normalized)},
    }
    output.mkdir(parents=True, exist_ok=True)
    for kind in KINDS:
        for index, piece in enumerate(chunks[kind]):
            (output / part_name(kind, index + 1)).write_bytes(piece.encode("utf-8"))
    (output / MANIFEST_NAME).write_text(json.dumps(manifest, ensure_ascii=False, allow_nan=False), encoding="utf-8")
    return manifest


def check_manifest(manifest, run_id=None, batch_key=None):
    require(isinstance(manifest, dict) and manifest.get("schemaVersion") == SCHEMA, "INVALID_CHUNK_MANIFEST", "조각 명세 형식이 다릅니다.")
    if run_id is not None:
        require(manifest.get("runId") == run_id and (batch_key is None or manifest.get("batchKey") == batch_key),
                "CHUNK_IDENTITY_MISMATCH", "조각 명세의 회차·실행이 요청과 다릅니다.")
    files = manifest.get("files")
    require(isinstance(files, dict) and set(files) == set(KINDS), "INVALID_CHUNK_MANIFEST", "조각 명세에 결과 파일 두 개가 필요합니다.")
    for kind in KINDS:
        entry = files[kind]
        parts = entry.get("parts") if isinstance(entry, dict) else None
        require(isinstance(parts, list) and parts and re.fullmatch(r"[0-9a-f]{64}", str(entry.get("sha256"))) and
                type(entry.get("size")) is int, "INVALID_CHUNK_MANIFEST", f"{kind}: 조각 목록이 잘못되었습니다.")
        require(sum(part.get("size", -1) for part in parts) == entry["size"], "INVALID_CHUNK_MANIFEST", f"{kind}: 조각 크기 합이 다릅니다.")
        for index, part in enumerate(parts):
            require(isinstance(part, dict) and part.get("name") == part_name(kind, index + 1) and type(part.get("size")) is int and
                    re.fullmatch(r"[0-9a-f]{64}", str(part.get("sha256"))), "INVALID_CHUNK_MANIFEST",
                    f"{kind}: 조각 이름·번호·검증값이 잘못되었습니다.")
    return manifest


def stored_text(raw, expected_sha, name):
    """읽어 온 조각 파일의 글자를 돌려준다. 그대로 맞지 않으면 도구가 감싼 JSON 껍질을 벗겨 다시 맞춰 본다."""
    if sha256_text(raw) == expected_sha:
        return raw

    def unwrap(value, depth=0):
        if isinstance(value, str):
            if sha256_text(value) == expected_sha:
                return value
            if depth < 6:
                try:
                    return unwrap(json.loads(value), depth + 1)
                except json.JSONDecodeError:
                    return None
            return None
        if depth > 6:
            return None
        if isinstance(value, dict):
            if value.get("truncated") is True:
                raise InputError("TRUNCATED_CHUNK", f"{name}: 잘린 응답입니다.")
            for key in WRAPPER_KEYS:
                if key in value:
                    found = unwrap(value[key], depth + 1)
                    if found is not None:
                        return found
        if isinstance(value, list) and len(value) == 1:
            return unwrap(value[0], depth + 1)
        return None

    try:
        loaded = json.loads(raw)
    except json.JSONDecodeError:
        loaded = None
    found = unwrap(loaded) if loaded is not None else None
    require(found is not None, "CHUNK_HASH_MISMATCH", f"{name}: 저장소에서 읽어 온 조각이 올린 내용과 다릅니다.")
    return found


def merge(manifest, mapping, run_id=None, batch_key=None):
    """mapping: [{"fileName", "path"}]. 명세의 모든 조각이 있고 조각·전체 SHA-256이 모두 맞아야 한다."""
    check_manifest(manifest, run_id, batch_key)
    require(isinstance(mapping, list), "INVALID_CHUNK_MAPPING", "조각 이름과 읽어 온 파일 경로의 배열이 필요합니다.")
    paths = {}
    for item in mapping:
        require(isinstance(item, dict) and set(item) == {"fileName", "path"} and isinstance(item["fileName"], str) and isinstance(item["path"], str),
                "INVALID_CHUNK_MAPPING", "각 항목은 fileName과 path만 가져야 합니다.")
        require(item["fileName"] not in paths, "DUPLICATE_CHUNK", f"{item['fileName']}: 같은 조각이 두 번 있습니다.")
        paths[item["fileName"]] = Path(item["path"])
    expected = {part["name"] for kind in KINDS for part in manifest["files"][kind]["parts"]}
    require(set(paths) == expected, "CHUNK_SET_MISMATCH",
            f"조각 목록이 명세와 다릅니다(빠짐 {len(expected - set(paths))}, 더 있음 {len(set(paths) - expected)}).")
    merged = {}
    for kind in KINDS:
        entry = manifest["files"][kind]
        pieces = []
        for part in entry["parts"]:
            path = paths[part["name"]]
            require(path.is_file() and not path.is_symlink(), "INVALID_CHUNK_FILE", f"{part['name']}: 읽어 온 일반 파일이 필요합니다.")
            piece = stored_text(path.read_text(encoding="utf-8-sig"), part["sha256"], part["name"])
            require(len(piece.encode("utf-8")) == part["size"], "CHUNK_SIZE_MISMATCH", f"{part['name']}: 조각 크기가 명세와 다릅니다.")
            pieces.append(piece)
        text = "".join(pieces)
        require(len(text.encode("utf-8")) == entry["size"] and sha256_text(text) == entry["sha256"], "RESULT_HASH_MISMATCH",
                f"{kind}: 합친 결과가 올리기 전 원본과 다릅니다.")
        json.loads(text)
        merged[kind] = text
    return merged


def fail(error):
    print(json.dumps({"status": "failed", "code": error.code, "message": str(error)}, ensure_ascii=False), file=sys.stderr)
    return 1


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    one = commands.add_parser("split")
    for name in ("normalized", "diagnostics", "run-id", "batch-key", "output-dir"):
        one.add_argument("--" + name, required=True)
    one.add_argument("--max-bytes", type=int, default=DEFAULT_MAX_BYTES)
    two = commands.add_parser("merge")
    for name in ("manifest", "chunk-files", "run-id", "batch-key", "normalized-output", "diagnostics-output"):
        two.add_argument("--" + name, required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "split":
            manifest = split(args.normalized, args.diagnostics, args.run_id, args.batch_key, args.output_dir, args.max_bytes)
            count = sum(len(manifest["files"][kind]["parts"]) for kind in KINDS)
            print(json.dumps({"status": "split", "parts": count, "manifest": MANIFEST_NAME, "summary": manifest["summary"]}, ensure_ascii=False))
        else:
            manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8-sig"))
            mapping = json.loads(Path(args.chunk_files).read_text(encoding="utf-8-sig"))
            merged = merge(manifest, mapping, args.run_id, args.batch_key)
            Path(args.normalized_output).write_text(merged["normalized"], encoding="utf-8")
            Path(args.diagnostics_output).write_text(merged["diagnostics"], encoding="utf-8")
            print(json.dumps({"status": "merged", "normalizedBytes": manifest["files"]["normalized"]["size"],
                              "diagnosticsBytes": manifest["files"]["diagnostics"]["size"]}, ensure_ascii=False))
    except InputError as error:
        return fail(error)
    except (OSError, ValueError) as error:
        print(json.dumps({"status": "failed", "code": "RESULT_CHUNK_ERROR", "message": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
