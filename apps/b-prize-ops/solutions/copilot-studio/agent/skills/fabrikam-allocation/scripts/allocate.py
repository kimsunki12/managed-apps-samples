"""Fabrikam 경품 사이트 선정/수량 배분 엔진 (결정적 로직). 앱 src/lib/allocate.ts simulate() 와 같은 로직·같은 경고 문구.

Harness 스킬에서 호출: allocate(event, theaters, sales, rules, plan=None, override=None, extra=None) -> dict
- theaters: Theaters 리스트 항목 (SharePoint 내부 이름)
- sales:    예매실적 행 (Movie, Site 또는 SiteCode, Tickets, Occupancy, Seats[, FormatGroup, PeriodEnd])
- rules:    AllocationRules 리스트 {Title: RuleValue}
- plan:     운영계획 정리 CSV 행 (Site, SiteCode, Movie, Format, HqValue, FinalValue, Showing[, Seats]). 없으면 None
- override: 질문 카드 선택 {Q_키: 값}. 없으면 규칙 값대로
- extra:    {"fixed": IMC 고정 수량 행[{code,name,format,qty,active}] | None,
             "halls": 특별관 보유 행[{code,name,format,active}] | None,
             "locks": 그대로 둘 행[{code,name,qty,origin}] (사전 합의·직접 추가·IMC 고정),
             "movie_aliases": [영화 별칭], "today": 배분일 'YYYY-MM-DD'}

운영 정책은 모두 rules에서 읽는다. 코드에 정책 기본값을 두지 않으며, 필요한 규칙이 없으면 오류를 낸다.
(ALLOC_MODE 만 예외: 행이 없으면 규칙계산)
"""
from __future__ import annotations

import json
import math
import re
import unicodedata
from dataclasses import dataclass, field
from datetime import date, timedelta

# 실적 데이터 스키마: 규칙에 쓰는 한글 라벨 → 실적 컬럼명 (컬럼명을 직접 써도 된다)
SALES_FIELDS = {"발매수량": "Tickets", "객석률": "Occupancy", "좌석수": "Seats"}

# 질문 카드 (결정 4~6). 아래는 선택지 이름일 뿐 정책 기본값이 아니다 (값은 규칙이 정한다)
Q_KEYS = ("Q_FEW_SALES", "Q_NEW_RANK")
Q_OPTIONS = {
    "Q_FEW_SALES": ("운영계획으로", "실적대로"),
    "Q_NEW_RANK": ("좌석x비율", "비율"),
}
# 애매할 때 물어볼 항목 (쉼표 구분). '없음' = 묻지 않고 규칙 값대로
Q_ASK_KEY = "Q_ASK"
Q_ASK_NONE = "없음"
# 없앤 질문 (경품은 다음 주 상영 극장에만 감). 예전 Q_ASK 값에 남아 있어도 무시
RETIRED_Q = {"Q_PLAN_FILTER"}
CALC_MODE, FIXED_MODE = "규칙계산", "고정수량"
MODE_SALES, MODE_PLAN, MODE_FIXED = "실적", "운영계획", "고정수량"


class RuleError(ValueError):
    pass


@dataclass
class Site:
    code: str
    name: str
    sales_team: str
    metrics: dict
    min_qty: int
    max_qty: int | None
    rank: int = 0
    qty: int = 0
    reason: list[str] = field(default_factory=list)
    team_pick: bool = False


def _value(x) -> str:
    # SharePoint 선택 열은 {"Value": ...} 로 올 수 있다
    if isinstance(x, dict):
        x = x.get("Value")
    return str(x if x is not None else "").strip()


def _rule(rules: dict, key: str) -> str:
    v = rules.get(key)
    if v is None or str(v).strip() == "":
        raise RuleError(f"규칙 '{key}' 값이 비어 있습니다")
    return str(v)


def _opt(rules: dict, key: str) -> str:
    return _value(rules.get(key))


def _list(rules: dict, key: str, strip: bool = True) -> list[str]:
    parts = _rule(rules, key).split(",")
    return [p.strip() for p in parts if p.strip()] if strip else [p for p in parts if p]


def _metric(label: str) -> str:
    return SALES_FIELDS.get(label.strip(), label.strip())


def _f(x) -> float:
    try:
        v = float(x)
    except (TypeError, ValueError):
        return 0.0
    return v if math.isfinite(v) else 0.0


def _trunc(x) -> int:
    return int(_f(x))


def _int_or_none(x):
    try:
        return int(float(x))
    except (TypeError, ValueError):
        return None


def _sum(v) -> float:
    # 앱(TS)과 같은 순서로 더함 (sum() 은 3.12부터 보정 합산이라 소수 가중치에서 달라질 수 있음)
    a = 0
    for x in v:
        a += x
    return a


def _more(names: list[str]) -> str:
    return ", ".join(names[:5]) + (f" 외 {len(names) - 5}곳" if len(names) > 5 else "")


def _active(v) -> bool:
    return not (v is False or str(v).strip().lower() in ("false", "no", "n", "0"))


# ---------- 포맷·제목·수량 도우미 (앱과 같은 규칙) ----------
def norm_format(s) -> str:
    """'SX' → 'SCREENX', 대소문자·공백 무시"""
    v = re.sub(r"\s+", " ", _value(s).upper())
    return "SCREENX" if v == "SX" else v


def format_set(fmt, rules: dict) -> set:
    """이벤트 포맷으로 볼 포맷 묶음. FORMAT_GROUPS=합침 이면 4DX·ULTRA 4DX 를 같이 봄"""
    f = norm_format(fmt)
    if not f:
        return set()
    out = {f}
    if _opt(rules, "FORMAT_GROUPS") == "합침" and f in ("4DX", "ULTRA 4DX"):
        out |= {"4DX", "ULTRA 4DX"}
    return out


def movie_key(s) -> str:
    """제목 비교 키: 전각·대소문자·띄어쓰기·부제 구분자(:-·) 무시"""
    t = unicodedata.normalize("NFKC", str(s if s is not None else "")).lower()
    return re.sub(r"[^0-9a-z가-힣]", "", t) or t.strip()


def match_movie(names, wanted: list[str], label: str) -> tuple[str | None, str, str]:
    """파일 안 영화 제목 중 이벤트 영화 찾기 → (키, 파일 제목, 경고). 같은 키 → 없으면 한쪽이 다른 쪽을 품는 제목이 하나일 때만"""
    keys = list(dict.fromkeys(k for k in (movie_key(w) for w in wanted) if k))
    by_key: dict[str, str] = {}
    for n in sorted({str(x) if x is not None else "" for x in names}):
        k = movie_key(n)
        if k and k not in by_key:
            by_key[k] = n
    for k in keys:
        if k in by_key:
            return k, by_key[k], ""
    cands = sorted(k for k in by_key if any(min(len(k), len(w)) >= 2 and (w in k or k in w) for w in keys))
    shown = wanted[0] if wanted else ""
    if len(cands) == 1:
        name = by_key[cands[0]]
        return cands[0], name, f"제목 '{shown}' → {label} '{name}'로 맞춤 (확인)"
    if len(cands) > 1:
        names_ = ", ".join(by_key[k] for k in cands[:3])
        etc = " 등" if len(cands) > 3 else ""
        return None, "", f"{label}에 '{shown}'와 비슷한 제목 {len(cands)}개 ({names_}{etc}) → 못 맞춤 (영화명 확인)"
    return None, "", ""


def scale_to_total(weights, total) -> list[int]:
    """정수 수량을 비율대로 total 에 맞춤 (최대 나머지 방식, 합계 정확히 total). 나머지 같으면 큰 수량·앞 행 먼저"""
    n = len(weights)
    if not n:
        return []
    t = max(0, int(total))
    w = [max(0, _trunc(x)) for x in weights]
    s = sum(w)
    if not s:
        w = [1] * n
        s = n
    out = [x * t // s for x in w]
    rem = [x * t - out[i] * s for i, x in enumerate(w)]
    left = t - sum(out)
    for i in sorted(range(n), key=lambda i: (-rem[i], -w[i], i)):
        if left <= 0:
            break
        out[i] += 1
        left -= 1
    return out


# ---------- 날짜 ----------
def _date_of(v) -> str:
    s = str(v if v is not None else "").strip()[:10].replace(".", "-").replace("/", "-")
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", s):
        return ""
    try:
        date.fromisoformat(s)
    except ValueError:
        return ""
    return s


def _add_days(d: str, n: int) -> str:
    return (date.fromisoformat(d) + timedelta(days=n)).isoformat()


def _diff_days(a: str, b: str) -> int:
    return (date.fromisoformat(b) - date.fromisoformat(a)).days


def iso_week(d: str) -> str:
    y, w, _ = date.fromisoformat(d).isocalendar()
    return f"{y}-W{w:02d}"


def week_range(yw: str):
    m = re.fullmatch(r"([0-9]{4})-W([0-9]{2})", str(yw or "").strip())
    if not m:
        return None
    try:
        mon = date.fromisocalendar(int(m.group(1)), int(m.group(2)), 1)
    except ValueError:
        return None
    return mon.isoformat(), (mon + timedelta(days=6)).isoformat()


def stale_sales_warning(sales: list[dict], today: str | None) -> str:
    """실적 파일 마지막 날이 배분일 전날(D-1)보다 오래됐으면 경고 문구"""
    d = _date_of(today)
    if not d:
        return ""
    end = ""
    for s in sales:
        e = _date_of(s.get("PeriodEnd"))
        if e > end:
            end = e
    if not end:
        return ""
    d1 = _add_days(d, -1)
    return f"실적 마지막 날 {end} · 배분일 전날 {d1}보다 {_diff_days(end, d1)}일 오래됨 (COS D-1 기준)" if end < d1 else ""


# ---------- 이벤트 주차로 파일 고르기 (앱 pickWeekFile 과 같음) ----------
def _ymd8(d: str) -> str:
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}"


def _file_week(f: dict, kind: str) -> str:
    yw = str(f.get("yearWeek") or "").strip()
    if re.fullmatch(r"[0-9]{4}-W[0-9]{2}", yw):
        return yw
    found = re.findall(r"[0-9]{8}", str(f.get("name") or ""))
    if not found:
        return ""
    d = _date_of(_ymd8(found[-1]))
    if not d:
        return ""
    return iso_week(_add_days(d, 7) if kind == "운영계획" else d)


def _sales_end(f: dict) -> str:
    m = re.search(r"([0-9]{8})_([0-9]{8})[^0-9]*$", str(f.get("name") or ""))
    if m and _date_of(_ymd8(m.group(2))):
        return _ymd8(m.group(2))
    w = _file_week(f, "실적")
    r = week_range(w) if w else None
    return r[1] if r else ""


def pick_week_file(files: list[dict], kind: str, start: str) -> dict:
    """files: [{name, yearWeek?, modified?, ...}]. 반환 {"file", "week", "warning"}

    운영계획: 이벤트 시작일이 든 주차 파일 (같은 주 여러 개면 최근 수정). 없으면 그 전 주차 중 가장 최근 (경고)
    실적: 시작일 전날까지 끝나는 파일 중 마지막 날이 가장 늦은 것. 없으면 마지막 날이 가장 늦은 것 (경고)
    """
    mod = lambda f: str(f.get("modified") or "")  # noqa: E731
    want = iso_week(start)
    if kind == "운영계획":
        ws = [(f, _file_week(f, kind)) for f in files]
        ws = [x for x in ws if x[1]]
        same = sorted([x for x in ws if x[1] == want], key=lambda x: mod(x[0]), reverse=True)
        if same:
            return {"file": same[0][0], "week": want, "warning": ""}
        before = sorted([x for x in ws if x[1] < want], key=lambda x: (x[1], mod(x[0])), reverse=True)
        if before:
            return {"file": before[0][0], "week": before[0][1],
                    "warning": f"시작 주차 {want} 운영계획 없음 → {before[0][1]} 운영계획 사용 (확인)"}
        return {"file": None, "week": "", "warning": f"시작 주차 {want} 운영계획 없음"}
    d1 = _add_days(start, -1)
    es = [(f, _sales_end(f)) for f in files]
    es = sorted([x for x in es if x[1]], key=lambda x: (x[1], mod(x[0])), reverse=True)
    ok = [x for x in es if x[1] <= d1]
    if ok:
        return {"file": ok[0][0], "week": iso_week(ok[0][1]), "warning": ""}
    if es:
        return {"file": es[0][0], "week": iso_week(es[0][1]),
                "warning": f"시작일 전날 {d1}까지 끝나는 실적 파일 없음 → {es[0][1]}까지 실적 사용 (확인)"}
    rest = sorted(files, key=mod, reverse=True)
    if rest:
        return {"file": rest[0], "week": "", "warning": "실적 파일 기간을 몰라 가장 최근 파일 사용 (확인)"}
    return {"file": None, "week": "", "warning": "실적 파일 없음"}


# ---------- 질문 카드 ----------
def read_choices(rules: dict, override: dict | None = None) -> dict:
    out = {}
    for k in Q_KEYS:
        v = (override or {}).get(k)
        v = str(v if v is not None else _rule(rules, k)).strip()
        if v not in Q_OPTIONS[k]:
            raise RuleError(f"규칙 '{k}' 값 '{v}' 를 알 수 없습니다 ({'/'.join(Q_OPTIONS[k])})")
        out[k] = v
    return out


def ask_keys(rules: dict) -> list[str]:
    v = _rule(rules, Q_ASK_KEY).strip()
    if v == Q_ASK_NONE:
        return []
    keys = [p.strip() for p in v.split(",") if p.strip() and p.strip() not in RETIRED_Q]
    for k in keys:
        if k not in Q_KEYS:
            raise RuleError(f"규칙 '{Q_ASK_KEY}' 의 '{k}' 를 알 수 없습니다 ({','.join(Q_KEYS)} 또는 {Q_ASK_NONE})")
    return keys


# ---------- 배분 ----------
def allocate(event: dict, theaters: list[dict], sales: list[dict], rules: dict,
             plan: list[dict] | None = None, override: dict | None = None, extra: dict | None = None) -> dict:
    """배분안 계산. extra.locks 가 있으면 그 극장은 빼고 '메일 수량 − 고정 합계'만 나눔.
    ALLOC_MODE=고정수량 이고 포맷이 있으면 IMC 고정 수량 표(extra.fixed) 그대로 (합계가 다르면 표 비율로 맞춤)."""
    extra = extra or {}
    warnings: list[str] = []
    choices = read_choices(rules, override)
    strip_tokens = _list(rules, "SITE_NAME_STRIP", strip=False)

    def norm(s):
        s = str(s if s is not None else "")
        for tok in strip_tokens:
            s = s.replace(tok, "")
        return s.strip()

    alloc_mode = _opt(rules, "ALLOC_MODE") or CALC_MODE
    if alloc_mode not in (CALC_MODE, FIXED_MODE):
        raise RuleError(f"ALLOC_MODE 값 '{alloc_mode}' 를 알 수 없습니다 ({CALC_MODE}/{FIXED_MODE})")
    movie = str(event.get("MovieTitle") or "")
    fmt = _value(event.get("SpecialFormat"))
    fset = format_set(fmt, rules)
    wanted = [movie] + list(extra.get("movie_aliases") or [])
    qty = _trunc(event.get("Quantity"))
    today = extra.get("today") or event.get("Today")

    def t_code(t):
        return _value(t.get("SiteCode"))

    def t_name(t):
        return str(t.get("Title") or "")

    # 고정 행: 그 극장은 후보에서 빼고 나머지 수량만 계산
    locks = list(extra.get("locks") or [])
    lock_sum = sum(_trunc(l.get("qty")) for l in locks)
    lock_keys = set()
    for l in locks:
        c = _value(l.get("code"))
        if c:
            lock_keys.add(f"c:{c}")
        nm = norm(l.get("name"))
        if nm:
            lock_keys.add(f"n:{nm}")

    def is_locked(code, name):
        return (bool(code) and f"c:{code}" in lock_keys) or (bool(norm(name)) and f"n:{norm(name)}" in lock_keys)

    target = qty - lock_sum
    if locks:
        warnings.append(f"고정 행 {len(locks)}곳 {lock_sum}개는 그대로 두고 나머지 {target}개만 계산")
        if target <= 0:
            warnings.append(f"고정 행 합계가 메일 수량 {qty}개 이상 → 더 배분할 수량 없음")

    # 운영계획: 이 영화 행. 상영 = Showing Y 의 FinalValue (사이트 미확정은 PLAN_STATUS_INCLUDE 에 01 이 있을 때만 HqValue)
    if plan is not None:
        pm_key, _, pm_warning = match_movie([r.get("Movie") for r in plan], wanted, "운영계획")
    else:
        pm_key, pm_warning = None, ""
    movie_rows = [r for r in plan if movie_key(r.get("Movie")) == pm_key] if pm_key and plan is not None else []
    plan_found = bool(movie_rows)
    incl_unconf = "01" in [p.strip() for p in _opt(rules, "PLAN_STATUS_INCLUDE").split(",")]

    def share_of(rows):
        by_code, by_name = {}, {}
        unconf = []
        for r in rows:
            st = str(r.get("Showing") or "").strip()
            v = _f(r.get("FinalValue")) if st == "Y" else _f(r.get("HqValue")) if st == "미확정" and incl_unconf else 0.0
            code = str(r.get("SiteCode") or "").strip()
            if code:
                by_code[code] = by_code.get(code, 0.0) + v
            if r.get("Site"):
                k = norm(r["Site"])
                by_name[k] = by_name.get(k, 0.0) + v
            if st == "미확정" and not incl_unconf:
                unconf.append((code, str(r.get("Site") or "")))

        def share(code, name):
            if code in by_code:
                return by_code[code]
            return by_name.get(norm(name), 0.0)

        out = {f"c:{c}" if c else f"n:{norm(nm)}" for c, nm in unconf if not share(c, nm) > 0}
        return share, len(out)

    eligible_ops = {p.strip() for p in _opt(rules, "ELIGIBLE_EVENT_OP").split(",") if p.strip()}

    def done(pool, sites, eligible, with_sales, n_raw, n, mode, weight_key, plan_sites, sales_showing, n_sales):
        total = sum(s.qty for s in sites)
        return {
            "ok": True,
            "event": event.get("Title"),
            "pool_size": len(pool),
            "site_count": len(sites),
            "total": total,
            "warnings": warnings,
            # 실적 = 실적 순위, 운영계획 = 다음 주 운영계획(신작 방식), 고정수량 = IMC 고정 수량 표 그대로
            "mode": mode,
            "choices": choices,
            "plan_found": plan_found,
            "plan_sites": plan_sites,
            "with_sales": with_sales,
            "sales_showing": sales_showing,
            "n_sales": n_sales,
            "eligible": eligible,
            "n_raw": n_raw,
            "n": n,
            "weight_key": weight_key,
            # 고정 행 수량 합, 이번에 나눈 수량(메일 수량 − locked), 나누지 못한 수량
            "locked": lock_sum,
            "target": target,
            "unallocated": max(target, 0) - total,
            "sites": [
                {"Title": s.name, "SiteCode": s.code, "SalesTeam": s.sales_team, "Rank": s.rank,
                 "DraftQty": s.qty, "MinQty": s.min_qty, "Reason": "; ".join(s.reason), **s.metrics}
                for s in sites
            ],
        }

    # ---------- 고정 수량 (IMC): 표의 극장·수량 그대로 ----------
    if alloc_mode == FIXED_MODE:
        def stop(msg):
            if msg:
                warnings.append(msg)
            return done([], [], 0, 0, 0, 0, MODE_FIXED, "Fixed", 0, 0, 0)

        if not fset:
            return stop("고정 수량 방식인데 특별관 포맷이 없음 → 배분 멈춤 (포맷을 정해 주세요)")
        fixed = extra.get("fixed")
        if fixed is None:
            return stop("IMC 고정 수량 표 없음 → 배분 멈춤 (기준정보 > IMC 고정 수량을 올려 주세요)")
        t_by_code = {t_code(t): t for t in theaters}
        t_by_name = {norm(t_name(t)): t for t in theaters}
        rows: list[dict] = []
        at: dict[str, dict] = {}
        for r in fixed:
            if not _active(r.get("active")) or norm_format(r.get("format")) not in fset:
                continue
            q = _trunc(r.get("qty"))
            if not q > 0:
                continue
            code = _value(r.get("code"))
            name = str(r.get("name") or "").strip()
            t = (t_by_code.get(code) if code else None) or (t_by_name.get(norm(name)) if name else None)
            c = t_code(t) if t else code
            nm = t_name(t) if t else name
            if is_locked(c, nm) or is_locked(code, name):
                continue
            key = f"c:{c}" if c else f"n:{norm(nm)}"
            cur = at.get(key)
            if cur:
                cur["qty"] += q
            else:
                row = {"code": c, "name": nm, "t": t, "qty": q, "order": len(rows)}
                at[key] = row
                rows.append(row)
        if not rows:
            return stop(f"IMC 고정 수량 표에 '{fmt}' 극장 없음 → 배분 멈춤")
        if target <= 0:
            return stop("")
        rows.sort(key=lambda r: (-r["qty"], r["order"]))
        table_sum = sum(r["qty"] for r in rows)
        qs = scale_to_total([r["qty"] for r in rows], target)
        if table_sum != target:
            warnings.append(f"{'배분할' if locks else '메일'} 수량 {target} ≠ 표 합계 {table_sum} → 표 비율로 맞춤")

        if pm_warning:
            warnings.append(pm_warning)
        f_rows = [r for r in movie_rows if norm_format(r.get("Format")) in fset]
        if plan is None:
            warnings.append("다음 주 운영계획 파일 없음 → 상영 여부 확인 못 함 (표 극장 모두 지급)")
        elif not plan_found:
            warnings.append(f"운영계획에 '{movie}' 없음 → 상영 여부 확인 못 함 (표 극장 모두 지급)")
        elif not f_rows:
            warnings.append(f"운영계획에 '{fmt}' 포맷 행이 없어 전체 포맷으로 상영 여부 확인")
            f_rows = movie_rows
        share, _ = share_of(f_rows)

        sites: list[Site] = []
        off, unknown, off_op = [], [], []
        zero = 0
        for r, q in zip(rows, qs):
            if not q > 0:
                zero += 1
                continue
            sh = share(r["code"], r["name"])
            if plan_found and not sh > 0:
                off.append(r["name"])
            t = r["t"]
            if not t:
                unknown.append(r["name"])
            elif eligible_ops and _value(t.get("EventOp")) not in eligible_ops:
                off_op.append(f"{r['name']}({_value(t.get('EventOp')) or '빈 값'})")
            reason = f"IMC 고정 수량 (표 {r['qty']}개)" if q == r["qty"] else f"IMC 고정 수량 (표 {r['qty']} → {q})"
            sites.append(Site(code=r["code"], name=r["name"], sales_team=_value(t.get("SalesTeam")) if t else "",
                              metrics={"Fixed": r["qty"], "PlanShare": sh}, min_qty=0, max_qty=None,
                              rank=len(sites) + 1, qty=q, reason=[reason]))
        if zero:
            warnings.append(f"표 비율로 줄여 0개가 된 극장 {zero}곳 제외")
        if off:
            warnings.append(f"이번 주 미상영 극장 {len(off)}곳 포함: {_more(off)}")
        if unknown:
            warnings.append(f"극장 기준정보에 없는 표 극장 {len(unknown)}곳 (이름 확인): {_more(unknown)}")
        # IMC 표 극장은 경품운영 값과 관계없이 표 수량대로 지급 (경고만)
        if off_op:
            warnings.append(f"경품운영 대상이 아닌 표 극장 {len(off_op)}곳도 표 수량 그대로 지급: {_more(off_op)}")
        halls = extra.get("halls")
        if halls is not None:
            in_table = set()
            for r in rows:
                in_table.add(f"c:{r['code']}" if r["code"] else "")
                in_table.add(f"n:{norm(r['name'])}")
            miss, seen = [], set()
            for h in halls:
                if not _active(h.get("active")) or norm_format(h.get("format")) not in fset:
                    continue
                code = _value(h.get("code"))
                t = (t_by_code.get(code) if code else None) or (t_by_name.get(norm(h.get("name"))) if h.get("name") else None)
                c = t_code(t) if t else code
                nm = t_name(t) if t else str(h.get("name") or "").strip()
                key = f"c:{c}" if c else f"n:{norm(nm)}"
                if key in seen or key in in_table or f"n:{norm(nm)}" in in_table or is_locked(c, nm):
                    continue
                seen.add(key)
                miss.append(nm or c)
            if miss:
                warnings.append(f"특별관 보유인데 표에 없는 극장 {len(miss)}곳 제외: {_more(miss)}")
                if _opt(rules, "FIXED_QTY_MISSING") == "최소수량":
                    warnings.append("FIXED_QTY_MISSING '최소수량'은 아직 지원 안 함 → 제외로 처리")
        return done(sites, sites, len(rows), 0, len(sites), len(sites), MODE_FIXED, "Fixed",
                    sum(1 for s in sites if s.metrics["PlanShare"] > 0), 0, 0)

    # ---------- 규칙 계산 ----------
    etype = event["EventType"]
    require_sales = _rule(rules, "REQUIRE_SALES").upper().startswith("Y")
    min_field, max_field = _list(rules, f"QTY_FIELDS_{etype}")[:2]
    rule_min = _trunc(_rule(rules, f"MIN_QTY_{etype}"))
    min_policy = _rule(rules, "MIN_QTY_POLICY")
    rank_keys = [_metric(_rule(rules, "RANK_PRIMARY")), _metric(_rule(rules, "RANK_TIEBREAK"))]
    sales_weight = _metric(_rule(rules, "WEIGHT_BASIS"))
    _list(rules, "ELIGIBLE_EVENT_OP")

    by_code, by_name = {}, {}
    # 실적 요약은 극장마다 포맷별 행(FormatGroup)이 있다 → '전체' 행, 없으면 처음 행
    has_fg = any("FormatGroup" in s for s in sales)

    def is_all(s):
        return str(s.get("FormatGroup") or "").strip() == "전체"

    def put(d, k, s):
        cur = d.get(k)
        if not has_fg or cur is None or (is_all(s) and not is_all(cur)):
            d[k] = s

    sm_key, _, sm_warning = match_movie([s.get("Movie") for s in sales], wanted, "실적")
    if sm_warning:
        warnings.append(sm_warning)
    for s in sales:
        if not sm_key or movie_key(s.get("Movie")) != sm_key:
            continue
        if s.get("SiteCode"):
            put(by_code, str(s["SiteCode"]), s)
        if s.get("Site"):
            put(by_name, norm(s["Site"]), s)
    sales_found = bool(by_code) or bool(by_name)
    if not sales_found:
        warnings.append(f"'{movie}' 전주 실적 없음")
    stale = stale_sales_warning(sales, today)
    if stale:
        warnings.append(stale)

    def sales_of(t):
        code = t_code(t)
        if code in by_code:
            return by_code[code]
        return by_name.get(norm(t_name(t)))

    # 운영계획: 극장별 이 영화의 다음 주 편성 비율(%) 합. 포맷이 정해진 건은 그 포맷 행만
    if pm_warning:
        warnings.append(pm_warning)
    p_rows = movie_rows
    if fset and plan_found:
        f = [r for r in p_rows if norm_format(r.get("Format")) in fset]
        if f:
            p_rows = f
        else:
            warnings.append(f"운영계획에 '{fmt}' 포맷 행이 없어 전체 포맷으로 계산")
    share, unconfirmed = share_of(p_rows)
    if unconfirmed:
        warnings.append(f"사이트 미확정 극장 {unconfirmed}곳은 상영으로 안 봄")

    def plan_share(t):
        return share(t_code(t), t_name(t))

    # 특별관 경품은 그 포맷 보유 극장에만 (보유 목록 없으면 IMC 고정 수량 표의 극장)
    hall = None
    if fset:
        halls, fixed = extra.get("halls"), extra.get("fixed")
        src = halls if halls is not None else ([r for r in fixed if _f(r.get("qty")) > 0] if fixed is not None else None)
        if src is None:
            warnings.append(f"특별관 보유 극장 목록 없음 → '{fmt}' 보유 여부를 못 가림 (전체 극장에서 계산)")
        else:
            hall = set()
            for h in src:
                if not _active(h.get("active")) or norm_format(h.get("format")) not in fset:
                    continue
                c = _value(h.get("code"))
                if c:
                    hall.add(f"c:{c}")
                nm = norm(h.get("name") or "")
                if nm:
                    hall.add(f"n:{nm}")
            if not hall:
                warnings.append(f"특별관 보유 극장 목록에 '{fmt}' 없음 → 배분 멈춤")

    def in_hall(t):
        return hall is None or f"c:{t_code(t)}" in hall or f"n:{norm(t_name(t))}" in hall

    def mk(t, s):
        t_min = _int_or_none(t.get(min_field))
        if min_policy == "극장우선":
            mn = t_min if t_min is not None else rule_min
        elif min_policy == "규칙우선":
            mn = rule_min
        elif min_policy == "큰값":
            mn = max(t_min or 0, rule_min)
        else:
            raise RuleError(f"MIN_QTY_POLICY 값 '{min_policy}' 를 알 수 없습니다 (큰값/극장우선/규칙우선)")
        metrics = {k: _f((s or {}).get(k)) for k in dict.fromkeys(rank_keys + [sales_weight])}
        metrics["PlanShare"] = plan_share(t)
        metrics["Score"] = 0.0
        return Site(code=t_code(t), name=t_name(t), sales_team=_value(t.get("SalesTeam")),
                    metrics=metrics, min_qty=mn, max_qty=_int_or_none(t.get(max_field)))

    eligible = [t for t in theaters
                if _value(t.get("EventOp")) in eligible_ops and in_hall(t) and not is_locked(t_code(t), t_name(t))]
    with_sales = plan_sites = sales_showing = 0
    sales_all = []
    for t in eligible:
        s = sales_of(t)
        showing = plan_share(t) > 0
        if s:
            with_sales += 1
        if showing:
            plan_sites += 1
        if s and showing:
            sales_showing += 1
        if not s and require_sales:
            continue
        sales_all.append(mk(t, s))

    def by_rank(x):
        return tuple(-x.metrics[k] for k in rank_keys)

    sales_all.sort(key=by_rank)
    # 경품은 다음 주 이 영화를 상영하는 극장에만 보냄
    sales_pool = [p for p in sales_all if p.metrics["PlanShare"] > 0]

    n_raw = math.sqrt(target) / _f(_rule(rules, "SITE_COUNT_DIVISOR")) if target > 0 else 0

    def unit_min_of(p):
        return min(x.min_qty for x in p) if p else 0

    u = unit_min_of(sales_pool)
    n0 = math.floor(n_raw)
    n_sales = target // u if target > 0 and u and n0 * u > target else n0

    # 방식: 다음 주 상영 극장 중 실적 있는 곳이 없거나(신작) 모자라면 운영계획 방식
    mode = MODE_PLAN if plan_found and (not sales_showing or (sales_showing < n_sales and choices["Q_FEW_SALES"] == "운영계획으로")) else MODE_SALES

    weight_key = sales_weight
    if not plan_found:
        # 상영 극장을 모르면 어디에도 보낼 수 없음
        warnings.append("다음 주 운영계획 파일 없음 → 배분 멈춤 (운영계획을 올려 주세요)" if plan is None
                        else f"운영계획에 '{movie}' 없음 → 배분 멈춤 (영화명 확인)")
        pool = []
    elif mode == MODE_SALES:
        pool = sales_pool
        out = [p for p in sales_all if not p.metrics["PlanShare"] > 0]
        if out:
            warnings.append(f"다음 주 미상영 극장 {len(out)}곳 제외: {_more([p.name for p in out])}")
    else:
        # 신작: 다음 주 운영계획의 좌석수 × 확정 비율 (유사작 실적은 쓰지 않음)
        warnings.append(f"신작 방식: 다음 주 운영계획으로 극장 선정 ({choices['Q_NEW_RANK']})")
        by_seat = choices["Q_NEW_RANK"] == "좌석x비율"
        # 극장 좌석수가 비면 운영계획 파일의 Seats 열
        seat_code, seat_name = {}, {}
        if by_seat:
            for r in plan or []:
                v = _f(r.get("Seats"))
                if not v > 0:
                    continue
                code = str(r.get("SiteCode") or "").strip()
                if code and code not in seat_code:
                    seat_code[code] = v
                if r.get("Site") and norm(r["Site"]) not in seat_name:
                    seat_name[norm(r["Site"])] = v
        no_seat = 0
        pool = []
        for t in eligible:
            sh = plan_share(t)
            if not sh > 0:
                continue
            p = mk(t, sales_of(t))
            if by_seat:
                seats = _f(t.get("Seats"))
                if not seats > 0:
                    seats = seat_code.get(t_code(t)) or seat_name.get(norm(t_name(t))) or 0.0
                if not seats:
                    no_seat += 1
                p.metrics["Score"] = seats * sh / 100
            else:
                p.metrics["Score"] = sh
            pool.append(p)
        if no_seat:
            warnings.append(f"좌석수 없는 극장 {no_seat}곳은 점수 0으로 계산")
        pool.sort(key=lambda x: (-x.metrics["Score"],) + by_rank(x))
        weight_key = "Score"
    for i, p in enumerate(pool, 1):
        p.rank = i

    # 사이트 선정
    n = math.floor(n_raw)
    unit_min = unit_min_of(pool)
    if target > 0 and unit_min and n * unit_min > target:
        n = target // unit_min
        warnings.append(f"최소수량을 채우려고 사이트 수를 {n}곳으로 줄임")
    if len(pool) < n:
        warnings.append(f"후보 {len(pool)}곳 < 필요 {n}곳")
        n = len(pool)
    chosen: list[Site] = []
    by = "전체" if mode == MODE_SALES else MODE_PLAN
    for part in _list(rules, "SALES_TEAM_PRIORITY"):
        if len(chosen) >= n:
            break
        bits = [x.strip() for x in part.split(":")]
        team, cnt = bits[0], (bits[1] if len(bits) > 1 else None)
        picks = [p for p in pool if p.sales_team == team and p not in chosen][: min(_trunc(cnt), n - len(chosen))]
        for p in picks:
            p.reason.append(f"{team} 우선 ({by} {p.rank}위)")
            p.team_pick = True
        chosen += picks
    for p in pool:
        if len(chosen) >= n:
            break
        if p not in chosen:
            p.reason.append(f"{mode} {p.rank}위")
            chosen.append(p)
    chosen.sort(key=lambda x: x.rank)
    # 최소수량 합이 나눌 수량보다 크면 아래 순위부터 뺌 (메일 수량을 넘겨 배분하지 않음)
    dropped = 0
    while chosen and sum(s.min_qty for s in chosen) > target:
        chosen.pop()
        dropped += 1
    if dropped:
        warnings.append(f"최소수량 합계가 총수량보다 많아 하위 {dropped}곳 제외")

    # 수량 배분: 최소수량 보장 후 잔여를 WEIGHT_BASIS(운영계획 방식은 Score) 비례로 ALLOC_UNIT 단위, 극장 최대수량 cap
    if not chosen:
        if target > 0:
            warnings.append("선정된 극장 없음 → 배분 불가")
    else:
        unit = _trunc(_rule(rules, "ALLOC_UNIT")) or 1
        rem_policy = _rule(rules, "REMAINDER_POLICY")
        if rem_policy not in ("1위가산", "미배분"):
            raise RuleError(f"REMAINDER_POLICY 값 '{rem_policy}' 를 알 수 없습니다 (1위가산/미배분)")
        cap = lambda s: s.max_qty if s.max_qty else math.inf  # noqa: E731
        for s in chosen:
            s.qty = s.min_qty
        remaining = target - sum(s.qty for s in chosen)
        while remaining >= unit:
            open_ = [s for s in chosen if s.qty + unit <= cap(s)]
            if not open_:
                break
            w = [s.metrics[weight_key] for s in open_]
            if not any(w):
                w = [1] * len(open_)
            tw = _sum(w)
            units = remaining // unit
            progressed = 0
            for s, x in zip(open_, w):
                sh = min(math.floor(units * x / tw) * unit, cap(s) - s.qty)
                s.qty += sh
                progressed += sh
            remaining -= progressed
            if not progressed:
                for s in sorted(open_, key=lambda x: x.rank):
                    if remaining < unit:
                        break
                    s.qty += unit
                    remaining -= unit
        if remaining and rem_policy == "1위가산":
            # 순위 높은 극장부터 최대수량 안에서 더함
            got, added = [], 0
            for s in chosen:
                if not remaining:
                    break
                add = min(remaining, cap(s) - s.qty)
                if not add > 0:
                    continue
                s.qty += add
                remaining -= add
                added += add
                got.append(s.name)
            if added:
                warnings.append(f"남은 {added}개를 {', '.join(got)}에 더함")
            if remaining:
                warnings.append(f"남은 {remaining}개 미배분 (최대수량)")
        elif remaining:
            warnings.append(f"남은 {remaining}개 미배분")
    return done(pool, chosen, len(eligible), with_sales, n_raw, n, mode, weight_key, plan_sites, sales_showing, n_sales)


def _site_key(r: dict) -> str:
    if r.get("ok", True) is False:
        return f"ERR:{r.get('error')}"
    return ",".join(sorted(s["SiteCode"] for s in r["sites"]))


def find_questions(event: dict, theaters: list[dict], sales: list[dict], rules: dict,
                   plan: list[dict] | None = None, override: dict | None = None, extra: dict | None = None) -> dict:
    """질문 판정: 항목마다 다른 선택지로 다시 계산해 고른 극장이 달라지면 질문 대상. 앱 findQuestions 와 같음.

    반환 {"base": allocate 결과, "ask": [항목], "auto": [항목]}
    항목 = {"key", "current", "options": [{"value", "result", "added", "removed"}]} (added/removed = 극장 이름)
    """
    base = allocate(event, theaters, sales, rules, plan, override, extra)
    asking = set(ask_keys(rules))

    def names(r):
        return {} if r.get("ok", True) is False else {s["SiteCode"]: s["Title"] for s in r["sites"]}

    base_names = names(base)
    ask, auto = [], []
    for k in Q_KEYS:
        cur = base["choices"][k]
        options = []
        for value in Q_OPTIONS[k]:
            if value == cur:
                result = base
            else:
                try:
                    result = allocate(event, theaters, sales, rules, plan, {**base["choices"], k: value}, extra)
                except Exception as e:  # noqa: BLE001 (앱 simulate 처럼 오류도 하나의 결과로 비교)
                    result = {"ok": False, "error": f"{type(e).__name__}: {e}"}
            n = names(result)
            options.append({
                "value": value, "result": result,
                "added": [nm for c, nm in n.items() if c not in base_names],
                "removed": [nm for c, nm in base_names.items() if c not in n],
            })
        if not any(_site_key(o["result"]) != _site_key(base) for o in options):
            continue
        (ask if k in asking else auto).append({"key": k, "current": cur, "options": options})
    return {"base": base, "ask": ask, "auto": auto}


def encode_alloc_q(sales_ref: str, plan_ref: str, choices: dict, ask: list[str], auto: list[str],
                   answered: dict | None = None) -> str:
    """Events.AllocQuestions 값. 앱 encodeAllocQ 와 같은 문자열 (키 순서 고정)"""
    return json.dumps({
        "v": 1, "sales": sales_ref or "", "plan": plan_ref or "",
        "choices": {k: choices[k] for k in Q_KEYS}, "ask": list(ask), "auto": list(auto),
        "answered": answered or {},
    }, ensure_ascii=False, separators=(",", ":"))
