"""ts_out.json 요약 출력 (보고용)"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ids = sys.argv[1:]
rows = json.load(open(os.path.join(HERE, "ts_out.json"), encoding="utf-8"))
cases = {c["id"]: c for c in json.load(open(os.path.join(HERE, "cases.json"), encoding="utf-8"))}
for r in rows:
    if ids and not any(r["id"] == i or r["id"].startswith(i) for i in ids):
        continue
    c = cases[r["id"]]
    if not r["ok"]:
        print(f"## {r['id']}: ERROR {r['error']}")
        continue
    n = int(math.sqrt(c["qty"]) / 3.2)
    print(f"## {r['id']} | mode {r['mode']} | S={r['withSales']} n0={n} | planSites={r['planSites']} | pool {r['poolSize']} | sites {len(r['codes'])} | total {r['total']}")
    print("   top:", ", ".join(f"{nm} {q}" for nm, q in list(zip(r["names"], r["qtys"]))[:5]))
    for w in r["warnings"]:
        print("   ⚠", w)
    print(f"   ask={r['ask']} auto={r['auto']}")
    for k, opts in r["qopts"].items():
        for o in opts:
            if o["added"] or o["removed"] or o["value"] != r["choices"][k]:
                print(f"   {k}={o['value']}{' (현재)' if o['value'] == r['choices'][k] else ''}: mode {o['mode']}, +{len(o['added'])} {o['added'][:8]} / -{len(o['removed'])} {o['removed'][:8]}")
