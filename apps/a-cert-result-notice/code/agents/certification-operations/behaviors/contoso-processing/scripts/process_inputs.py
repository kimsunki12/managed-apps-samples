"""Step 1-3 deterministic processing. Step 4 must use actual agent output."""

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from collections import defaultdict
from datetime import date
from decimal import Decimal, InvalidOperation, ROUND_CEILING, ROUND_DOWN, ROUND_HALF_UP
from pathlib import Path

from docx import Document
from openpyxl import load_workbook


class InputError(ValueError):
    def __init__(self, code, detail):
        super().__init__(detail)
        self.code = code


def require(condition, code, detail):
    if not condition:
        raise InputError(code, detail)


RULES_FILE = "contoso-rules.json"
SOURCE_SCHEMA = "contoso-source-v2"
LEGACY_SOURCE_SCHEMAS = ("contoso-source-v1",)
PERSON_KEY_SEED = "contoso-person-v1"
# 바이브코딩을 반영하는 직무의 기본값. 운영 기준표 Settings의 vibe_tracks(쉼표 구분)로 바꾼다
DEFAULT_VIBE_TRACKS = ("SW(WEB)", "SW(APP)", "AA")
# 예전 입력 · 목업이 쓰는 옛 이름. vibe_tracks를 적지 않았을 때 SW(WEB)과 같은 바이브 대상으로 받는다
LEGACY_VIBE_TRACKS = ("SW개발",)
# 바이브코딩을 반영하지 않는 시행 연도(결정기록 J73, Contoso 11/9: 올해만 바이브 대상자도 비대상과 같게). 이 연도는 바이브 대상 직무가 없고
# 모든 직무를 본진단 100%로 계산한다. src/domain/vibeFields.ts VIBE_OFF_YEARS와 같아야 한다(tests/fixtures/vibeYearCases.json)
VIBE_OFF_YEARS = (2026,)
VIBE_MAX = 20
REVIEW_LIMIT = 100
# 결과 테이블(01_요구사항 4절)에 그대로 싣는 인사 열. 있으면 옮기고 없으면 뺀다. 점수 계산에는 쓰지 않는다
PROFILE_COLUMNS = ("회사", "인사영역명", "하위영역명", "포지션", "직군", "기술인증제대상여부", "26년신청여부", "리더여부", "26년평가대상자", "26년기술인증제평가대상자",
                   # Case 판정 재료 (Contoso 11/9 요청서 1-1). 변환 단계가 「주 직무 신청여부」 열이 있는 인사 파일에서만 싣는다
                   "경력경로", "주기술분야", "주직무신청여부", "25년기술분야", "25년세부분야", "25년등급", "응시분야", "25년점수", "25년응시")


def parse_rules(raw):
    """Validate the operator-managed score rules; they override the criteria workbook."""
    require(isinstance(raw, dict), "INVALID_RULES", "점수 규칙 형식이 잘못되었습니다.")
    version = raw.get("rulesVersion")
    require(type(version) is int and version >= 1, "INVALID_RULES", "규칙 버전이 필요합니다.")
    cuts = raw.get("gradeCuts")
    require(isinstance(cuts, dict) and set(cuts) == {"Expert", "Advanced", "Basic"}, "INVALID_RULES", "등급 기준은 Expert·Advanced·Basic 하한이 필요합니다.")
    cut_values = [number(cuts[name], f"{name} 하한", maximum=100) for name in ("Expert", "Advanced", "Basic")]
    require(cut_values[0] > cut_values[1] > cut_values[2] > 0, "INVALID_RULES", "등급 하한은 Expert > Advanced > Basic > 0 이어야 합니다.")
    weights = raw.get("weights")
    require(isinstance(weights, dict) and weights, "INVALID_RULES", "직무별 본진단 가중치가 필요합니다.")
    parsed_weights = {}
    for track, value in weights.items():
        weight = number(value, f"{track} 가중치", maximum=1)
        require(weight > 0, "INVALID_RULES", f"{track}: 가중치는 0보다 커야 합니다.")
        parsed_weights[text(track)] = weight
    bonus = number(raw.get("certificateBonus"), "자격증 가산점", maximum=20)
    cap = number(raw.get("scoreCap"), "최고 점수", minimum=Decimal(1), maximum=1000)
    years = number(raw.get("retentionYears"), "등급 유지 기간", maximum=10)
    require(years == years.to_integral_value() and years >= 1, "INVALID_RULES", "등급 유지 기간은 1년 이상의 정수여야 합니다.")
    return {"version": version, "cuts": cut_values, "weights": parsed_weights, "bonus": bonus, "cap": cap, "years": int(years)}


def text(value):
    return unicodedata.normalize("NFKC", str(value if value is not None else "")).strip()


def normalize_email(value):
    """앱의 사람 식별 기준. 공백을 모두 지우고 소문자로 맞춘 전달 주소."""
    return "".join(text(value).split()).lower()


def identity_email(value):
    email = normalize_email(value)
    require(re.fullmatch(r"[^@\s]+@[^@\s]+", email) is not None, "INVALID_EMAIL", "인사: 이메일 형식이 아닌 값이 있습니다.")
    return email


def person_key(email):
    """이메일에서 만든 불투명 식별 키. 같은 이메일은 회차·재실행과 무관하게 같은 키가 되고, 사번과 무관하다."""
    digest = hashlib.sha256(f"{PERSON_KEY_SEED}\x1f{normalize_email(email)}".encode("utf-8")).hexdigest()
    return "P" + digest[:16]


def person_keys(emails):
    keys, owners = {}, {}
    for email in emails:
        key = keys[email] = person_key(email)
        require(owners.setdefault(key, email) == email, "PERSON_KEY_COLLISION",
                "서로 다른 이메일이 같은 식별 키를 만들었습니다. 이메일을 확인해 주세요.")
    return keys


def employee_number(value):
    """선택 속성인 사번. 열이 없거나 비어 있으면 빈 문자열이다."""
    return text(int(value) if isinstance(value, float) and value.is_integer() else value)


def not_taken_judging(row):
    """미응시자에게 붙이는 사번 · 판정 재료. 판정 재료 열(주직무신청여부)이 있는 자료에서만 붙여 예전 자료의 출력은 그대로 둔다."""
    if "주직무신청여부" not in row:
        return {}
    employee_no = employee_number(row.get("사번"))
    return {**({"employeeNo": employee_no} if employee_no else {}),
            "profile": {column: text(row[column]) for column in PROFILE_COLUMNS if column in row}}


def leader_flag(value):
    """리더 여부 표기. 앱의 leaderFlag와 같다: Y·O → "Y", N·X → "N", 그 밖의 값과 빈 값은 빈 문자열이다 (예전 표기는 「O」, 요청서 1-1 A10)."""
    flag = text(value).upper()
    return "Y" if flag in ("Y", "O") else "N" if flag in ("N", "X") else ""


def leader_of_row(row):
    """리더 여부(Y · N · 빈 값). 앱의 leaderOfRow와 같다. Case 판정 재료(주직무신청여부 열)가 있는 자료는 경력경로 Manager가 리더다
    (Contoso 11/9 요청서 1-1 A3). 경력경로 열이 없거나 예전 자료면 리더여부 열을 쓴다."""
    if "주직무신청여부" in row and "경력경로" in row:
        return "Y" if " ".join(unicodedata.normalize("NFKC", text(row.get("경력경로"))).split()).upper() == "MANAGER" else "N"
    return leader_flag(row.get("리더여부"))


# 직급 Target 등급. 앱의 certRules.ts(INTERNAL_RANK · rankGroupOf · targetGrade · targetAchieved)와 같은 규칙이다
INTERNAL_RANKS = {"KGP": "Professional", "KGS": "Specialist", "KGJ": "Jr.Specialist", "KGA": "Associate"}
GRADE_ORDER = ("무등급", "Basic", "Advanced", "Expert")


def target_grade(rank, leader):
    """리더이거나 Professional(내부 코드 KGP 포함)이면 Advanced, 그 밖의 직급은 Basic. leader는 leader_flag의 결과다."""
    normalized = INTERNAL_RANKS.get(text(rank).upper(), text(rank))
    return "Advanced" if leader == "Y" or re.search("professional", normalized, re.IGNORECASE) else "Basic"


def target_achieved(grade_name, target):
    return GRADE_ORDER.index(grade_name) >= GRADE_ORDER.index(target)


# 해설지의 「문항 유형」. 결과지 스킬 카드의 「객·단 ○/○개 · 서술형 ○/○점」을 만드는 데 쓴다(결정기록 L17). 서술형은 점수로, 그 밖의 유형은 개수로 센다.
# 목록에 없는 유형이 직무분야에 하나라도 있으면 그 직무의 스킬 카드는 유형 내역 없이 득점/배점 줄로 그린다
ESSAY_TYPES = frozenset({"서술형"})
OBJECTIVE_TYPES = frozenset({"선다형", "객관식", "단답형"})


def typed_tracks_of(by_track):
    """모든 문항의 유형을 아는 직무분야. 한 직무의 카드 줄이 스킬마다 다른 모양이 되지 않게 직무 단위로 정한다."""
    known = ESSAY_TYPES | OBJECTIVE_TYPES
    return {track for track, questions in by_track.items() if questions and all(text(q.get("type")) in known for q in questions)}


def skill_breakdown(items):
    """한 스킬의 문항 유형별 내역(객·단은 맞힌 개수/개수, 서술형은 득점/배점). 서술형이 없으면 essayMax는 0이다."""
    objective = [item for item in items if text(item["question"].get("type")) in OBJECTIVE_TYPES]
    essay = [item for item in items if text(item["question"].get("type")) in ESSAY_TYPES]
    return {"objCorrect": sum(item["correct"] for item in objective), "objTotal": len(objective),
            "essayEarned": sum((item["earned"] for item in essay), Decimal(0)),
            "essayMax": sum((item["question"]["max"] for item in essay), Decimal(0))}


def number(value, label, minimum=0, maximum=100):
    try:
        require(not isinstance(value, bool), "INVALID_NUMBER", f"{label}: 숫자가 아닙니다.")
        result = Decimal(text(value))
    except InvalidOperation as error:
        raise InputError("INVALID_NUMBER", f"{label}: 숫자가 아닙니다.") from error
    require(result.is_finite() and minimum <= result <= maximum,
            "NUMBER_OUT_OF_RANGE", f"{label}: {minimum}~{maximum} 범위여야 합니다.")
    return result


def unique(rows, column, label, normalize=text):
    result = {}
    for row in rows:
        key = normalize(row[column])
        require(key, "DUPLICATE_OR_EMPTY_KEY", f"{label}: 비어 있는 {column}")
        require(key not in result, "DUPLICATE_OR_EMPTY_KEY", f"{label}: 중복된 {column} {key}")
        result[key] = row
    return result


def compact(value):
    return re.sub(r"[\W_]+", "", text(value).casefold())


def certificate_name_mismatches(track, held, recognized):
    """인정 자격증과 표기만 다른 보유 자격증. 대소문자·공백·기호를 빼고 같거나 한쪽이 다른 쪽을 포함하면 같은 자격증일 수 있다."""
    pairs = []
    for certificate in held:
        if (track, certificate) in recognized:
            continue
        mine = compact(certificate)
        for recognized_track, name in sorted(recognized):
            other = compact(name)
            if recognized_track == track and min(len(mine), len(other)) >= 3 and (mine in other or other in mine):
                pairs.append((certificate, name))
    return pairs


def read_sheet(book, name):
    require(name in book.sheetnames, "MISSING_SHEET", f"{name} 시트가 없습니다.")
    rows = list(book[name].iter_rows(values_only=True))
    require(bool(rows), "EMPTY_SHEET", f"{name} 시트가 비어 있습니다.")
    headers = [text(cell) for cell in rows[0]]
    require(all(headers) and len(headers) == len(set(headers)), "INVALID_HEADERS", f"{name}: 열 이름이 비거나 중복됩니다.")
    result = []
    for values in rows[1:]:
        if all(value is None for value in values):
            continue
        require(not any(isinstance(value, str) and value.startswith("=") for value in values),
                "FORMULA_INPUT", f"{name}: 수식 대신 확정된 원본 값을 넣어 주세요.")
        result.append(dict(zip(headers, values)))
    return result


def columns(rows, required, label):
    for row in rows:
        require(required <= row.keys(), "MISSING_COLUMN", f"{label}: 필수 열 {', '.join(sorted(required))}")
        require(all(row[key] is not None and text(row[key]) for key in required),
                "MISSING_VALUE", f"{label}: 필수 값이 비어 있습니다.")


def boolean(value, label):
    require(isinstance(value, bool), "INVALID_BOOLEAN", f"{label}: Excel TRUE/FALSE 값이 필요합니다.")
    return value


def parse_date(value, label):
    value = value.date() if hasattr(value, "date") else value
    try:
        return date.fromisoformat(text(value))
    except ValueError as error:
        raise InputError("INVALID_DATE", f"{label}: YYYY-MM-DD 날짜가 필요합니다.") from error


def source_manifest_entries(manifest):
    require(isinstance(manifest, list) and manifest, "INVALID_SOURCE_MANIFEST", "원본 파일 명세 배열이 필요합니다.")
    expected = {}
    for entry in manifest:
        require(isinstance(entry, dict), "INVALID_SOURCE_MANIFEST", "원본 파일 명세의 항목 형식이 잘못되었습니다.")
        name, digest, size = entry.get("fileName"), entry.get("sha256"), entry.get("size")
        require(isinstance(name, str) and name and name not in {".", ".."}
                and not re.search(r'[<>:"/\\|?*\x00-\x1f]', name) and not name.startswith("~$"),
                "INVALID_SOURCE_MANIFEST", "원본 파일명은 임시 파일이나 경로가 아닌 실제 파일명이어야 합니다.")
        require(name.casefold() not in expected, "DUPLICATE_SOURCE_FILE", f"{name}: 원본 파일명이 중복됩니다.")
        require(isinstance(digest, str) and re.fullmatch(r"[0-9a-fA-F]{64}", digest)
                and type(size) is int and size > 0,
                "INVALID_SOURCE_MANIFEST", f"{name}: 실제 SHA256과 파일 크기가 필요합니다.")
        require(size < 10_000_000, "SOURCE_FILE_TOO_LARGE", f"{name}: 현재 원본 업로드 범위는 파일당 10 MB 미만입니다.")
        expected[name.casefold()] = (name, digest.lower(), size)
    return expected


def verify_source_manifest(directory, manifest):
    expected = source_manifest_entries(manifest)
    files = [path for path in directory.iterdir() if path.is_file()]
    actual = {path.name.casefold(): path for path in files}
    require(len(actual) == len(files), "DUPLICATE_SOURCE_FILE", "다운로드한 원본 파일명이 대소문자만 다르게 중복됩니다.")
    require(set(actual) == set(expected), "SOURCE_FILE_SET_MISMATCH", "다운로드한 원본 파일 목록이 업로드 명세와 다릅니다.")
    for key, (name, digest, size) in expected.items():
        path = actual[key]
        require(path.name == name, "SOURCE_FILE_SET_MISMATCH", f"{name}: 원본 파일명이 업로드 명세와 다릅니다.")
        require(path.stat().st_size == size, "SOURCE_SIZE_MISMATCH", f"{name}: 원본 파일 크기가 업로드 명세와 다릅니다.")
        require(hashlib.sha256(path.read_bytes()).hexdigest() == digest,
                "SOURCE_HASH_MISMATCH", f"{name}: 원본 SHA256이 업로드 명세와 다릅니다.")


# 제목이 [예비]로 시작하는 문항은 채점 대상이 아니다. text()가 전각 괄호와 앞 공백을 먼저 정리하고, 괄호 안 공백은 허용한다
SPARE_TITLE = re.compile(r"\[\s*예비\s*\]")


def is_spare(title):
    return SPARE_TITLE.match(text(title)) is not None


def load_sources(directory, spare=None):
    """spare에는 건너뛴 [예비] 문항 표의 제목을 모은다(경고용)."""
    spare = [] if spare is None else spare
    sources, questions, manifest = {}, [], []
    files = sorted(path for path in directory.iterdir() if path.is_file() and not path.name.startswith("~$"))
    require(files, "NO_FILES", "업로드한 원본 파일이 없습니다.")
    batch_keys = set()
    for path in files:
        if path.name == RULES_FILE:
            manifest.append({"name": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bytes": path.stat().st_size})
            try:
                sources["_rules"] = json.loads(path.read_text(encoding="utf-8"))
            except json.JSONDecodeError as error:
                raise InputError("INVALID_RULES", f"{RULES_FILE}: JSON 형식을 확인해 주세요.") from error
            continue
        require(path.suffix.lower() in (".xlsx", ".docx"), "UNSUPPORTED_FILE", f"{path.name}: Word(.docx), Excel(.xlsx)만 허용합니다.")
        manifest.append({"name": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "bytes": path.stat().st_size})
        if path.suffix.lower() == ".xlsx":
            book = load_workbook(path, read_only=True, data_only=False)
            try:
                meta_rows = read_sheet(book, "Meta")
                columns(meta_rows, {"key", "value"}, path.name)
                meta = {key: row["value"] for key, row in unique(meta_rows, "key", path.name).items()}
                version = text(meta.get("schema_version"))
                require(version not in LEGACY_SOURCE_SCHEMAS, "UNSUPPORTED_SCHEMA",
                        f"{path.name}: 사번 기준의 구 입력 형식({version})입니다. 이메일 기준 {SOURCE_SCHEMA}로 다시 만들어 주세요.")
                require(version == SOURCE_SCHEMA, "UNSUPPORTED_SCHEMA", f"{path.name}: 입력 형식을 확인해 주세요.")
                source_type = meta.get("source_type")
                require(source_type in {"participants", "responses", "hr", "applications", "certificates", "vibe", "criteria", "comparison"},
                        "UNKNOWN_SOURCE_TYPE", f"{path.name}: 알 수 없는 원본 유형입니다.")
                require(source_type not in sources, "DUPLICATE_SOURCE", f"{source_type}: 같은 유형의 파일이 두 개 이상입니다.")
                batch_keys.add(text(meta.get("batch_key")))
                sources[source_type] = {name: read_sheet(book, name) for name in book.sheetnames if name != "Meta"}
            finally:
                book.close()
        else:
            document = Document(path)
            paragraphs = [text(paragraph.text) for paragraph in document.paragraphs]
            batch = [p.partition(":")[2].strip() for p in paragraphs if p.startswith("batch_key:")]
            track = [p.partition(":")[2].strip() for p in paragraphs if p.startswith("직무분야:")]
            require(len(batch) == len(track) == 1, "WORD_METADATA_REQUIRED", f"{path.name}: 회차·직무분야를 확인해 주세요.")
            batch_keys.add(batch[0])
            count_before = len(questions)
            for index, table in enumerate(document.tables, 1):
                fields = {}
                for row in table.rows:
                    if len(row.cells) != 2:
                        continue
                    key, value = [text(cell.text) for cell in row.cells]
                    require(key not in fields, "DUPLICATE_WORD_FIELD", f"{path.name}: 중복된 문항 필드 {key}")
                    fields[key] = value
                # 예비 문항은 정답·해설이 없을 수 있어 필수 항목 검사보다 먼저 건너뛴다
                if is_spare(fields.get("문항 제목")):
                    spare.append(fields["문항 제목"])
                    continue
                required = {"문항 제목", "핵심스킬", "배점", "정답", "해설"}
                require(required <= fields.keys() and all(fields[key] for key in required),
                        "WORD_REVIEW_REQUIRED", f"{path.name} 표 {index}: 제목·스킬·배점·정답·해설을 확인해 주세요.")
                questions.append({
                    "track": track[0], "title": fields["문항 제목"], "skill": fields["핵심스킬"],
                    "max": number(fields["배점"], "문항 배점", minimum=Decimal("0.01")),
                    "answer": fields["정답"], "explanation": fields["해설"], "type": fields.get("문항 유형", ""),
                    "sourceFile": path.name, "sourceTable": index,
                })
            require(len(questions) > count_before, "WORD_REVIEW_REQUIRED", f"{path.name}: 추출 가능한 문항 표가 없습니다.")
    require(len(batch_keys) == 1 and bool(next(iter(batch_keys))), "MIXED_BATCH", "서로 다른 회차의 파일이 섞였습니다.")
    require({"participants", "responses", "hr", "applications", "certificates", "vibe", "criteria"} <= sources.keys(),
            "MISSING_SOURCE", "응시자·문항성적·인사·신청정보·자격증·바이브·운영기준 파일이 모두 필요합니다.")
    require(bool(questions), "MISSING_QUESTIONS", "문항 기준을 추출할 Word 해설지가 필요합니다.")
    return sources, questions, manifest, next(iter(batch_keys))


def load_core_skills():
    """핵심스킬 정의 로더는 CoreSkills 시트가 있는 입력에서만 불러온다. 시트가 없는 입력은 로더 파일 없이도 처리된다."""
    try:
        import core_skill_definitions as core
    except ModuleNotFoundError:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        try:
            import core_skill_definitions as core
        except ModuleNotFoundError as error:
            raise InputError("MISSING_CORE_SKILLS_LOADER",
                             "운영 기준표에 CoreSkills 시트가 있는데 core_skill_definitions.py가 스크립트 폴더에 없습니다. 스킬 ZIP을 다시 올려 주세요.") from error
    return core


def apply_core_skills(rows, by_track, year=None):
    """운영 기준표의 CoreSkills 시트(기술분야별 핵심스킬 정의)를 문항의 핵심스킬에 적용한다.

    표준 분야명인 트랙은 문항의 스킬명이 정의에 있어야 하고, 이름은 정의의 표기로 맞춘다. 스킬 순서·코드는 정의 순서를 따르고
    택1 분야는 응시 옵션의 스킬만 허용한다. 시트가 없거나 표준 분야명이 아닌 트랙은 건드리지 않는다.
    J113: 매핑 판정 분야의 그 연도(uses_mapping_skills)는 구성요소 표시명도 스킬로 받고, 표시명 스킬의 진단 설명은 그 행의 구성요소만 쓴다.
    반환: ({트랙: {스킬명: 정의 순서}}, {트랙: 정의 요약}). 둘 다 표준 분야 트랙만 담는다.
    """
    if rows is None:
        return {}, {}
    core = load_core_skills()
    try:
        catalog = core.from_flat_rows(rows, source="criteria/CoreSkills")
    except core.CoreSkillDefinitionError as error:
        raise InputError("INVALID_CORE_SKILLS", f"criteria/CoreSkills: {error}") from error
    order, definitions = {}, {}
    for track, track_questions in by_track.items():
        try:
            entry = core.standard_entry(catalog, track)
        except core.CoreSkillDefinitionError:
            continue
        mapping_mode = core.uses_mapping_skills(track, year)
        if mapping_mode:
            skills = core.mapping_skills_for_standard_field(catalog, track)
            compared = core.compare_mapping_skill_names(catalog, track, [question["skill"] for question in track_questions])
        else:
            skills = core.skills_for_standard_field(catalog, track)
            compared = core.compare_skill_names(catalog, track, [question["skill"] for question in track_questions])
        if compared["notInDefinition"]:
            counts = defaultdict(int)
            for question in track_questions:
                counts[core.name_key(question["skill"])] += 1
            unknown = ", ".join(f"「{name}」(문항 {counts[core.name_key(name)]}개)" for name in compared["notInDefinition"])
            defined = ", ".join("「" + skill["name"] + "」" for skill in skills)
            raise InputError("SKILL_NOT_IN_DEFINITION",
                             f"{track}: 핵심스킬 정의에 없는 스킬명이 있습니다 - {unknown}. 정의의 {track} 스킬: {defined}. "
                             "Word 해설지(문항별 핵심스킬 매핑)의 스킬명을 정의와 맞춰 주세요.")
        names = {core.name_key(skill["name"]): skill["name"] for skill in skills}
        for question in track_questions:
            question["skill"] = names[core.name_key(question["skill"])]
        matched = set(compared["matched"])
        order[track] = {skill["name"]: index for index, skill in enumerate(skills)}
        definitions[track] = {
            "field": entry["field"],
            "skills": [{"name": skill["name"], "components": [{key: component[key] for key in ("name", "note", "description")}
                                                              for component in skill["components"]]}
                       for skill in skills if skill["name"] in matched],
            "withoutQuestions": compared["withoutQuestions"],
        }
    return order, definitions


def vibe_enabled(year):
    """그 연도에 바이브코딩을 반영하는가. 2026 → False, 2027 → True"""
    return int(year) not in VIBE_OFF_YEARS


def add_warning(warnings, code, message, count=1):
    """알릴 일이 있을 때만 만든다. 같은 코드는 하나로 합쳐 개수만 더하며 status는 바꾸지 않는다."""
    for item in warnings:
        if item["code"] == code:
            item["count"] += count
            return
    warnings.append({"code": code, "message": message, "count": count})


def process(directory, expected_batch=None, run_id=None):
    warnings, spare = [], []
    sources, questions, manifest, batch_key = load_sources(directory, spare)
    require(expected_batch is None or batch_key == expected_batch, "WRONG_WORKSPACE", "업로드한 파일의 회차가 선택한 업무 회차와 다릅니다.")
    criteria = sources["criteria"]
    settings = {key: row["value"] for key, row in unique(criteria["Settings"], "key", "운영 기준").items()}
    required_settings = {"criteria_version", "demo_only", "year", "round", "exam_date", "rounding", "decimal_places",
                         "certificate_bonus", "score_cap", "skill_strength_min", "skill_focus_min", "missing_vibe_contribution"}
    require(required_settings <= settings.keys(), "MISSING_CRITERIA", "운영 기준표의 필수 설정이 빠졌습니다.")
    require(settings["rounding"] in ("ROUND_HALF_UP", "ROUND_DOWN"), "UNSUPPORTED_ROUNDING", "지원하지 않는 반올림 방식입니다.")
    places = number(settings["decimal_places"], "소수점 자릿수", maximum=4)
    require(places == places.to_integral_value(), "INVALID_CRITERIA", "소수점 자릿수는 정수여야 합니다.")
    precision = Decimal(1).scaleb(-int(places))
    # 결정 A2(docs/결정기록.md): 판정은 정확한 값으로 하고 내보내는 값만 버림한다. 다음 등급까지 남은 점수만 올림한다.
    # J113(Contoso 12/2 메일 3번)부터 최종점수만 예외로, 소수 첫째 자리에서 반올림(0.5 이상 올림)한 정수로 판정하고 내보낸다(round_final).
    # rounding 설정은 ROUND_HALF_UP(예전 기준표)이든 ROUND_DOWN이든 결과가 같다
    round_score = lambda value: value.quantize(precision, rounding=ROUND_DOWN)
    ceil_score = lambda value: value.quantize(precision, rounding=ROUND_CEILING)
    round_final = lambda value: value.quantize(Decimal(1), rounding=ROUND_HALF_UP)
    exam_date = parse_date(settings["exam_date"], "운영 기준 응시일")
    key_parts = re.fullmatch(r"([0-9]{4})-([1-5])(?:-[A-Z0-9]+(?:_[A-Z0-9]+)*)?", batch_key)
    require(key_parts is not None, "INVALID_BATCH", "회차 키는 YYYY-1 · YYYY-2 또는 YYYY-N-분야(예: 2026-1-PM)여야 합니다.")
    require((int(key_parts.group(1)), int(key_parts.group(2))) == (int(settings["year"]), int(settings["round"])) and exam_date.year == int(settings["year"]),
            "CRITERIA_BATCH_MISMATCH", "운영 기준의 연도·회차·응시일이 원본과 다릅니다.")
    tracks = unique(criteria["Tracks"], "직무분야", "직무 기준")
    grade_rows = sorted([(number(row["최소점수"], "등급 하한"), text(row["등급"])) for row in criteria["Grades"]], reverse=True)
    rules = parse_rules(sources["_rules"]) if "_rules" in sources else None
    if rules:
        grade_rows = [(rules["cuts"][0], "Expert"), (rules["cuts"][1], "Advanced"), (rules["cuts"][2], "Basic"), (Decimal(0), "무등급")]
    else:
        require(grade_rows == [(Decimal(90), "Expert"), (Decimal(75), "Advanced"), (Decimal(60), "Basic"), (Decimal(0), "무등급")],
                "INVALID_GRADES", "명세서의 등급 기준 90·75·60·0을 확인해 주세요.")
    def grade(score):
        return next(label for minimum, label in grade_rows if score >= minimum)
    bonus_value = number(settings["certificate_bonus"], "자격증 가산점", maximum=5)
    cap = number(settings["score_cap"], "최고 점수")
    if rules:
        bonus_value, cap = rules["bonus"], rules["cap"]
    else:
        require(bonus_value == 5 and cap == 100, "INVALID_SCORE_POLICY", "명세서의 자격증 최대 5점·최종 최대 100점 기준을 확인해 주세요.")
    retention_days = rules["years"] * 366 if rules else 731
    strength_min = number(settings["skill_strength_min"], "스킬 강점 하한")
    focus_min = number(settings["skill_focus_min"], "스킬 보완 하한")
    require(strength_min > focus_min, "INVALID_SKILL_BANDS", "스킬 진단 구간을 확인해 주세요.")
    missing_vibe = number(settings["missing_vibe_contribution"], "미진행 바이브 환산", maximum=VIBE_MAX)
    boolean(settings["demo_only"], "목업 기준 여부")
    # 결정 D7: 화면 라벨(강점 · 보완 · 집중 보완)은 앱이 정답률 75 · 50으로 만든다. 기준표가 다르면 level 전송값과 어긋날 수 있어 알린다.
    # 목업 기준(demo_only)은 확정값이 아니라서 알리지 않는다
    if not settings["demo_only"] and (strength_min, focus_min) != (75, 50):
        add_warning(warnings, "SKILL_BANDS_NONSTANDARD",
                    f"운영 기준표의 스킬 진단 구간(강점 {strength_min:f} 이상 · 보완 {focus_min:f} 이상)이 Contoso 안내(75 · 50)와 다릅니다. 화면 라벨은 정답률 75 · 50으로 만들어서 level 전송값과 다를 수 있습니다.")
    # 결정기록 J73: 바이브를 반영하지 않는 연도(VIBE_OFF_YEARS)는 바이브 대상 직무가 없다
    year = int(settings["year"])
    vibe_on = vibe_enabled(year)
    listed_vibe_tracks = None
    if "vibe_tracks" in settings:
        listed_vibe_tracks = {text(item) for item in text(settings["vibe_tracks"]).split(",") if text(item)}
        require(listed_vibe_tracks <= set(tracks), "INVALID_VIBE_TRACK", "vibe_tracks에 직무 기준에 없는 직무분야가 있습니다.")
    vibe_tracks = (set() if not vibe_on
                   else listed_vibe_tracks if listed_vibe_tracks is not None else set(DEFAULT_VIBE_TRACKS) | set(LEGACY_VIBE_TRACKS))

    for row in criteria["ExpectedRows"]:
        source_type, sheet = text(row["source_type"]), text(row["sheet"])
        require(source_type in sources and sheet in sources[source_type], "MISSING_SOURCE", f"{source_type}/{sheet}: 원본이 없습니다.")
        expected_count = number(row["row_count"], "원본 행 수", maximum=1000000)
        require(expected_count == len(sources[source_type][sheet]), "ROW_COUNT_MISMATCH", f"{source_type}/{sheet}: 기준표와 원본 행 수가 다릅니다.")
    data = {key: value["Data"] for key, value in sources.items() if key not in ("criteria", "_rules")}
    requirements = {
        "hr": {"이메일", "성명", "부서", "직급"}, "participants": {"이메일", "응시일", "본진단총점"},
        "applications": {"이메일", "직무분야", "신청연도", "회차"}, "responses": {"이메일", "문항제목", "획득점수", "정오답"},
        "certificates": {"이메일", "자격증명"}, "vibe": {"이메일", "진행상태"},
        "comparison": {"이메일", "본진단총점"},
    }
    for key, rows in data.items():
        columns(rows, requirements[key], key)
    columns(sources["applications"].get("History", []), {"이메일", "직무분야"}, "applications/History")
    columns(sources["applications"].get("NotApplied", []), {"이메일", "성명"}, "applications/NotApplied")
    require(not any("종합점수" in row for row in data["vibe"]), "VIBE_LEGACY_COLUMN",
            "vibe: 원점수(종합점수) 열은 더 이상 쓰지 않습니다. 인사 파일의 20점 만점 값을 '바이브점수' 열에 그대로 넣어 주세요.")
    hr_by_email = unique(data["hr"], "이메일", "인사", identity_email)
    keys = person_keys(hr_by_email)
    employee_numbers = {email: employee_number(row.get("사번")) for email, row in hr_by_email.items()}
    numbered = [value for value in employee_numbers.values() if value]
    require(len(numbered) == len(set(numbered)), "DUPLICATE_EMPLOYEE_NO", "인사: 서로 다른 사람의 사번이 중복되었습니다.")
    applicants = unique(data["applications"], "이메일", "신청정보", normalize_email)
    participants = unique(data["participants"], "이메일", "응시자", normalize_email)
    not_applied = unique(sources["applications"].get("NotApplied", []), "이메일", "신청정보 NotApplied", normalize_email)
    require(bool(participants), "NO_PARTICIPANTS", "응시자가 없습니다.")
    for email, row in applicants.items():
        require(email in hr_by_email and text(row["직무분야"]) in tracks,
                "UNMATCHED_APPLICATION", "신청정보의 이메일 또는 직무분야가 기준과 매칭되지 않습니다.")
        require(int(row["신청연도"]) == int(settings["year"]) and int(row["회차"]) == int(settings["round"]),
                "MIXED_APPLICATION_BATCH", "신청정보에 다른 회차가 섞였습니다.")
    question_map = {}
    by_track = defaultdict(list)
    for question in questions:
        key = (question["track"], question["title"])
        require(question["track"] in tracks and key not in question_map, "DUPLICATE_OR_UNKNOWN_QUESTION", "Word에 중복 문항 제목 또는 미등록 직무가 있습니다.")
        question["key"] = hashlib.sha256("\x1f".join(key).encode()).hexdigest()
        question_map[key] = question
        by_track[question["track"]].append(question)
    stale_vibe_tracks = 0
    for track, row in tracks.items():
        require(sum((q["max"] for q in by_track[track]), Decimal(0)) == 100,
                "QUESTION_POINTS_MISMATCH", f"{track}: 문항 배점 합계가 100이 아닙니다.")
        is_vibe = boolean(row["바이브대상"], "바이브 대상 여부")
        if not vibe_on:
            # 바이브를 반영하지 않는 연도: 기준표 · 규칙에 바이브 설정(가중치 0.8 등)이 남아 있어도 모든 직무를 본진단 100%로 계산하고 멈추지 않는다
            weight = number(row["본진단가중치"], "본진단 가중치", maximum=1)
            if rules:
                require(track in rules["weights"], "INVALID_RULES", f"{track}: 규칙에 가중치가 없습니다.")
            if (is_vibe or weight != 1 or (rules is not None and rules["weights"][track] != 1)
                    or (listed_vibe_tracks is not None and track in listed_vibe_tracks)):
                stale_vibe_tracks += 1
            row["바이브대상"], row["본진단가중치"] = False, Decimal(1)
            continue
        require(is_vibe == (track in vibe_tracks), "INVALID_VIBE_TRACK",
                f"바이브 대상은 운영 기준의 바이브 직무({', '.join(sorted(vibe_tracks)) or '없음'})와 같아야 합니다.")
        weight = number(row["본진단가중치"], "본진단 가중치", maximum=1)
        if rules:
            require(track in rules["weights"], "INVALID_RULES", f"{track}: 규칙에 가중치가 없습니다.")
            row["본진단가중치"] = rules["weights"][track]
            # 바이브 대상인데 본진단을 100% 그대로 두면 바이브 점수가 그 위에 더해져 점수가 부풀려진다
            require(not (is_vibe and rules["weights"][track] == 1), "VIBE_WEIGHT_NOT_REDUCED",
                    f"{track}: 바이브 대상 직무인데 규칙의 본진단 가중치가 1(100%)입니다.")
            # 바이브 대상이 아닌데 100%가 아니면 바이브 없이 본진단 일부만 받아 점수가 깎인다(결정기록 J69: 저장된 규칙에 SW(BA) 0.8이 남은 경우)
            require(is_vibe or rules["weights"][track] == 1, "NON_VIBE_WEIGHT_REDUCED",
                    f"{track}: 바이브 대상이 아닌 직무인데 규칙의 본진단 가중치가 1(100%)이 아닙니다.")
        else:
            require(weight == (Decimal(".8") if is_vibe else Decimal(1)),
                    "INVALID_TRACK_WEIGHT", "본진단 가중치는 바이브 대상 직무 80%, 그 외 100%입니다.")
    if stale_vibe_tracks:
        add_warning(warnings, "VIBE_OFF_YEAR",
                    f"{year}년은 바이브코딩을 반영하지 않아(Contoso 결정) 운영 기준표 · 점수 규칙의 바이브 설정(본진단 가중치 0.8 등)을 무시하고 모든 직무를 본진단 100%로 계산했습니다.",
                    stale_vibe_tracks)
    typed_tracks = typed_tracks_of(by_track)
    skill_order, skill_definitions = apply_core_skills(criteria.get("CoreSkills"), by_track, year)
    responses = defaultdict(dict)
    for row in data["responses"]:
        email = normalize_email(row["이메일"])
        require(email in hr_by_email and email in participants, "UNMATCHED_EMPLOYEE_EMAIL", "문항 성적의 이메일이 응시자·인사 정보와 매칭되지 않습니다.")
        require(email in applicants, "UNMATCHED_APPLICATION", "문항 성적의 이메일이 신청정보와 매칭되지 않습니다.")
        track = text(applicants[email]["직무분야"])
        key = (track, text(row["문항제목"]))
        if is_spare(key[1]):
            spare.append(key[1])
            continue
        require(key in question_map, "UNMATCHED_QUESTION_TITLE", f"{track}: Word 기준에 없는 문항 제목이 있습니다.")
        require(key not in responses[email], "DUPLICATE_RESPONSE", "동일 응시자의 문항 성적이 중복되었습니다.")
        question = question_map[key]
        score = number(row["획득점수"], f"{email} 「{key[1]}」 획득점수", maximum=question["max"])
        require(text(row["정오답"]) in {"정답", "오답"} and (text(row["정오답"]) == "정답") == (score == question["max"]),
                "CORRECT_FLAG_MISMATCH", "문항의 정오답과 획득점수가 일치하지 않습니다.")
        responses[email][key] = {"question": question, "earned": score, "correct": score == question["max"]}
    if spare:
        titles = list(dict.fromkeys(spare))
        shown = ", ".join(f"「{title}」" for title in titles[:10]) + (f" 외 {len(titles) - 10}개" if len(titles) > 10 else "")
        add_warning(warnings, "SPARE_QUESTION_SKIPPED", f"제목이 [예비]로 시작하는 문항({shown})은 채점에서 제외했습니다. 배점 합계와 점수에는 쓰이지 않습니다.", len(spare))
    certs, acquired = defaultdict(list), {}
    for row in data["certificates"]:
        email = normalize_email(row["이메일"])
        require(email in hr_by_email, "UNMATCHED_CERTIFICATE_EMPLOYEE", "자격증의 이메일이 인사 정보와 매칭되지 않습니다.")
        certs[email].append(text(row["자격증명"]))
        if row.get("취득일") is not None:
            acquired[(email, text(row["자격증명"]))] = parse_date(row["취득일"], "자격증 취득일").isoformat()
    recognized = {(text(row["직무분야"]), text(row["자격증명"])) for row in criteria["RecognizedCertificates"]}
    # 가점 자격증은 배치 연도 Y의 (Y-1)-01-01부터 Y-11-30까지(양 끝 포함) 취득한 것만 인정한다(명세 S-8). 취득일이 비어 있으면 인정한다
    window = (f"{int(settings['year']) - 1:04d}-01-01", f"{int(settings['year']):04d}-11-30")

    def in_window(email, certificate):
        day = acquired.get((email, certificate))
        return day is None or window[0] <= day <= window[1]
    practice = unique(data["vibe"], "이메일", "바이브", normalize_email)
    for email in practice:
        require(email in applicants, "UNEXPECTED_VIBE_EMPLOYEE", "바이브 성적에 신청정보에 없는 이메일이 있습니다.")
    # 바이브 비대상 직무분야 신청자의 행은 점수에 쓰이지 않는다. 상태 검사 없이 버리고 개수만 알린다
    ignored = {email for email in practice if text(applicants[email]["직무분야"]) not in vibe_tracks}
    if ignored:
        add_warning(warnings, "VIBE_ROW_IGNORED",
                    "바이브 비대상 직무분야 신청자의 바이브 행을 무시했습니다. 점수에는 영향이 없습니다." if vibe_on
                    else f"{year}년은 바이브코딩을 반영하지 않아 바이브 행을 무시했습니다. 점수에는 영향이 없습니다.", len(ignored))
    practice = {email: row for email, row in practice.items() if email not in ignored}
    for email, row in practice.items():
        require(text(row["진행상태"]) in {"응시완료", "미진행"}, "INVALID_VIBE_STATUS", "바이브 진행상태를 확인해 주세요.")
        require((text(row["진행상태"]) == "응시완료") == bool(text(row.get("바이브점수"))),
                "VIBE_SCORE_STATUS_MISMATCH", "바이브 점수와 진행상태가 일치하지 않습니다.")
        if text(row.get("바이브점수")):
            number(row["바이브점수"], f"{email} 바이브점수(인사 파일의 20점 만점 값)", maximum=VIBE_MAX)
    comparison = unique(data.get("comparison", []), "이메일", "대조 결과", normalize_email)
    if "comparison" in data:
        require(comparison.keys() == participants.keys(), "COMPARISON_PARTICIPANT_MISMATCH", "대조용 results와 응시자 목록이 다릅니다.")
    candidates, evidence, normalized_responses = [], [], []
    grade_rank = {"무등급": 0, "Basic": 1, "Advanced": 2, "Expert": 3}
    def half_up_changes(weighted, combined, bonus_points):
        """기준표가 예전 ROUND_HALF_UP(단계마다 반올림)이었다면 내보내는 점수나 등급이 달라졌는지"""
        half_up = lambda value: value.quantize(precision, rounding=ROUND_HALF_UP)
        old_weighted = half_up(weighted)
        old_combined = old_weighted + (combined - weighted)
        old_raw_total = half_up(old_combined + bonus_points)
        raw_total = combined + bonus_points
        old = (old_weighted, old_combined, old_raw_total, round_final(min(cap, old_raw_total)))
        new = (round_score(weighted), round_score(combined), round_score(raw_total), round_final(min(cap, raw_total)))
        return old != new or grade(old[3]) != grade(new[3])
    for email, participant in participants.items():
        require(email in hr_by_email, "UNMATCHED_EMPLOYEE_EMAIL", "응시자의 이메일이 인사 정보와 매칭되지 않습니다.")
        person = hr_by_email[email]
        person_id, employee_no = keys[email], employee_numbers[email]
        require(email in applicants, "UNMATCHED_APPLICATION", "응시자의 이메일이 신청정보와 매칭되지 않습니다.")
        track = text(applicants[email]["직무분야"])
        answered = list(responses[email].values())
        require(len(answered) == len(by_track[track]), "MISSING_RESPONSE", f"{email}: 문항 성적이 누락되었습니다.")
        require(parse_date(participant["응시일"], "응시일") == exam_date, "EXAM_DATE_MISMATCH", "응시자와 운영 기준의 응시일이 다릅니다.")
        main_raw = sum((row["earned"] for row in answered), Decimal(0))
        reasons = []
        if main_raw != number(participant["본진단총점"], "응시자 총점"):
            reasons.append({"code": "TOTAL_SCORE_MISMATCH", "kind": "데이터 이상", "detail": "문항 합계와 응시자 총점이 다릅니다."})
        if comparison and main_raw != number(comparison[email]["본진단총점"], "대조 총점"):
            reasons.append({"code": "COMPARISON_TOTAL_MISMATCH", "kind": "데이터 이상", "detail": "대조용 results 총점이 다릅니다."})
        is_vibe = bool(tracks[track]["바이브대상"])
        practice_row = practice.get(email)
        if is_vibe and practice_row is None:
            reasons.append({"code": "MISSING_VIBE_STATUS", "kind": "판정 불가", "detail": "바이브 응시 또는 미진행 기록이 없습니다."})
        # 인사 파일의 20점 환산값을 그대로 쓴다. 앱은 원점수를 환산하지 않는다
        vibe_points = (number(practice_row["바이브점수"], f"{email} 바이브점수", maximum=VIBE_MAX)
                       if practice_row and text(practice_row.get("바이브점수")) else (missing_vibe if is_vibe else None))
        weighted = main_raw * number(tracks[track]["본진단가중치"], "가중치", maximum=1)
        combined = weighted + (vibe_points if is_vibe else Decimal(0))
        # 보유 자격증은 06 시트 행 순서 그대로 쓴다(같은 이름은 처음 것만). 결과지의 자격증 이름 순서가 인사 파일 「가점 반영 자격증」에 적힌 순서다(J98)
        held_certs = list(dict.fromkeys(certs[email]))
        counted = {certificate for certificate in held_certs if (track, certificate) in recognized and in_window(email, certificate)}
        bonus = bonus_value if counted else Decimal(0)
        for certificate, name in certificate_name_mismatches(track, [item for item in held_certs if in_window(email, item)], recognized):
            reasons.append({"code": "CERTIFICATE_NAME_MISMATCH", "kind": "데이터 이상",
                            "detail": f"자격증명 「{certificate}」: 인정 자격증 「{name}」의 표기와 다릅니다. 같은 자격증이면 가점 대상입니다."})
        raw_total = combined + bonus
        # J113(Contoso 12/2 메일 3번): 최종점수는 소수 첫째 자리에서 반올림한 정수이고 등급 · 다음 등급까지 남은 점수 · 연도별 추이도 이 값으로 정한다.
        # 본진단 · 가점 · 상한 전 합계는 결정 A2 그대로 버림해 내보낸다
        final = round_final(min(cap, raw_total))
        current_grade, effective_grade = grade(final), grade(final)
        if settings["rounding"] == "ROUND_HALF_UP" and half_up_changes(weighted, combined, bonus):
            add_warning(warnings, "ROUNDING_SETTING_OVERRIDDEN",
                        "기준표의 rounding=ROUND_HALF_UP은 쓰이지 않습니다(결정 A2 · J113: 중간 점수는 버림, 최종점수만 소수 첫째 자리 반올림). 이 설정이었다면 점수나 등급이 달라질 응시자 수입니다.")
        history, retention = [], None
        for row in sources["applications"].get("History", []):
            if normalize_email(row.get("이메일")) != email or text(row.get("직무분야")) != track:
                continue
            prior_date = parse_date(row["응시일"], "과거 응시일")
            expires = parse_date(row["유효만료일"], "과거 등급 만료일")
            prior_grade = text(row["등급"])
            require(prior_grade in grade_rank and prior_date < exam_date and prior_date < expires,
                    "INVALID_HISTORY", "과거 등급·응시일·유효만료일을 확인해 주세요.")
            require((expires - prior_date).days <= retention_days, "INVALID_HISTORY_VALIDITY", f"과거 등급의 유효기간이 {rules['years'] if rules else 2}년을 초과합니다.")
            history.append({"year": prior_date.year, "score": number(row["점수"], "과거 점수"), "grade": prior_grade})
            if expires >= exam_date and grade_rank[prior_grade] > grade_rank[effective_grade]:
                effective_grade = prior_grade
                retention = f"{expires.isoformat()}까지 유효한 기존 {prior_grade} 유지"
        grouped = defaultdict(list)
        for response in answered:
            question = response["question"]
            grouped[question["skill"]].append(response)
            normalized_responses.append({"employeeId": person_id, "questionKey": question["key"], "earned": response["earned"], "correct": response["correct"]})
        skills = []
        # 핵심스킬 정의가 적용된 표준 분야는 스킬 순서·코드(A, B, C…)를 정의 순서로 고정한다. 그 밖의 트랙은 문항 등장 순서를 그대로 쓴다
        order = skill_order.get(track)
        ordered = sorted(grouped.items(), key=lambda item: order[item[0]]) if order else grouped.items()
        for index, (skill, items) in enumerate(ordered):
            earned = sum((item["earned"] for item in items), Decimal(0))
            maximum = sum((item["question"]["max"] for item in items), Decimal(0))
            rate = earned * 100 / maximum
            skills.append({
                "code": chr(65 + index), "title": skill, "earned": earned, "max": maximum,
                "correctCount": sum(item["correct"] for item in items), "totalCount": len(items), "rate": round_score(rate),
                "level": "강점" if rate >= strength_min else "집중 보완" if rate >= focus_min else "최우선 보완",
                "correctQuestions": [item["question"]["title"] for item in items if item["correct"]],
                "wrongQuestions": [item["question"]["title"] for item in items if not item["correct"]],
                "aiComment": "",
                **({"breakdown": skill_breakdown(items)} if track in typed_tracks else {}),
            })
            evidence.append({
                "employeeId": person_id, "track": track, "skill": skill, "rate": round_score(rate),
                "questions": [{"questionKey": item["question"]["key"], "title": item["question"]["title"],
                               "correct": item["correct"], "earned": item["earned"], "max": item["question"]["max"],
                               "explanation": item["question"]["explanation"], "sourceFile": item["question"]["sourceFile"],
                               "sourceTable": item["question"]["sourceTable"]} for item in items],
            })
        next_threshold = next(((minimum, label) for minimum, label in reversed(grade_rows) if minimum > final), None)
        correct_count = sum(item["correct"] for item in answered)
        target = target_grade(person["직급"], leader_of_row(person))
        candidates.append({
            "id": person_id, **({"employeeNo": employee_no} if employee_no else {}),
            "name": text(person["성명"]),
            "dept": text(person["부서"]), "rank": text(person["직급"]), "email": email, "track": track,
            "isVibeTrack": is_vibe, "examDate": exam_date.isoformat(),
            "mainExamRaw": main_raw, "mainExamWeighted": round_score(weighted), "vibeRaw": None,
            "vibeConverted": vibe_points, "vibeStatus": "해당없음" if not is_vibe else text(practice_row["진행상태"]) if practice_row else "미확인",
            "combinedScore": round_score(combined), "certBonus": bonus, "rawTotalBeforeCap": round_score(raw_total),
            "finalScore": round_score(final), "finalGrade": current_grade, "effectiveGrade": effective_grade,
            **({"retentionNote": retention} if retention is not None else {}),
            "nextGradeName": next_threshold[1] if next_threshold else None,
            "pointsToNextGrade": ceil_score(next_threshold[0] - final) if next_threshold else None,
            "targetGrade": target, "targetAchieved": target_achieved(current_grade, target),
            "totalQuestions": len(answered), "correctQuestionsCount": correct_count,
            "correctRate": round_score(Decimal(correct_count) * 100 / len(answered)),
            "aiStatus": "초안", "aiSummaryComment": "", "strengthBullets": [], "weaknessBullets": [],
            "review": {"required": bool(reasons), "reasons": reasons},
            "skills": skills, "certificates": [{"name": certificate, "recognized": certificate in counted,
                "bonusPoints": bonus_value if certificate in counted else 0,
                "note": f"가점 제외: 취득일 {acquired[(email, certificate)]}, 인정 기간 {window[0]} ~ {window[1]}"
                        if (track, certificate) in recognized and certificate not in counted
                        else f"인정 자격증 합산 가산점은 최대 {bonus_value.normalize():f}점",
                **({"acquiredDate": acquired[(email, certificate)]} if (email, certificate) in acquired else {})}
                for certificate in held_certs],
            "profile": {column: text(person[column]) for column in PROFILE_COLUMNS if column in person},
            "yearlyTrend": sorted([*history, {"year": exam_date.year, "score": round_score(final), "grade": current_grade}], key=lambda item: item["year"]),
            "recommendedCourse": "", "monitoUrl": text(participant.get("Monito개인링크")), "learningLoungeUrl": "",
            "emailStatus": "발송대기",
        })
    # 미응시자(약속 F). 신청 X는 NotApplied 시트의 행이고, 신청 O인데 응시 결과가 없는 사람(NO_RESULT)은 신청자 − 응시자다.
    # 신청자는 모두 인사에 있고 응시자는 모두 신청자이므로 신청자 수 = 응시자 수 + NO_RESULT 수가 된다
    not_taken, overlapped = [], 0
    for email, row in not_applied.items():
        if email in applicants or email in participants:
            overlapped += 1
            continue
        not_taken.append({"email": email, "name": text(row["성명"]), "dept": text(row.get("부서")), "rank": text(row.get("직급")),
                          "track": text(row.get("직무분야")), "leader": leader_of_row(row), "reason": "NOT_APPLIED",
                          **not_taken_judging(row)})
    no_result = [email for email in applicants if email not in participants]
    for email in no_result:
        person = hr_by_email[email]
        not_taken.append({"email": email, "name": text(person["성명"]), "dept": text(person["부서"]), "rank": text(person["직급"]),
                          "track": text(applicants[email]["직무분야"]), "leader": leader_of_row(person), "reason": "NO_RESULT",
                          **not_taken_judging(person)})
    if no_result:
        add_warning(warnings, "APPLICANT_WITHOUT_RESULT",
                    "신청정보에는 있으나 응시 결과가 없는 신청자가 있습니다. 채점하지 않고 미응시자(reason NO_RESULT)로 내보냈습니다.", len(no_result))
    if overlapped:
        add_warning(warnings, "NOT_APPLIED_OVERLAP",
                    "NotApplied 시트의 이메일이 신청정보 또는 응시자에도 있습니다. 신청·응시 기록이 있는 사람이므로 미응시자(NOT_APPLIED)로 내보내지 않았습니다.", overlapped)
    scored_tracks = {candidate["track"] for candidate in candidates}
    idle = [track for track in tracks if track not in scored_tracks]
    if idle:
        shown = ", ".join(f"「{track}」" for track in idle)
        add_warning(warnings, "TRACK_WITHOUT_PARTICIPANTS", f"응시자가 한 명도 없는 직무분야가 있습니다({shown}). 그 분야의 결과는 만들어지지 않습니다.", len(idle))
    registered = {(text(row["source_type"]), text(row["sheet"])) for row in criteria["ExpectedRows"]}
    if "NotApplied" in sources["applications"] and ("applications", "NotApplied") not in registered:
        add_warning(warnings, "NOT_APPLIED_UNREGISTERED",
                    "applications 파일에 NotApplied 시트가 있으나 운영 기준표 ExpectedRows에 등재되어 있지 않아 행 수를 확인하지 못했습니다. 있는 행은 그대로 읽었습니다.")
    content_hash = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()
    result = {
        "schemaVersion": "contoso-processing-v1", "batchKey": batch_key,
        "runId": run_id or content_hash[:32], "inputHash": content_hash,
        "criteriaVersion": text(settings["criteria_version"]), "demoOnly": settings["demo_only"],
        "rulesVersion": rules["version"] if rules else None,
        "completedStep": 3, "status": "awaiting-diagnosis", "manifest": manifest,
        "validation": {"employeeUnmatched": 0, "questionUnmatched": 0, "rowCountsMatch": True,
                       "totalsMatch": not any(r["code"] in ("TOTAL_SCORE_MISMATCH", "COMPARISON_TOTAL_MISMATCH")
                                              for c in candidates for r in c["review"]["reasons"])},
        "questions": questions, "responses": normalized_responses, "candidates": candidates, "diagnosticEvidence": evidence,
    }
    # 선택 키: 표준 분야 트랙이 있을 때만 싣는다. 진단 근거 항목에는 새 필드를 붙이지 않는다(스키마가 닫혀 있다). 후보에는 선택 키(employeeNo · retentionNote · targetGrade · targetAchieved)를 더할 수 있다
    if skill_definitions:
        result["skillDefinitions"] = skill_definitions
    # 선택 키: 미응시자가 있을 때만 싣는다. 항상 []를 싣지 않는 것은 verify_artifacts의 저장본 비교(same_json)가 옛 출력과 어긋나지 않게 하기 위해서다
    if not_taken:
        result["notTaken"] = not_taken
    # 선택 키: 알릴 경고가 있을 때만 싣는다. 경고는 status를 바꾸지 않고, 항상 켜진 요약 경고는 만들지 않는다
    if warnings:
        result["warnings"] = warnings
    return result


def json_default(value):
    if isinstance(value, Decimal):
        return float(value)
    raise TypeError(f"Unsupported JSON value: {type(value).__name__}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input-dir", required=True, type=Path)
    parser.add_argument("--source-manifest", required=True, type=Path)
    parser.add_argument("--batch-key", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--compact-output", action="store_true")
    args = parser.parse_args()
    try:
        manifest = json.loads(args.source_manifest.read_text(encoding="utf-8"))
        verify_source_manifest(args.input_dir, manifest)
        result = process(args.input_dir, args.batch_key, args.run_id)
    except (InputError, KeyError, json.JSONDecodeError, OSError) as error:
        if isinstance(error, InputError):
            code = error.code
        elif isinstance(error, KeyError):
            code = "MISSING_COLUMN"
        elif isinstance(error, json.JSONDecodeError):
            code = "INVALID_SOURCE_MANIFEST"
        else:
            code = "SOURCE_IO_ERROR"
        print(json.dumps({"status": "failed", "code": code, "detail": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1
    args.output.write_text(json.dumps(result, ensure_ascii=False, default=json_default,
                                     indent=None if args.compact_output else 2,
                                     separators=(",", ":") if args.compact_output else None), encoding="utf-8")
    print(json.dumps({"status": result["status"], "completedStep": 3, "runId": result["runId"], "candidates": len(result["candidates"])}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
