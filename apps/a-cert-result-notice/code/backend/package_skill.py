import argparse
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing"
BACKEND = Path(__file__).resolve().parent
CRITERIA_SHEET = "직무별 가점자격증"
# 원본 변환 단계가 스킬 폴더 안에서 단독으로 돌도록 backend의 같은 파일을 scripts에 함께 넣는다(사본을 따로 두지 않는다)
CONVERTER_MODULES = (
    "convert_real_inputs.py", "intake_plan.py", "standard_names.py", "name_aliases.py", "name_aliases.json",
    "generate_mock_inputs.py", "link_rule.py",
)
SKILL_MEMBERS = (
    Path("SKILL.md"),
    Path("references") / "source-download.md",
    Path("scripts") / "process_inputs.py",
    Path("scripts") / "core_skill_definitions.py",
    Path("scripts") / "validate_diagnostics.py",
    Path("scripts") / "stage_tool_outputs.py",
    Path("scripts") / "convert_sources.py",
    Path("scripts") / "result_payloads.py",
    Path("scripts") / "verify_artifacts.py",
    Path("scripts") / "result_chunks.py",
)


def reduced_criteria(source, target):
    """기준 정보 통합파일에서 변환기가 읽는 「직무별 가점자격증」 시트만 값으로 옮긴 작은 사본을 만든다."""
    from openpyxl import Workbook, load_workbook

    book = load_workbook(source, read_only=True, data_only=True)
    try:
        if CRITERIA_SHEET not in book.sheetnames:
            raise ValueError(f"{CRITERIA_SHEET} 시트가 없습니다.")
        out = Workbook()
        sheet = out.active
        sheet.title = CRITERIA_SHEET
        for row in book[CRITERIA_SHEET].iter_rows(values_only=True):
            sheet.append(list(row))
        out.save(target)
    finally:
        book.close()


def package(output, criteria_source=None, core_skills_source=None):
    sources = [(SKILL / member, Path(SKILL.name) / member) for member in SKILL_MEMBERS]
    sources += [(BACKEND / name, Path(SKILL.name) / "scripts" / name) for name in CONVERTER_MODULES]
    for source, _ in sources:
        if not source.is_file():
            raise FileNotFoundError(source)
    if core_skills_source:
        if not Path(core_skills_source).is_file():
            raise FileNotFoundError(core_skills_source)
        sources.append((Path(core_skills_source), Path(SKILL.name) / "scripts" / "core_skills_fallback.xlsx"))
    with tempfile.TemporaryDirectory() as temp:
        if criteria_source:
            fallback = Path(temp) / "criteria_fallback.xlsx"
            reduced_criteria(criteria_source, fallback)
            sources.append((fallback, Path(SKILL.name) / "scripts" / "criteria_fallback.xlsx"))
        with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
            for source, arcname in sources:
                archive.write(source, arcname)
    return len(sources)


def main():
    parser = argparse.ArgumentParser(description="Package the executable native Contoso skill.")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--criteria-source", type=Path,
                        help="기준 정보 통합파일. 주면 「직무별 가점자격증」 시트만 담은 사본을 묶음에 넣는다(고객 자료라 저장소에 올리지 않는다)")
    parser.add_argument("--core-skills-source", type=Path,
                        help="기술분야별 핵심스킬 정의 Excel. 주면 그대로 묶음에 넣는다(고객 자료라 저장소에 올리지 않는다). 원본에 이 파일이 없을 때 변환이 쓴다")
    args = parser.parse_args()
    count = package(args.output, args.criteria_source, args.core_skills_source)
    print(f"Created {args.output.resolve()} with {count} executable skill files.")


if __name__ == "__main__":
    main()
