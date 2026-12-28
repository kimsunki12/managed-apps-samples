"""폼 제출용 9문항 조립기

Q8 은 레코드에 없다. 이슈 카탈로그에서 꺼내 온다.
레코드는 issue_id 만 들고 있고, 그 이슈가 그 시점에 몇 곳이었는지는 카탈로그가 안다.

    레코드 (q1~q7, q9)  +  카탈로그 (q8)  =  폼 9문항
"""

import json
import os
import sys

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "out")
FILES = ["phase2_customer_b.json", "phase2_customer_a.json", "phase2_internal.json"]


def load():
    recs = {}
    for f in FILES:
        d = json.load(open(os.path.join(OUT, f), encoding="utf-8"))
        for r in d["records"]:
            recs[r["record_id"]] = r
    cat = json.load(open(os.path.join(OUT, "_issues.json"), encoding="utf-8"))
    by_id = {i["issue_id"]: i for i in cat["issues"]}
    return recs, by_id


def q8_of(record, catalog, mode="as_of"):
    """Q8 을 카탈로그에서 조회한다.

    mode="as_of" : 그 레코드 시점 기준 — 폼에 제출할 값
    mode="now"   : 현재 기준 — 월간 집계·Escalation 우선순위용
    """
    iid = record.get("issue_id")
    if not iid:
        return None, "이슈 미배정 (보류) — 사람이 판단"
    issue = catalog.get(iid)
    if issue.get("merged_into"):
        issue = catalog[issue["merged_into"]]
    if mode == "now":
        return issue["q8_now"], f"현재 {issue['account_count']}곳"
    for m in issue["members"]:
        if m["record_id"] == record["record_id"]:
            note = f"{m['occurred_at']} 기준 {m['account_count_as_of']}곳"
            sc = issue.get("source_claimed")
            if sc:
                note += f" (+ 원문 언급 {len(sc['accounts'])}곳: {', '.join(sc['accounts'])})"
            return m["q8_as_of"], note
    return None, "카탈로그에 멤버 없음"


def form_answers(record, catalog, mode="as_of"):
    v = record["voc"]
    q8, why = q8_of(record, catalog, mode)
    return [
        ("Q1", v.get("q1_text")),
        ("Q2", v.get("q2_account")),
        ("Q3", v.get("q3_journey_stage")),
        ("Q4", v.get("q4_improve_area")),
        ("Q5", v.get("q5_nature")),
        ("Q6", v.get("q6_priority")),
        ("Q7", v.get("q7_deal_impact")),
        ("Q8", q8),
        ("Q9", v.get("q9_next_action")),
    ], why


def main():
    recs, cat = load()
    rid = sys.argv[1] if len(sys.argv) > 1 else "voc-20260812-custc-001"
    r = recs[rid]
    rows, why = form_answers(r, cat)
    print(f"{rid}  ({r['account']} · {r['occurred_at']})")
    print(f"issue_id: {r['issue_id']}\n")
    for k, val in rows:
        if isinstance(val, list):
            val = " / ".join(val)
        mark = "  <- 카탈로그에서 조회" if k == "Q8" else ""
        print(f"  {k}  {val}{mark}")
    print(f"\n  Q8 근거: {why}")


if __name__ == "__main__":
    main()
