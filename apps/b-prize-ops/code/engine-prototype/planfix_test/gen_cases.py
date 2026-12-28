"""질문 카드 엔진 parity 테스트 입력 만들기: cases.json + 변형 데이터 (plan_seats.csv, theaters_noseats.csv, sales_nofg.csv)"""
import csv
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
FILES = os.path.dirname(os.path.dirname(HERE))
OLD = os.path.join(FILES, "engine", "qcard_test")
SALES = os.path.join(FILES, "fabrikam_master", "parse_preview_sales_summary.csv")
PLAN = os.path.join(FILES, "fabrikam_master", "parse_preview_screenplan.csv")
THEATERS = os.path.join(FILES, "engine", "theaters.csv")


def read(path):
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def write(path, rows, head):
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=head)
        w.writeheader()
        w.writerows(rows)


# 운영계획 + Seats 열 (홀수 SiteCode 극장만 값)
plan = read(PLAN)
head = list(plan[0]) + ["Seats"]
for r in plan:
    r["Seats"] = str(800 + int(r["SiteCode"]) * 3) if r["SiteCode"].isdigit() and int(r["SiteCode"]) % 2 else ""
write(os.path.join(HERE, "plan_seats.csv"), plan, head)
# 운영계획에서 클레이페이스 행만 뺀 파일 (운영계획은 있는데 영화가 없음)
plan0 = read(PLAN)
write(os.path.join(HERE, "plan_noclay.csv"), [r for r in plan0 if r["Movie"] != "클레이페이스"], list(plan0[0]))

# 경품운영 O 극장 중 앞 12곳 좌석수 비움 → 운영계획 Seats 로 채우거나 0
th = read(THEATERS)
k = 0
for t in th:
    if t["EventOp"] == "O" and k < 12:
        t["Seats"] = ""
        k += 1
write(os.path.join(HERE, "theaters_noseats.csv"), th, list(th[0]))

# FormatGroup 열 없는 실적 (예전 형식: 행 순서대로, 마지막 행이 남음)
sales = read(SALES)
write(os.path.join(HERE, "sales_nofg.csv"), [{k: v for k, v in r.items() if k != "FormatGroup"} for r in sales],
      [h for h in sales[0] if h != "FormatGroup"])

MOVIES = ["클레이페이스", "최종면접", "모자 쓴 고양이", "타짜-벨제붑의 노래", "극장판 치이카와-인어 섬의 비밀"]
ALT = {"Q_FEW_SALES": "실적대로", "Q_NEW_RANK": "비율"}
SREF = 'https://contoso.sharepoint.com/sites/Fabrikam/SalesData/예매실적 "1105" \\ 요약.csv'
PREF = "https://contoso.sharepoint.com/sites/Fabrikam/SalesData/운영계획_1105.csv"


def case(cid, movie, **kw):
    c = {"id": cid, "movie": movie, "type": "전사대상", "qty": 2000, "format": None, "formatDict": False,
         "plan": "main", "theaters": "main", "sales": "main", "rules": {}, "override": None,
         "salesRef": SREF, "planRef": PREF}
    c.update(kw)
    return c


cases = []
for i, m in enumerate(MOVIES, 1):
    cases.append(case(f"M{i}-plan", m))
    cases.append(case(f"M{i}-noplan", m, plan="none"))
    for k, v in ALT.items():
        cases.append(case(f"M{i}-{k}={v}", m, override={k: v}))
    cases.append(case(f"M{i}-allalt", m, override=dict(ALT)))
    cases.append(case(f"M{i}-nofg-plan", m, sales="nofg"))
    cases.append(case(f"M{i}-nofg-noplan", m, sales="nofg", plan="none"))
    cases.append(case(f"M{i}-askNone", m, rules={"Q_ASK": "없음"}))
    cases.append(case(f"M{i}-qty500", m, qty=500))
    cases.append(case(f"M{i}-단독", m, type="단독개봉", qty=1500))
# IMC 특별관 포맷
cases += [
    case("IMC-호프-4DX", "호프", type="단독개봉", qty=1000, format="4DX"),
    case("IMC-호프-4DX-dict", "호프", type="단독개봉", qty=1000, format="4DX", formatDict=True),
    case("IMC-호프-4dx-lower", "호프", qty=1000, format=" 4dx "),
    case("IMC-호프-4DX-비율", "호프", type="단독개봉", qty=1000, format="4DX", override={"Q_NEW_RANK": "비율"}),
    case("IMC-호프-4DX-noplan", "호프", type="단독개봉", qty=1000, format="4DX", plan="none"),
    case("IMC-진격-4DX", "진격의 거인-홍련의 화살", qty=2000, format="4DX"),
    case("IMC-진격-SCREENX", "진격의 거인-홍련의 화살", qty=2000, format="SCREENX"),
    case("IMC-진격-IMAX(no rows)", "진격의 거인-홍련의 화살", qty=2000, format="IMAX"),
    case("IMC-클레이-IMAX(no rows)", "클레이페이스", qty=2000, format="IMAX"),
]
# 좌석 대체, 규칙 변형, 경계
cases += [
    case("SEAT-고양이-fallback", "모자 쓴 고양이", plan="seats", theaters="noseats"),
    case("SEAT-고양이-noplanSeats", "모자 쓴 고양이", theaters="noseats"),
    case("SEAT-최종-fallback-비율", "최종면접", plan="seats", theaters="noseats", override={"Q_NEW_RANK": "비율"}),
    case("RULE-클레이-REQUIRE_N", "클레이페이스", rules={"REQUIRE_SALES": "N"}),
    case("RULE-클레이-REQUIRE_N-예전실적대로", "클레이페이스", rules={"REQUIRE_SALES": "N"}, override={"Q_PLAN_FILTER": "실적대로"}),
    case("LEGACY-클레이-예전실적대로", "클레이페이스", override={"Q_PLAN_FILTER": "실적대로"}),
    case("LEGACY-타짜-예전실적대로", "타짜-벨제붑의 노래", override={"Q_PLAN_FILTER": "실적대로"}),
    case("RULE-클레이-ask새형식", "클레이페이스", rules={"Q_ASK": "Q_FEW_SALES,Q_NEW_RANK"}),
    case("RULE-클레이-ask예전만", "클레이페이스", rules={"Q_ASK": "Q_PLAN_FILTER"}),
    case("PLAN-클레이-영화없음", "클레이페이스", plan="noclay"),
    case("PLAN-타짜-파일없음", "타짜-벨제붑의 노래", plan="none"),
    case("PLAN-타짜-파일없음-단독", "타짜-벨제붑의 노래", plan="none", type="단독개봉", qty=1500),
    case("RULE-고양이-미배분", "모자 쓴 고양이", rules={"REMAINDER_POLICY": "미배분"}),
    case("RULE-고양이-극장우선", "모자 쓴 고양이", rules={"MIN_QTY_POLICY": "극장우선"}),
    case("RULE-최종-ask_NEW_RANK", "최종면접", rules={"Q_ASK": "Q_NEW_RANK"}),
    case("RULE-타짜-객석률", "타짜-벨제붑의 노래", rules={"RANK_PRIMARY": "객석률", "RANK_TIEBREAK": "발매수량"}),
    case("RULE-치이카와-ELIG_O△", "극장판 치이카와-인어 섬의 비밀", rules={"ELIGIBLE_EVENT_OP": "O,△"}),
    case("RULE-클레이-divisor2", "클레이페이스", rules={"SITE_COUNT_DIVISOR": "2"}, qty=5000),
    case("EDGE-없는영화-plan", "없는영화"),
    case("EDGE-없는영화-noplan", "없는영화", plan="none"),
    case("EDGE-없는영화-emptyplan", "없는영화", plan="empty"),
    case("EDGE-클레이-emptyplan", "클레이페이스", plan="empty"),
    case("EDGE-qty100", "모자 쓴 고양이", qty=100),
    case("ERR-bad-override", "클레이페이스", override={"Q_NEW_RANK": "좌석"}),
    case("ERR-missing-Q_FEW_SALES", "클레이페이스", rules={"Q_FEW_SALES": ""}),
    case("ERR-bad-Q_ASK", "클레이페이스", rules={"Q_ASK": "Q_FOO"}),
]
with open(os.path.join(HERE, "cases.json"), "w", encoding="utf-8") as f:
    json.dump(cases, f, ensure_ascii=False, indent=1)
print(len(cases), "cases")
