"""Python 엔진 (스킬 allocate.py) 으로 cases.json 실행 → py_out.json"""
import csv
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = os.path.dirname(os.path.dirname(HERE))
SCRIPTS = os.environ.get("ALLOC_SCRIPTS") or os.path.join(FILES, "agent", "skills", "fabrikam-allocation", "scripts")
sys.path.insert(0, SCRIPTS)
from allocate import encode_alloc_q, find_questions  # noqa: E402

DATA = {
    "sales": {"main": os.path.join(FILES, "fabrikam_master", "parse_preview_sales_summary.csv"),
              "nofg": os.path.join(HERE, "sales_nofg.csv")},
    "plan": {"main": os.path.join(FILES, "fabrikam_master", "parse_preview_screenplan.csv"),
             "seats": os.path.join(HERE, "plan_seats.csv"),
             "noclay": os.path.join(HERE, "plan_noclay.csv")},
    "theaters": {"main": os.path.join(FILES, "engine", "theaters.csv"),
                 "noseats": os.path.join(HERE, "theaters_noseats.csv")},
}


def read(path):
    # run_allocation.py 와 같은 읽기 (BOM 중복 제거)
    with open(path, encoding="utf-8-sig", newline="") as f:
        text = f.read().lstrip("\ufeff")
    import io
    return list(csv.DictReader(io.StringIO(text)))


def sp_theater(t):
    return {"Title": t["Name"], "SiteCode": t["SiteCode"], "SalesTeam": t["SalesTeam"], "EventOp": t["EventOp"],
            "Seats": t["Seats"], "MinQty": t["MinQty"], "MaxQuantity": t["MaxQty"],
            "MinQtyExclusive": t["MinQtyExclusive"], "MaxQtyExclusive": t["MaxQtyExclusive"]}


cache = {}


def load(kind, key):
    if (kind, key) not in cache:
        rows = read(DATA[kind][key])
        cache[(kind, key)] = [sp_theater(t) for t in rows] if kind == "theaters" else rows
    return cache[(kind, key)]


base_rules = {r["Title"]: r["RuleValue"] for r in read(os.path.join(HERE, "rules_qcard.csv"))}


def summary(r):
    return {"ok": True, "mode": r["mode"], "planFound": r["plan_found"], "planSites": r["plan_sites"],
            "withSales": r["with_sales"], "salesShowing": r.get("sales_showing"), "poolSize": r["pool_size"],
            "codes": [s["SiteCode"] for s in r["sites"]], "names": [s["Title"] for s in r["sites"]],
            "qtys": [s["DraftQty"] for s in r["sites"]], "reasons": [s["Reason"] for s in r["sites"]],
            "planShare": [s["PlanShare"] for s in r["sites"]], "score": [s["Score"] for s in r["sites"]],
            "total": r["total"], "warnings": r["warnings"], "choices": r["choices"]}


out = []
for c in json.load(open(os.path.join(HERE, "cases.json"), encoding="utf-8")):
    ev = {"Title": c["id"], "MovieTitle": c["movie"], "EventType": c["type"], "Quantity": c["qty"]}
    if c["format"] is not None:
        ev["SpecialFormat"] = {"Value": c["format"]} if c["formatDict"] else c["format"]
    plan = None if c["plan"] == "none" else [] if c["plan"] == "empty" else load("plan", c["plan"])
    rules = {**base_rules, **c["rules"]}
    try:
        fq = find_questions(ev, load("theaters", c["theaters"]), load("sales", c["sales"]), rules, plan, c["override"])
    except Exception as e:  # noqa: BLE001
        out.append({"id": c["id"], "ok": False, "error": str(e)})
        continue
    s = summary(fq["base"])
    s["id"] = c["id"]
    s["ask"] = [q["key"] for q in fq["ask"]]
    s["auto"] = [q["key"] for q in fq["auto"]]
    s["qopts"] = {q["key"]: [{"value": o["value"], "added": o["added"], "removed": o["removed"],
                              "ok": o["result"].get("ok", True) is not False,
                              "mode": o["result"].get("mode"), "codes": [x["SiteCode"] for x in o["result"].get("sites", [])],
                              "qtys": [x["DraftQty"] for x in o["result"].get("sites", [])]}
                             for o in q["options"]] for q in fq["ask"] + fq["auto"]}
    s["allocq"] = encode_alloc_q(c["salesRef"], c["planRef"] if plan is not None else "", fq["base"]["choices"], s["ask"], s["auto"])
    out.append(s)

with open(os.path.join(HERE, os.environ.get("PY_OUT", "py_out.json")), "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)
print(len(out), "cases ->", os.environ.get("PY_OUT", "py_out.json"))
