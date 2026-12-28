"""규모 측정(e2e_scale.ts)에 쓸 합성 원본을 저장소 밖에 만든다.

  python -X utf8 scripts/parity/e2e_scale_prep.py [--repo <파이썬 정본 작업 폴더>] [--output <폴더>] [--sizes 300 500]

만드는 것(이미 있으면 건너뛴다):
  <output>/raw-ok/n<N>/raw/*            채점까지 갈 수 있는 원본 7개(앱이 SharePoint 에서 읽는 것과 같은 모양)
  <output>/raw-ok/n<N>/expected.json    파이썬 변환기가 그 원본에서 얻은 값(inputHash · 정렬 해시 · 인원 · 변환 출력 크기)
  <output>/criteria_fallback.xlsx       파이썬 생성기가 변환할 때 쓴 「기준 정보」 사본. 시험 데이터의 기준표(08_운영기준표)는 이 사본에서 나오므로
                                        e2e_scale.ts 가 이 파일을 쓰면 inputHash 가 파이썬과 같아야 한다.
합성 데이터 생성은 인원 300 → 약 1.5분, 500 → 약 2.5분이 걸린다(파이썬 변환기). 이 폴더는 커밋하지 않는다.
"""

import argparse
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

sys.dont_write_bytecode = True
DEFAULT_REPO = Path(r"C:\Contoso_Contoso\이관묶음_B프라임\_zip8_wt")
DEFAULT_OUTPUT = Path(tempfile.gettempdir()) / "e2e_scale" / "synth"


def generate(repo: Path, output: Path, sizes: list[int]) -> None:
    missing = [size for size in sizes if not (output / "raw-ok" / f"n{size}" / "raw").is_dir()]
    if not missing:
        print(f"합성 원본이 이미 있습니다: {output} (크기 {sizes})")
        return
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
    command = [sys.executable, "-X", "utf8", str(repo / "backend" / "generate_whole_set_cases.py"), "--output", str(output),
               "--sizes", *map(str, missing), "--cases", "raw-ok", "--raw"]
    print("생성:", " ".join(command))
    subprocess.run(command, cwd=repo, env=env, check=True)


def write_criteria(repo: Path, output: Path) -> Path:
    """생성기(raw_convert)와 같은 방법으로 스킬 묶음에 들어가는 criteria_fallback.xlsx 를 꺼낸다."""
    target = output / "criteria_fallback.xlsx"
    if target.exists():
        return target
    sys.path[:0] = [str(repo / "backend"), str(repo / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts")]
    import package_skill  # noqa: E402
    import real_shape_inputs as real  # noqa: E402

    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "criteria_source.xlsx"
        real.write_real_criteria(source)
        archive = Path(work) / "skill.zip"
        package_skill.package(archive, source)
        with ZipFile(archive) as bundle:
            name = next(entry for entry in bundle.namelist() if entry.endswith("scripts/criteria_fallback.xlsx"))
            target.write_bytes(bundle.read(name))
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", type=Path, default=DEFAULT_REPO)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--sizes", type=int, nargs="+", default=[300, 500])
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    generate(args.repo, args.output, args.sizes)
    print("기준 정보 사본:", write_criteria(args.repo, args.output))


if __name__ == "__main__":
    main()
