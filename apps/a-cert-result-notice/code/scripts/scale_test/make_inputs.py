"""가상 응시자 N명의 원본 파일(contoso-source-v2: DOCX 3개 + XLSX 8개)과 원본 명세(source-manifest.json)를 만든다.

실제 응시자 데이터는 쓰지 않는다. 모든 이름·이메일·점수는 시드로 만든 가상 값이고 이메일은 example.com 주소다.
모의 생성기(backend/generate_mock_inputs.py)는 직무당 문항 4개·10명으로 고정되어 있어 규모 시험에는 맞지 않는다.
그래서 그 파일에서는 spreadsheet()(엑셀 쓰기 + Meta 시트)만 가져다 쓰고, 사람·문항·운영 기준표는 여기서 만든다.
시험의 모양은 실제 시험을 따른다: 문항 17개 = 5점 × 16 + 서술형 20점 × 1(직무당 100점), 직무 3개(Cloud · SW개발 · AA).

사용: python scripts\\scale_test\\make_inputs.py --people 100 --output <폴더> [--anomalies 5]
"""

import argparse
import hashlib
import json
import random
from pathlib import Path

import common

common.use_paths()

from docx import Document  # noqa: E402
from docx.shared import Pt  # noqa: E402
from generate_mock_inputs import spreadsheet  # noqa: E402  (backend, 읽기 전용 import)

SKILLS = ("기초 개념", "설계 원칙", "구현 기법", "운영 관리", "문제 해결")
POINTS = [5] * 16 + [20]
TRACKS = (("Cloud", False, 1), ("SW개발", True, 0.8), ("AA", True, 0.8))
# 사람마다 직무를 돌려 가며 배정한다(Cloud 2 : SW개발 1 : AA 1)
ASSIGNMENT = ("Cloud", "SW개발", "Cloud", "AA")
RECOGNIZED = {"Cloud": "AWS Certified Solutions Architect", "SW개발": "정보처리기사", "AA": "정보관리기술사"}
UNRECOGNIZED = "가상 비인정 자격증"
EXAM_DATE = f"{common.YEAR}-05-18"
EXPLANATION_FILLER = "핵심 원리를 먼저 확인하고 적용 순서를 단계별로 정리하는 가상 해설 문장입니다. "
DEFAULT_EXPLANATION_CHARS = 180
DEFAULT_SEED = 20301030
HISTORY_SHARE, CERT_SHARE, UNRECOGNIZED_SHARE, UNFINISHED_VIBE_SHARE = 0.05, 0.15, 0.05, 0.2


def explanation(skill, number, chars):
    text = f"{skill} 영역 {number}번 문항의 가상 해설입니다. "
    while len(text) < chars:
        text += EXPLANATION_FILLER
    return text[:chars].rstrip()


def questions(track, explanation_chars=DEFAULT_EXPLANATION_CHARS):
    result = []
    for number, points in enumerate(POINTS, 1):
        skill = SKILLS[(number - 1) % len(SKILLS)]
        result.append({
            "title": f"{track} 문항 {number:02d}", "skill": skill, "points": points,
            "kind": "서술형" if points == 20 else "객관식", "explanation": explanation(skill, number, explanation_chars),
        })
    return result


def question_document(path, track, explanation_chars):
    document = Document()
    document.styles["Normal"].font.name = "맑은 고딕"
    document.styles["Normal"].font.size = Pt(11)
    document.add_heading(f"{track} 기술인증제 문항 해설 · 규모 시험용 가상", 0)
    document.add_paragraph(f"batch_key: {common.BATCH_KEY}")
    document.add_paragraph(f"직무분야: {track}")
    document.add_paragraph("실제 고객 문항이 아닌 규모 시험용 가상 문항입니다.")
    for number, question in enumerate(questions(track, explanation_chars), 1):
        document.add_heading(f"{number}. {question['title']}", 1)
        table = document.add_table(rows=0, cols=2)
        table.style = "Table Grid"
        for key, value in [
            ("문항 제목", question["title"]), ("핵심스킬", question["skill"]), ("상세영역", question["skill"]),
            ("난이도", "중"), ("문항 유형", question["kind"]), ("배점", str(question["points"])),
            ("문항", f"{question['title']}의 가상 문항 본문입니다."), ("정답", question["explanation"]),
            ("해설", question["explanation"]), ("개발단계", "규모 시험"), ("수정일자", f"{common.YEAR}-04-01"),
            ("출제자", "가상 출제자"),
        ]:
            cells = table.add_row().cells
            cells[0].text, cells[1].text = key, value
    document.save(path)


def email_of(serial):
    return f"scale.{serial:06d}@example.com"


def essay_score(rng, ability):
    steps = round(ability * 4 + rng.uniform(-0.8, 0.8))
    return 5 * min(4, max(0, steps))


def build_rows(people, anomalies, seed, explanation_chars):
    rng = random.Random(seed)
    serials = range(1, people + 1)
    anomaly_serials = set(rng.sample(serials, anomalies))
    history_serials = set(rng.sample(serials, max(1, round(people * HISTORY_SHARE))))
    cert_serials = set(rng.sample(serials, max(1, round(people * CERT_SHARE))))
    unrecognized_serials = set(rng.sample(serials, max(1, round(people * UNRECOGNIZED_SHARE))))
    titles = {track: [q["title"] for q in questions(track, explanation_chars)] for track, _, _ in TRACKS}
    rows = {name: [] for name in (
        "participants", "comparison", "responses", "hr", "applications", "history", "certificates", "vibe")}
    for serial in serials:
        track = ASSIGNMENT[(serial - 1) % len(ASSIGNMENT)]
        email = email_of(serial)
        ability = rng.betavariate(5, 2)
        total = 0
        for title, points in zip(titles[track], POINTS):
            score = essay_score(rng, ability) if points == 20 else (5 if rng.random() < ability else 0)
            total += score
            rows["responses"].append([email, title, score, "정답" if score == points else "오답"])
        reported = total + 5 if total <= 95 else total - 5
        rows["participants"].append([email, EXAM_DATE, reported if serial in anomaly_serials else total, ""])
        rows["comparison"].append([email, total])
        rows["hr"].append([email, f"가상응시자{serial:06d}", f"가상조직 · {track}팀", "Specialist"])
        rows["applications"].append([email, track, common.YEAR, 1])
        if serial in history_serials:
            rows["history"].append([email, track, f"{common.YEAR - 1}-06-01", 82, "Advanced", f"{common.YEAR + 1}-06-01"])
        if serial in cert_serials:
            rows["certificates"].append([email, RECOGNIZED[track]])
        if serial in unrecognized_serials:
            rows["certificates"].append([email, UNRECOGNIZED])
        if track != "Cloud":
            finished = rng.random() >= UNFINISHED_VIBE_SHARE
            rows["vibe"].append([email, max(1, round(ability * 20)) if finished else None, "응시완료" if finished else "미진행"])
    return rows, anomaly_serials


def criteria_sheets(counts):
    return {
        "Settings": [
            ["key", "value"],
            ["criteria_version", "SCALE-TEST-NOT-CUSTOMER-APPROVED-v1"], ["demo_only", True],
            ["year", common.YEAR], ["round", 1], ["exam_date", EXAM_DATE],
            ["missing_vibe_contribution", 0], ["rounding", "ROUND_HALF_UP"], ["decimal_places", 2],
            ["certificate_bonus", 5], ["score_cap", 100], ["skill_strength_min", 80], ["skill_focus_min", 50],
            ["warning", "규모 시험용 가상 기준표입니다. 고객 확정 기준이 아닙니다."],
        ],
        "Tracks": [["직무분야", "본진단가중치", "바이브대상"], *[[track, weight, vibe] for track, vibe, weight in TRACKS]],
        "Grades": [["최소점수", "등급"], [90, "Expert"], [75, "Advanced"], [60, "Basic"], [0, "무등급"]],
        "RecognizedCertificates": [["직무분야", "자격증명"], *[[track, name] for track, name in RECOGNIZED.items()]],
        "ExpectedRows": [["source_type", "sheet", "row_count"], *[[source, sheet, count] for source, sheet, count in counts]],
    }


def source_manifest(directory):
    entries = []
    for path in sorted(Path(directory).iterdir()):
        if path.is_file():
            entries.append({"fileName": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "size": path.stat().st_size})
    return entries


def generate(directory, people, anomalies=0, seed=DEFAULT_SEED, explanation_chars=DEFAULT_EXPLANATION_CHARS):
    """원본 11개를 directory에 쓰고 요약을 돌려준다. anomalies명은 응시자 총점이 문항 합계와 달라 데이터 이상(검수 대상)이 된다."""
    if people < 1 or not 0 <= anomalies <= people:
        raise ValueError("people은 1 이상, anomalies는 0 이상 people 이하여야 합니다.")
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    rows, anomaly_serials = build_rows(people, anomalies, seed, explanation_chars)
    header = lambda name, columns: [columns, *rows[name]]  # noqa: E731
    year = common.YEAR
    spreadsheet(directory / "01_응시자.xlsx", {"Data": header("participants", ["이메일", "응시일", "본진단총점", "Monito개인링크"])}, "participants", year)
    spreadsheet(directory / "02_문항별성적.xlsx", {"Data": header("responses", ["이메일", "문항제목", "획득점수", "정오답"])}, "responses", year)
    for track, _, _ in TRACKS:
        question_document(directory / f"03_해설지_{track}.docx", track, explanation_chars)
    spreadsheet(directory / "04_GHR인사.xlsx", {"Data": header("hr", ["이메일", "성명", "부서", "직급"])}, "hr", year)
    spreadsheet(directory / "05_신청정보_과거성적.xlsx", {
        "Data": header("applications", ["이메일", "직무분야", "신청연도", "회차"]),
        "History": header("history", ["이메일", "직무분야", "응시일", "점수", "등급", "유효만료일"]),
    }, "applications", year)
    spreadsheet(directory / "06_GHR자격증.xlsx", {"Data": header("certificates", ["이메일", "자격증명"])}, "certificates", year)
    spreadsheet(directory / "07_바이브코딩.xlsx", {"Data": header("vibe", ["이메일", "바이브점수", "진행상태"])}, "vibe", year)
    counts = [
        ("participants", "Data", len(rows["participants"])), ("responses", "Data", len(rows["responses"])),
        ("hr", "Data", len(rows["hr"])), ("applications", "Data", len(rows["applications"])),
        ("applications", "History", len(rows["history"])), ("certificates", "Data", len(rows["certificates"])),
        ("vibe", "Data", len(rows["vibe"])), ("comparison", "Data", len(rows["comparison"])),
    ]
    spreadsheet(directory / "08_운영기준표_규모시험전용.xlsx", criteria_sheets(counts), "criteria", year)
    spreadsheet(directory / "09_results_대조전용.xlsx", {"Data": header("comparison", ["이메일", "본진단총점"])}, "comparison", year)
    manifest = source_manifest(directory)
    return {
        "people": people, "anomalyEmails": sorted(email_of(serial) for serial in anomaly_serials),
        "rows": {f"{source}/{sheet}": count for source, sheet, count in counts},
        "files": [{"fileName": entry["fileName"], "size": entry["size"]} for entry in manifest], "manifest": manifest,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--people", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--anomalies", type=int, default=0)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--explanation-chars", type=int, default=DEFAULT_EXPLANATION_CHARS)
    args = parser.parse_args()
    summary = generate(args.output / "inputs", args.people, args.anomalies, args.seed, args.explanation_chars)
    (args.output / "source-manifest.json").write_text(json.dumps(summary["manifest"], ensure_ascii=False, indent=2), encoding="utf-8")
    largest = max(entry["size"] for entry in summary["files"])
    print(f"가상 응시자 {args.people}명, 파일 {len(summary['files'])}개, 가장 큰 파일 {common.format_bytes(largest)}")


if __name__ == "__main__":
    main()
