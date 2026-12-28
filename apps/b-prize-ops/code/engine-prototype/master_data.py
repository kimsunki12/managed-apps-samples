"""로컬 CSV → SharePoint 리스트와 같은 모양의 dict로 변환 (테스트·적재 스크립트 공용)."""
import csv
import os

D = os.path.dirname(__file__)


def _read(name):
    return list(csv.DictReader(open(os.path.join(D, name), encoding="utf-8-sig")))


def _num(x):
    try:
        return int(float(x))
    except (TypeError, ValueError):
        return None


def theaters():
    """Theaters 리스트 내부 이름 그대로."""
    return [{
        "Title": t["Name"], "SiteCode": t["SiteCode"], "SalesTeam": t["SalesTeam"],
        "Region": t["Region"], "EventOp": t["EventOp"] or "X", "EventActive": t["EventOp"] == "O",
        "IsDirect": t["Operation"] == "직영", "Seats": _num(t["Seats"]), "Capa": t["Capa"],
        "MinQty": _num(t["MinQty"]), "MaxQuantity": _num(t["MaxQty"]),
        "MinQtyExclusive": _num(t["MinQtyExclusive"]), "MaxQtyExclusive": _num(t["MaxQtyExclusive"]),
        "TheaterNote": t["Note"],
    } for t in _read("theaters.csv")]


def sales():
    return _read("ticketsales.csv")


def rules_rows():
    rows = _read("rules.csv")
    bad = [r["Title"] for r in rows if None in r or set(r) != {"Title", "RuleValue", "RuleDesc", "RuleGroup"}]
    if bad:
        raise ValueError(f"rules.csv 컬럼 수 오류 (쉼표는 따옴표로 감싸야 함): {bad}")
    return rows


def rules():
    """AllocationRules 리스트와 동일하게 {Title: RuleValue}."""
    return {r["Title"]: r["RuleValue"] for r in rules_rows()}
