"""원본 확인표: Contoso 원본 파일 폴더를 읽어 분야(차수)마다 처리할 수 있는지 한눈에 보이는 표를 JSON으로 만든다.

앱의 「원본 확인 화면」이 보여 주는 내용이다. 변환하지 않는다 - 결과 묶음 · 회차 · 키를 만들지 않고 폴더를 읽기만 한다.
JSON에는 응시자 이메일 · 이름이 들어가지 않는다(인원 수 · 파일 이름 · 날짜만).

분야(= 표준 결과 파일 이름 하나, 분야 + 차수 + 온라인 여부)마다 다음을 적는다.
  key            회차 키(연도-차수-분야조각, 온라인은 _ON). 담당자가 「확정」해야 앱이 이 키로 회차를 만든다
  files · missing 찾은 파일 이름과 빠진 파일 종류. 빠진 분야는 화면에서 빨간 표시 · 선택 차단
  applicants     신청자 수: 신청 O · 신청여부 미확인(빈 칸 · 읽을 수 없는 값) · 신청 X인데 이 분야·차수에서 응시를 마친 사람 (11/9 요청서 · J76).
                 participants는 Monito 응시 완료자 수
  excluded       신청 X이고 응시하지 않아 NotApplied 시트로 가는 인원. blank · unreadable · took는 J76부터 늘 0이다
                 (신청여부를 읽을 수 없으면 신청자로 두고, 응시를 마친 사람은 응시자로 넣는다). 열쇠는 화면 호환을 위해 남긴다
  examDate       Monito results의 시작시간에서 읽은 시험일(하루여야 한다). 화면에서 고칠 수 있다
  mappingNeeded  Word에 핵심스킬(출제영역)이 없는 문항이 있어 핵심스킬 매핑 파일이 필요한가
  issues · ready 막는 문제(파일이 열리지 않음 · 열이 안 맞음 · 시험일이 여러 날 등)와 처리 가능 여부

사용: python backend/intake_plan.py --input-dir 원본폴더 [--output 확인표.json]
"""

import sys

if sys.version_info < (3, 9):
    sys.exit(f"[실패] 파이썬 3.9 이상이 필요합니다 (지금 {sys.version_info[0]}.{sys.version_info[1]}).")

import argparse
import json
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.append(str(HERE))

import convert_real_inputs as conv
import standard_names as std

SCHEMA = "intake-plan-v1"
ROLE_LABELS = {
    "quiz": std.KIND_LABEL["quiz"], "results": std.KIND_LABEL["results"], "links": std.KIND_LABEL["links"],
    "word": "문항 Word", "mapping": "핵심스킬 매핑 Excel", "hr": "인사기본사항 Excel", "criteria": "기술인증제 및 기준 정보 통합파일",
}


def clean(message):
    """오류 문구 속 마스킹된 이메일까지 지운다(이 JSON에는 사람 정보를 싣지 않는다)."""
    return conv.MASKED_EMAIL.sub("(이메일)", str(message))


def lookup(explicit, roots, pattern, label, option, older, exclude=()):
    """공용 파일 하나 → (경로, 문제). 못 찾거나 최신 후보가 여럿이면 경로 없이 문제를 돌려준다."""
    if explicit:
        explicit = Path(explicit)
        return (explicit, None) if explicit.is_file() else (None, f"{option}으로 지정한 파일이 없습니다: {explicit.name}")
    try:
        return conv.find_file(roots, pattern, label, exclude, option, older), None
    except conv.ConversionError as error:
        return None, clean(error)


def round_of(person):
    try:
        return conv.application_round(person["신청차수"])
    except conv.ConversionError:
        return None


def hr_summary(hr, path):
    application = hr["application"]
    unreadable = sum(1 for rows in hr["groups"].values()
                     if conv.text(rows[0]["신청분야"]) in std.TARGET_FIELDS and round_of(rows[0]) is None)
    return {"file": path.name, "people": len(hr["groups"]), "rows": hr["rows"], "applied": application["applied"],
            "notApplied": application["notApplied"], "unconfirmed": application["unconfirmed"], "roundUnreadable": unreadable}


def applicant_count(hr, sitting):
    """파일이 없는 분야·차수의 신청자 수: 신청 X가 아닌 사람(신청 O · 신청여부 미확인). 응시 기록이 없으므로 sitting_row의 applicants와 같다."""
    return sum(1 for email, rows in hr["groups"].items()
               if conv.text(rows[0]["신청분야"]) == sitting.field and hr["status"][email] != conv.NOT_APPLIED and round_of(rows[0]) == sitting.round)


def excluded_counts(hr, sitting, done, applied, taken_elsewhere):
    """이 분야·차수 신청자 가운데 대상(applied)에 들지 않아 NotApplied 시트로 가는 사람 수.

    신청여부가 비었거나 읽을 수 없는 사람은 신청자로 두고 신청 X여도 응시를 마친 사람은 응시자로 넣으므로(11/9 요청서 · J76)
    실제로는 응시하지 않은 신청 X만 남고 blank · unreadable · took는 0이다.
    다른 분야에서 응시를 마친 사람(taken_elsewhere)은 그 분야 결과로 가므로 변환기처럼 여기서 세지 않는다 (J72).
    """
    counts = Counter()
    for email, rows in hr["groups"].items():
        state = hr["status"][email]
        if state == conv.APPLIED or email in applied or email in taken_elsewhere:
            continue
        if conv.text(rows[0]["신청분야"]) != sitting.field or round_of(rows[0]) != sitting.round:
            continue
        counts["notApplied" if state == conv.NOT_APPLIED else "blank" if email in hr["statusBlank"] else "unreadable"] += 1
        counts["took"] += email in done
    return {key: counts[key] for key in ("notApplied", "blank", "unreadable", "took")}


def read_done(sitting, inventory):
    """Monito 문항별 결과의 응시 완료자 → (이메일 집합 또는 None(파일 없음), 문제)."""
    found = inventory["monito"].get((sitting.base, "quiz"))
    if not found:
        return None, None
    try:
        path = conv.pick_latest(found, std.KIND_LABEL["quiz"])
        rows = conv.records(path, required=("이메일", "상태"))
    except conv.ConversionError as error:
        return None, clean(error)
    return {conv.email_of(row["이메일"]) for row in rows if conv.text(row.get("상태")) == "완료"}, None


def read_exam_days(sitting, inventory, people):
    """Monito results에서 people의 시작시간 → ({날짜: 인원}, 결과 파일에 없는 사람 수, 문제)."""
    found = inventory["monito"].get((sitting.base, "results"))
    if not found:
        return {}, 0, None
    try:
        path = conv.pick_latest(found, std.KIND_LABEL["results"])
        rows = {conv.email_of(row["이메일"]): row for row in conv.records(path, required=("이메일", "시작시간"))}
        days = Counter(conv.exam_day(rows[email]["시작시간"]).isoformat() for email in people if email in rows)
    except conv.ConversionError as error:
        return {}, 0, clean(error)
    return dict(days), sum(1 for email in people if email not in rows), None


def check_word(sitting, inventory, quiz_path, mapping_path, issues, notes=None, catalog=None):
    """문항 Word를 읽어 → (고른 Word 이름, 핵심스킬 매핑이 필요한가). Word와 Monito 열이 맞는지, 매핑이 문항을 덮는지도 본다.
    Word의 출제영역으로 스킬을 정할 수 있는 문항은 매핑이 필요 없다(정의 파일 catalog가 있을 때)."""
    sets = inventory["word"].get(sitting.field, {})
    if not sets:
        return None, None
    if len(sets) > 1 and quiz_path is None:
        issues.append("문항 Word의 Set이 여럿이라 Monito 문항별 결과가 있어야 어느 Set인지 고를 수 있다")
        return None, None
    try:
        word = conv.choose_word(sitting, inventory, quiz_path)
        questions, _spares = conv.parse_question_doc(word)
    except conv.ConversionError as error:
        issues.append(clean(error))
        return None, None
    if conv.load_core_skills().uses_mapping_skills(sitting.field, conv.YEAR):
        # J113: 매핑 판정 분야의 2026년 회차는 Word를 보지 않고 매핑 파일로만 스킬을 정한다 (convert_real_inputs.build_track과 같다)
        for question in questions:
            question.pop("skill", None)
    elif catalog is not None and sitting.field in {entry["standard"] for entry in catalog["standardFields"]}:
        resolved = conv.resolve_word_skills(questions, conv.load_core_skills().skills_for_standard_field(catalog, sitting.field))
        if resolved["byDetail"] and notes is not None:
            notes.append(f"Word 출제영역의 세부 항목으로 핵심스킬을 짐작한 문항이 {resolved['byDetail']}개 있다 (Contoso 확인 필요)")
    needed = any(not question.get("skill") for question in questions)
    total = sum(question["max"] for question in questions)
    if total != 100:
        issues.append(f"문항 배점 합계가 {total}점이다 (100점이어야 한다)")
    if quiz_path is not None:
        try:
            conv.score_columns_of(conv.rows_of(quiz_path)[0], [question["title"] for question in questions], sitting.label)
        except conv.ConversionError as error:
            issues.append(clean(error))
    if needed and mapping_path is not None:
        try:
            mapping = conv.parse_mapping(mapping_path, conv.mapping_sheet(mapping_path, word, sitting))
        except conv.ConversionError as error:
            issues.append(clean(error))
        else:
            found = conv.match_titles([question["title"] for question in questions], [title for title, _ in mapping])
            unmapped = sum(1 for question, at in zip(questions, found) if not question.get("skill") and at is None)
            if unmapped:
                issues.append(f"핵심스킬 매핑에 없는 문항이 {unmapped}개 있다")
    return word.name, needed


def sitting_row(sitting, year, hr, inventory, shared, criteria_version, elsewhere, holder, taken_elsewhere=frozenset()):
    issues, notes = [], []
    found = {kind: inventory["monito"].get((sitting.base, kind)) for kind in std.MONITO_KINDS}
    names = {}
    for kind, paths in found.items():
        try:
            names[kind] = conv.pick_latest(paths, std.KIND_LABEL[kind]).name if paths else None
        except conv.ConversionError as error:
            names[kind] = None
            issues.append(clean(error))
    quiz_found = found["quiz"]
    quiz_path = None
    if quiz_found:
        try:
            quiz_path = conv.pick_latest(quiz_found, std.KIND_LABEL["quiz"])
        except conv.ConversionError:
            quiz_path = None
    done, problem = read_done(sitting, inventory)
    if problem:
        issues.append(problem)
    mapping_path = shared["mapping"]
    word_name, mapping_needed = check_word(sitting, inventory, quiz_path, mapping_path, issues, notes, shared.get("catalog"))

    missing = [kind for kind in std.MONITO_KINDS if not found[kind]]
    if not inventory["word"].get(sitting.field):
        missing.append("word")
    if mapping_needed and mapping_path is None:
        missing.append("mapping")
    if hr is None:
        missing.append("hr")
    if shared["criteria"] is None:
        missing.append("criteria")

    applicants = participants = headcount = 0
    excluded = {"notApplied": 0, "blank": 0, "unreadable": 0, "took": 0}
    exam_date, exam_dates = None, {}
    if hr is not None:
        done_set = done or set()
        # 변환기와 같은 기본 규칙: 신청여부가 O가 아니어도 Monito 응시를 마친 사람은 응시자다 (11/9 요청서 · J76, 옛 엄격 규칙 J32 ③을 대신함)
        roster = conv.track_roster(hr, sitting.field, sitting.round, done_set)
        applied = set(roster["trackPeople"])
        applicants = len(applied)
        excluded = excluded_counts(hr, sitting, done_set, applied, taken_elsewhere)
        # 신청 분야가 이 분야가 아닌(표준 분야이거나 빈 칸) 응시 완료자도 응시한 이 분야로 결과를 만든다 (Contoso 11/9 회신 · J72)
        cross = {email for email in done_set if email in hr["groups"]
                 and conv.text(hr["groups"][email][0]["신청분야"]) != sitting.field
                 and conv.text(hr["groups"][email][0]["신청분야"]) in {"", *std.NOTICE_OF}}
        taken = done_set & (applied | cross)
        participants = len(taken)
        members = applied - elsewhere - taken_elsewhere if holder else set()
        headcount = len(taken | members)
        by_result = len(done_set & roster["byResultRound"])
        if by_result:
            notes.append(f"인사 파일의 신청차수가 다른 응시 완료자 {by_result}명은 Monito 결과 차수({sitting.round}차수)로 처리한다")
        if cross:
            notes.append(f"신청 분야가 이 분야가 아닌 응시 완료자 {len(cross)}명은 응시한 이 분야로 결과를 만든다 (Contoso 11/9 회신)")
        stray = {email for email in done_set
                 if email not in hr["groups"] or (conv.text(hr["groups"][email][0]["신청분야"]) != sitting.field and email not in cross)}
        if stray:
            issues.append(f"Monito 응시 완료자 중 {len(stray)}명은 인사 파일에 없거나 신청 분야 표기를 읽을 수 없다")
        not_o = sum(1 for email in taken if hr["status"][email] != conv.APPLIED)
        if not_o:
            notes.append(f"신청여부가 O가 아닌데 응시를 마친 {not_o}명은 응시한 이 분야로 결과를 만든다 (11/9 요청서 · J76)")
        if done is not None:
            if not taken:
                issues.append("대상에 들어가는 응시 완료자가 없다")
            exam_dates, no_result, problem = read_exam_days(sitting, inventory, taken)
            if problem:
                issues.append(problem)
            if no_result:
                issues.append(f"최종 점수(results) 파일에 없는 응시자가 {no_result}명이다")
            if len(exam_dates) == 1:
                exam_date = next(iter(exam_dates))
            elif len(exam_dates) > 1:
                days = ", ".join(f"{day} {count}명" for day, count in sorted(exam_dates.items()))
                issues.append(f"응시일이 여러 날이다 ({days}). 회차 하나에는 시험일 하나만 쓸 수 있다")
    return {
        "key": std.sitting_batch_key(sitting, year), "label": sitting.label, "field": sitting.field, "round": sitting.round, "online": sitting.online,
        "files": {"quiz": names["quiz"], "results": names["results"], "links": names["links"], "word": word_name,
                  "mapping": shared["mapping"].name if mapping_needed and shared["mapping"] else None},
        "missing": missing, "mappingNeeded": mapping_needed,
        "applicants": applicants, "participants": participants if done is not None else None, "headcount": headcount,
        "excluded": excluded, "examDate": exam_date, "examDates": exam_dates, "criteriaVersion": criteria_version,
        "issues": issues, "notes": notes, "ready": not missing and not issues,
    }


def build_plan(roots, hr_file=None, mapping_file=None, criteria_file=None, core_skills_file=None, name_aliases=None,
               criteria_version=conv.APP_CRITERIA_VERSION):
    """폴더를 읽어 확인표(사전)를 만든다. 아무것도 쓰지 않는다."""
    roots = [Path(root).resolve() for root in roots]
    older = []
    shared_problems = {}
    hr_path, shared_problems["hr"] = lookup(hr_file, roots, conv.HR_PATTERN, "인사기본사항", "--hr-file", older)
    mapping_path, shared_problems["mapping"] = lookup(mapping_file, roots, conv.MAPPING_PATTERN, "문항별 핵심스킬 매핑", "--mapping-file", older)
    criteria_path, shared_problems["criteria"] = lookup(criteria_file, roots, conv.CRITERIA_PATTERN, "기술인증제 및 기준 정보 통합파일", "--criteria-file", older)
    core_path, _core_problem = lookup(core_skills_file, roots, conv.CORE_SKILLS_PATTERN, "기술분야별 핵심스킬 정의", "--core-skills-file", older, conv.CORE_SKILLS_EXCLUDE)
    hr = hr_info = None
    if hr_path is not None:
        try:
            hr = conv.load_hr(hr_path, conv.load_aliases(name_aliases))
            hr_info = hr_summary(hr, hr_path)
        except conv.ConversionError as error:
            shared_problems["hr"] = clean(error)
    inventory = conv.scan_inputs(roots, [path for path in (hr_path, mapping_path, criteria_path, core_path) if path])
    catalog = None
    if core_path is not None:
        try:
            catalog = conv.load_core_skills().load_core_skill_definitions(core_path)
        except (conv.ConversionError, ValueError):
            catalog = None
    shared = {"mapping": mapping_path, "criteria": criteria_path, "catalog": catalog}

    with_files = [sitting for sitting in std.ALL_SITTINGS.values() if conv.has_monito_files(sitting, inventory)]
    covered = {(sitting.field, sitting.round) for sitting in with_files}
    elsewhere, holders = conv.bundle_roles(with_files, inventory)
    by_field = conv.field_completers(with_files, inventory)
    other_rounds = conv.other_round_completers(with_files, inventory)
    rows = [sitting_row(sitting, conv.YEAR, hr, inventory, shared, criteria_version, frozenset(elsewhere.get(sitting.label, ())), sitting.label in holders,
                        conv.completed_other_fields(by_field, sitting.field) | other_rounds.get(sitting.label, frozenset()))
            for sitting in with_files]
    # 파일은 없는데 인사 파일에 신청자가 있는 분야·차수도 빨간 줄로 보여 준다(온라인 응시는 신청자를 따로 알 수 없어 파일이 있을 때만)
    if hr is not None:
        for sitting in std.ALL_SITTINGS.values():
            if not sitting.online and (sitting.field, sitting.round) not in covered and applicant_count(hr, sitting):
                rows.append(sitting_row(sitting, conv.YEAR, hr, inventory, shared, criteria_version, frozenset(), True,
                                    conv.completed_other_fields(by_field, sitting.field)))
    order = list(std.ALL_SITTINGS)
    rows.sort(key=lambda row: order.index(row["label"]))
    return {
        "schema": SCHEMA, "year": conv.YEAR, "keyed": True, "criteriaVersion": criteria_version,
        "roleLabels": ROLE_LABELS,
        "shared": {"hr": hr_path.name if hr_path else None, "mapping": mapping_path.name if mapping_path else None,
                   "criteria": criteria_path.name if criteria_path else None, "coreSkills": core_path.name if core_path else None,
                   "problems": {role: problem for role, problem in shared_problems.items() if problem and role != "mapping"}},
        "hr": hr_info,
        "sittings": rows,
        "ready": [row["key"] for row in rows if row["ready"]],
        "unused": [{"name": name, "reason": clean(reason)} for name, reason in [*inventory["outOfRule"], *inventory["unused"]]],
        "scannedFiles": inventory["scanned"],
    }


def parse_arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input-dir", type=Path, action="append", required=True, help="Contoso 원본 폴더(하위 폴더까지 읽는다). 여러 번 지정할 수 있다")
    parser.add_argument("--hr-file", type=Path, help="인사기본사항 Excel을 직접 지정")
    parser.add_argument("--mapping-file", type=Path, help="핵심스킬 매핑 Excel을 직접 지정")
    parser.add_argument("--criteria-file", type=Path, help="기술인증제 및 기준 정보 통합파일을 직접 지정")
    parser.add_argument("--core-skills-file", type=Path, help="기술분야별 핵심스킬 정의 Excel을 직접 지정")
    parser.add_argument("--name-aliases", type=Path, help="별칭표 JSON. 지정하지 않으면 backend/name_aliases.json")
    parser.add_argument("--output", type=Path, help="확인표 JSON을 쓸 경로. 없으면 화면에 출력한다")
    return parser.parse_args(argv)


def main(argv=None):
    conv.configure_console()
    args = parse_arguments(argv)
    missing = [str(folder) for folder in args.input_dir if not folder.is_dir()]
    if missing:
        print(f"[실패] 입력 폴더가 없습니다: {', '.join(missing)}", file=sys.stderr)
        return 1
    plan = build_plan(args.input_dir, args.hr_file, args.mapping_file, args.criteria_file, args.core_skills_file, args.name_aliases)
    body = json.dumps(plan, ensure_ascii=False, indent=2)
    if args.output:
        args.output.write_text(body, encoding="utf-8")
        print(f"[완료] 분야 {len(plan['sittings'])}개 중 처리 가능 {len(plan['ready'])}개 → {args.output}")
    else:
        print(body)
    return 0


if __name__ == "__main__":
    sys.exit(main())
