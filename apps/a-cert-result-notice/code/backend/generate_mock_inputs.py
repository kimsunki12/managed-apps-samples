"""Create uploadable, fictional source documents, not precomputed report inputs."""

import argparse
import copy
import json
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from docx import Document
from docx.shared import Pt
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


PEOPLE = [
    ("90000001", "한가람", "Cloud", [25, 25, 0, 0], None),
    ("90000002", "김다온", "SW개발", [25, 25, 25, 10], 20),
    ("90000003", "이로운", "AA", [25, 25, 25, 0], None),
    ("90000004", "박하람", "Cloud", [25, 25, 25, 20], None),
    ("90000005", "정누리", "Cloud", [25, 25, 25, 25], None),
    ("90000006", "최도담", "AA", [25, 25, 0, 0], 12),
    ("90000007", "윤새봄", "Cloud", [25, 25, 10, 0], None),
    ("90000008", "강시온", "SW개발", [25, 25, 25, 0], 16),
    ("90000009", "임온유", "Cloud", [25, 25, 25, 15], None),
    ("90000010", "오해솔", "Cloud", [25, 25, 25, 0], None),
]

QUESTIONS = {
    "Cloud": [
        ("클라우드 설계", "가용영역 장애 대응", "가용영역 하나의 장애에도 서비스를 유지하는 설계를 설명하세요.",
         "서로 다른 가용영역으로 인스턴스를 분산하고 상태 확인에 따라 트래픽을 전환합니다."),
        ("네트워크", "사설망 접근 통제", "외부에 공개하지 않는 관리 포트의 접근 통제 방법을 설명하세요.",
         "사설망과 최소 권한 규칙을 사용하고 승인된 관리 경로에서만 접근하도록 제한합니다."),
        ("운영 자동화", "배포 실패 복구", "배포 이후 오류율이 급증할 때의 복구 절차를 설명하세요.",
         "상태 지표를 확인하고 사전에 검증한 이전 버전으로 롤백한 뒤 실패 원인을 분석합니다."),
        ("보안", "서비스 자격 증명 관리", "코드에 비밀번호를 저장하지 않고 서비스 자격 증명을 관리하는 방법을 설명하세요.",
         "관리형 ID 또는 비밀 저장소를 사용하고 접근 권한과 자격 증명 교체 이력을 관리합니다."),
    ],
    "SW개발": [
        ("소프트웨어 설계", "의존성 분리", "결제 처리 코드에서 외부 결제 서비스 의존성을 분리하는 방법을 설명하세요.",
         "인터페이스로 외부 서비스 경계를 분리하면 구현 교체와 단위 테스트가 가능합니다."),
        ("데이터 처리", "중복 요청 방지", "동일한 결제 요청이 재전송될 때의 중복 처리 방지 방법을 설명하세요.",
         "멱등성 키와 저장소의 유일성 제약으로 동일 요청의 처리 결과를 재사용합니다."),
        ("테스트", "실패 경로 테스트", "정상 경로 외에 검증해야 할 API 실패 경로를 설명하세요.",
         "잘못된 입력, 권한 부족, 외부 서비스 시간 초과, 재시도 상황을 검증합니다."),
        ("운영 안정성", "시간 초과 제어", "응답이 느린 외부 API가 전체 서비스를 지연시키지 않도록 하는 방법을 설명하세요.",
         "시간 제한과 제한된 재시도, 회로 차단을 적용하고 실패를 호출자에게 명확히 알립니다."),
    ],
    "AA": [
        ("아키텍처 설계", "서비스 경계 정의", "서비스 분리 시 경계를 결정하는 기준을 설명하세요.",
         "업무 책임과 데이터 소유권을 기준으로 경계를 정하고 서비스 간 결합을 줄입니다."),
        ("데이터 설계", "분산 일관성 처리", "여러 서비스에 걸친 상태 변경의 일관성을 관리하는 방법을 설명하세요.",
         "업무의 일관성 요구를 확인하고 재시도 및 보상 처리를 포함한 상태 전이를 설계합니다."),
        ("통합 설계", "이벤트 중복 처리", "동일 이벤트를 여러 번 수신하는 상황의 처리 방법을 설명하세요.",
         "이벤트 식별자와 처리 이력을 사용해 중복을 식별하고 재처리를 멱등하게 만듭니다."),
        ("품질 속성", "장애 격리 설계", "부분 장애가 전체 서비스로 확산되는 것을 방지하는 방법을 설명하세요.",
         "자원 풀과 호출 경계를 분리하고 시간 제한 및 회로 차단으로 장애 확산을 제한합니다."),
    ],
}

CERTIFICATES = [
    ("90000001", "AWS Certified Solutions Architect"),
    ("90000002", "정보처리기사"),
    ("90000004", "AWS Certified Solutions Architect"),
    ("90000004", "Microsoft Azure Administrator"),
    ("90000005", "AWS Certified Solutions Architect"),
    ("90000007", "목업 비인정 자격증"),
]
EXPECTED = {
    "normal": [55, 93, 60, 100, 100, 52, 60, 76, 90, 75],
    "changed": [80, 93, 60, 100, 100, 52, 60, 76, 90, 75],
}


def demo_email(serial):
    return f"demo.{serial}@example.com"


def spreadsheet(path, sheets, source_type, year, classification="fictional-demo-only", round_no=1, batch_key=None):
    workbook = Workbook()
    workbook.remove(workbook.active)
    sheets = {
        **sheets,
        "Meta": [
            ["key", "value"],
            ["schema_version", "contoso-source-v2"],
            ["source_type", source_type],
            ["batch_key", batch_key or f"{year}-{round_no}"],
            ["data_classification", classification],
        ],
    }
    for name, rows in sheets.items():
        sheet = workbook.create_sheet(name)
        for row in rows:
            sheet.append(row)
        sheet.freeze_panes = "A2"
        sheet.auto_filter.ref = sheet.dimensions
        for cell in sheet[1]:
            cell.font = Font(name="맑은 고딕", bold=True, color="FFFFFF")
            cell.fill = PatternFill("solid", fgColor="0058A6")
        for row in sheet.iter_rows(min_row=2):
            for cell in row:
                cell.font = Font(name="맑은 고딕", size=11)
                cell.alignment = Alignment(vertical="top", wrap_text=True)
        for index, column in enumerate(sheet.columns, 1):
            width = max(len(str(cell.value or "")) for cell in column)
            sheet.column_dimensions[get_column_letter(index)].width = min(max(width * 1.6, 16), 70)
    workbook.save(path)


def question_document(path, track, year):
    document = Document()
    document.styles["Normal"].font.name = "맑은 고딕"
    document.styles["Normal"].font.size = Pt(11)
    document.add_heading(f"{track} 기술인증제 문항 해설 · 목업", 0)
    document.add_paragraph(f"batch_key: {year}-1")
    document.add_paragraph(f"직무분야: {track}")
    document.add_paragraph("실제 고객 문항이 아닌 기능 확인용 가상 문항입니다.")
    for index, (skill, title, question, explanation) in enumerate(QUESTIONS[track], 1):
        document.add_heading(f"{index}. {title}", 1)
        table = document.add_table(rows=0, cols=2)
        table.style = "Table Grid"
        for key, value in [
            ("문항 제목", title), ("핵심스킬", skill), ("상세영역", skill),
            ("난이도", "중"), ("문항 유형", "서술형"), ("배점", "25"),
            ("문항", question), ("정답", explanation), ("해설", explanation),
            ("개발단계", "목업 검토"), ("수정일자", f"{year}-04-01"), ("출제자", "가상 출제자"),
        ]:
            cells = table.add_row().cells
            cells[0].text, cells[1].text = key, value
    document.save(path)


def generate_scenario(directory, scenario, year):
    people = copy.deepcopy(PEOPLE)
    if scenario == "changed":
        people[0][3][2] = 25
    participants = [["이메일", "응시일", "본진단총점", "Monito개인링크"]]
    responses = [["이메일", "문항제목", "획득점수", "정오답"]]
    hr = [["이메일", "성명", "부서", "직급"]]
    applications = [["이메일", "직무분야", "신청연도", "회차"]]
    vibe = [["이메일", "바이브점수", "진행상태"]]
    for serial, name, track, scores, vibe_score in people:
        email = demo_email(serial)
        participants.append([email, f"{year}-05-18", sum(scores), ""])
        hr.append([email, name, f"가상조직 · {track}팀", "Specialist"])
        applications.append([email, track, year, 1])
        for question, score in zip(QUESTIONS[track], scores):
            responses.append([email, question[1], score, "정답" if score == 25 else "오답"])
        if track in ("SW개발", "AA"):
            vibe.append([email, vibe_score, "응시완료" if vibe_score is not None else "미진행"])
    if scenario == "invalid":
        responses[1][0] = "unmatched.person@example.com"

    spreadsheet(directory / "01_응시자.xlsx", {"Data": participants}, "participants", year)
    spreadsheet(directory / "02_문항별성적.xlsx", {"Data": responses}, "responses", year)
    for track in QUESTIONS:
        question_document(directory / f"03_해설지_{track}.docx", track, year)
    spreadsheet(directory / "04_GHR인사.xlsx", {"Data": hr}, "hr", year)
    spreadsheet(directory / "05_신청정보_과거성적.xlsx", {
        "Data": applications,
        "History": [
            ["이메일", "직무분야", "응시일", "점수", "등급", "유효만료일"],
            [demo_email("90000006"), "AA", f"{year - 1}-06-01", 82, "Advanced", f"{year + 1}-06-01"],
        ],
    }, "applications", year)
    spreadsheet(directory / "06_GHR자격증.xlsx", {
        "Data": [["이메일", "자격증명"], *[[demo_email(serial), certificate] for serial, certificate in CERTIFICATES]],
    }, "certificates", year)
    spreadsheet(directory / "07_바이브코딩.xlsx", {"Data": vibe}, "vibe", year)
    spreadsheet(directory / "08_운영기준표_목업전용.xlsx", {
        "Settings": [
            ["key", "value"],
            ["criteria_version", "DEMO-NOT-CUSTOMER-APPROVED-v1"],
            ["demo_only", True],
            ["year", year],
            ["round", 1],
            ["exam_date", f"{year}-05-18"],
            ["missing_vibe_contribution", 0],
            ["rounding", "ROUND_HALF_UP"],
            ["decimal_places", 2],
            ["certificate_bonus", 5],
            ["score_cap", 100],
            ["skill_strength_min", 80],
            ["skill_focus_min", 50],
            ["warning", "소수점 처리·스킬 구간은 고객 확정 기준이 아닌 목업 전용입니다."],
        ],
        "Tracks": [
            ["직무분야", "본진단가중치", "바이브대상"],
            ["Cloud", 1, False], ["SW개발", 0.8, True], ["AA", 0.8, True],
        ],
        "Grades": [["최소점수", "등급"], [90, "Expert"], [75, "Advanced"], [60, "Basic"], [0, "무등급"]],
        "RecognizedCertificates": [
            ["직무분야", "자격증명"],
            ["Cloud", "AWS Certified Solutions Architect"],
            ["Cloud", "Microsoft Azure Administrator"],
            ["SW개발", "정보처리기사"],
            ["AA", "정보관리기술사"],
        ],
        "ExpectedRows": [
            ["source_type", "sheet", "row_count"],
            ["participants", "Data", len(people)],
            ["responses", "Data", len(responses) - 1],
            ["hr", "Data", len(people)],
            ["applications", "Data", len(people)],
            ["applications", "History", 1],
            ["certificates", "Data", len(CERTIFICATES)],
            ["vibe", "Data", len(vibe) - 1],
            ["comparison", "Data", len(people)],
        ],
    }, "criteria", year)
    spreadsheet(directory / "09_results_대조전용.xlsx", {
        "Data": [["이메일", "본진단총점"], *[[row[0], row[2]] for row in participants[1:]]],
    }, "comparison", year)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--year", type=int, default=2030)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "public" / "mock-inputs")
    args = parser.parse_args()
    if not 2000 <= args.year <= 2100:
        parser.error("--year must be between 2000 and 2100")
    args.output.mkdir(parents=True, exist_ok=True)
    manifest = {"batchKey": f"{args.year}-1", "classification": "fictional-demo-only", "scenarios": []}
    for scenario, label in [("normal", "정상"), ("changed", "점수변경"), ("invalid", "매칭오류")]:
        filename = f"contoso-{args.year}-{scenario}.zip"
        with tempfile.TemporaryDirectory(prefix="contoso-mock-") as temp:
            directory = Path(temp)
            generate_scenario(directory, scenario, args.year)
            with ZipFile(args.output / filename, "w", ZIP_DEFLATED) as archive:
                for path in sorted(directory.iterdir()):
                    archive.write(path, path.name)
        manifest["scenarios"].append({
            "id": scenario, "label": label, "file": filename,
            "uploadInstructions": "압축을 풀어 Word 3개와 Excel 8개를 함께 업로드합니다. ZIP 자체는 원본 입력 파일이 아닙니다.",
            "expectedScores": EXPECTED.get(scenario),
            "expectedError": "UNMATCHED_EMPLOYEE_EMAIL" if scenario == "invalid" else None,
        })
    (args.output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Generated 3 source packages for {args.year}-1 in {args.output}")


if __name__ == "__main__":
    main()
