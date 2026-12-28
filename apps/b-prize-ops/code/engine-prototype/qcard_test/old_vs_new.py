"""plan=None + 기본 규칙에서 새 엔진 == 예전 엔진(cutover/backup_skills_qcard) 인지 확인.
실적 3종: main(FormatGroup 있음), all(FormatGroup='전체' 행만), nofg(FormatGroup 열 없음)"""
import csv
import importlib.util
import io
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = os.path.dirname(os.path.dirname(HERE))


def mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    sys.modules[name] = m
    spec.loader.exec_module(m)
    return m


old = mod("alloc_old", os.path.join(FILES, "cutover", "backup_skills_qcard", "scripts", "allocate.py"))
new = mod("alloc_new", os.path.join(FILES, "agent", "skills", "fabrikam-allocation", "scripts", "allocate.py"))


def read(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(io.StringIO(f.read().lstrip("\ufeff"))))


th = [{"Title": t["Name"], "SiteCode": t["SiteCode"], "SalesTeam": t["SalesTeam"], "EventOp": t["EventOp"], "Seats": t["Seats"],
       "MinQty": t["MinQty"], "MaxQuantity": t["MaxQty"], "MinQtyExclusive": t["MinQtyExclusive"], "MaxQtyExclusive": t["MaxQtyExclusive"]}
      for t in read(os.path.join(FILES, "engine", "theaters.csv"))]
main = read(os.path.join(FILES, "fabrikam_master", "parse_preview_sales_summary.csv"))
sales = {"main": main, "all": [r for r in main if r["FormatGroup"] == "전체"], "nofg": read(os.path.join(HERE, "sales_nofg.csv"))}
rules = {r["Title"]: r["RuleValue"] for r in read(os.path.join(HERE, "rules_qcard.csv"))}
MOVIES = ["클레이페이스", "최종면접", "모자 쓴 고양이", "타짜-벨제붑의 노래", "극장판 치이카와-인어 섬의 비밀"]
NEW_ONLY = {"운영계획 파일 없음"}


def key(r):
    return [(s["SiteCode"], s["DraftQty"], s["Reason"]) for s in r["sites"]], r["total"], r["pool_size"]


bad = 0
report = []
for m in MOVIES:
    for etype, qty in (("전사대상", 2000), ("단독개봉", 1500), ("전사대상", 500)):
        ev = {"Title": m, "MovieTitle": m, "EventType": etype, "Quantity": qty}
        n_main = new.allocate(ev, th, sales["main"], rules)
        for sk in ("main", "all", "nofg"):
            o = old.allocate(ev, th, sales[sk], rules)
            n = new.allocate(ev, th, sales[sk], rules)
            nw = [w for w in n["warnings"] if w not in NEW_ONLY]
            same = key(o) == key(n) and o["warnings"] == nw
            # 기대: nofg·all 은 예전과 같아야 함. main 은 예전(마지막 행) vs 새(전체 행) 차이 가능
            if sk != "main" and not same:
                bad += 1
                print("UNEXPECTED", m, etype, qty, sk)
            if sk == "main" and not same:
                ocodes = [s["SiteCode"] for s in o["sites"]]
                ncodes = [s["SiteCode"] for s in n["sites"]]
                names = {s["SiteCode"]: s["Title"] for s in o["sites"] + n["sites"]}
                report.append({
                    "case": f"{m} {etype} {qty}",
                    "old_sites": [f"{s['Title']} {s['DraftQty']}" for s in o["sites"]],
                    "new_sites": [f"{s['Title']} {s['DraftQty']}" for s in n["sites"]],
                    "added": [names[c] for c in ncodes if c not in ocodes],
                    "removed": [names[c] for c in ocodes if c not in ncodes],
                    "old_warn": o["warnings"], "new_warn": n["warnings"],
                })
            # 새 엔진 main == 예전 엔진 all ('전체' 행만 넣은 결과와 같아야 FormatGroup 수정 때문임이 확인됨)
        o_all = old.allocate(ev, th, sales["all"], rules)
        if key(o_all) != key(n_main) or o_all["warnings"] != [w for w in n_main["warnings"] if w not in NEW_ONLY]:
            bad += 1
            print("UNEXPECTED new(main) != old(전체만)", m, etype, qty)

print(json.dumps(report, ensure_ascii=False, indent=1))
print(f"\nOLD-vs-NEW unexpected={bad}, FormatGroup 차이 {len(report)}건 (15 cases x 3 sales)")
sys.exit(1 if bad else 0)
