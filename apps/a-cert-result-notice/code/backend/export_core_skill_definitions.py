"""기술분야별 핵심스킬 정의 xlsx → src/data/coreSkillDefinitions.json 내보내기.

앱(TS)이 쓰는 값만 담는다: 표준 분야명 27개 → 핵심스킬명 배열, 택1(선택형) 구조 요약, 출처 파일 이름, 생성 경고 요약.
구성요소·세부 설명 본문은 TS에서 쓰지 않으므로 넣지 않는다(파이프라인은 core_skill_definitions.py로 원본을 직접 읽는다).
같은 원본으로 다시 실행하면 결과가 바이트 단위로 같다(타임스탬프·절대 경로 없음).

J113(Contoso 12/2 메일 1번): --mapping에 문항-핵심스킬 매핑 xlsx를 주면 매핑 판정 분야(PM · SW(BA) · DA · ERP 5개 모듈)에
mappingSkills(대시보드 축 표시 순서)를 더 넣는다. 정의 파일 행 순서로 핵심스킬명 전부와, 매핑 「{코드}_Set{번호}」 시트(1회차 = Set01,
2회차 = Set02)의 문항 행 표준핵심스킬(C열) 값을 놓는다. --mapping 없이 다시 내보내면 mappingSkills가 빠지므로 둘을 함께 준다.

사용법:
  python backend/export_core_skill_definitions.py "<기술분야별 핵심스킬 정의.xlsx 경로>" --mapping "<문항_핵심스킬매핑.xlsx 경로>"
  python backend/export_core_skill_definitions.py "<경로>" --mapping "<경로>" --output 다른경로.json
  python backend/export_core_skill_definitions.py "<경로>" --mapping "<경로>" --check      # 쓰지 않고 현재 JSON과 같은지만 확인
"""
import argparse
import json
import sys
from collections import Counter
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SKILL_SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SKILL_SCRIPTS))

from core_skill_definitions import (  # noqa: E402
    LABEL_MAX_CHARS,
    MAPPING_SKILL_YEARS,
    SCHEMA_VERSION,
    CoreSkillDefinitionError,
    compare_mapping_skill_names,
    load_core_skill_definitions,
    mapping_skills_for_standard_field,
    name_key,
    skills_for_standard_field,
    uses_mapping_skills,
)

DEFAULT_OUTPUT = ROOT / "src" / "data" / "coreSkillDefinitions.json"


class MappingExportError(Exception):
    pass


def mapping_targets(catalog):
    """매핑 판정 분야(표준 분야명). 표준 분야명 표 순서."""
    return [entry["standard"] for entry in catalog["standardFields"]
            if any(uses_mapping_skills(entry["standard"], year) for year in MAPPING_SKILL_YEARS)]


def read_mapping_names(path, targets):
    """매핑 xlsx → {표준 분야명: [표준핵심스킬(C열) 값]}. 매핑 판정 분야의 「{코드}_Set{번호}」 시트를 Set 번호 순으로 읽고
    문항번호가 숫자인 행만 쓴다(예비 행 제외, 변환기 parse_mapping과 같다). 같은 값은 한 번만 둔다."""
    import convert_real_inputs as converter

    try:
        book = converter.open_workbook(path)
        try:
            sheets = list(book.sheetnames)
        finally:
            book.close()
        found = {}
        for sheet in sheets:
            parts = converter.mapping_sheet_parts(sheet)
            if parts and parts[0] in targets:
                found.setdefault(parts[0], []).append((parts[1], sheet))
        names = {}
        for field in targets:
            values = []
            for _, sheet in sorted(found.get(field, [])):
                for _, skill in converter.parse_mapping(path, sheet):
                    if skill and skill not in values:
                        values.append(skill)
            if values:
                names[field] = values
        return names
    except converter.ConversionError as error:
        raise MappingExportError(str(error)) from None


def mapping_skill_order(catalog, standard, names):
    """정의 파일 행 순서로 핵심스킬명 전부 + 매핑에 쓰인 구성요소 표시명. 정의에 없는 매핑 값이 있으면 MappingExportError."""
    compared = compare_mapping_skill_names(catalog, standard, names)
    if compared["notInDefinition"]:
        unknown = ", ".join(f"「{name}」" for name in compared["notInDefinition"])
        raise MappingExportError(f"{standard}: 매핑 표준핵심스킬 값 {unknown}이(가) 핵심스킬 정의에 없습니다.")
    used = {name_key(name) for name in names}
    return [entry["name"] for entry in mapping_skills_for_standard_field(catalog, standard)
            if entry["kind"] == "skill" or name_key(entry["name"]) in used]


def build_export(catalog, mapping=None):
    """카탈로그 → JSON으로 쓸 dict. 키 순서는 표준 분야명 표·개요 시트 순서를 따른다.
    mapping은 (매핑 파일 이름, {표준 분야명: C열 값 목록}) 또는 None."""
    overview = {item["field"]: item for item in catalog["overview"]}
    mapping_names = mapping[1] if mapping else {}
    standard = {}
    for entry in catalog["standardFields"]:
        standard[entry["standard"]] = {
            "field": entry["field"],
            "option": entry["option"],
            "skills": [skill["name"] for skill in skills_for_standard_field(catalog, entry["standard"])],
        }
        if entry["standard"] in mapping_names:
            standard[entry["standard"]]["mappingSkills"] = mapping_skill_order(catalog, entry["standard"], mapping_names[entry["standard"]])
    definition = {}
    for field in catalog["fields"]:
        choice = field["choice"]
        options = set(choice["options"]) if choice else set()
        definition[field["field"]] = {
            "declaredTotal": overview[field["field"]]["total"],
            "commonSkills": [skill["name"] for skill in field["skills"] if skill["name"] not in options],
            "choice": None if choice is None else {
                "kind": choice["kind"],
                "group": choice["group"],
                "options": list(choice["options"]),
            },
        }
    counts = Counter(warning["code"] for warning in catalog["warnings"])
    result = {
        "schemaVersion": SCHEMA_VERSION,
        "source": catalog["source"],
    }
    if mapping:
        result["mappingSource"] = mapping[0]
    result.update({
        "labelMaxChars": LABEL_MAX_CHARS,
        "standardFields": standard,
        "definitionFields": definition,
        "warnings": {
            "counts": dict(sorted(counts.items())),
            "messages": [{"code": warning["code"], "message": warning["message"]} for warning in catalog["warnings"]],
        },
    })
    return result


def render_export(catalog, mapping=None):
    """내보내기 내용을 UTF-8 바이트로 만든다(줄바꿈은 항상 LF)."""
    return (json.dumps(build_export(catalog, mapping), ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def summarize(catalog, mapping=None):
    standard = catalog["standardFields"]
    choices = [field for field in catalog["fields"] if field["choice"]]
    counts = Counter(warning["code"] for warning in catalog["warnings"])
    lines = [
        f"정의 분야 {len(catalog['fields'])}개, 표준 분야명 {len(standard)}개, 정의 스킬(택1 옵션 포함) "
        f"{sum(len(field['skills']) for field in catalog['fields'])}개",
        "택1 분야 " + f"{len(choices)}개: " + ", ".join(
            f"{field['field']}({'스킬 단위' if field['choice']['kind'] == 'skill' else '행 단위'} {len(field['choice']['options'])}가지)"
            for field in choices
        ),
        f"경고 {len(catalog['warnings'])}건" + (": " + ", ".join(f"{code} {count}" for code, count in sorted(counts.items())) if counts else ""),
    ]
    if mapping:
        targets = mapping_targets(catalog)
        lines.append(f"매핑 판정 분야 {len(targets)}개 중 매핑 값 있음 {len(mapping[1])}개: "
                     + ", ".join(f"{field} {len(names)}개" for field, names in mapping[1].items()))
        missing = [field for field in targets if field not in mapping[1]]
        if missing:
            lines.append("[주의] 매핑 파일에 시트가 없는 매핑 판정 분야: " + ", ".join(missing))
    return lines


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="기술분야별 핵심스킬 정의 xlsx 경로(원본은 저장소에 복사하지 않는다)")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="출력 JSON 경로(기본: src/data/coreSkillDefinitions.json)")
    parser.add_argument("--mapping", type=Path, help="문항-핵심스킬 매핑 xlsx 경로. 매핑 판정 분야의 mappingSkills를 넣는다(원본은 저장소에 복사하지 않는다)")
    parser.add_argument("--check", action="store_true", help="파일을 쓰지 않고 현재 출력 JSON이 원본에서 만든 결과와 같은지만 확인")
    args = parser.parse_args(argv)
    try:
        catalog = load_core_skill_definitions(args.source)
    except CoreSkillDefinitionError as error:
        print(f"[실패] {error.code}: {error.detail}", file=sys.stderr)
        return 2
    mapping = None
    try:
        if args.mapping is not None:
            mapping = (args.mapping.name, read_mapping_names(args.mapping, mapping_targets(catalog)))
        content = render_export(catalog, mapping)
    except MappingExportError as error:
        print(f"[실패] MAPPING: {error}", file=sys.stderr)
        return 2
    for line in summarize(catalog, mapping):
        print(line)
    if args.check:
        # Windows에서 git이 줄바꿈을 CRLF로 바꿔 내려받은 경우도 같은 내용으로 본다
        current = args.output.read_bytes().replace(b"\r\n", b"\n") if args.output.is_file() else None
        if current != content:
            print(f"[불일치] {args.output.name}이(가) 원본에서 만든 결과와 다릅니다. 다시 내보내세요.", file=sys.stderr)
            return 1
        print(f"[일치] {args.output.name}")
        return 0
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(content)
    print(f"[완료] {args.output.name} {len(content)}바이트")
    return 0


if __name__ == "__main__":
    sys.exit(main())
