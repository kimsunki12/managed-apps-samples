"""seed_template.js + 로컬 기준정보(CSV) → seed_fabrikam_master.js (브라우저 콘솔용)."""
import json
import os
import sys

D = os.path.dirname(__file__)
sys.path.insert(0, D)
import master_data as md  # noqa: E402

rows = md.theaters()
teams = sorted({r["SalesTeam"] for r in rows if r["SalesTeam"]} | {"기타"})
sales = open(os.path.join(D, "ticketsales.csv"), encoding="utf-8-sig").read()
rules = md.rules_rows()

j = lambda x: json.dumps(x, ensure_ascii=False)  # noqa: E731
js = open(os.path.join(D, "seed_template.js"), encoding="utf-8").read()
for k, v in {"__ROWS__": rows, "__TEAMS__": teams, "__SALES__": sales, "__RULES__": rules}.items():
    js = js.replace(k, j(v))
out = os.path.join(os.path.dirname(D), "seed_fabrikam_master.js")
open(out, "w", encoding="utf-8").write(js)
print(f"{len(rows)} theaters, {len(rules)} rules, {sales.count(chr(10))} sales lines, teams={teams} -> {out}")
