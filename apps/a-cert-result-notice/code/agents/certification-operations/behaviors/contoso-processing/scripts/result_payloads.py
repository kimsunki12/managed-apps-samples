"""Serialize complete calculated candidates and verify actual persisted result rows."""

import argparse
import json
import sys
from pathlib import Path
from uuid import UUID

from validate_diagnostics import validate


REQUIRED_FIELDS = {
    "id", "name", "dept", "rank", "email", "track", "examDate",
    "isVibeTrack", "mainExamRaw", "mainExamWeighted", "combinedScore",
    "certBonus", "rawTotalBeforeCap", "finalScore", "finalGrade", "effectiveGrade",
    "vibeRaw", "vibeConverted", "vibeStatus", "pointsToNextGrade", "nextGradeName",
    "totalQuestions", "correctQuestionsCount", "correctRate", "skills", "certificates",
    "yearlyTrend", "aiStatus", "aiSummaryComment", "strengthBullets", "weaknessBullets",
    "emailStatus", "recommendedCourse", "monitoUrl", "learningLoungeUrl",
}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def same_json(actual, expected):
    if isinstance(actual, bool) or isinstance(expected, bool):
        return type(actual) is type(expected) and actual == expected
    if isinstance(actual, dict) and isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(same_json(actual[k], expected[k]) for k in expected)
    if isinstance(actual, list) and isinstance(expected, list):
        return len(actual) == len(expected) and all(same_json(a, b) for a, b in zip(actual, expected))
    return actual == expected


def result_rows(normalized):
    check(isinstance(normalized, dict) and normalized.get("completedStep") == 3,
          "Completed deterministic processing is required.")
    run_id, batch_key = normalized.get("runId"), normalized.get("batchKey")
    check(isinstance(run_id, str) and str(UUID(run_id)) == run_id, "Invalid run identity.")
    check(isinstance(batch_key, str) and batch_key, "Missing batch identity.")
    candidates = normalized.get("candidates")
    check(isinstance(candidates, list) and candidates, "Missing calculated candidates.")
    rows, seen = [], set()
    for candidate in candidates:
        check(isinstance(candidate, dict) and REQUIRED_FIELDS <= candidate.keys(),
              "Calculated candidate does not satisfy the complete app contract.")
        employee = candidate["id"]
        check(isinstance(employee, str) and employee and employee not in seen,
              "Missing or duplicate calculated employee identity.")
        seen.add(employee)
        rows.append({
            "Title": f"{run_id}:{employee}", "RunId": run_id, "BatchKey": batch_key,
            "EmployeeId": employee, "Track": candidate["track"],
            "FinalScore": candidate["finalScore"], "Grade": candidate["finalGrade"],
            "EffectiveGrade": candidate["effectiveGrade"],
            "CandidateJSON": json.dumps(candidate, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
        })
    return rows


def verify_stored(normalized, stored):
    expected = {row["EmployeeId"]: row for row in result_rows(normalized)}
    if isinstance(stored, dict):
        stored = stored.get("value")
    check(isinstance(stored, list) and len(stored) == len(expected),
          "Persisted result count differs from calculated candidates.")
    seen = set()
    for item in stored:
        check(isinstance(item, dict), "Invalid persisted result.")
        row = item.get("fields", item)
        if isinstance(row, list):
            check(all(isinstance(pair, dict) and set(pair) == {"Key", "Value"} for pair in row),
                  "Invalid native result fields.")
            check(len({pair["Key"] for pair in row}) == len(row), "Duplicate result field.")
            row = {pair["Key"]: pair["Value"] for pair in row}
        check(isinstance(row, dict), "Invalid persisted result fields.")
        employee = row.get("EmployeeId")
        check(isinstance(employee, str) and employee in expected and employee not in seen,
              "Missing, duplicate, or unexpected persisted employee identity.")
        seen.add(employee)
        wanted = expected[employee]
        for key, value in wanted.items():
            if key != "CandidateJSON":
                check(same_json(row.get(key), value), f"{employee}: persisted {key} differs from calculation.")
        check(isinstance(row.get("CandidateJSON"), str), f"{employee}: CandidateJSON must be a JSON string.")
        actual = json.loads(row["CandidateJSON"])
        check(same_json(actual, json.loads(wanted["CandidateJSON"])),
              f"{employee}: persisted CandidateJSON is incomplete or differs from the full calculated record.")
    return len(seen)


def diagnostic_rows(normalized, diagnostics):
    validate(normalized, diagnostics)
    run_id, batch_key = normalized["runId"], normalized["batchKey"]
    result_rows(normalized)
    return [{
        "Title": f"{run_id}:{draft['employeeId']}", "RunId": run_id, "BatchKey": batch_key,
        "EmployeeId": draft["employeeId"], "Status": "Draft",
        "DiagnosticJSON": json.dumps(draft, ensure_ascii=False, allow_nan=False, separators=(",", ":")),
        "EvidenceJSON": json.dumps(
            [e for e in normalized["diagnosticEvidence"] if e["employeeId"] == draft["employeeId"]],
            ensure_ascii=False, allow_nan=False, separators=(",", ":")),
    } for draft in diagnostics]


def verify_stored_diagnostics(normalized, diagnostics, stored):
    expected = {row["EmployeeId"]: row for row in diagnostic_rows(normalized, diagnostics)}
    if isinstance(stored, dict):
        stored = stored.get("value")
    check(isinstance(stored, list) and len(stored) == len(expected),
          "Persisted diagnosis count differs from validated drafts.")
    seen = set()
    for item in stored:
        check(isinstance(item, dict), "Invalid persisted diagnosis.")
        row = item.get("fields", item)
        if isinstance(row, list):
            check(all(isinstance(pair, dict) and set(pair) == {"Key", "Value"} for pair in row),
                  "Invalid native diagnosis fields.")
            check(len({pair["Key"] for pair in row}) == len(row), "Duplicate diagnosis field.")
            row = {pair["Key"]: pair["Value"] for pair in row}
        check(isinstance(row, dict), "Invalid persisted diagnosis fields.")
        employee = row.get("EmployeeId")
        check(isinstance(employee, str) and employee in expected and employee not in seen,
              "Missing, duplicate, or unexpected persisted diagnosis identity.")
        seen.add(employee)
        for key, wanted in expected[employee].items():
            actual = row.get(key)
            if key in ("DiagnosticJSON", "EvidenceJSON"):
                check(isinstance(actual, str), f"{employee}: persisted {key} must be JSON text.")
                check(same_json(json.loads(actual), json.loads(wanted)),
                      f"{employee}: persisted {key} differs from the complete validated draft/evidence.")
            else:
                check(actual == wanted, f"{employee}: persisted diagnosis {key} mismatch.")
    return len(seen)


def write_payloads(path, rows):
    payloads = [{"employeeId": row["EmployeeId"],
                 "fields": [{"Key": key, "Value": value} for key, value in row.items()]}
                for row in rows]
    path.write_text(json.dumps(payloads, ensure_ascii=False, allow_nan=False), encoding="utf-8")


def response_rows(normalized):
    result_rows(normalized)
    questions = {q["key"] for q in normalized["questions"]}
    employees = {c["id"] for c in normalized["candidates"]}
    seen, rows = set(), []
    for response in normalized["responses"]:
        employee, key = response["employeeId"], response["questionKey"]
        check(employee in employees and key in questions and (employee, key) not in seen,
              "Invalid or duplicate calculated response identity.")
        check(type(response["correct"]) is bool, "Calculated Correct must be boolean.")
        seen.add((employee, key))
        rows.append({
            "Title": f"{normalized['runId']}:{employee}:{key}", "RunId": normalized["runId"],
            "EmployeeId": employee, "QuestionKey": key,
            "Earned": response["earned"], "Correct": response["correct"],
        })
    check(bool(rows), "Missing calculated responses.")
    return rows


def verify_stored_responses(normalized, stored):
    expected = {(row["EmployeeId"], row["QuestionKey"]): row for row in response_rows(normalized)}
    if isinstance(stored, dict):
        stored = stored.get("value")
    check(isinstance(stored, list) and len(stored) == len(expected), "Persisted response count mismatch.")
    seen = set()
    for item in stored:
        check(isinstance(item, dict), "Invalid persisted response.")
        row = item.get("fields", item)
        if isinstance(row, list):
            check(all(isinstance(pair, dict) and set(pair) == {"Key", "Value"} for pair in row),
                  "Invalid native response fields.")
            check(len({pair["Key"] for pair in row}) == len(row), "Duplicate response field.")
            row = {pair["Key"]: pair["Value"] for pair in row}
        check(isinstance(row, dict), "Invalid persisted response fields.")
        identity = row.get("EmployeeId"), row.get("QuestionKey")
        check(all(isinstance(part, str) for part in identity) and identity in expected and identity not in seen,
              "Unexpected or duplicate persisted response/question identity.")
        seen.add(identity)
        for key, wanted in expected[identity].items():
            check(same_json(row.get(key), wanted), f"{identity[0]}: persisted response {key} mismatch.")
    return len(seen)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--normalized", type=Path, required=True)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--verify-stored", type=Path)
    parser.add_argument("--diagnostics", type=Path)
    parser.add_argument("--diagnostic-output", type=Path)
    parser.add_argument("--verify-diagnostics", type=Path)
    parser.add_argument("--response-output", type=Path)
    parser.add_argument("--verify-responses", type=Path)
    args = parser.parse_args()
    if not any((args.output, args.verify_stored, args.diagnostic_output, args.verify_diagnostics,
                args.response_output, args.verify_responses)):
        parser.error("An output or persisted-data verification is required")
    if (args.diagnostic_output or args.verify_diagnostics) and not args.diagnostics:
        parser.error("--diagnostics is required for diagnosis serialization/verification")
    try:
        normalized = json.loads(args.normalized.read_text(encoding="utf-8"))
        rows = result_rows(normalized)
        drafts = json.loads(args.diagnostics.read_text(encoding="utf-8")) if args.diagnostics else None
        diagnosis_rows = diagnostic_rows(normalized, drafts) if drafts is not None else None
        if args.verify_stored is not None:
            count = verify_stored(normalized, json.loads(args.verify_stored.read_text(encoding="utf-8")))
            print(json.dumps({"code": "PERSISTED_RESULTS_VERIFIED", "count": count}))
        if args.output is not None:
            write_payloads(args.output, rows)
            print(json.dumps({"code": "COMPLETE_RESULT_PAYLOADS_PREPARED", "count": len(rows)}))
        if args.diagnostic_output is not None:
            write_payloads(args.diagnostic_output, diagnosis_rows)
            print(json.dumps({"code": "COMPLETE_DIAGNOSTIC_PAYLOADS_PREPARED", "count": len(diagnosis_rows)}))
        if args.response_output is not None:
            responses = response_rows(normalized)
            write_payloads(args.response_output, responses)
            print(json.dumps({"code": "COMPLETE_RESPONSE_PAYLOADS_PREPARED", "count": len(responses)}))
        if args.verify_responses is not None:
            count = verify_stored_responses(normalized, json.loads(args.verify_responses.read_text(encoding="utf-8")))
            print(json.dumps({"code": "PERSISTED_RESPONSES_VERIFIED", "count": count}))
        if args.verify_diagnostics is not None:
            count = verify_stored_diagnostics(
                normalized, drafts, json.loads(args.verify_diagnostics.read_text(encoding="utf-8")))
            print(json.dumps({"code": "PERSISTED_DIAGNOSTICS_VERIFIED", "count": count}))
            if args.verify_stored is not None and args.verify_responses is not None:
                print(json.dumps({"code": "PERSISTED_RUN_PAYLOADS_VERIFIED", "count": count}))
    except (OSError, ValueError, TypeError, KeyError) as error:
        print(json.dumps({"code": "RESULT_PAYLOAD_VALIDATION_FAILED", "error": str(error)}, ensure_ascii=False),
              file=sys.stderr)
        raise SystemExit(1) from error


if __name__ == "__main__":
    main()
