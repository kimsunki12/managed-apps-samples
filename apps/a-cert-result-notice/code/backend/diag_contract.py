"""진단 호출 규약(docs/진단_호출_규약.md)의 참조 구현과 기록 점검 도구. 모델·네트워크·SharePoint는 쓰지 않는다.

앱(TypeScript)이 같은 규칙으로 구현할 때 기준이 되는 순수 함수와, 기록된 진단 파일이 규약에 맞는지 보는 명령이 있다.
  python backend/diag_contract.py records <결과 폴더>...                기록된 diag 파일을 규약 출력으로 바꿨다 되돌려도 같은지, 검증 규칙을 통과하는지
  python backend/diag_contract.py request <normalized.json> [--call-size 10] [--out 폴더]   입력 JSON을 만들어 크기를 잰다
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys
from pathlib import Path

sys.dont_write_bytecode = True  # 라이브와 동기화되는 agents 폴더에 __pycache__를 남기지 않는다
SCRIPTS = Path(__file__).resolve().parents[1] / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
import validate_diagnostics as vd  # noqa: E402

REQUEST_SCHEMA = "contoso-diag-request-v1"
GRADES = ["무등급", "Basic", "Advanced", "Expert"]
PERSON_KEYS = {"ref", "summary", "strengths", "weaknesses", "skills"}
MAX_ITEMS = 4  # validate_diagnostics.validate가 strengths·weaknesses에 허용하는 최대 항목 수


class ContractError(ValueError):
    """응답이 규약의 모양을 어겼다. 같은 요청을 다시 보내야 하는 실패다 (검증 규칙 위반과 다르다)."""

    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code = code


def target_state(candidate: dict) -> str:
    achieved, target, nxt = candidate.get("targetAchieved"), candidate.get("targetGrade"), candidate.get("nextGradeName")
    if not isinstance(achieved, bool) or not target:
        return "none"
    if achieved:
        return "achieved"
    return "next" if target == nxt else "beyond"


def prev_year(candidate: dict):
    trend = candidate.get("yearlyTrend") or []
    if len(trend) < 2 or trend[-1].get("grade") not in GRADES or trend[-2].get("grade") not in GRADES:
        return None
    now, before = GRADES.index(trend[-1]["grade"]), GRADES.index(trend[-2]["grade"])
    return "up" if now > before else "down" if now < before else "same"


def pick_highlights(skills: list[dict]) -> dict:
    """잘한 점·보완할 점으로 쓸 스킬(vd.highlight_picks). 잘한 점은 강점 → 보완 → 집중 보완 순으로 채워 스킬이 2개 이상이면 늘 2개이고,
    보완할 점은 나머지에서 놓친 점수 큰 순이며 한 스킬은 한쪽에만 나온다. 항목 수는 0~2개다.
    fill은 잘한 점이면 강점이 아닌 스킬로 채운 것, 보완할 점이면 강점 스킬로 채운 것이다."""
    picks = vd.highlight_picks(skills) or {"strengths": [], "weaknesses": []}
    return {key: [{"s": f"s{index + 1}", "fill": fill} for index, fill in picks[key]] for key in ("strengths", "weaknesses")}


def build_request(normalized: dict, ids: list[str], chunk_no: int, attempt: int = 1, refs: dict | None = None, retry: dict | None = None):
    """(요청 dict, {ref: employeeId}). 이름·이메일·점수·소속·자격증·바이브 결과는 담지 않는다."""
    candidates = {c["id"]: c for c in normalized["candidates"]}
    evidence = {(e["employeeId"], e["skill"]): e for e in normalized["diagnosticEvidence"]}
    definitions = normalized.get("skillDefinitions") or {}
    refs = refs or {f"p{i:02d}": pid for i, pid in enumerate(ids, 1)}
    question_refs: dict[str, str] = {}
    questions: dict[str, dict] = {}
    guide: dict[str, dict] = {}
    people = []
    for ref, pid in refs.items():
        candidate = candidates[pid]
        track = candidate["track"]
        by_name = {s["name"]: s["components"] for s in definitions.get(track, {}).get("skills", [])}
        skills = []
        for i, skill in enumerate(candidate["skills"], 1):
            right, wrong = [], []
            for q in evidence[(pid, skill["title"])]["questions"]:
                qref = question_refs.setdefault(q["questionKey"], f"q{len(question_refs) + 1:02d}")
                questions.setdefault(qref, {"title": q.get("title", ""), "explanation": q.get("explanation", "")})
                (right if q.get("correct") else wrong).append(qref)
            outcome = vd.skill_outcome(skill) or "unknown"
            skills.append({"s": f"s{i}", "title": skill["title"], "outcome": outcome, "right": right, "wrong": wrong})
            if skill["title"] in by_name:
                guide.setdefault(track, {})[skill["title"]] = by_name[skill["title"]]
        state = target_state(candidate)
        target = {"state": state} if state == "none" else {"grade": candidate["targetGrade"], "state": state}
        people.append({"ref": ref, "track": track, "grade": candidate["finalGrade"], "next": candidate.get("nextGradeName"),
                       "target": target, "prevYear": prev_year(candidate),
                       "highlights": pick_highlights(candidate["skills"]), "skills": skills})
    request = {"schema": REQUEST_SCHEMA, "chunk": chunk_no, "attempt": attempt, "guide": guide, "questions": questions, "people": people}
    if retry:
        request["retry"] = retry
    return request, refs


def to_text(request: dict) -> str:
    return json.dumps(request, ensure_ascii=False, separators=(",", ":"))


def parse_response(text: str) -> dict:
    """모델 답 글자를 JSON으로 읽는다. 코드펜스 한 겹은 벗긴다. 잘렸거나 깨졌으면 ContractError."""
    body = text.strip()
    if body.startswith("```"):
        body = body.split("\n", 1)[1] if "\n" in body else ""
        body = body[: body.rstrip().rfind("```")] if body.rstrip().endswith("```") else body
    try:
        return json.loads(body)
    except ValueError as error:
        raise ContractError("RESPONSE_NOT_JSON", str(error)[:120]) from error


def assemble(refs: dict, response: dict, normalized: dict) -> list[dict]:
    """모델 출력({ref, summary, strengths, weaknesses, skills[{s, comment}]})을 저장 diag 모양으로 바꾼다.
    employeeId·title·evidenceQuestionKeys는 앱이 채운다. 모양이 어긋나면 ContractError (검증기의 배치 전체 실패로 번지기 전에 막는다)."""
    items = response.get("diagnostics") if isinstance(response, dict) else None
    if isinstance(response, dict) and "error" in response and "diagnostics" not in response:
        raise ContractError("AGENT_REPORTED_ERROR", str(response.get("detail") or response["error"])[:120])
    if not isinstance(items, list):
        raise ContractError("RESPONSE_SHAPE", "diagnostics 배열이 없습니다.")
    given = [item.get("ref") if isinstance(item, dict) else None for item in items]
    if sorted(map(str, given)) != sorted(refs):
        raise ContractError("REF_MISMATCH", f"요청한 ref {sorted(refs)} 와 받은 ref {sorted(map(str, given))} 가 다릅니다.")
    candidates = {c["id"]: c for c in normalized["candidates"]}
    evidence = {(e["employeeId"], e["skill"]): e for e in normalized["diagnosticEvidence"]}
    by_ref = {item["ref"]: item for item in items}
    result = []
    for ref, pid in refs.items():
        item = by_ref[ref]
        if set(item) != PERSON_KEYS:
            raise ContractError("FIELD_SET", f"{ref}: 필드가 {sorted(PERSON_KEYS)} 와 다릅니다.")
        if not isinstance(item["summary"], str):
            raise ContractError("FIELD_TYPE", f"{ref}: summary가 문자열이 아닙니다.")
        for key in ("strengths", "weaknesses"):
            if not isinstance(item[key], list) or len(item[key]) > MAX_ITEMS or not all(isinstance(x, str) for x in item[key]):
                raise ContractError("FIELD_TYPE", f"{ref}: {key}는 문자열 {MAX_ITEMS}개 이하의 배열이어야 합니다.")
        source = candidates[pid]["skills"]
        wanted = [f"s{i + 1}" for i in range(len(source))]
        skills = item["skills"]
        if not isinstance(skills, list) or not all(isinstance(s, dict) and set(s) == {"s", "comment"} and isinstance(s["s"], str) and isinstance(s["comment"], str) for s in skills):
            raise ContractError("FIELD_TYPE", f"{ref}: skills 항목은 {{s, comment}}여야 합니다.")
        if sorted(s["s"] for s in skills) != sorted(wanted):
            raise ContractError("SKILL_REF_MISMATCH", f"{ref}: 요청한 스킬 번호 {wanted} 와 다릅니다.")
        comments = {s["s"]: s["comment"] for s in skills}
        result.append({
            "employeeId": pid, "summary": item["summary"], "strengths": item["strengths"], "weaknesses": item["weaknesses"],
            "skills": [{"title": skill["title"], "comment": comments[f"s{i + 1}"],
                        "evidenceQuestionKeys": [q["questionKey"] for q in evidence[(pid, skill["title"])]["questions"]]}
                       for i, skill in enumerate(source)],
        })
    return result


def to_model_output(diagnostic: dict, candidate: dict, ref: str) -> dict:
    """저장 diag 한 사람을 규약 출력(모델이 돌려줄 모양)으로 줄인다."""
    numbers = {skill["title"]: f"s{i + 1}" for i, skill in enumerate(candidate["skills"])}
    return {"ref": ref, "summary": diagnostic["summary"], "strengths": diagnostic["strengths"], "weaknesses": diagnostic["weaknesses"],
            "skills": [{"s": numbers[s["title"]], "comment": s["comment"]} for s in diagnostic["skills"]]}


def retry_problems(normalized: dict, refs: dict, assembled: list[dict]) -> list[dict]:
    """검증 규칙(text_check_results)에 걸린 필드. 앱은 이 목록으로 걸린 사람만 다시 요청한다.
    검수에서 사람이 볼 코드(vd.REVIEW_ONLY_CODES)는 다시 쓰게 하지 않으므로 뺀다."""
    candidates = {c["id"]: c for c in normalized["candidates"]}
    ref_of = {pid: ref for ref, pid in refs.items()}
    problems = []
    for diagnostic in assembled:
        candidate = candidates[diagnostic["employeeId"]]
        for flag in vd.text_check_results(diagnostic, candidate):
            if flag["code"] in vd.REVIEW_ONLY_CODES:
                continue
            field = flag["field"]
            if field.startswith("skills["):
                field = f"s{int(field[7:-1]) + 1}"
            problems.append({"ref": ref_of[diagnostic["employeeId"]], "field": field, "code": flag["code"], "message": flag["message"]})
    return problems


def build_retry_request(normalized: dict, refs: dict, assembled: list[dict], chunk_no: int, attempt: int):
    problems = retry_problems(normalized, refs, assembled)
    flagged = sorted({p["ref"] for p in problems})
    if not flagged:
        return None
    candidates = {c["id"]: c for c in normalized["candidates"]}
    subset = {ref: refs[ref] for ref in flagged}
    previous = [to_model_output(d, candidates[d["employeeId"]], next(r for r, p in refs.items() if p == d["employeeId"]))
                for d in assembled if d["employeeId"] in subset.values()]
    return build_request(normalized, list(subset.values()), chunk_no, attempt, refs=subset, retry={"problems": problems, "previous": previous})


def same_diagnostics(left: list[dict], right: list[dict]) -> bool:
    """evidenceQuestionKeys의 순서는 계약이 아니다(검증기는 중복 없음과 부분집합만 본다). 나머지는 글자까지 같아야 한다."""
    def canon(items):
        return [{**d, "skills": [{**s, "evidenceQuestionKeys": sorted(s["evidenceQuestionKeys"])} for s in d["skills"]]} for d in items]
    return canon(left) == canon(right)


def load_records(directory: str):
    """결과 폴더의 (diag 파일, normalized 비슷한 dict, diag dict). people 파일은 후보와 문항 키 근거를 준다."""
    for diag_path in sorted(glob.glob(os.path.join(directory, "*.diag.p*.json"))):
        stem = os.path.basename(diag_path).split(".diag")[0]
        candidates, evidence = [], []
        for people_path in sorted(glob.glob(os.path.join(directory, f"{stem}.people.p*.json"))):
            data = json.loads(Path(people_path).read_text(encoding="utf-8"))
            candidates += data["candidates"]
            evidence += data["diagnosticEvidence"]
        diag = json.loads(Path(diag_path).read_text(encoding="utf-8"))
        yield diag_path, {"completedStep": 3, "candidates": candidates, "diagnosticEvidence": evidence, "runId": diag["runId"]}, diag


def check_records(directories: list[str], ignore_codes: frozenset[str] = frozenset()) -> int:
    failures = people = 0
    for directory in directories:
        for path, normalized, diag in load_records(directory):
            stored = diag["diagnostics"]
            candidates = {c["id"]: c for c in normalized["candidates"]}
            refs = {f"p{i:02d}": d["employeeId"] for i, d in enumerate(stored, 1)}
            response = {"diagnostics": [to_model_output(d, candidates[d["employeeId"]], ref) for ref, d in zip(refs, stored)]}
            problems = []
            try:
                again = assemble(refs, parse_response(json.dumps(response, ensure_ascii=False)), normalized)
                if not same_diagnostics(again, stored):
                    problems.append("규약 출력으로 줄였다 되돌린 결과가 저장본과 다름")
                vd.validate(normalized, again)
                flagged = [p for p in retry_problems(normalized, refs, again) if p["code"] not in ignore_codes]
                if flagged:
                    problems.append(f"검증 규칙 위반 {len(flagged)}건: " + ", ".join(sorted({p['code'] for p in flagged})))
            except (ContractError, vd.DiagnosticError) as error:
                problems.append(str(error))
            people += len(stored)
            failures += bool(problems)
            print(("실패 " if problems else "통과 ") + f"{os.path.basename(os.path.dirname(path))}/{os.path.basename(path)} ({len(stored)}명)" + (" — " + "; ".join(problems) if problems else ""))
    print(f"파일 실패 {failures}건, 사람 {people}명")
    return 1 if failures else 0


def measure_requests(normalized_path: str, call_size: int, out: str | None) -> None:
    normalized = json.loads(Path(normalized_path).read_text(encoding="utf-8"))
    ids = [c["id"] for c in normalized["candidates"]]
    sizes = []
    for no, start in enumerate(range(0, len(ids), call_size), 1):
        request, _ = build_request(normalized, ids[start:start + call_size], no)
        text = to_text(request)
        sizes.append(len(text))
        if out:
            Path(out).mkdir(parents=True, exist_ok=True)
            (Path(out) / f"request.{no:03d}.json").write_text(text, encoding="utf-8")
        print(f"호출 {no}: {len(request['people'])}명, 문항 {len(request['questions'])}개, 입력 {len(text):,}자")
    print(f"입력 글자 수 최소 {min(sizes):,} · 최대 {max(sizes):,} · 호출 {len(sizes)}회")


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    records = sub.add_parser("records")
    records.add_argument("directories", nargs="+")
    request = sub.add_parser("request")
    request.add_argument("normalized")
    request.add_argument("--call-size", type=int, default=10)
    request.add_argument("--out")
    args = parser.parse_args()
    if args.command == "records":
        return check_records(args.directories)
    measure_requests(args.normalized, args.call_size, args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
