"""규모 시험 실행기. 명령 세 개가 있다.

  scale     가상 응시자 N명을 만들어 처리 스크립트 3개(process_inputs · validate_diagnostics · verify_artifacts)의
            걸린 시간 · 최대 메모리 · 산출물 크기를 잰다.                                        [측정]
  limit     검수 대상 99 · 100 · 101명 입력으로 한도(100건) 동작과 Workflow 보류 조건을 확인한다.     [측정]
  estimate  측정하지 못하는 것(메일 발송 시간 · PDF 용량 · Agent 시간 · 검수 비율)을 계산한다.       [계산 · 추정]

사용(저장소 루트에서):
  python scripts\\scale_test\\run_scale_test.py scale --sizes 100 500 1000 3000
  python scripts\\scale_test\\run_scale_test.py limit
  python scripts\\scale_test\\run_scale_test.py estimate

만든 파일은 임시 폴더(기본: 임시 폴더\\contoso_scale_test)에만 쓰고 저장소에는 아무것도 쓰지 않는다. 처리 스크립트는 고치지 않고 부른다.
Agent(LLM)가 쓰는 진단 문장은 make_diagnostics.py의 가상 문장이 대신하므로, Agent의 작성 시간은 이 도구로 잴 수 없다.
"""

import argparse
import json
import math
import os
import platform
import re
import shutil
import statistics
import sys
import tempfile
import time
import uuid
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import common  # noqa: E402

common.use_paths()

import make_diagnostics  # noqa: E402
import make_inputs  # noqa: E402
import measure  # noqa: E402
import process_inputs  # noqa: E402
import verify_artifacts  # noqa: E402

REVIEW_LIMIT = process_inputs.REVIEW_LIMIT
RUN_NAMESPACE = uuid.UUID("c0ffee00-5ca1-4e00-8000-000000000030")
DEFAULT_TIMEOUT_SECONDS = 900
DEFAULT_BUDGET_MINUTES = 90
LIMIT_MIX_SHARE = 0.6

# 아래 네 값은 측정이 아니라 문서에서 가져온 가정이다. 값과 출처는 docs/규모시험_결과.md에 같이 적는다.
MAILS_PER_MINUTE = (17, 20)  # docs/발송흐름_설계서.md §6: 건당 12~14초 × 동시성 4 (실측 필요)
PDF_BYTES_PER_PERSON = 600_000  # 결과지 PDF 1쪽 약 600 KB (가상 10명 E2E에서 본 값)
E2E_PEOPLE, E2E_MINUTES = 10, 17  # 가상 10명을 끝까지 처리하는 데 약 17분 (10-20 E2E)
TEXT_CHARS = {"growth": (220, 300), "highlight": (80, 115), "skill": (110, 180)}  # validate_diagnostics.py의 글자 수 규칙
HIGHLIGHTS_PER_PERSON = 4
ESTIMATE_SIZES = (100, 500, 900, 1000, 3000)
CONNECTOR_SIZES = {"2 MB": 2_000_000, "4 MB": 4_000_000}  # README.md: 응답 4 MB 한도, 원본은 2 MB 조각으로 받는다


# ---------- 표 · 서식 ----------

def table(headers, rows):
    lines = ["| " + " | ".join(headers) + " |", "|" + "|".join("---" for _ in headers) + "|"]
    lines += ["| " + " | ".join(str(cell) for cell in row) + " |" for row in rows]
    return "\n".join(lines)


def duration_text(minutes):
    minutes = round(minutes)
    if minutes < 120:
        return f"{minutes}분"
    hours, rest = divmod(minutes, 60)
    return f"{hours}시간 {rest}분" if rest else f"{hours}시간"


def seconds_text(seconds):
    return "-" if seconds is None else f"{seconds:.1f}"


def memory_text(size):
    return "-" if size is None else common.format_bytes(size)


# ---------- 계산 · 추정 (측정하지 않는 값) ----------

def review_allowance_rows(sizes=ESTIMATE_SIZES, limit=REVIEW_LIMIT):
    """한도 limit건이 N명 중 몇 %인가. 100%이면 전원이 검수 대상이어도 보류되지 않는다."""
    return [{"people": n, "limit": limit, "sharePercent": min(100.0, 100.0 * limit / n)} for n in sizes]


def send_minutes(people, rates=MAILS_PER_MINUTE):
    """안내 메일 발송 시작부터 마지막 메일까지 분. 빠른 쪽 분당 통수로 올림한 값과 느린 쪽으로 올림한 값을 돌려준다."""
    return math.ceil(people / max(rates)), math.ceil(people / min(rates))


def pdf_bytes(people, per_person=PDF_BYTES_PER_PERSON):
    return people * per_person


def diagnosis_chars(people, skills):
    """규칙이 허용하는 진단 문장 글자 수(성장 가이드 1 + 핵심 요약 4 + 스킬 코멘트 skills개)의 최소 · 최대."""
    low = TEXT_CHARS["growth"][0] + HIGHLIGHTS_PER_PERSON * TEXT_CHARS["highlight"][0] + skills * TEXT_CHARS["skill"][0]
    high = TEXT_CHARS["growth"][1] + HIGHLIGHTS_PER_PERSON * TEXT_CHARS["highlight"][1] + skills * TEXT_CHARS["skill"][1]
    return people * low, people * high


def agent_minutes(people):
    """Agent(LLM) 처리 시간의 극단 두 개. 10명에 17분이라는 한 점뿐이라 범위가 매우 넓다: 전부 고정 시간이면 17분, 사람 수에 비례하면 1.7분 × N."""
    return E2E_MINUTES, max(E2E_MINUTES, E2E_MINUTES * people / E2E_PEOPLE)


def people_at_limit(points, limit_bytes):
    """(인원, 바이트) 점들을 직선(최소제곱)으로 맞춰 limit_bytes에 닿는 인원을 돌려준다. 점이 2개 미만이거나 기울기가 0 이하면 None."""
    if len(points) < 2:
        return None
    xs, ys = zip(*points)
    if len(set(xs)) < 2:
        return None
    slope, intercept = statistics.linear_regression(xs, ys)
    return None if slope <= 0 else (limit_bytes - intercept) / slope


def first_input_to_hit_limit(done, limit_bytes=common.SOURCE_FILE_LIMIT_BYTES):
    """원본 파일마다 (인원, 크기)를 직선으로 맞춰, 한도에 가장 먼저 닿는 파일과 그 인원을 돌려준다. 늘어나는 파일이 없으면 None."""
    sizes = [dict(r["inputFiles"]) for r in done]
    best = None
    for name in sizes[0] if sizes else []:
        reached = people_at_limit([(r["people"], size[name]) for r, size in zip(done, sizes)], limit_bytes)
        if reached is not None and (best is None or reached < best[1]):
            best = (name, reached)
    return best


def estimate_tables(skills=len(make_inputs.SKILLS)):
    lines = ["### [계산] 검수 한도 대 인원", "", table(
        ["인원", "한도(건)", "한도가 인원의 몇 %인가"],
        [[row["people"], row["limit"], f"{row['sharePercent']:.1f}%"] for row in review_allowance_rows()])]
    lines += ["", "### [추정] 안내 메일 발송 시간 (분당 17~20통 가정, 실측 필요)", "", table(
        ["인원", "발송 시작부터 마지막 메일까지"],
        [[n, f"{low}~{high}분" if low != high else f"{low}분"] for n in ESTIMATE_SIZES for low, high in [send_minutes(n)]])]
    lines += ["", "### [추정] 결과지 PDF 저장 용량 (1쪽 약 600 KB × 인원)", "", table(
        ["인원", "PDF 합계"], [[n, common.format_bytes(pdf_bytes(n))] for n in ESTIMATE_SIZES])]
    lines += ["", f"### [계산] 진단 문장 글자 수 (규칙 허용 범위, 스킬 {skills}개 가정)", "", table(
        ["인원", "최소 글자 수", "최대 글자 수"],
        [[n, f"{low:,}", f"{high:,}"] for n in ESTIMATE_SIZES for low, high in [diagnosis_chars(n, skills)]])]
    lines += ["", "### [추정] Agent(LLM) 처리 시간 — 10명 17분 한 점만 있어 두 가지 극단 모델만 적는다", "", table(
        ["인원", "17분이 전부 고정 시간이라면", "사람 수에 비례한다면(1.7분 × 인원)"],
        [[n, duration_text(low), duration_text(high)] for n in ESTIMATE_SIZES for low, high in [agent_minutes(n)]])]
    return "\n".join(lines)


# ---------- 파이프라인 실행 (측정) ----------

def default_workdir():
    return Path(tempfile.gettempdir()) / "contoso_scale_test"


def script_path(name):
    return common.SCRIPTS / name


def run_id_for(label):
    return str(uuid.uuid5(RUN_NAMESPACE, label))


def file_size(path):
    path = Path(path)
    return path.stat().st_size if path.exists() else None


def last_json_line(text):
    for line in reversed((text or "").strip().splitlines()):
        try:
            return json.loads(line)
        except ValueError:
            continue
    return None


def step_record(result):
    """measure.run 결과에서 표에 쓸 값만 남긴다."""
    keep = {key: result.get(key) for key in ("exitCode", "wallSeconds", "cpuSeconds", "peakMemoryBytes", "timedOut")}
    if result.get("exitCode") != 0 or result.get("timedOut"):
        keep["errorTail"] = ((result.get("stderr") or "") + (result.get("stdout") or ""))[-600:]
    return keep


def step_ok(result):
    return result.get("exitCode") == 0 and not result.get("timedOut")


def prepare(workdir, label, people, anomalies=0, explanation_chars=make_inputs.DEFAULT_EXPLANATION_CHARS, timeout=DEFAULT_TIMEOUT_SECONDS):
    """가상 입력 만들기(측정) → process_inputs 실행(측정). 이후 진단 단계가 쓸 폴더와 측정값을 돌려준다."""
    folder = Path(workdir) / label
    if folder.exists():
        shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    generated = measure.run(Path(make_inputs.__file__), [
        "--people", people, "--output", folder, "--anomalies", anomalies, "--explanation-chars", explanation_chars], timeout)
    prepared = {"label": label, "people": people, "anomalies": anomalies, "folder": str(folder), "generate": step_record(generated), "ok": False}
    if not step_ok(generated):
        prepared["error"] = "가상 입력을 만들지 못했습니다."
        return prepared
    files = [(path.name, path.stat().st_size) for path in sorted((folder / "inputs").iterdir())]
    prepared.update(inputFiles=files, largestInput=max(size for _, size in files), inputTotal=sum(size for _, size in files))
    run_id = run_id_for(label)
    normalized = folder / "normalized.json"
    processed = measure.run(script_path("process_inputs.py"), [
        "--input-dir", folder / "inputs", "--source-manifest", folder / "source-manifest.json", "--batch-key", common.BATCH_KEY,
        "--run-id", run_id, "--output", normalized, "--compact-output"], timeout)
    prepared.update(runId=run_id, process=step_record(processed), processOutput=last_json_line(processed["stdout"]), normalizedBytes=file_size(normalized))
    prepared["ok"] = step_ok(processed) and normalized.exists()
    if not prepared["ok"]:
        prepared["error"] = (processed["stderr"] or processed["stdout"] or "")[-600:]
    return prepared


def choose_empty_ids(normalized, text_failures, include_anomalous):
    """문장 점검에 일부러 걸 응시자를 고른다. include_anomalous면 데이터 이상 응시자를 먼저 포함한다(한 사람이 두 사유에 걸리는 경우)."""
    anomalous = [c["id"] for c in normalized["candidates"] if c["review"]["required"]]
    others = [c["id"] for c in normalized["candidates"] if not c["review"]["required"]]
    chosen = anomalous[:text_failures] if include_anomalous else []
    chosen += others[:text_failures - len(chosen)]
    if len(chosen) != text_failures:
        raise ValueError(f"문장 점검에 걸 응시자 {text_failures}명을 고르지 못했습니다(가능 {len(chosen)}명).")
    return chosen


def merge_confirm_people(normalized):
    """앱이 「합산 확인」으로 따로 표시하는 사람(바이브 대상 직무 또는 자격증 가점). 서버 보류 한도에는 세지 않는다."""
    return sum(1 for c in normalized["candidates"] if c.get("isVibeTrack") or (c.get("certBonus") or 0) > 0)


def diagnose(prepared, timeout=DEFAULT_TIMEOUT_SECONDS, text_failures=0, include_anomalous=False, tag="base"):
    """가상 진단 만들기 → validate_diagnostics(측정) → 저장본 복사 → verify_artifacts(측정). 한도 판정 영수증을 돌려준다."""
    folder = Path(prepared["folder"]) / tag
    folder.mkdir(exist_ok=True)
    started = time.perf_counter()
    normalized = json.loads((Path(prepared["folder"]) / "normalized.json").read_text(encoding="utf-8"))
    loaded = time.perf_counter()
    empty_ids = choose_empty_ids(normalized, text_failures, include_anomalous)
    diagnostics = make_diagnostics.build(normalized, empty_ids)
    built = time.perf_counter()
    anomalous = sorted(c["id"] for c in normalized["candidates"] if c["review"]["required"])
    flagged = make_diagnostics.flagged_ids(normalized, diagnostics)
    record = {
        "tag": tag, "loadNormalizedSeconds": loaded - started, "buildDiagnosticsSeconds": built - loaded,
        "dataAnomalies": len(anomalous), "textFlagged": len(flagged), "reviewTargets": len(set(anomalous) | set(flagged)),
        "mergeConfirm": merge_confirm_people(normalized),
    }
    normalized_path = Path(prepared["folder"]) / "normalized.json"
    diagnostics_path = folder / "diagnostics.json"
    diagnostics_path.write_text(json.dumps(diagnostics, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    record["diagnosticsBytes"] = file_size(diagnostics_path)
    del normalized, diagnostics
    draft_path = folder / "reviewed-draft.json"
    validated = measure.run(script_path("validate_diagnostics.py"), [
        "--normalized", normalized_path, "--diagnostics", diagnostics_path, "--output", draft_path], timeout)
    record.update(validate=step_record(validated), validateOutput=last_json_line(validated["stdout"]), draftBytes=file_size(draft_path))
    shutil.copyfile(normalized_path, folder / "remote-normalized.json")
    shutil.copyfile(diagnostics_path, folder / "remote-diagnostics.json")
    publication_path = folder / "publication.json"
    verified = measure.run(script_path("verify_artifacts.py"), [
        "--normalized", normalized_path, "--diagnostics", diagnostics_path, "--stored-normalized", folder / "remote-normalized.json",
        "--stored-diagnostics", folder / "remote-diagnostics.json", "--run-id", prepared["runId"], "--batch-key", common.BATCH_KEY,
        "--output", publication_path], timeout)
    record["verify"] = step_record(verified)
    record["receipt"] = json.loads(publication_path.read_text(encoding="utf-8")) if publication_path.exists() else None
    record["ok"] = step_ok(validated) and step_ok(verified) and record["receipt"] is not None
    return record


def discard(prepared, keep):
    if not keep:
        shutil.rmtree(prepared["folder"], ignore_errors=True)


# ---------- scale ----------

def scale_tables(results):
    done = [r for r in results if r.get("pipeline")]
    lines = ["### [측정] 처리 시간 · 최대 메모리 (스크립트마다 새 프로세스, 같은 PC)", "", table(
        ["인원", "process_inputs 초", "최대 메모리", "validate_diagnostics 초", "최대 메모리", "verify_artifacts 초", "최대 메모리", "영수증(Step / 건수)"],
        [[r["people"], seconds_text(r["process"]["wallSeconds"]), memory_text(r["process"]["peakMemoryBytes"]),
          seconds_text(r["pipeline"]["validate"]["wallSeconds"]), memory_text(r["pipeline"]["validate"]["peakMemoryBytes"]),
          seconds_text(r["pipeline"]["verify"]["wallSeconds"]), memory_text(r["pipeline"]["verify"]["peakMemoryBytes"]),
          f"{r['pipeline']['receipt']['Step']} / {r['pipeline']['receipt']['ResultCount']}" if r["pipeline"]["receipt"] else "-"] for r in done])]
    lines += ["", "### [측정] 파일 크기", "", table(
        ["인원", "원본 11개 합계", "가장 큰 원본", "5 MB 한도 대비", "normalized.json", "1명당", "diagnostics.json", "reviewed-draft.json"],
        [[r["people"], memory_text(r["inputTotal"]), memory_text(r["largestInput"]), f"{100 * r['largestInput'] / common.SOURCE_FILE_LIMIT_BYTES:.0f}%",
          memory_text(r["normalizedBytes"]), memory_text(r["normalizedBytes"] / r["people"]),
          memory_text(r["pipeline"]["diagnosticsBytes"]), memory_text(r["pipeline"]["draftBytes"])] for r in done])]
    lines += ["", "### [측정] 입력을 만드는 데 걸린 시간 · 앱의 「합산 확인」 대상 (참고)", "", table(
        ["인원", "가상 입력 생성 초", "검수 대상(한도에 세는 것)", "합산 확인 대상(한도에 안 세는 것)"],
        [[r["people"], seconds_text(r["generate"]["wallSeconds"]), r["pipeline"]["reviewTargets"], r["pipeline"]["mergeConfirm"]] for r in done])]
    lines += ["", "### [추정] 직선으로 연장한 한계 인원 (측정한 점들을 직선으로 맞춘 값)", ""]
    first = first_input_to_hit_limit(done)
    rows = [[f"원본 파일 한 개가 {common.SOURCE_FILE_LIMIT_BYTES:,} B 한도에 가장 먼저 닿는 인원",
             f"약 {first[1]:,.0f}명 ({first[0]})" if first else "측정한 범위에서는 인원에 따라 커지는 원본이 없음"]]
    for name, size in CONNECTOR_SIZES.items():
        reached = people_at_limit([(r["people"], r["normalizedBytes"]) for r in done], size)
        rows.append([f"normalized.json이 {name}({size:,} B)에 닿는 인원", "-" if reached is None else f"약 {reached:,.0f}명"])
    lines.append(table(["항목", "한계 인원"], rows))
    failed = [r for r in results if not r.get("pipeline")]
    if failed:
        lines += ["", "### 끝까지 가지 못한 인원", "", table(
            ["인원", "이유"], [[r["people"], r.get("error") or r.get("skipped") or "-"] for r in failed])]
    return "\n".join(lines)


def run_scale(args):
    workdir = Path(args.workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    started = time.time()
    results = []
    for people in args.sizes:
        elapsed_minutes = (time.time() - started) / 60
        if results and elapsed_minutes > args.budget_minutes:
            results.append({"people": people, "skipped": f"시간 상한 {args.budget_minutes}분을 넘겨 건너뜀"})
            continue
        label = f"n{people}" + (f"-e{args.explanation_chars}" if args.explanation_chars != make_inputs.DEFAULT_EXPLANATION_CHARS else "")
        print(f"[{time.strftime('%H:%M:%S')}] {people}명 시작", file=sys.stderr, flush=True)
        prepared = prepare(workdir, label, people, 0, args.explanation_chars, args.timeout)
        record = {key: value for key, value in prepared.items() if key != "folder"}
        if prepared["ok"]:
            record["pipeline"] = diagnose(prepared, args.timeout)
        results.append(record)
        (workdir / "results_scale.json").write_text(json.dumps(
            {"platform": platform.platform(), "python": platform.python_version(), "cpuCount": os.cpu_count(), "results": results},
            ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[{time.strftime('%H:%M:%S')}] {people}명 끝", file=sys.stderr, flush=True)
        discard(prepared, args.keep)
    print(scale_tables(results))
    print(f"\n(결과 JSON: {workdir / 'results_scale.json'})")
    return 0 if all(r.get("pipeline", {}).get("ok") for r in results if not r.get("skipped")) else 1


# ---------- limit ----------

def limit_case_specs(limit=REVIEW_LIMIT):
    """검수 대상 합계가 limit-1 · limit · limit+1이 되는 입력 12가지. 합계는 한 사람을 한 번만 센 값이다."""
    mix = int(limit * LIMIT_MIX_SHARE)
    specs = []
    for total in (limit - 1, limit, limit + 1):
        specs.append({"name": "문장 점검 실패만", "anomalies": 0, "text": total, "overlap": False, "total": total})
    for total in (limit - 1, limit, limit + 1):
        specs.append({"name": "데이터 이상만", "anomalies": total, "text": 0, "overlap": False, "total": total})
    for total in (limit - 1, limit, limit + 1):
        specs.append({"name": f"둘 섞임(데이터 이상 {mix} + 문장 점검 실패)", "anomalies": mix, "text": total - mix, "overlap": False, "total": total})
    for total in (limit - 1, limit, limit + 1):
        specs.append({"name": f"겹침(데이터 이상 {mix}명이 문장 점검에도 걸림)", "anomalies": mix, "text": total, "overlap": True, "total": total})
    return specs


def load_gate():
    """Workflow 정의(backend/build_simple_workflow.py)에서 보류 · 공개 조건과 보류 동작을 꺼내 로컬에서 평가할 준비를 한다."""
    try:
        from build_simple_workflow import build
        from test_native_workflow import LocalGate, actions_by_name, baseline
    except ImportError as error:
        return {"error": f"Workflow 정의를 불러오지 못했습니다: {error}"}
    actions = actions_by_name(build(baseline())["properties"]["definition"]["actions"])
    return {
        "LocalGate": LocalGate,
        "hold": actions["검수_건수_확인"]["expression"]["and"][0]["equals"][0],
        "publish": actions["결과_파일_준비_완료"]["expression"]["and"][0]["equals"][0],
        "holdWrites": json.dumps(actions["검수_건수_초과_보류"], ensure_ascii=False),
        "holdLog": json.dumps(actions["검수_보류_이력"], ensure_ascii=False),
    }


def gate_decision(gate, receipt, run_id):
    """영수증을 처리결과 행으로 보고 Workflow가 보류할지 · 공개 단계로 갈지 로컬에서 평가한다."""
    if "error" in gate or receipt is None:
        return None, None
    trigger = {"body": {"Title": run_id, "BatchKey": common.BATCH_KEY}}
    row = {"Title": run_id, "BatchKey": common.BATCH_KEY, "Status": "Running", "Step": receipt["Step"],
           "ResultStorageVersion": receipt["ResultStorageVersion"], "ResultCount": receipt["ResultCount"]}
    local = gate["LocalGate"]({}, trigger, {"처리_결과_확인": row})
    return local.evaluate(gate["hold"]), local.evaluate(gate["publish"])


def ts_review_limit():
    match = re.search(r"export const REVIEW_LIMIT = (\d+);", common.REVIEW_POLICY_TS.read_text(encoding="utf-8"))
    return int(match.group(1)) if match else None


def judge_limit_case(spec, record, run_id, gate, limit=REVIEW_LIMIT):
    receipt = record["receipt"] or {}
    expected_step = 5 if spec["total"] > limit else 3
    message = re.search(r"검수 대상 (\d+)건이 기준 (\d+)건", receipt.get("RunError", ""))
    hold, publish = gate_decision(gate, record["receipt"], run_id)
    text_check = (record.get("validateOutput") or {}).get("textCheck") or {}
    checks = {
        "데이터 이상 건수가 넣은 건수와 같다": record["dataAnomalies"] == spec["anomalies"],
        "합계가 설계와 같다": record["reviewTargets"] == spec["total"],
        "Step이 기대와 같다": receipt.get("Step") == expected_step,
        "보류일 때만 코드 메시지가 있다": (receipt.get("RunError", "").startswith("[REVIEW_LIMIT_EXCEEDED]")) == (expected_step == 5),
        "메시지의 건수가 합계와 같다": expected_step != 5 or (message is not None and int(message.group(1)) == spec["total"] and int(message.group(2)) == limit),
        "validate의 문장 점검 건수가 같다": text_check.get("count") == record["textFlagged"],
        "Workflow 보류 조건": None if hold is None else hold == (expected_step == 5),
        "Workflow 공개 조건": None if publish is None else publish == (expected_step == 3),
    }
    return checks, expected_step, hold, publish


def run_limit(args):
    workdir = Path(args.workdir)
    workdir.mkdir(parents=True, exist_ok=True)
    gate = load_gate()
    specs = limit_case_specs()
    people = args.people
    if people <= REVIEW_LIMIT:
        raise SystemExit(f"--people는 한도({REVIEW_LIMIT})보다 커야 합니다.")
    inputs = {}
    rows, failures = [], []
    for index, spec in enumerate(specs, 1):
        key = spec["anomalies"]
        if key not in inputs:
            print(f"[{time.strftime('%H:%M:%S')}] 데이터 이상 {key}명 입력 준비", file=sys.stderr, flush=True)
            inputs[key] = prepare(workdir, f"limit-a{key}", people, key, timeout=args.timeout)
        prepared = inputs[key]
        if not prepared["ok"]:
            failures.append(f"{spec['name']} {spec['total']}: 입력 준비 실패 — {prepared.get('error')}")
            continue
        print(f"[{time.strftime('%H:%M:%S')}] 사례 {index}/{len(specs)}: {spec['name']} 합계 {spec['total']}", file=sys.stderr, flush=True)
        record = diagnose(prepared, args.timeout, spec["text"], spec["overlap"], tag=f"case{index:02d}")
        if not record["ok"]:
            failures.append(f"{spec['name']} {spec['total']}: 스크립트 실패 — {record['verify'].get('errorTail') or record['validate'].get('errorTail')}")
            continue
        checks, expected_step, hold, publish = judge_limit_case(spec, record, prepared["runId"], gate)
        bad = [name for name, passed in checks.items() if passed is False]
        text_check = (record["validateOutput"] or {}).get("textCheck") or {}
        rows.append([spec["name"], record["dataAnomalies"], record["textFlagged"], record["reviewTargets"], record["dataAnomalies"] + record["textFlagged"],
                     f"{text_check.get('count')}/{len(text_check.get('targets', []))}/{text_check.get('omitted')}",
                     record["receipt"]["Step"], expected_step, {True: "보류", False: "-", None: "미확인"}[hold], {True: "공개", False: "-", None: "미확인"}[publish],
                     "맞음" if not bad else "어긋남: " + ", ".join(bad)])
        if bad:
            failures.append(f"{spec['name']} {spec['total']}: {', '.join(bad)}")
    print("### [측정] 검수 한도 동작 (한도 %d건, 인원 %d명 입력)" % (REVIEW_LIMIT, people))
    print()
    print(table(["사례", "데이터 이상", "문장 점검 실패", "합계(한 사람 한 번)", "두 수의 단순 합", "validate 건수/목록/생략", "Step", "기대 Step", "Workflow 보류 조건", "공개 조건", "판정"], rows))
    limits = {"process_inputs.py": process_inputs.REVIEW_LIMIT, "verify_artifacts.py": verify_artifacts.REVIEW_LIMIT, "src/data/reviewPolicy.ts": ts_review_limit()}
    print("\n### 한도 값 일치 확인\n")
    print(table(["위치", "REVIEW_LIMIT"], [[name, value] for name, value in limits.items()]))
    if "error" not in gate:
        print("\n### Workflow 보류 동작 (정의를 읽어서 확인)\n")
        print(table(["확인", "결과"], [
            ["보류 동작이 실행을 Failed로 바꾼다", "Failed" in gate["holdWrites"]],
            ["보류 이력이 경고 REVIEW_LIMIT_EXCEEDED를 남긴다", "REVIEW_LIMIT_EXCEEDED" in gate["holdLog"] and "Warning" in gate["holdLog"]]]))
    else:
        print("\n", gate["error"])
    if len(set(limits.values())) != 1:
        failures.append(f"한도 값이 위치마다 다릅니다: {limits}")
    for prepared in inputs.values():
        discard(prepared, args.keep)
    print("\n" + ("모든 사례가 설계대로 동작했습니다." if not failures else "설계와 다른 점:\n- " + "\n- ".join(failures)))
    return 0 if not failures else 1


def run_estimate(_args):
    print(estimate_tables())
    return 0


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest="command", required=True)
    for name, handler in (("scale", run_scale), ("limit", run_limit), ("estimate", run_estimate)):
        command = commands.add_parser(name)
        command.set_defaults(handler=handler)
        if name != "estimate":
            command.add_argument("--workdir", type=Path, default=default_workdir(), help="작업 폴더(저장소 밖)")
            command.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT_SECONDS, help="스크립트 하나당 제한 시간(초)")
            command.add_argument("--keep", action="store_true", help="끝나도 만든 파일을 지우지 않는다")
        if name == "limit":
            command.add_argument("--people", type=int, default=REVIEW_LIMIT + 20, help="입력 한 벌의 응시자 수(한도보다 커야 함)")
        if name == "scale":
            command.add_argument("--sizes", type=int, nargs="+", default=[100, 500, 1000, 3000])
            command.add_argument("--budget-minutes", type=int, default=DEFAULT_BUDGET_MINUTES, help="이 시간을 넘으면 더 큰 인원은 건너뛴다")
            command.add_argument("--explanation-chars", type=int, default=make_inputs.DEFAULT_EXPLANATION_CHARS, help="문항 해설 글자 수(진단 근거 크기에 영향)")
    args = parser.parse_args()
    sys.exit(args.handler(args))


if __name__ == "__main__":
    main()
