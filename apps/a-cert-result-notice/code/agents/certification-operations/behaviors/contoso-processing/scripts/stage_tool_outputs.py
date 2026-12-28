"""Stage authenticated Work IQ output files without model binary transcription."""

import argparse
import base64
import binascii
import hashlib
import io
import json
import re
import sys
from pathlib import Path
from uuid import UUID
from zipfile import BadZipFile, ZIP_STORED, ZipFile

from process_inputs import InputError, require, source_manifest_entries, verify_source_manifest


def stage_sources(directory, manifest, outputs, batch_key, run_id):
    expected = source_manifest_entries(manifest)
    require(isinstance(batch_key, str) and re.fullmatch(r"[0-9]{4}-[1-5](?:-[A-Z0-9]+(?:_[A-Z0-9]+)*)?", batch_key),
            "INVALID_BATCH", "회차 키는 YYYY-1 · YYYY-2 또는 YYYY-N-분야(예: 2026-1-PM)여야 합니다.")
    try:
        valid_run = isinstance(run_id, str) and str(UUID(run_id)) == run_id
    except ValueError:
        valid_run = False
    require(valid_run, "INVALID_RUN_ID", "실제 실행 UUID가 필요합니다.")
    require(not directory.exists(), "INPUT_DIRECTORY_EXISTS", "새 원본 폴더가 필요합니다. 기존 파일을 덮어쓰지 않습니다.")
    for entry in manifest:
        require(entry.get("serverRelativePath") ==
                f"/sites/Contoso_Demo/CONTOSO/{batch_key}/{run_id}/{entry['fileName']}.bin",
                "SOURCE_PATH_MISMATCH", "원본 명세의 경로가 요청한 사이트·회차·실행과 다릅니다.")
    joined = read_transport_parts(outputs)
    return unpack_sources(directory, manifest, expected, joined)


def read_transport_parts(outputs):
    """_contoso_sources_NNNN.zip.part.bin 도구 출력 파일들을 검증해 하나의 zip 바이트로 이어 붙인다."""
    require(isinstance(outputs, list) and outputs, "TOOL_OUTPUT_FILE_SET_MISMATCH", "실제 전송 묶음 도구 출력 매핑 배열이 필요합니다.")
    mapped, seen_paths = {}, set()
    for item in outputs:
        require(isinstance(item, dict) and set(item) == {"fileName", "toolOutputPath", "size"},
                "INVALID_TOOL_OUTPUT_MAPPING", "실제 전송 묶음명·크기·도구 출력 파일 경로가 필요합니다.")
        name, output_path = item["fileName"], item["toolOutputPath"]
        match = re.fullmatch(r"_contoso_sources_(\d{4,})\.zip\.part\.bin", name) if isinstance(name, str) else None
        require(match is not None, "TOOL_OUTPUT_FILE_SET_MISMATCH", "실제 실행 폴더의 전송 묶음 파일명이 필요합니다.")
        index = int(match[1])
        require(index > 0 and index not in mapped and name == f"_contoso_sources_{index:04d}.zip.part.bin",
                "TOOL_OUTPUT_FILE_SET_MISMATCH", "전송 묶음 번호가 중복되거나 잘못되었습니다.")
        require(type(item["size"]) is int and 0 < item["size"] <= 2_000_000,
                "INVALID_TOOL_OUTPUT_MAPPING", "전송 묶음은 실제 메타데이터의 2 MB 이하 크기가 필요합니다.")
        require(isinstance(output_path, str) and output_path,
                "INVALID_TOOL_OUTPUT_MAPPING", "실제로 자동 저장된 도구 출력 경로가 필요합니다.")
        path = Path(output_path)
        require(path.is_absolute() and path.is_file() and not path.is_symlink(),
                "INVALID_TOOL_OUTPUT_FILE", f"{name}: 실제 도구 출력 일반 파일이 필요합니다.")
        resolved = path.resolve()
        require(resolved not in seen_paths, "DUPLICATE_TOOL_OUTPUT_FILE", "동일한 도구 출력 파일을 중복 사용하지 마세요.")
        seen_paths.add(resolved)
        mapped[index] = (name, path, item["size"])
    require(set(mapped) == set(range(1, len(mapped) + 1)), "TOOL_OUTPUT_FILE_SET_MISMATCH", "전송 묶음의 중간 번호가 누락되었습니다.")
    parts = []
    for index in sorted(mapped):
        name, path, size = mapped[index]
        require(path.stat().st_size <= 24_000_000, "TOOL_OUTPUT_TOO_LARGE", f"{name}: 도구 출력 파일 크기가 비정상입니다.")
        try:
            result = json.loads(path.read_text(encoding="utf-8"))
        except (UnicodeError, json.JSONDecodeError) as error:
            raise InputError("INVALID_TOOL_OUTPUT_JSON", f"{name}: 실제 도구 출력 JSON을 읽을 수 없습니다.") from error
        payload = result.get("structuredContent") if isinstance(result, dict) else None
        require(isinstance(payload, dict) and isinstance(payload.get("base64Content"), str),
                "INVALID_TOOL_OUTPUT_PAYLOAD", f"{name}: Work IQ structuredContent.base64Content가 없습니다.")
        require(result.get("isError") is False and payload.get("statusCode") == 200,
                "TOOL_OUTPUT_DOWNLOAD_FAILED", f"{name}: 인증된 원본 읽기 성공을 확인하지 못했습니다.")
        require(payload.get("sizeBytes") == size, "SOURCE_SIZE_MISMATCH", f"{name}: 도구 메타데이터 크기가 다릅니다.")
        require(payload.get("blobName") == name, "TOOL_OUTPUT_NAME_MISMATCH",
                f"{name}: 도구가 반환한 파일명이 업로드 명세와 다릅니다.")
        encoded = payload["base64Content"]
        require(len(encoded) == 4 * ((size + 2) // 3), "SOURCE_SIZE_MISMATCH",
                f"{name}: 도구 출력의 원본 길이가 명세와 다릅니다.")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise InputError("INVALID_TOOL_OUTPUT_BASE64", f"{name}: 도구 출력의 바이너리 인코딩이 잘못되었습니다.") from error
        require(len(data) == size, "SOURCE_SIZE_MISMATCH", f"{name}: 실제 원본 크기가 명세와 다릅니다.")
        parts.append(data)
    return b"".join(parts)


def unpack_sources(directory, manifest, expected, joined):
    decoded = {}
    try:
        with ZipFile(io.BytesIO(joined)) as archive:
            members = archive.infolist()
            require(len(members) == len(expected) and {entry.filename for entry in members} ==
                    {entry[0] for entry in expected.values()},
                    "SOURCE_FILE_SET_MISMATCH", "전송 묶음의 원본 목록이 업로드 명세와 다릅니다.")
            for member in members:
                name, digest, size = expected[member.filename.casefold()]
                require(not member.is_dir() and member.compress_type == ZIP_STORED and not member.flag_bits & 1,
                        "UNSUPPORTED_SOURCE_ARCHIVE", "암호화·압축·폴더 없는 원본 전송 묶음이 필요합니다.")
                require(member.file_size == size, "SOURCE_SIZE_MISMATCH", f"{name}: 묶음의 원본 크기가 명세와 다릅니다.")
                with archive.open(member) as source:
                    data = source.read(size + 1)
                require(len(data) == size, "SOURCE_SIZE_MISMATCH", f"{name}: 실제 원본 크기가 명세와 다릅니다.")
                require(hashlib.sha256(data).hexdigest() == digest, "SOURCE_HASH_MISMATCH",
                        f"{name}: 실제 원본 SHA256이 명세와 다릅니다.")
                decoded[name] = data
    except BadZipFile as error:
        raise InputError("INVALID_SOURCE_ARCHIVE", "원본 전송 묶음이 잘못되었거나 누락·손상되었습니다.") from error
    directory.mkdir()
    for name, data in decoded.items():
        with (directory / name).open("xb") as target:
            target.write(data)
    verify_source_manifest(directory, manifest)
    return len(decoded)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", type=Path, required=True)
    parser.add_argument("--source-manifest", type=Path, required=True)
    parser.add_argument("--tool-outputs", type=Path, required=True)
    parser.add_argument("--batch-key", required=True)
    parser.add_argument("--run-id", required=True)
    args = parser.parse_args()
    try:
        count = stage_sources(
            args.input_dir,
            json.loads(args.source_manifest.read_text(encoding="utf-8")),
            json.loads(args.tool_outputs.read_text(encoding="utf-8")),
            args.batch_key, args.run_id,
        )
    except InputError as error:
        print(json.dumps({"status": "failed", "code": error.code, "detail": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1
    except (OSError, UnicodeError, json.JSONDecodeError):
        print(json.dumps({"status": "failed", "code": "SOURCE_STAGING_IO_ERROR",
                          "detail": "원본 명세·도구 출력 파일 읽기 또는 새 폴더 저장에 실패했습니다."}, ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps({"status": "verified", "runId": args.run_id, "verifiedFiles": count}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
