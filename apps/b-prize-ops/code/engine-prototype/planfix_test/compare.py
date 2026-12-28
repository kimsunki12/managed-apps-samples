"""ts_out.json vs py_out.json 비교. 기존(질문 카드 이전) 문구 차이만 대응표로 맞춘 뒤 정확히 같아야 통과"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TS_OUT = sys.argv[1] if len(sys.argv) > 1 else "ts_out.json"
PY_OUT = sys.argv[2] if len(sys.argv) > 2 else "py_out.json"
ts = {r["id"]: r for r in json.load(open(os.path.join(HERE, TS_OUT), encoding="utf-8"))}
py = {r["id"]: r for r in json.load(open(os.path.join(HERE, PY_OUT), encoding="utf-8"))}

# 기존 엔진부터 있던 경고 문구 차이 (Py → TS). 새 경고는 대응표 없이 같아야 한다
WARN_MAP = [
    (r"^'(.*)' 실적 없음 → 유사영화 실적 필요$", r"'\1' 전주 실적 없음 → 유사 영화 실적 필요"),
    (r"^최소수량 충족 위해 사이트 수를 (\d+)개로 축소$", r"최소수량을 채우려고 사이트 수를 \1곳으로 줄임"),
    (r"^대상 풀 (\d+)개 < 필요 사이트 (\d+)개$", r"후보 \1곳 < 필요 \2곳"),
    (r"^선정된 사이트 없음 → 배분 불가$", "선정된 극장 없음 → 배분 불가"),
    (r"^최소수량 합계가 총수량 초과$", "최소수량 합계가 총수량보다 많음"),
    (r"^잔여 (\d+)개를 (.*)에 가산 \(검수 필요\)$", r"남은 \1개를 \2에 더함"),
    (r"^잔여 (\d+)개 미배분 \(검수 필요\)$", r"남은 \1개 미배분"),
]
# 기존 선정 이유 문구 차이 (Py → TS)
REASON_MAP = [(" 우선배정 (", " 우선 ("), ("실적순위 ", "실적 ")]


def warn_py(w):
    for a, b in WARN_MAP:
        if re.match(a, w):
            return re.sub(a, b, w)
    return w


def reason_py(r):
    for a, b in REASON_MAP:
        r = r.replace(a, b)
    return r


FIELDS = ["mode", "planFound", "planSites", "withSales", "salesShowing", "poolSize", "codes", "names", "qtys", "total", "choices", "ask", "auto", "allocq"]
passed, failed = 0, 0
for cid, t in ts.items():
    p = py.get(cid)
    diffs = []
    if p is None:
        diffs.append("py missing")
    elif t["ok"] != p["ok"]:
        diffs.append(f"ok ts={t['ok']} py={p['ok']} ({t.get('error') or ''} | {p.get('error') or ''})")
    elif not t["ok"]:
        # 질문 카드 값 오류 문구는 같아야 함 (규칙 누락 문구는 기존부터 다름: TS need / Py _rule)
        if t["error"].startswith("규칙 'Q_") and "알 수 없습니다" in t["error"] and t["error"] != p["error"]:
            diffs.append(f"error ts={t['error']} py={p['error']}")
    else:
        for f in FIELDS:
            if t[f] != p[f]:
                diffs.append(f"{f}: ts={t[f]} py={p[f]}")
        if [float(x) for x in t["planShare"]] != [float(x) for x in p["planShare"]]:
            diffs.append(f"planShare: ts={t['planShare']} py={p['planShare']}")
        if [float(x) for x in t["score"]] != [float(x) for x in p["score"]]:
            diffs.append(f"score: ts={t['score']} py={p['score']}")
        if t["warnings"] != [warn_py(w) for w in p["warnings"]]:
            diffs.append(f"warnings: ts={t['warnings']} py={p['warnings']}")
        if t["reasons"] != [reason_py(r) for r in p["reasons"]]:
            diffs.append(f"reasons: ts={t['reasons'][:3]} py={p['reasons'][:3]}")
        if t["qopts"] != p["qopts"]:
            diffs.append(f"qopts: ts={t['qopts']} py={p['qopts']}")
    if diffs:
        failed += 1
        print("FAIL", cid)
        for d in diffs:
            print("   ", d[:600])
    else:
        passed += 1
print(f"\nPARITY pass={passed} fail={failed} (cases {len(ts)})")
sys.exit(1 if failed else 0)
