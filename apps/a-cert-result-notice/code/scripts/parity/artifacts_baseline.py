"""실제 CDX 실행에서 읽어 온 기준 결과(_baseline\\results)와 앱 산출물 TS 포팅의 바이트 대조.

  python scripts/parity/artifacts_baseline.py prep [--out <저장소 밖 폴더>] [--only 2099-1-PM,...]   # 원본에서 normalized.full.json을 다시 만든다(변환기 → process_inputs)
  python scripts/parity/artifacts_baseline.py py   [--out <폴더>] [--only ...]                       # 정본 파이썬으로 같은 파일을 만들어 기준 파일과 대조
  python scripts/parity/artifacts_baseline.py run  [--out <폴더>] [--only ...]                       # TS 쪽 대조(artifacts_baseline_run.ts)
  python scripts/parity/artifacts_baseline.py all  [--out <폴더>] [--only ...]                       # prep → py → run

기준 결과 폴더(_baseline\\results\\<회차>\\)에는 재시도(a2) 흔적이 같이 있으므로 result-index.json이 가리키는 파일만 비교한다.
진단 문장(diag)은 AI가 쓴 것이므로 색인이 가리키는 diag 파일의 diagnostics를 고정 입력으로 쓴다. 기준 파일은 저장소에 복사하지 않고 경로로만 읽는다.
contoso-rules.json.bin(운영 규칙 입력)은 채점 입력으로 prep에 넣고(manifest의 sha256·inputHash로 일치를 확인), plan.json은 정본 plan_chunks 산출물이라 대조한다.
verdict.json은 합치기 흐름이 만드는 판정 파일이라 앱 산출물이 아니므로 대조하지 않는다(필요하면 따로 비교).
SharePoint·CDX·Contoso에는 접속하지 않는다.
"""

import argparse
import base64
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True
REPO = Path(__file__).resolve().parents[2]
DEFAULT_SCRIPTS = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_zip8_wt\agents\certification-operations\behaviors\contoso-processing\scripts")
BACKEND = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_zip8_wt\backend")
FALLBACKS = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_zip8_cmp\z9\contoso-processing\scripts")
BASELINE = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_baseline")
WORK = Path(os.environ.get("TEMP", ".")) / "artifacts_parity" / "baseline"
CRITERIA_VERSION = "DEMO-NOT-CUSTOMER-APPROVED-v1"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def baseline_tests(only):
    tests = json.loads((BASELINE / "baseline_list.json").read_text("utf-8"))["tests"]
    return [test for test in tests if (not only or test["batchKey"] in only) and (results_dir(test["batchKey"]) / "result-index.json").is_file()]


def results_dir(key):
    return BASELINE / "results" / key


def prepare(test, scripts, out):
    """실제 실행과 같이 원본(+ 그 회차의 contoso-rules.json)을 변환기에 넣고 process_inputs로 normalized.full.json을 만든다."""
    key = test["batchKey"]
    base = out / key
    shutil.rmtree(base, ignore_errors=True)
    (base / "tool").mkdir(parents=True)
    files = [(source["name"], Path(source["localFile"]).read_bytes()) for source in test["sources"]]
    files.append(("contoso-rules.json", (results_dir(key) / "contoso-rules.json.bin").read_bytes()))
    raw_files, outputs = [], []
    for index, (name, data) in enumerate(files):
        raw_files.append({"fileName": name, "size": len(data), "sha256": sha256(data)})
        target = base / "tool" / f"tool_{index}.json"
        target.write_text(json.dumps({"isError": False, "structuredContent": {"statusCode": 200, "sizeBytes": len(data), "blobName": name,
                                                                              "base64Content": base64.b64encode(data).decode()}}), encoding="utf-8")
        outputs.append({"fileName": name, "toolOutputPath": str(target), "size": len(data)})
    (base / "raw-files.json").write_text(json.dumps(raw_files, ensure_ascii=False), encoding="utf-8")
    (base / "tool-outputs.json").write_text(json.dumps(outputs, ensure_ascii=False), encoding="utf-8")
    env = dict(os.environ, PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1", PYTHONPATH=str(BACKEND))
    convert = [sys.executable, "-X", "utf8", str(scripts / "convert_sources.py"), "--raw-files", str(base / "raw-files.json"),
               "--tool-outputs", str(base / "tool-outputs.json"), "--criteria-version", CRITERIA_VERSION, "--batch-key", key,
               "--criteria-fallback", str(FALLBACKS / "criteria_fallback.xlsx"), "--core-skills-fallback", str(FALLBACKS / "core_skills_fallback.xlsx"),
               "--work-dir", str(base / "work"), "--input-dir", str(base / "inputs"), "--source-manifest", str(base / "source-manifest.json")]
    done = subprocess.run(convert, capture_output=True, encoding="utf-8", env=env)
    if done.returncode:
        return {"batchKey": key, "status": "convert_failed", "detail": (done.stdout + done.stderr)[-500:]}
    process = [sys.executable, "-X", "utf8", str(scripts / "process_inputs.py"), "--input-dir", str(base / "inputs"),
               "--source-manifest", str(base / "source-manifest.json"), "--batch-key", key, "--run-id", test["runId"], "--output", str(base / "full.json")]
    done = subprocess.run(process, capture_output=True, encoding="utf-8", env=env)
    if done.returncode:
        return {"batchKey": key, "status": "process_failed", "detail": (done.stdout + done.stderr)[-500:]}
    full = json.loads((base / "full.json").read_text("utf-8"))
    plan = json.loads((results_dir(key) / "plan.json").read_text("utf-8"))
    return {"batchKey": key, "status": "ok", "inputHash": full["inputHash"], "baselineInputHash": plan["inputHash"], "inputHashSame": full["inputHash"] == plan["inputHash"],
            "candidates": len(full["candidates"])}


def load_scripts(scripts):
    sys.path.insert(0, str(scripts))
    import importlib
    return {name: importlib.import_module(name) for name in ("chunk_format", "validate_diagnostics", "plan_chunks", "slim_chunk", "assemble_index")}


def first_diff(a, b):
    at = 0
    while at < len(a) and at < len(b) and a[at] == b[at]:
        at += 1
    return at


def baseline_inputs(key):
    """색인이 가리키는 기준 파일에서 구간별 고정 입력(diagnostics·attempt·childRunId)을 읽는다."""
    folder = results_dir(key)
    index = json.loads((folder / "result-index.json").read_bytes().decode("utf-8-sig"))
    rows = []
    for row in index["chunks"]:
        meta = json.loads((folder / row["meta"]["name"]).read_bytes().decode("utf-8-sig"))
        parts = sorted((item for item in row["files"] if item["kind"] == "diagnostics"), key=lambda item: item["seq"])
        diagnostics = []
        for part in parts:
            diagnostics += json.loads((folder / part["name"]).read_bytes().decode("utf-8-sig"))["diagnostics"]
        rows.append({"no": row["no"], "attempt": row["attempt"], "childRunId": meta.get("childRunId"), "diagnostics": diagnostics})
    return index, rows


def compare(label, raw, expected_path, found):
    if not expected_path.is_file():
        found.append({"file": label, "status": "baseline_missing"})
        return
    expected = expected_path.read_bytes()
    if raw == expected:
        found.append({"file": label, "status": "same", "bytes": len(raw)})
        return
    at = first_diff(raw, expected)
    found.append({"file": label, "status": "different", "pyBytes": len(raw), "baselineBytes": len(expected), "firstDiff": at,
                  "py": raw[max(0, at - 25):at + 40].decode("utf-8", "replace"), "baseline": expected[max(0, at - 25):at + 40].decode("utf-8", "replace")})


def python_side(mods, key, out):
    cf, plan_chunks, slim, asm = mods["chunk_format"], mods["plan_chunks"], mods["slim_chunk"], mods["assemble_index"]
    base = out / key
    folder = results_dir(key)
    full = json.loads((base / "full.json").read_text("utf-8"))
    index, rows = baseline_inputs(key)
    store = base / "py_store"
    shutil.rmtree(store, ignore_errors=True)
    summary, _ = plan_chunks.plan(full, None, store)
    found = []
    plan_raw = (store / cf.PLAN_NAME).read_bytes()
    plan, plan_sha = cf.parse_plan(plan_raw), cf.plan_sha_of(plan_raw)
    compare(cf.PLAN_NAME, plan_raw, folder / cf.PLAN_NAME, found)
    for entry in index["common"]["files"]:
        compare(entry["name"], (store / entry["name"]).read_bytes(), folder / entry["name"], found)
    metas, attempts = {}, {}
    for row in rows:
        chunk = cf.select_chunk(full, plan, row["no"], plan_sha)
        built = slim.build(plan_raw, chunk, row["diagnostics"], row["attempt"], row["childRunId"])
        slim.write(store, built)
        for item in built["files"]:
            compare(item["name"], item["raw"], folder / item["name"], found)
        compare(built["metaName"], built["metaRaw"], folder / built["metaName"], found)
        metas.setdefault(row["no"], {})[row["attempt"]] = built["metaRaw"]
        attempts[row["no"]] = row["attempt"]
    result = asm.assemble(plan_raw, metas, attempts)
    compare(cf.INDEX_NAME, result["raw"], folder / cf.INDEX_NAME, found)
    own = []
    for entry in [*index["common"]["files"], *(item["meta"] for item in index["chunks"]), *(part for item in index["chunks"] for part in item["files"])]:
        raw = (folder / entry["name"]).read_bytes()
        if len(raw) != entry["bytes"] or sha256(raw) != entry["sha256"]:
            own.append({"file": entry["name"], "indexBytes": entry["bytes"], "fileBytes": len(raw), "sameSha": sha256(raw) == entry["sha256"]})
    report = {"batchKey": key, "planStatus": summary["status"], "planSha256": plan_sha, "planShaSameAsIndex": plan_sha == index["planSha256"],
              "files": found, "same": sum(item["status"] == "same" for item in found), "different": sum(item["status"] != "same" for item in found),
              "baselineOwnIndexMismatch": own}
    (base / "py_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
    return report


def cmd_prep(args):
    out = Path(args.out)
    for test in baseline_tests(set(args.only.split(",")) if args.only else None):
        print(json.dumps(prepare(test, Path(args.scripts), out), ensure_ascii=False), flush=True)
    return 0


def cmd_py(args):
    out = Path(args.out)
    mods = load_scripts(Path(args.scripts))
    for test in baseline_tests(set(args.only.split(",")) if args.only else None):
        report = python_side(mods, test["batchKey"], out)
        print(f"{report['batchKey']}: 파이썬 ↔ 기준  일치 {report['same']} · 불일치 {report['different']} · planSha=색인 {report['planShaSameAsIndex']} · 기준 자체(색인≠파일) {len(report['baselineOwnIndexMismatch'])}")
        for item in report["files"]:
            if item["status"] != "same":
                print("  ", json.dumps(item, ensure_ascii=False))
        for item in report["baselineOwnIndexMismatch"]:
            print("   기준 자체 불일치:", json.dumps(item, ensure_ascii=False))
    return 0


def cmd_run(args):
    runner = REPO / "scripts" / "parity" / "artifacts_baseline_run.ts"
    return subprocess.run(["node", str(runner), str(args.out), *([args.only] if args.only else [])], cwd=REPO).returncode


def cmd_all(args):
    for step in (cmd_prep, cmd_py, cmd_run):
        code = step(args)
        if code:
            return code
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=("prep", "py", "run", "all"))
    parser.add_argument("--out", default=str(WORK))
    parser.add_argument("--scripts", default=str(DEFAULT_SCRIPTS))
    parser.add_argument("--only")
    args = parser.parse_args()
    return {"prep": cmd_prep, "py": cmd_py, "run": cmd_run, "all": cmd_all}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
