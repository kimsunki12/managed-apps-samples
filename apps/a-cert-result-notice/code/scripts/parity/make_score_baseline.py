"""채점 TS 포팅 대조용 기준 데이터를 만든다(로컬 전용, SharePoint 접속·쓰기 없음).

Python 변환기(convert_sources.convert)로 원본 → inputs/ 를 만들고, process_inputs.py 로 normalized.full.json(들여쓰기 2)과
normalized.compact.json(--compact-output)을 만든다. 결과는 저장소 밖 폴더에 둔다(큰 시험 파일은 커밋하지 않는다).

  python scripts/parity/make_score_baseline.py --scripts-repo <Python 정본 저장소 루트> --testdata <_testdata> --out <기준 폴더>

데이터 세트마다 `<out>/<이름>/` 에 inputs/ · source-manifest.json · normalized.full.json · normalized.compact.json · meta.json 이 생긴다.
규칙 파일(contoso-rules.json)이 있는 변형(<이름>)과 없는 변형(<이름>_norules)을 모두 만든다.
"""
import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

CRITERIA_VERSION = "DEMO-NOT-CUSTOMER-APPROVED-v1"
RUN_ID = "parity-run-0001"
CRITERIA_NAME = "기술인증제 및 기준 정보 통합파일"
STD_FIELDS = ["SW(WEB)", "SW(APP)", "SW(BA)", "PM", "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)", "Security(네트워크/클라우드)",
              "Security(보안진단/침투테스트)", "Security(PC/서버/내부정보)", "Security(개인정보/컴플라이언스)", "QA", "TA", "AA", "DBA(Oracle)",
              "DBA(MSSQL)", "DA", "AI(언어)", "AI(비전)", "AI(MLOps)", "DS", "DE", "Infra", "Cloud", "N/W"]
# 바이브 대상(src/domain/vibeFields.ts). SW(BA)는 대상이 아니다(결정기록 J69)
VIBE = ("SW(WEB)", "SW(APP)", "AA")

# 이름: (payload 폴더, 쓸 연도)  — 시험 꾸러미의 기준 정보 통합파일은 가짜이거나 없어서 묶음 안 사본(criteria_fallback.xlsx)을 쓴다
DATASETS = {
    "t1_30": ("payload_t1_30", 2087),
    "t1_100": ("payload_t1_100", 2090),
    "p10_100": ("payload_p10_100", 2089),
    "ba_11": ("payload_ba_11", 2088),
}


def rules_for(overrides):
    weights = {name: (0.8 if name in VIBE else 1) for name in STD_FIELDS}
    weights["SW개발"] = 0.8
    weights.update(overrides)
    return {"rulesVersion": 1, "gradeCuts": {"Expert": 90, "Advanced": 75, "Basic": 60}, "weights": weights,
            "certificateBonus": 5, "scoreCap": 100, "retentionYears": 2}


def stage_raw(files, year, target):
    """한 연도의 원본만 target 에 복사한다(여러 연도 파일이 섞인 시험 꾸러미에서 한 회차만 뽑고, 가짜 기준 통합파일은 뺀다)."""
    target.mkdir(parents=True)
    for path in sorted(files.iterdir()):
        if not path.is_file() or CRITERIA_NAME in path.name:
            continue
        head = path.name[:4]
        if head.isdigit() and int(head) != year:
            continue
        shutil.copyfile(path, target / path.name)


def build(name, config, args, scripts_repo, out_root):
    folder, year = config
    plan = json.loads((args.testdata / folder / "plan.json").read_text(encoding="utf-8"))
    batch_key = plan["batchKey"]
    scripts = scripts_repo / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
    sys.path[:0] = [str(scripts), str(scripts_repo / "backend")]
    import convert_sources

    criteria_fallback = args.criteria_fallback or (scripts / "criteria_fallback.xlsx")
    core_fallback = args.core_fallback or (scripts / "core_skills_fallback.xlsx")
    variants = {name: rules_for({}), f"{name}_norules": None}
    with tempfile.TemporaryDirectory() as temp:
        temp = Path(temp)
        raw = temp / "raw"
        stage_raw(args.testdata / folder / "files", year, raw)
        row, source, _ = convert_sources.convert(raw, temp / "work", batch_key, CRITERIA_VERSION,
                                                 criteria_fallback if criteria_fallback.is_file() else None, None,
                                                 core_fallback if core_fallback.is_file() else None)
        for variant, rules in variants.items():
            target = out_root / variant
            if target.exists():
                shutil.rmtree(target)
            target.mkdir(parents=True)
            rules_path = None
            if rules is not None:
                rules_path = temp / f"rules-{variant}" / "contoso-rules.json"
                rules_path.parent.mkdir()
                rules_path.write_text(json.dumps(rules, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
            manifest = convert_sources.build_inputs(source, target / "inputs", rules_path)
            manifest_path = target / "source-manifest.json"
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
            outputs = {}
            for kind, extra in (("full", []), ("compact", ["--compact-output"])):
                output = target / f"normalized.{kind}.json"
                done = subprocess.run([sys.executable, str(scripts / "process_inputs.py"), "--input-dir", str(target / "inputs"),
                                       "--source-manifest", str(manifest_path), "--batch-key", batch_key, "--run-id", RUN_ID,
                                       "--output", str(output), *extra], capture_output=True, text=True, encoding="utf-8")
                outputs[kind] = {"returncode": done.returncode, "stdout": done.stdout.strip(), "stderr": done.stderr.strip()[-600:]}
                if done.returncode != 0:
                    print(f"[실패] {variant} {kind}: {done.stderr.strip()[-600:]}")
            (target / "meta.json").write_text(json.dumps({"batchKey": batch_key, "runId": RUN_ID, "hasRules": rules is not None,
                                                          "participants": row["participants"], "outputs": outputs},
                                                         ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"{variant}: 입력 {len(manifest)}개, 응시자 {row['participants']}명 → {target}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--scripts-repo", type=Path, required=True, help="process_inputs.py · convert_real_inputs.py 정본이 있는 저장소 루트")
    parser.add_argument("--testdata", type=Path, required=True, help="payload_* 폴더가 있는 _testdata")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--dataset", action="append", choices=sorted(DATASETS))
    parser.add_argument("--criteria-fallback", type=Path, help="묶음 안 기준 정보 사본(기본: scripts 폴더의 criteria_fallback.xlsx)")
    parser.add_argument("--core-fallback", type=Path, help="묶음 안 핵심스킬 정의 사본(기본: scripts 폴더의 core_skills_fallback.xlsx)")
    args = parser.parse_args()
    for name in args.dataset or sorted(DATASETS):
        build(name, DATASETS[name], args, args.scripts_repo.resolve(), args.out)


if __name__ == "__main__":
    main()
