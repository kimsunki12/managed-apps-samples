"""앱 산출물(src/engine/artifacts) 포팅 대조: Python 정본으로 기대 파일을 만들고(gen), TS 결과와 파일 단위로 비교한다(run).

  python scripts/parity/artifacts_parity.py gen --out <저장소 밖 폴더> [--scripts <정본 scripts 폴더>] [--only n30,n100]
  python scripts/parity/artifacts_parity.py scan --out <폴더>          # 전체 결과의 정수값 실수 경로(FLOAT_PATHS) 점검
  python scripts/parity/artifacts_parity.py mutate --out <폴더>        # 이상 입력(검증 오류·문장 점검·경계값) 사례의 정본 기대값 생성 → run이 같이 대조
  python scripts/parity/artifacts_parity.py golden --dataset ba11      # 작은 마스킹 데이터를 tests/fixtures/artifacts_parity에 고정 자료로 내보냄(npm test가 사용)
  python scripts/parity/artifacts_parity.py run --out <폴더>           # node로 TS 쪽 비교(artifacts_parity_run.ts)를 돌린다
  python scripts/parity/artifacts_baseline.py all                      # 실제 CDX 실행 결과(_baseline\results)와 바이트 대조(artifacts_baseline_run.ts) — 자세한 사용법은 그 파일 머리말

정본은 이관묶음의 contoso-processing/scripts(plan_chunks · chunk_format · slim_chunk · assemble_index · validate_diagnostics)이고,
이 도구는 그것들을 읽고 호출만 한다. 입력(normalized.full.json)은 process_inputs.py의 결과를 그대로 쓴다.
진단 문장은 AI가 쓰므로 결정적이지 않다: 가짜 진단(scripts/scale_test/make_diagnostics.py)을 만들어 구간별 파일로 고정하고 TS에 같은 파일을 입력으로 준다.
큰 파일은 --out(저장소 밖)에만 쓰고 저장소에는 커밋하지 않는다. SharePoint·CDX·Contoso에는 접속하지 않는다.
"""

import argparse
import importlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import types
import uuid
from pathlib import Path

sys.dont_write_bytecode = True
REPO = Path(__file__).resolve().parents[2]
DEFAULT_SCRIPTS = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_zip8_wt\agents\certification-operations\behaviors\contoso-processing\scripts")
TESTDATA = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_testdata")
SYNTH = Path(r"C:\Contoso_Contoso\성능시험\b프라임_합성")
E2E_BASE = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_e2e_tmp\base\n100")
WORK = Path(os.environ.get("TEMP", ".")) / "artifacts_parity"


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def make_id(name):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "contoso-artifacts-parity/" + name))


def datasets():
    """(이름, 입력 폴더, source-manifest, batchKey, runId). 이 PC에 없는 것은 건너뛴다."""
    items = [
        ("n30", WORK / "src" / "n30" / "inputs", WORK / "src" / "n30" / "source-manifest.json", "2099-1-PM", make_id("n30")),
        ("n100", WORK / "src" / "n100" / "inputs", WORK / "src" / "n100" / "source-manifest.json", "2096-1-PM", make_id("n100")),
        ("p10", WORK / "src" / "p10" / "inputs", WORK / "src" / "p10" / "source-manifest.json", "2089-1-PM", "15b1fb36-2db7-43f7-9377-ef094aa17f85"),
        ("ba11", TESTDATA / "payload_ba_11" / "convert_check" / "inputs", TESTDATA / "payload_ba_11" / "convert_check" / "source-manifest.json",
         "2088-1-SW_BA", "b0132299-4dd2-46fd-a41e-dea7133abfb6"),
        ("e2e_n100", E2E_BASE / "inputs", E2E_BASE / "source-manifest.json", "2030-1", "5d1d8a52-0c5e-5f39-9a52-4c0b6a6f1e01"),
    ]
    for case, size in (("base", 300), ("review-limit-100", 300), ("review-limit-101", 300), ("warnings-mix", 100), ("track-sparse", 100),
                       ("no-review", 100), ("not-applied", 100), ("comparison-mismatch", 100), ("raw-full", 100)):
        folder = SYNTH / case / f"n{size}"
        items.append((f"syn_{case}_n{size}", folder / "inputs", folder / "source-manifest.json", "2030-1", make_id(f"syn/{case}/{size}")))
    return [item for item in items if item[1].is_dir() and item[2].is_file()]


def load_scripts(scripts):
    """정본 scripts 폴더를 맨 앞에 올리고 모듈을 불러온다. 저장소 사본이 먼저 불리지 않도록 가짜 진단 도구보다 먼저 불러온다."""
    sys.path.insert(0, str(scripts))
    names = ("chunk_format", "validate_diagnostics", "plan_chunks", "slim_chunk", "assemble_index", "run_error")
    mods = {name: importlib.import_module(name) for name in names}
    common = types.ModuleType("common")  # scale_test.common 대신: 정본 폴더는 이미 올렸으므로 use_paths는 할 일이 없다
    common.use_paths = lambda: None
    sys.modules["common"] = common
    spec = importlib.util.spec_from_file_location("parity_make_diagnostics", REPO / "scripts" / "scale_test" / "make_diagnostics.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    mods["make_diagnostics"] = module
    return mods


def run_process_inputs(scripts, ds, full_path):
    name, inputs, manifest, batch_key, run_id = ds
    done = subprocess.run(
        [sys.executable, "-X", "utf8", str(scripts / "process_inputs.py"), "--input-dir", str(inputs), "--source-manifest", str(manifest),
         "--batch-key", batch_key, "--run-id", run_id, "--output", str(full_path)],
        capture_output=True, encoding="utf-8", env=dict(os.environ, PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1"))
    return done.returncode, (done.stderr or done.stdout)[-400:]


def write_text(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(text.encode("utf-8"))


def build_drafts(mods, normalized_chunk, empty_ids=()):
    """make_diagnostics.build와 같지만 문장 점검에 걸린 것도 그대로 둔다(실제 데이터의 스킬 이름에 숫자가 있으면 템플릿이 걸린다)."""
    make = mods["make_diagnostics"]
    evidence = {(item["employeeId"], item["skill"]): item for item in normalized_chunk["diagnosticEvidence"]}
    return [make.draft_for(c, evidence, c["id"] in set(empty_ids)) for c in normalized_chunk["candidates"]]


def diag_for(mods, normalized_chunk, kind):
    if kind == "plain":
        return build_drafts(mods, normalized_chunk)
    ids = [c["id"] for c in normalized_chunk["candidates"]]
    diagnostics = build_drafts(mods, normalized_chunk, {cid for index, cid in enumerate(ids) if index % 7 == 3})
    for index, draft in enumerate(diagnostics):
        if index % 11 == 5:
            (draft["strengths"] or draft["weaknesses"])[0] += " 실패"
        if index % 13 == 6:
            draft["summary"] = draft["summary"] + " 상위 3% 입니다."
    return diagnostics


def gen_variant(mods, d, plan_raw, plan, chunks, name, spec, number_mode):
    """한 변형: 구간별 가짜 진단을 고정 파일로 쓰고 정본 slim_chunk로 저장 파일을 만든 뒤 assemble_index로 색인을 만든다."""
    cf, slim, asm = mods["chunk_format"], mods["slim_chunk"], mods["assemble_index"]
    vdir = d / "variants" / name
    if vdir.exists():
        shutil.rmtree(vdir)
    store = vdir / "store"
    store.mkdir(parents=True)
    parent = d / ("parent_js" if number_mode == "js" else "parent")
    for path in parent.iterdir():
        shutil.copy2(path, store / path.name)
    expect = {"slim": {}, "numberMode": number_mode}
    for item in spec["chunks"]:
        no, attempt, child, diag_kind = item["no"], item["attempt"], item.get("childRunId"), item["diag"]
        diagnostics = diag_for(mods, chunks[no], diag_kind)
        diag_name = f"d_{no:03d}.a{attempt}.json"
        write_text(vdir / "diag" / diag_name, compact(diagnostics))
        item["diagFile"] = diag_name
        try:
            built = slim.build(plan_raw, chunks[no], json.loads((vdir / "diag" / diag_name).read_text("utf-8")), attempt, child, number_mode == "js")
            slim.write(store, built)
            expect["slim"][f"{no}.{attempt}"] = slim.summary_of(built)
        except cf.ChunkError as error:
            expect["slim"][f"{no}.{attempt}"] = {"status": "failed", "code": error.code, "detail": str(error)}
    write_text(vdir / "spec.json", compact(spec))
    row_attempts = {int(k): v for k, v in (spec.get("rowAttempts") or {}).items()} or None
    try:
        result = asm.assemble_directory(store, row_attempts=row_attempts)
        expect["index"] = {"status": "ok", "Step": result["Step"], "RunError": result["RunError"], "ResultCount": result["ResultCount"]}
    except cf.ChunkError as error:
        expect["index"] = {"status": "failed", "code": error.code, "detail": str(error), "missing": getattr(error, "missing", None)}
    if spec.get("incomplete"):
        # 마지막 구간의 meta를 뺀 사본: 빠진 구간 번호만 돌려줘야 한다(CHUNKS_INCOMPLETE)
        partial = vdir / "store_partial"
        shutil.copytree(store, partial)
        for path in partial.glob(f"c{plan['chunkCount']:03d}.a*.meta.json"):
            path.unlink()
        (partial / cf.INDEX_NAME).unlink(missing_ok=True)
        try:
            asm.assemble_directory(partial, row_attempts=row_attempts, verify_files=False)
            expect["incomplete"] = {"status": "ok"}
        except cf.ChunkError as error:
            expect["incomplete"] = {"status": "failed", "code": error.code, "missing": getattr(error, "missing", None)}
        shutil.rmtree(partial)
    write_text(vdir / "expect.json", compact(expect))
    return expect


def gen_dataset(mods, scripts, ds, out):
    cf, plan_chunks = mods["chunk_format"], mods["plan_chunks"]
    name = ds[0]
    d = out / name
    d.mkdir(parents=True, exist_ok=True)
    full_path = d / "full.json"
    if not full_path.exists():
        code, tail = run_process_inputs(scripts, ds, full_path)
        if code != 0:
            return {"name": name, "status": "process_failed", "detail": tail}
    full = json.loads(full_path.read_text("utf-8"))
    summary, _ = plan_chunks.plan(full, None, d / "parent")
    write_text(d / "plan.summary.json", compact(summary))
    info = {"name": name, "headcount": len(full["candidates"]), "status": summary["status"], "variants": []}
    if summary["status"] == "hold":
        return info
    plan_raw = (d / "parent" / cf.PLAN_NAME).read_bytes()
    plan, plan_sha = cf.parse_plan(plan_raw), cf.plan_sha_of(plan_raw)
    chunks = {}
    for no in range(1, plan["chunkCount"] + 1):
        chunks[no] = cf.select_chunk(full, plan, no, plan_sha)
        write_text(d / "chunks" / f"n_{no:03d}.json", compact(chunks[no]))
    count = plan["chunkCount"]

    def spec_of(**extra):
        return {"chunks": [{"no": no, "attempt": 1, "diag": "plain"} for no in range(1, count + 1)], **extra}

    expect = {"plain": gen_variant(mods, d, plan_raw, plan, chunks, "plain", {**spec_of(), "incomplete": True}, "python")}
    flagged = spec_of()
    for item in flagged["chunks"]:
        item["diag"] = "flagged"
        item["childRunId"] = make_id(f"{name}/child/{item['no']}")
    expect["flagged"] = gen_variant(mods, d, plan_raw, plan, chunks, "flagged", flagged, "python")
    retry = spec_of(rowAttempts={"1": 2})
    retry["chunks"] = [{"no": 1, "attempt": 1, "diag": "plain"},
                       {"no": 1, "attempt": 2, "diag": "flagged", "childRunId": make_id(f"{name}/retry")}] + retry["chunks"][1:]
    expect["retry"] = gen_variant(mods, d, plan_raw, plan, chunks, "retry", retry, "python")
    # js 숫자 모드: 정수값 실수를 정수로 쓰는 시험용 옵션(정본의 --js-numbers). 실수 표지 없이도 TS와 같아야 한다.
    js_summary, _ = plan_chunks.plan(full, None, d / "parent_js", None, True)
    write_text(d / "plan_js.summary.json", compact(js_summary))
    js_raw = (d / "parent_js" / cf.PLAN_NAME).read_bytes()
    js_plan, js_sha = cf.parse_plan(js_raw), cf.plan_sha_of(js_raw)
    js_chunks = {no: cf.select_chunk(full, js_plan, no, js_sha) for no in range(1, js_plan["chunkCount"] + 1)}
    expect["js"] = gen_variant(mods, d, js_raw, js_plan, js_chunks, "js", spec_of(), "js")
    info["variants"] = list(expect)
    info["chunks"] = count
    return info


def cmd_gen(args):
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    scripts = Path(args.scripts)
    mods = load_scripts(scripts)
    only = set(args.only.split(",")) if args.only else None
    report = []
    for ds in datasets():
        if only and ds[0] not in only:
            continue
        info = gen_dataset(mods, scripts, ds, out)
        print(json.dumps(info, ensure_ascii=False), flush=True)
        report.append(info)
    write_text(out / "gen_report.json", compact(report))
    return 0


def walk(value, path, found):
    if isinstance(value, dict):
        for key, item in value.items():
            walk(item, f"{path}.{key}" if path else key, found)
    elif isinstance(value, list):
        for item in value:
            walk(item, path, found)
    elif isinstance(value, (bool, str)) or value is None:
        return
    else:
        entry = found.setdefault(path, {"int": 0, "float_int": 0, "float_frac": 0})
        if isinstance(value, int):
            entry["int"] += 1
        elif value.is_integer():
            entry["float_int"] += 1
        else:
            entry["float_frac"] += 1


def cmd_scan(args):
    total = {}
    for path in sorted(Path(args.out).glob("*/full.json")):
        found = {}
        walk(json.loads(path.read_text("utf-8")), "", found)
        for key, entry in found.items():
            agg = total.setdefault(key, {"int": 0, "float_int": 0, "float_frac": 0})
            for field in agg:
                agg[field] += entry[field]
    is_float = lambda v: v["float_int"] or v["float_frac"]  # noqa: E731
    print(json.dumps({
        "floatPaths": sorted(k for k, v in total.items() if is_float(v)),
        "mixed": {k: v for k, v in total.items() if v["int"] and v["float_int"]},
        "intPaths": sorted(k for k, v in total.items() if not is_float(v)),
    }, ensure_ascii=False, indent=1))
    return 0


def mutation_cases(mods, plan, chunk, chunk_other, diag, diag_other):
    """정상 입력 하나에서 파생한 이상 입력(진단 검증 오류·문장 점검 코드·경계값). (이름, {diag, chunk?, attempt, childRunId?})."""
    vd = mods["validate_diagnostics"]
    cases = []

    def add(name, diagnostics=None, normalized=None, attempt=1, child=None):
        case = {"name": name, "diag": copy_of(diag) if diagnostics is None else diagnostics, "attempt": attempt, "childRunId": child}
        if normalized is not None:
            case["chunk"] = normalized
        cases.append(case)

    def copy_of(value):
        return json.loads(json.dumps(value))

    def with_diag(name, edit, **extra):
        data = copy_of(diag)
        edit(data)
        add(name, data, **extra)

    def with_chunk(name, edit, **extra):
        data = copy_of(chunk)
        edit(data)
        add(name, None, data, **extra)

    add("base")
    add("child_uuid", child="11111111-2222-3333-4444-555555555555")
    add("child_not_uuid", child="not-a-uuid")
    add("child_empty", child="")
    add("child_upper", child="ABCDEF12-2222-3333-4444-555555555555")
    for attempt in (0, 2, 3, 4, 9, -1):
        add(f"attempt_{attempt}", attempt=attempt)
    add("not_list", {"employeeId": "x"})
    add("empty_list", [])
    add("null_element", [None] + copy_of(diag)[1:])
    add("string_element", ["abc"] + copy_of(diag)[1:])
    with_diag("drop_last", lambda d: d.pop())
    with_diag("unknown_id", lambda d: d.__setitem__(0, {**d[0], "employeeId": "P0000000000000000"}))
    with_diag("duplicate_id", lambda d: d.__setitem__(len(d) - 1, copy_of(d[0])))
    with_diag("id_not_str", lambda d: d[0].__setitem__("employeeId", 7))
    with_diag("missing_summary", lambda d: d[0].pop("summary"))
    with_diag("extra_key", lambda d: d[0].__setitem__("finalScore", 1))
    with_diag("summary_int", lambda d: d[0].__setitem__("summary", 5))
    with_diag("summary_null", lambda d: d[0].__setitem__("summary", None))
    with_diag("strengths_not_list", lambda d: d[0].__setitem__("strengths", "text"))
    with_diag("strengths_5", lambda d: d[0].__setitem__("strengths", d[0]["strengths"] * 3))
    with_diag("strengths_4", lambda d: d[0].__setitem__("strengths", d[0]["strengths"] * 2))
    with_diag("strengths_1", lambda d: d[0].__setitem__("strengths", d[0]["strengths"][:1]))
    with_diag("strengths_0", lambda d: d[0].__setitem__("strengths", []))
    with_diag("strengths_item_int", lambda d: d[0]["strengths"].__setitem__(0, 3))
    with_diag("weaknesses_3", lambda d: d[0].__setitem__("weaknesses", d[0]["weaknesses"] + ["보완할 점을 하나 더 적었습니다."]))
    with_diag("skills_not_list", lambda d: d[0].__setitem__("skills", {}))
    with_diag("skills_drop", lambda d: d[0]["skills"].pop())
    with_diag("skills_dup", lambda d: d[0]["skills"].__setitem__(1, copy_of(d[0]["skills"][0])))
    with_diag("skills_foreign_title", lambda d: d[0]["skills"][0].__setitem__("title", "없는 스킬"))
    with_diag("skills_title_int", lambda d: d[0]["skills"][0].__setitem__("title", 3))
    with_diag("skills_extra_key", lambda d: d[0]["skills"][0].__setitem__("rate", 1))
    with_diag("skills_missing_key", lambda d: d[0]["skills"][0].pop("comment"))
    with_diag("skills_not_dict", lambda d: d[0]["skills"].__setitem__(0, "x"))
    with_diag("comment_int", lambda d: d[0]["skills"][0].__setitem__("comment", 3))
    with_diag("keys_empty", lambda d: d[0]["skills"][0].__setitem__("evidenceQuestionKeys", []))
    with_diag("keys_dup", lambda d: d[0]["skills"][0].__setitem__("evidenceQuestionKeys", d[0]["skills"][0]["evidenceQuestionKeys"][:1] * 2))
    with_diag("keys_foreign", lambda d: d[0]["skills"][0].__setitem__("evidenceQuestionKeys", ["f" * 64]))
    with_diag("keys_not_str", lambda d: d[0]["skills"][0].__setitem__("evidenceQuestionKeys", [1]))
    with_diag("keys_not_list", lambda d: d[0]["skills"][0].__setitem__("evidenceQuestionKeys", "abc"))
    # 문장 점검(검사 오류가 아니라 검수 대상으로 올라가는 것들)
    texts = {
        "summary_blank": ("summary", "   "), "summary_short": ("summary", "짧습니다."), "summary_nbsp": ("summary", "\u00a0\u00a0"),
        "summary_nel": ("summary", "\u0085"), "summary_fs": ("summary", "\u001c\u001d"), "summary_bom": ("summary", "\ufeff"),
        "summary_zwsp": ("summary", "\u200b"), "summary_ideographic": ("summary", "\u3000\u3000"),
        "summary_bold_extra": ("summary", "**임의 강조**가 있고 **무등급**과 **Basic 등급**도 있습니다. 한 문장 더 있습니다. 또 한 문장입니다."),
        "summary_digit": ("summary", "이번 점수는 95점입니다. 다음 단계가 기대됩니다. 꾸준히 해 보시기 바랍니다."),
        "summary_target": ("summary", "**무등급**이며 **Basic 등급**이 다음 목표입니다. Target 등급인 Expert를 달성하지 못했습니다. 눈앞에 있습니다."),
        "summary_target_near": ("summary", "**무등급**이며 **Basic 등급**이 다음 목표입니다. Target 등급인 Advanced를 눈앞에 두고 있습니다."),
        "summary_target_done": ("summary", "**무등급**이며 **Basic 등급**이 다음 목표입니다. Target 등급인 Basic을 달성하지 못했습니다."),
        "strength_forbidden": ("strengths0", "이 영역은 미흡하지 않고 실패도 없으며 부족함이 없습니다."),
        "strength_digit": ("strengths0", "정답률이 95%이며 3문항을 맞히셨습니다."),
        "strength_compare": ("strengths0", "다른 응시자보다 순위가 높고 상위권입니다. https://example.com 참고."),
        "strength_beyond": ("strengths0", "앞으로 Tech Master 와 전문위원 경로도 보입니다."),
        "strength_content": ("strengths0", "난이도가 높은 예비 문항도 풀었고 교육과정도 이수했습니다."),
        "strength_interp": ("strengths0", "실무 역량이 매우 뛰어난 것으로 단정할 수 있습니다."),
        "strength_empty": ("strengths0", ""), "strength_ws_tab": ("strengths0", "\t\n"),
        "strength_surrogates": ("strengths0", "😀" * 40 + "."),
        "skill_bold": ("skill0", "**강조** 표기가 들어 있습니다. 둘째 문장입니다."),
        "skill_grade": ("skill0", "이 영역은 등급 상승에 도움이 됩니다. 둘째 문장입니다."),
        "skill_digit": ("skill0", "정답률이 3/5 입니다. 둘째 문장입니다."),
        "skill_three": ("skill0", "첫째 문장입니다. 둘째 문장입니다. 셋째 문장입니다. 넷째 문장입니다."),
        "skill_ellipsis": ("skill0", "첫째 문장이…? 둘째 문장입니다!! 셋째 문장입니다。"),
    }
    for name, (field, value) in texts.items():
        def edit(d, field=field, value=value):
            if field == "summary":
                d[0]["summary"] = value
            elif field == "strengths0":
                d[0]["strengths"][0] = value
            else:
                d[0]["skills"][0]["comment"] = value
        with_diag(f"text_{name}", edit)
    # 글자 수 경계: 코드 포인트 기준(파이썬)과 UTF-16 길이(JS)가 다른 이모지
    for kind, (low, high) in vd.LENGTHS.items():
        for delta in (-1, 0, 1):
            for emoji in (0, 5):
                body = "가나다라마바사아자차카타파하" * 40
                length = (low - 1 if delta < 0 else high + (1 if delta > 0 else 0)) - emoji
                if delta == 0:
                    length = high - emoji
                text = body[: max(0, length - 1)] + "." + "😀" * emoji
                if kind == "growth":
                    key = ("summary", text)
                elif kind == "highlight":
                    key = ("strengths0", text)
                else:
                    key = ("skill0", text)
                def edit(d, key=key):
                    field, value = key
                    if field == "summary":
                        d[0]["summary"] = value
                    elif field == "strengths0":
                        d[0]["strengths"][0] = value
                    else:
                        d[0]["skills"][0]["comment"] = value
                with_diag(f"len_{kind}_{delta}_{emoji}", edit)
    # 구간 입력·다른 구간 진단
    add("other_chunk_diag", diag_other)
    with_chunk("chunk_no_marker", lambda c: c.pop("chunk"))
    with_chunk("chunk_marker_not_dict", lambda c: c.__setitem__("chunk", 3))
    with_chunk("chunk_no_wrong", lambda c: c["chunk"].__setitem__("no", c["chunk"]["no"] + 1))
    with_chunk("chunk_no_string", lambda c: c["chunk"].__setitem__("no", str(c["chunk"]["no"])))
    with_chunk("chunk_plansha_wrong", lambda c: c["chunk"].__setitem__("planSha256", "0" * 64))
    with_chunk("chunk_personkeys_reordered", lambda c: c["chunk"]["personKeys"].reverse())
    with_chunk("chunk_personkeys_missing", lambda c: c["chunk"].__setitem__("personKeys", c["chunk"]["personKeys"][:-1]))
    with_chunk("chunk_candidates_reordered", lambda c: c["candidates"].reverse())
    with_chunk("chunk_step_wrong", lambda c: c.__setitem__("completedStep", 2))
    with_chunk("chunk_rules_wrong", lambda c: c.__setitem__("rulesVersion", "x"))
    with_chunk("chunk_criteria_wrong", lambda c: c.__setitem__("criteriaVersion", "x"))
    with_chunk("chunk_batch_wrong", lambda c: c.__setitem__("batchKey", "x"))
    with_chunk("chunk_run_wrong", lambda c: c.__setitem__("runId", "x"))
    with_chunk("chunk_inputhash_wrong", lambda c: c.__setitem__("inputHash", "x"))
    with_chunk("chunk_evidence_dropped", lambda c: c["diagnosticEvidence"].pop())
    with_chunk("chunk_questions_dropped", lambda c: c.__setitem__("questions", []))
    with_chunk("chunk_extra_candidate", lambda c: c["candidates"].append(copy_of(c["candidates"][0])))
    add("chunk_other_chunk_input", diag_other, copy_of(chunk_other))
    return cases


def cmd_mutate(args):
    out = Path(args.out)
    mods = load_scripts(Path(args.scripts))
    cf, slim = mods["chunk_format"], mods["slim_chunk"]
    names = args.only.split(",") if args.only else ["n30", "ba11", "syn_warnings-mix_n100"]
    report = []
    for name in names:
        d = out / name
        if not (d / "parent" / cf.PLAN_NAME).is_file():
            continue
        full = json.loads((d / "full.json").read_text("utf-8"))
        plan_raw = (d / "parent" / cf.PLAN_NAME).read_bytes()
        plan, plan_sha = cf.parse_plan(plan_raw), cf.plan_sha_of(plan_raw)
        chunks = {no: cf.select_chunk(full, plan, no, plan_sha) for no in (1, 2)}
        diag, diag_other = diag_for(mods, chunks[1], "plain"), diag_for(mods, chunks[2], "plain")
        folder = out / "mutations" / name
        if folder.exists():
            shutil.rmtree(folder)
        tally = {"ok": 0, "failed": 0, "crash": 0}
        for index, case in enumerate(mutation_cases(mods, plan, chunks[1], chunks[2], diag, diag_other)):
            normalized = case.get("chunk", chunks[1])
            try:
                built = slim.build(plan_raw, normalized, case["diag"], case["attempt"], case["childRunId"], False)
                expect = slim.summary_of(built)
            except cf.ChunkError as error:
                expect = {"status": "failed", "code": error.code, "detail": str(error)}
            except Exception as error:  # noqa: BLE001 - 정본이 검사 없이 터지는 경로도 기록한다(TS는 어떤 오류든 내야 한다)
                expect = {"status": "crash", "error": type(error).__name__}
            tally[expect["status"]] += 1
            case["expect"] = expect
            if expect["status"] == "ok":
                vd = mods["validate_diagnostics"]
                by_id = {c["id"]: c for c in normalized["candidates"]}
                case["extra"] = {
                    "textChecks": {item["employeeId"]: [[r["field"], r["label"], r["code"], r["message"]] for r in vd.text_check_results(item, by_id.get(item["employeeId"]))]
                                   for item in case["diag"]},
                    "reviewTargets": vd.review_targets(normalized, case["diag"]),
                    "textCheckSummary": vd.text_check_summary(normalized, case["diag"]),
                }
            write_text(folder / f"{index:03d}.json", compact(case))
        write_text(folder / "_index.json", compact({"dataset": name, "count": sum(tally.values()), "tally": tally}))
        report.append({"dataset": name, **tally})
        print(json.dumps(report[-1], ensure_ascii=False), flush=True)
    return 0


def run_error_cases(mods):
    """정본 run_error.run_error의 기대 문자열(공백 변형·시스템 문구·경로·120자 경계·유니코드 숫자 포함)."""
    ri = mods["run_error"]
    details = [
        "간단한 사유입니다.", "  여러   공백\n줄바꿈\t탭  ", "[INVALID_DIAGNOSIS] 진단의 응시자가 이 구간의 인원과 다릅니다.", "[INVALID_DIAGNOSIS] [OTHER] x",
        "[lower_case] 사유", "[A1_B2] 숫자 포함 코드", "[Errno 2] No such file or directory: 'C:\\x\\y.json'",
        "파일을 읽을 수 없습니다: [Errno 13] Permission denied: 'C:\\Contoso\\a.json'", "Expecting value: line 1 column 1 (char 0)",
        "x.json이 잘못됨: Expecting ',' delimiter: line 3 column 5 (char 20)", "'utf-8' codec can't decode byte 0xff in position 0: invalid start byte",
        "경로 C:\\Users\\kim\\a b.json 에서 실패", "가" * 200, "가나다 " * 60, "😀" * 150, ("가" * 100) + " " + ("나" * 100), "가" * 110, "가" * 105,
        "", "   ", "\x1c\x1d", "\x85", "\u00a0x\u00a0", "\u3000사유\u3000", "\ufeffx", "\u200bx", "사유 [Errno 2] 끝", "끝에 콜론:", "끝에 쉼표, ", "끝에 (",
        "한글 \u0661\u0662\u0663 [Errno \u0663] x", "ａｂｃ: line １ column ２ (char ３)", "[X] ", "[X]  공백 둘", "줄\u2028바꿈\u2029끝",
    ]
    return [{"code": code, "detail": detail, "runError": ri.run_error(code, detail), "plain": ri.plain_sentence(detail)}
            for detail in details for code in ("FAILED_CODE",)]


def cmd_golden(args):
    """작은 데이터 세트 하나를 저장소 시험용 고정 자료로 내보낸다: 입력(full.json 압축본)·진단 파일·정본이 만든 파일의 크기·sha256(golden.json). 개인정보가 없는 마스킹 데이터만 쓸 것."""
    mods = load_scripts(Path(args.scripts))
    cf = mods["chunk_format"]
    write_text(Path(args.to) / "run_error_cases.json", compact(run_error_cases(mods)))
    source, target = Path(args.out) / args.dataset, Path(args.to) / args.dataset
    if target.exists():
        shutil.rmtree(target)
    full = json.loads((source / "full.json").read_text("utf-8"))
    write_text(target / "full.json", compact(full))
    golden = {"dataset": args.dataset, "plan": json.loads((source / "plan.summary.json").read_text("utf-8")),
              "planJs": json.loads((source / "plan_js.summary.json").read_text("utf-8")), "variants": {}}
    written = {}  # 같은 진단 파일(내용 동일)을 변형마다 또 두지 않는다
    for name in args.variants.split(","):
        vdir = source / "variants" / name
        spec = json.loads((vdir / "spec.json").read_text("utf-8"))
        shared = {}
        for item in spec["chunks"]:
            text = (vdir / "diag" / item["diagFile"]).read_text("utf-8")
            if text in written:
                shared[item["diagFile"]] = written[text]
            else:
                written[text] = name
                write_text(target / "diag" / name / item["diagFile"], text)
        files = {path.name: {"bytes": path.stat().st_size, "sha256": cf.sha256_bytes(path.read_bytes())} for path in sorted((vdir / "store").iterdir())}
        golden["variants"][name] = {"spec": spec, "expect": json.loads((vdir / "expect.json").read_text("utf-8")), "files": files, "diagDirs": shared}
    write_text(target / "golden.json", compact(golden))
    print(json.dumps({"to": str(target), "bytes": sum(p.stat().st_size for p in target.rglob("*") if p.is_file())}, ensure_ascii=False))
    return 0


def cmd_run(args):
    runner = REPO / "scripts" / "parity" / "artifacts_parity_run.ts"
    return subprocess.run(["node", str(runner), str(args.out), *([args.only] if args.only else [])], cwd=REPO).returncode


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    gen = sub.add_parser("gen")
    gen.add_argument("--out", default=str(WORK / "parity"))
    gen.add_argument("--scripts", default=str(DEFAULT_SCRIPTS))
    gen.add_argument("--only")
    scan = sub.add_parser("scan")
    scan.add_argument("--out", default=str(WORK / "parity"))
    mutate = sub.add_parser("mutate")
    mutate.add_argument("--out", default=str(WORK / "parity"))
    mutate.add_argument("--scripts", default=str(DEFAULT_SCRIPTS))
    mutate.add_argument("--only")
    golden = sub.add_parser("golden")
    golden.add_argument("--out", default=str(WORK / "parity"))
    golden.add_argument("--scripts", default=str(DEFAULT_SCRIPTS))
    golden.add_argument("--dataset", default="ba11")
    golden.add_argument("--variants", default="plain,retry,js")
    golden.add_argument("--to", default=str(REPO / "tests" / "fixtures" / "artifacts_parity"))
    run = sub.add_parser("run")
    run.add_argument("--out", default=str(WORK / "parity"))
    run.add_argument("--only")
    args = parser.parse_args()
    return {"gen": cmd_gen, "scan": cmd_scan, "mutate": cmd_mutate, "golden": cmd_golden, "run": cmd_run}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
