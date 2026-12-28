"""SharePoint에서 읽은 데이터(JSON/CSV 파일) → find_questions() 실행 → 결과 JSON.

사용법:
  python run_allocation.py --event event.json --theaters theaters.json --rules rules.json \
      --sales sales.csv --out result.json [--department 콘텐츠운영|IMC] \
      [--plan plan.csv] [--sales-ref <실적 파일 webUrl>] [--plan-ref <운영계획 파일 webUrl>] \
      [--fixed imcfixedqty.json] [--halls theaterformats.json] [--locks locks.json] [--today YYYY-MM-DD] \
      [--alias "영화 별칭"]

- event.json   : Events 항목 1개 (EventType, MovieTitle, Quantity 필수. SpecialFormat 이 있으면 운영계획에서 그 포맷 행을 씀)
- theaters.json: Theaters 항목 (SharePoint MCP/커넥터 응답 그대로 또는 sp_items.py 결과)
- rules.json   : AllocationRules 항목(Title/RuleValue/Department) 또는 {키: 값} dict
- sales.csv    : SalesData 라이브러리의 최신 '예매실적' 파일 원문
- plan.csv     : SalesData 라이브러리의 최신 '운영계획' 정리 파일 원문 (없으면 극장 0곳으로 멈춤. 경품은 다음 주 상영 극장에만 보냄)
- --sales-ref / --plan-ref : 배분에 쓴 파일 주소. result.json 의 alloc_questions 에 기록
- --fixed      : IMCFixedQty 항목 (SiteCode, Format, FixedQty, IsActive, Title). IMC 고정 수량(ALLOC_MODE=고정수량)이면 필수
- --halls      : TheaterFormats 항목 (SiteCode, Format, IsActive, Title). 특별관 건은 이 극장들에서만 계산
- --locks      : 이 이벤트의 기존 EventSites 행 [{SiteCode, Title, FinalQty|DraftQty|qty, Origin, Locked}].
                 AI안이 아닌 행(사전 합의·직접 추가 등, 또는 Locked)만 고정 행으로 쓰고 FinalQty 0 행은 뺀다.
                 고정 행 극장은 다시 계산하지 않고 '메일 수량 − 고정 합계'만 나눈다
- --today      : 배분일 (실적 D-1 확인용). 없으면 오늘
- --alias      : 영화 별칭 (여러 번 가능). 실적·운영계획 제목이 메일과 다를 때
- --department : 규칙을 읽을 부서. 없으면 event 의 Department. 규칙은 부서별로 두 벌이므로
                 그 부서 행만 쓰고, 같은 규칙 이름이 두 번 나오면 오류로 멈춘다.

result.json = allocate() 결과 + questions{ask, auto, detail} + alloc_questions (Events.AllocQuestions 에 그대로 저장할 문자열)
"""
import argparse
import csv
import io
import json
import os
import re
import sys
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from allocate import RuleError, encode_alloc_q, find_questions, norm_format  # noqa: E402
from sp_items import load_obj  # noqa: E402


DEPTS = ("콘텐츠운영", "IMC")


def _rules(obj, department=""):
    if isinstance(obj, dict) and not any(k in obj for k in ("value", "content", "fields", "Title")):
        return {k: str(v.get("Value") if isinstance(v, dict) else v) for k, v in obj.items()}
    rows = load_obj(obj)
    if any(str(it.get("Department") or "").strip() for it in rows):
        if department not in DEPTS:
            raise RuleError(f"부서가 정해지지 않은 건입니다 (Department='{department}'). 부서를 정한 뒤 다시 실행하세요")
        rows = [it for it in rows if str(it.get("Department") or "").strip() == department]
        if not rows:
            raise RuleError(f"{department} 부서 규칙이 없습니다")
    elif department:
        # 부서 컬럼 적용 전 규칙(한 벌)은 그대로 쓴다
        print(f"WARN AllocationRules 에 Department 값이 없어 전체 규칙을 씁니다 ({department})", file=sys.stderr)
    rules = {}
    for it in rows:
        if it["Title"] in rules:
            raise RuleError(f"규칙 '{it['Title']}' 이 2건 이상입니다. Department 조건을 붙여 읽어야 합니다")
        rules[it["Title"]] = str(it.get("RuleValue") or "")
    return rules


def _load(path):
    with open(path, encoding="utf-8-sig") as f:
        text = f.read()
    try:
        return json.loads(text)
    except ValueError:
        return text  # MCP 응답처럼 앞뒤에 글자가 붙은 경우 → load_obj 가 JSON 을 찾아낸다


def _csv(path, label):
    with open(path, encoding="utf-8-sig", newline="") as f:
        text = f.read().lstrip("\ufeff")  # 다운로드 과정에서 BOM 이 중복돼도 헤더가 깨지지 않게
    rows = list(csv.DictReader(io.StringIO(text)))
    if rows and "Movie" not in rows[0]:
        print(f"ERROR {label} 파일 헤더에 Movie 컬럼이 없습니다: {list(rows[0])[:6]}")
        sys.exit(1)
    return rows


def _val(x):
    if isinstance(x, dict):
        x = x.get("Value")
    return "" if x is None else str(x).strip()


def _code(x):
    v = _val(x)
    return v[:-2] if re.fullmatch(r"[0-9]+\.0", v) else v


def _name_of(title, fmt):
    # IMCFixedQty·TheaterFormats 의 Title 은 "극장명 포맷"
    t = _val(title)
    parts = t.rsplit(" ", 1)
    return parts[0].strip() if len(parts) == 2 and norm_format(parts[1]) == norm_format(fmt) else t


def _fixed_rows(path):
    if not path:
        return None
    out = []
    for it in load_obj(_load(path)):
        fmt = _val(it.get("Format") or it.get("format"))
        out.append({"code": _code(it.get("SiteCode") or it.get("code")), "name": _name_of(it.get("Title") or it.get("name"), fmt),
                    "format": fmt, "qty": it.get("FixedQty", it.get("qty")), "active": it.get("IsActive", it.get("active", True))})
    return out


def _hall_rows(path):
    if not path:
        return None
    out = []
    for it in load_obj(_load(path)):
        fmt = _val(it.get("Format") or it.get("format"))
        out.append({"code": _code(it.get("SiteCode") or it.get("code")), "name": _name_of(it.get("Title") or it.get("name"), fmt),
                    "format": fmt, "active": it.get("IsActive", it.get("active", True))})
    return out


def _lock_rows(path):
    if not path:
        return []
    out = []
    for it in load_obj(_load(path)):
        origin = _val(it.get("Origin") or it.get("origin")) or "AI"
        locked = str(it.get("Locked")).strip().lower() in ("true", "1", "yes", "y")
        # AI안 행은 다시 계산 / FinalQty 0 = 실무자가 뺀 행
        if (origin == "AI" and not locked) or (it.get("FinalQty") is not None and str(it["FinalQty"]).strip() in ("0", "0.0")):
            continue
        q = next((it[k] for k in ("FinalQty", "DraftQty", "qty") if it.get(k) is not None), 0)
        out.append({"code": _code(it.get("SiteCode") or it.get("code")), "name": _val(it.get("Title") or it.get("name")),
                    "qty": q, "origin": _val(it.get("Origin") or it.get("origin"))})
    return out


def _option(o):
    r = o["result"]
    if r.get("ok", True) is False:
        return {"value": o["value"], "error": r["error"], "added": o["added"], "removed": o["removed"]}
    return {"value": o["value"], "mode": r["mode"], "site_count": r["site_count"], "total": r["total"],
            "added": o["added"], "removed": o["removed"]}


def main():
    ap = argparse.ArgumentParser()
    for a in ("event", "theaters", "rules", "sales", "out"):
        ap.add_argument(f"--{a}", required=True)
    ap.add_argument("--department", default="")
    ap.add_argument("--plan", default="")
    ap.add_argument("--sales-ref", default="")
    ap.add_argument("--plan-ref", default="")
    ap.add_argument("--fixed", default="")
    ap.add_argument("--halls", default="")
    ap.add_argument("--locks", default="")
    ap.add_argument("--today", default="")
    ap.add_argument("--alias", action="append", default=[])
    a = ap.parse_args()

    event = load_obj(_load(a.event))[0]
    department = (a.department or str(event.get("Department") or "")).strip()
    sales = _csv(a.sales, "실적")
    plan = _csv(a.plan, "운영계획") if a.plan else None
    try:
        extra = {"fixed": _fixed_rows(a.fixed), "halls": _hall_rows(a.halls), "locks": _lock_rows(a.locks),
                 "movie_aliases": [x for x in a.alias if x.strip()], "today": a.today or date.today().isoformat()}
        fq = find_questions(event, load_obj(_load(a.theaters)), sales, _rules(_load(a.rules), department), plan,
                            extra=extra)
        result = fq["base"]
        result["ok"] = True
        ask = [q["key"] for q in fq["ask"]]
        auto = [q["key"] for q in fq["auto"]]
        result["questions"] = {
            "ask": ask, "auto": auto,
            "detail": [{"key": q["key"], "current": q["current"], "asked": q["key"] in ask,
                        "options": [_option(o) for o in q["options"]]} for q in fq["ask"] + fq["auto"]],
        }
        result["alloc_questions"] = encode_alloc_q(a.sales_ref, a.plan_ref if plan is not None else "",
                                                   result["choices"], ask, auto)
    except (RuleError, KeyError, ValueError) as e:
        result = {"ok": False, "error": f"{type(e).__name__}: {e}"}

    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    if result["ok"]:
        print(f"OK 사이트 {result['site_count']}개 / 합계 {result['total']} / 경고 {len(result['warnings'])}건")
        if result["locked"] or result["unallocated"]:
            print(f"LOCKED {result['locked']} / TARGET {result['target']} / UNALLOCATED {result['unallocated']}")
        for w in result["warnings"]:
            print(" -", w)
        q = result["questions"]
        print("MODE", result["mode"])
        print(f"QUESTIONS ask={','.join(q['ask']) or '-'} auto={','.join(q['auto']) or '-'}")
        print("ALLOC_QUESTIONS", result["alloc_questions"])
    else:
        print("ERROR", result["error"])
        sys.exit(1)


if __name__ == "__main__":
    main()
