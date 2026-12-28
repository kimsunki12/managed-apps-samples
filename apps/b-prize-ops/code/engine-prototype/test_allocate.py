import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import master_data as md  # noqa: E402
from allocate import RuleError, allocate  # noqa: E402

theaters, sales, rules = md.theaters(), md.sales(), md.rules()
ok = True


def check(name, cond):
    global ok
    ok &= bool(cond)
    print(("  ✅ " if cond else "  ❌ ") + name)


def show(r):
    print(f"\n## {r['event']} | 풀 {r['pool_size']} | 사이트 {r['site_count']} | 합계 {r['total']}")
    for w in r["warnings"]:
        print("  ⚠", w)
    for s in r["sites"]:
        print(f"  {s['Rank']:>3}위 {s['Title']:<12} {s['SalesTeam']:<6} {s['DraftQty']:>4}  {s['Reason']}")


cases = [
    {"Title": "군체 전사 3000", "MovieTitle": "군체", "EventType": "전사대상", "Quantity": 3000},
    {"Title": "와일드 씽 단독 2000", "MovieTitle": "와일드 씽", "EventType": "단독개봉", "Quantity": 2000},
    {"Title": "상자 속의 양 전사 500", "MovieTitle": "상자 속의 양", "EventType": "전사대상", "Quantity": 500},
    {"Title": "없는영화", "MovieTitle": "없는영화", "EventType": "전사대상", "Quantity": 1000},
]
base = {}
for c in cases:
    r = allocate(c, theaters, sales, rules)
    base[c["Title"]] = r
    show(r)
    if r["site_count"]:
        check("합계 = 총수량", r["total"] == c["Quantity"])
        check("배분 단위 준수", all(s["DraftQty"] % int(rules["ALLOC_UNIT"]) == 0 for s in r["sites"]))
    else:
        check("실적 없음 경고", any("실적 없음" in w for w in r["warnings"]))

print("\n## 규칙값만 바꿨을 때 결과가 바뀌는지 (코드 수정 없음)")
c = cases[0]
b = base[c["Title"]]


def codes(r):
    return [s["SiteCode"] for s in r["sites"]]


r = allocate(c, theaters, sales, {**rules, "ELIGIBLE_EVENT_OP": "O,△"})
check(f"경품운영 O,△ 허용 → 후보 증가 ({b['pool_size']} → {r['pool_size']})", r["pool_size"] > b["pool_size"])

r = allocate(c, theaters, sales, {**rules, "RANK_PRIMARY": "객석률", "RANK_TIEBREAK": "발매수량"})
check("정렬기준 객석률 → 선정 극장 변경", codes(r) != codes(b))

r = allocate(c, theaters, sales, {**rules, "SITE_COUNT_DIVISOR": "2.5"})
check(f"사이트수 계수 2.5 → 사이트 증가 ({b['site_count']} → {r['site_count']})", r["site_count"] > b["site_count"])

r = allocate(c, theaters, sales, {**rules, "MIN_QTY_전사대상": "150"})
check("최소수량 150 → 모든 사이트 150 이상", all(s["DraftQty"] >= 150 for s in r["sites"]))

r = allocate(c, theaters, sales, {**rules, "SALES_TEAM_PRIORITY": "영남:3"})
check("영업팀 우선순위 영남:3 → 영남 3곳 이상", sum(s["SalesTeam"] == "영남" for s in r["sites"]) >= 3)

r = allocate(c, theaters, sales, {**rules, "WEIGHT_BASIS": "객석률"})
check("배분 비례기준 객석률 → 수량 변경", [s["DraftQty"] for s in r["sites"]] != [s["DraftQty"] for s in b["sites"]])

w = base[cases[1]["Title"]]
r = allocate(cases[1], theaters, sales, {**rules, "QTY_FIELDS_단독개봉": "MinQty,MaxQuantity", "MIN_QTY_단독개봉": "100"})
check("단독개봉 수량 컬럼 교체 → 결과 변경", [s["DraftQty"] for s in r["sites"]] != [s["DraftQty"] for s in w["sites"]])

try:
    allocate(c, theaters, sales, {k: v for k, v in rules.items() if k != "ALLOC_UNIT"})
    check("규칙 누락 시 오류", False)
except RuleError as e:
    check(f"규칙 누락 시 오류: {e}", True)

print("\nALL CHECKS PASS" if ok else "\nCHECK FAILED")
