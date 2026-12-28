"""메일 부서 배정과 이벤트 키 찾기 (fabrikam-mail-intake). 판단은 이 스크립트로 하고 직접 추측하지 않는다.

1) 메일 부서 정하기
   python intake_dept.py route --members deptmembers*.json --mailbox "<IntakeMails.Mailbox>" --text mail.txt
   → {"department": "콘텐츠운영|IMC|미지정", "confirm": true/false, "reason": "...", "special": [...], "matched": [...]}
   - mail.txt: 메일 제목과 본문(첨부 설명 포함)을 그대로 저장한 파일

2) 경품이 특별관용인지
   python intake_dept.py special --text "<PrizeName> <그 경품을 설명한 문장>"
   → {"special": true/false, "format": "IMAX|4DX|ULTRA 4DX|SCREENX|" , "words": [...]}

3) 이벤트 키와 같은 건 찾기 + 정정 확인 항목 만들기
   python intake_dept.py match --events events*.json --dept <부서> --movie "<MovieTitle>" --start yyyy-MM-dd \
       --prize "<PrizeName>" --mail-id <IntakeMails.ID> --received "<ReceivedAt>" --subject "<제목>" --text mail.txt \
       [--set Quantity=1500 --set EndDate=2026-10-21 ...] [--was-start yyyy-MM-dd] [--was-prize "<옛 경품명>"] [--also <이벤트ID> ...]
   → {"key", "keyChanged", "suffix", "action": "merge|create", "match": "key|also|correction|none", "eventId", "department",
      "reason", "fill": {...}, "corrections": [...], "correctionNote": "<JSON>", "correctionPending": bool, "fallback": [...], "same_day": [...]}
   - EventKey = 부서|정규화(MovieTitle)|StartDate|정규화(PrizeName). suffix 는 부서를 뺀 나머지.
   - merge 인데 keyChanged=true 면 그 건의 EventKey 를 key 로 고쳐 쓴다 (부서 없는 옛 키).
   - --also: same_day 후보 중 같은 경품으로 판단한 건(약칭·괄호 차이). 같은 키 건처럼 센다.
   - 키가 같은 건이 없어도 같은 영화·같은 경품(또는 --was-prize) 건이 있으면 새 건을 만들지 않고 그 건의 정정으로 붙인다 (match=correction).
   - 병합 시 값은 덮어쓰지 않는다. fill = 빈 컬럼에 채울 값(정보입력대기·메일수신일 때만), corrections = 담당자 확인 항목.

4) 대상영화 상품이 특별관 건의 포맷인지 (EventMovies.Excluded 정하기)
   python intake_dept.py fmt --special "<SpecialFormat>" --format "<FormatCode>" [--format "<FormatCode>" ...]
   → {"special", "rows": [{"format", "match": true/false/null, "excluded": true/false}]}
   - excluded=true 인 상품은 Excluded=true 로 만든다. SpecialFormat 이 없거나 '기타'면 match=null, 모두 excluded=false.
"""
import argparse
import glob
import json
import os
import re
import sys
import unicodedata
from datetime import date

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sp_items import load_files  # noqa: E402

DEPTS = ("콘텐츠운영", "IMC")
UNASSIGNED = "미지정"
CLOSED = "해당없음"
# 이 상태일 때만 빈 컬럼을 바로 채운다. 그 뒤 단계는 빈 값도 정정 항목으로 담당자에게 묻는다
OPEN_STATUS = ("", "메일수신", "정보입력대기")
# 정정 메일 단어. 있으면 날짜가 달라도 같은 영화·경품 건의 정정으로 본다 (없으면 담당자 확인 질문을 붙인다)
CORRECTION_WORDS = ("정정", "변경", "수정", "연기", "순연", "앞당", "당겨", "늦춰", "늦추", "미뤄", "미루", "조정", "바뀌", "바꿉",
                    "→", "->", "⇒")

# (정규화한 단어, SpecialFormat). 긴 단어부터 찾고 찾은 부분은 지운다 (ULTRA 4DX 안의 4DX 를 두 번 세지 않게)
# 가정: 단어 목록은 Fabrikam 확인 필요 (설계안 6.1)
SPECIAL_WORDS = [
    ("ultra4dx", "ULTRA 4DX"), ("울트라4dx", "ULTRA 4DX"),
    ("screenx", "SCREENX"), ("스크린x", "SCREENX"), ("스크린엑스", "SCREENX"),
    ("imax", "IMAX"), ("아이맥스", "IMAX"),
    ("4dx", "4DX"), ("포디엑스", "4DX"),
    ("특별관", ""),
]


def norm(s):
    """EventKey 정규화: 숫자·영문 소문자·한글만 남김. 앱 src/lib/deptKey.ts 의 norm() 과 같아야 한다."""
    return re.sub(r"[^0-9a-z가-힣]+", "", str(s or "").lower())


def find_special(text):
    t = norm(text)
    words, formats = [], []
    for w, fmt in SPECIAL_WORDS:
        if w in t:
            words.append(w)
            if fmt and fmt not in formats:
                formats.append(fmt)
            t = t.replace(w, "|")
    return words, formats


def _files(patterns):
    # 별표 패턴이 하나도 안 맞으면(예: 아직 없는 created_*.json) 건너뛴다. 일반 파일명은 그대로 둬서 없으면 오류.
    return sorted({f for pat in patterns
                   for f in (glob.glob(pat) or ([] if glob.has_magic(pat) else [pat]))})


def _values(v):
    if v is None:
        return []
    if isinstance(v, list):
        return [str(x.get("Value", "")) if isinstance(x, dict) else str(x) for x in v]
    return [x for x in re.split(r"[;,#\n]+", str(v)) if x]


def _active(v):
    if v is None or v == "":
        return True  # 기본값 '예'
    return str(v).strip().lower() in ("true", "1", "예", "yes", "y")


def route(a):
    members, _ = load_files(_files(a.members))
    text = ""
    if a.text:
        with open(a.text, encoding="utf-8-sig") as f:
            text = f.read()
    addrs = []
    for x in re.findall(r"[^\s;,<>\"'()]+@[^\s;,<>\"'()]+", a.mailbox or ""):
        x = x.lower().rstrip(".")
        if x not in addrs:
            addrs.append(x)

    matched = []
    for addr in addrs:
        for m in members:
            if str(m.get("MemberEmail") or "").strip().lower() != addr or not _active(m.get("IsActive")):
                continue
            depts = [d.strip() for d in _values(m.get("Departments")) if d.strip() in DEPTS]
            if depts:
                default = str(m.get("DefaultDepartment") or "").strip()
                matched.append({"email": addr, "name": m.get("Title"), "type": m.get("MemberType"),
                                "departments": depts, "default": default if default in DEPTS else ""})
    union = []
    for m in matched:
        for d in m["departments"]:
            if d not in union:
                union.append(d)
    words, formats = find_special(text)
    out = {"mailbox": a.mailbox, "addresses": addrs, "matched": matched, "special": formats or words}

    if not union:
        out.update(department=UNASSIGNED, confirm=False,
                   reason=f"메일함 주소가 부서 구성원 명단에 없음 ({', '.join(addrs) or a.mailbox or '주소 없음'})")
    elif len(union) == 1:
        out.update(department=union[0], confirm=False, reason=f"메일함 {matched[0]['email']} → {union[0]}")
    elif words:
        out.update(department="IMC", confirm=True,
                   reason=f"두 부서 메일함 + 특별관 단어({', '.join(formats or words)}) → IMC")
    else:
        default = next((m["default"] for m in matched if m["default"]), "") or "콘텐츠운영"
        out.update(department=default, confirm=True, reason=f"두 부서 메일함, 특별관 단어 없음 → 기본 부서 {default}")
    print(json.dumps(out, ensure_ascii=False, indent=1))


def special(a):
    words, formats = find_special(a.text)
    # 특별관이라는 말만 있고 포맷을 모르면 SpecialFormat 은 비우고 MissingFields 에 적는다
    fmt = formats[0] if len(formats) == 1 else ""
    print(json.dumps({"special": bool(words), "format": fmt, "formats": formats, "words": words}, ensure_ascii=False))


# 대상영화 상품 포맷이 특별관 건의 포맷인지. 앱 deptKey.ts formatMatch 와 같은 규칙 (4DX 는 ULTRA 4DX 포함)
# 가정: Fabrikam 영화상품 API 의 포맷 코드 형식을 받으면 다시 확인
def _fmt_key(s):
    k = re.sub(r"[^0-9A-Z가-힣]", "", unicodedata.normalize("NFKC", str(s or "")).upper())
    for a, b in (("스크린엑스", "SCREENX"), ("스크린X", "SCREENX"), ("아이맥스", "IMAX"), ("울트라", "ULTRA"), ("포디엑스", "4DX")):
        k = k.replace(a, b)
    return k


def format_match(code, special_fmt):
    s = _fmt_key(special_fmt)
    if s == "SX":
        s = "SCREENX"
    if not s or s == "기타":
        return None
    return s in _fmt_key(code)


def fmt(a):
    rows = []
    for f in a.format:
        m = format_match(f, a.special)
        rows.append({"format": f, "match": m, "excluded": m is False})
    print(json.dumps({"special": a.special, "rows": rows}, ensure_ascii=False))


def _dept_of(ev):
    d = str(ev.get("Department") or "").strip()
    if d:
        return d
    parts = str(ev.get("EventKey") or "").split("|")
    if len(parts) >= 4 and parts[0]:
        return parts[0]
    return "콘텐츠운영"  # 부서 컬럼 이전 건 (설계안 5.5: 기존 건은 콘텐츠운영)


def _suffix_of(ev):
    k = str(ev.get("EventKey") or "").strip()
    if not k:
        return None
    parts = k.split("|")
    return "|".join(parts[1:]) if len(parts) >= 4 else k  # 부서 없는 옛 키는 키 전체가 나머지


def _brief(ev):
    return {c: ev.get(c) for c in ("ID", "Department", "MovieTitle", "PrizeName", "StartDate", "Status", "EventKey")}


def _ids(evs):
    return ", ".join(f"{_dept_of(e)} #{e.get('ID')}" for e in sorted(evs, key=lambda e: e.get("ID") or 0))


def _parts(ev):
    """(정규화 영화, 시작일, 정규화 경품). 컬럼이 비면 EventKey 에서 읽는다."""
    k = (_suffix_of(ev) or "").split("|")
    k = k if len(k) == 3 else ["", "", ""]
    return (norm(ev.get("MovieTitle")) or k[0], str(ev.get("StartDate") or "")[:10] or k[1],
            norm(ev.get("PrizeName")) or k[2])


def _day(s):
    try:
        return date.fromisoformat(str(s or "")[:10])
    except ValueError:
        return None


def _gap(ev, start):
    a, b = _day(ev.get("StartDate")), _day(start)
    return abs((a - b).days) if a and b else 9999


def _overlap(ev, start, end):
    s1, e1 = _day(ev.get("StartDate")), _day(ev.get("EndDate") or ev.get("StartDate"))
    s2, e2 = _day(start), _day(end or start)
    return bool(s1 and e1 and s2 and e2 and max(s1, s2) <= min(e1, e2))


def _empty(v):
    return v is None or str(v).strip() == ""


def _show(v):
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return "" if v is None else str(v).strip()


def _num(v):
    try:
        return float(re.sub(r"[^0-9.\-]", "", str(v)))
    except ValueError:
        return None


def _same(field, before, after):
    if field == "Quantity":
        return _num(before) == _num(after)
    if field in ("StartDate", "EndDate"):
        return str(before)[:10] == str(after)[:10]
    b, c = norm(before), norm(after)
    if field in ("Distributor", "Shipper"):  # "(주)쇼박스" = "쇼박스"
        return b == c or bool(b and c and (b in c or c in b))
    return b == c


def _note_items(v):
    """기존 CorrectionNote(JSON 배열) 읽기. JSON 이 아닌 글이면 확인 항목 하나로 둔다."""
    if _empty(v):
        return []
    try:
        x = json.loads(v) if isinstance(v, str) else v
    except ValueError:
        return [{"ask": str(v).strip(), "status": "대기"}]
    if isinstance(x, dict):
        x = [x]
    if not isinstance(x, list):
        return [{"ask": str(v).strip(), "status": "대기"}]
    return [i for i in x if isinstance(i, dict)]


def _item_key(i):
    return (str(i.get("mailId") or ""), i.get("field") or "", str(i.get("after") or ""), i.get("ask") or "")


def _line(i):
    m = f" (메일#{i['mailId']})" if i.get("mailId") not in (None, "") else ""
    if i.get("field"):
        ask = f" · {i['ask']}" if i.get("ask") else ""
        return f"확인필요: 정정 {i['field']} {i.get('before') or '빈 값'} → {i.get('after')}{m}{ask}"
    return f"{i.get('ask')}{m}" if str(i.get("ask") or "").startswith("확인필요") else f"확인필요: {i.get('ask')}{m}"


def match(a):
    for opt, v in (("--start", a.start), ("--was-start", a.was_start)):
        if v is not None and not re.match(r"^\d{4}-\d{2}-\d{2}$", v):
            sys.exit(f"ERROR {opt} 는 yyyy-MM-dd 형식이어야 합니다: {v}")
    if a.dept not in DEPTS + (UNASSIGNED,):
        sys.exit(f"ERROR --dept 는 콘텐츠운영, IMC, 미지정 중 하나: {a.dept}")
    mail = {"MovieTitle": a.movie, "PrizeName": a.prize, "StartDate": a.start}
    for s in a.set:
        k, eq, v = s.partition("=")
        if not eq or not k.strip():
            sys.exit(f"ERROR --set 은 컬럼=값 형식이어야 합니다: {s}")
        mail[k.strip()] = v.strip()
    text = ""
    if a.text:
        with open(a.text, encoding="utf-8-sig") as f:
            text = f.read()
    words = [w for w in CORRECTION_WORDS if w in text]
    events, _ = load_files(_files(a.events))
    suffix = f"{norm(a.movie)}|{a.start}|{norm(a.prize)}"
    also = {int(x) for x in a.also}
    same = [e for e in events if _suffix_of(e) == suffix or e.get("ID") in also]
    out = {"key": f"{a.dept}|{suffix}", "suffix": suffix, "match": "none"}
    notes = []

    if a.dept != UNASSIGNED:
        hits = sorted([e for e in same if _dept_of(e) == a.dept], key=lambda e: e.get("ID") or 0)
        if hits:
            out.update(action="merge", eventId=hits[0]["ID"], department=a.dept, reason=f"같은 키 건 {a.dept} #{hits[0]['ID']}")
            if len(hits) > 1:
                notes.append(f"확인필요: 같은 키 건이 여러 개 ({_ids(hits)})")
        else:
            out.update(action="create", eventId=None, department=a.dept, reason="같은 부서에 같은 키 건 없음")
            loose = [e for e in same if _dept_of(e) == UNASSIGNED]
            if loose:
                notes.append(f"확인필요: 부서 미지정 건에 같은 건 있음 ({_ids(loose)})")
        pool = [e for e in events if _dept_of(e) == a.dept]
    else:
        # 부서 미지정 메일: 나머지 키가 같은 건을 모든 부서에서 찾는다 ('해당 없음'으로 닫힌 건은 세지 않는다)
        live = [e for e in same if e.get("Status") != CLOSED]
        closed = [e for e in same if e.get("Status") == CLOSED]
        own = sorted([e for e in live if _dept_of(e) == UNASSIGNED], key=lambda e: e.get("ID") or 0)
        if len(live) == 1:
            t = live[0]
            out.update(action="merge", eventId=t["ID"], department=_dept_of(t), reason=f"모든 부서에서 같은 건 1건: {_ids(live)}")
        elif not live:
            out.update(action="create", eventId=None, department=UNASSIGNED, reason="모든 부서에 같은 건 없음")
            if closed:
                notes.append(f"확인필요: '해당 없음'으로 닫힌 같은 건 있음 ({_ids(closed)})")
        elif own:
            # 이미 미지정 건이 있으면 같은 키를 또 만들지 않고 그 건에 붙인다
            out.update(action="merge", eventId=own[0]["ID"], department=UNASSIGNED, reason=f"같은 미지정 건 #{own[0]['ID']}")
            notes.append(f"확인필요: 여러 부서에 같은 건 있음 ({_ids(live)})")
        else:
            out.update(action="create", eventId=None, department=UNASSIGNED, reason=f"여러 부서에 같은 건 {len(live)}건")
            notes.append(f"확인필요: 여러 부서에 같은 건 있음 ({_ids(live)})")
        pool = events

    if out["action"] == "merge":
        t = next(e for e in events if e.get("ID") == out["eventId"])
        out["match"] = "key" if _suffix_of(t) == suffix else "also"
    else:
        # 정정 메일 찾기: 키(시작일·경품명)가 달라도 같은 영화 + 같은 경품(또는 --was-prize) 인 살아 있는 건
        skip = {e.get("ID") for e in same}
        mv, pz, was = norm(a.movie), norm(a.prize), norm(a.was_prize)
        cands = [e for e in events if e.get("ID") not in skip and e.get("Status") != CLOSED
                 and _parts(e)[0] == mv and _parts(e)[2] in {pz, was} - {""}]
        mine = [e for e in cands if a.dept == UNASSIGNED or _dept_of(e) == a.dept]
        if a.was_start and any(_parts(e)[1] == a.was_start for e in mine):
            mine = [e for e in mine if _parts(e)[1] == a.was_start]
        mine.sort(key=lambda e: (_gap(e, a.start), e.get("ID") or 0))
        if mine:
            t = mine[0]
            basis = []
            if a.was_start and _parts(t)[1] == a.was_start:
                basis.append(f"메일의 이전 시작일 {a.was_start}")
            if was and _parts(t)[2] == was:
                basis.append(f"메일의 이전 경품명 {a.was_prize}")
            if words:
                basis.append(f"정정 단어 {', '.join(words[:3])}")
            if _overlap(t, a.start, mail.get("EndDate")):
                basis.append("기간 겹침")
            out.update(action="merge", match="correction", eventId=t["ID"], department=_dept_of(t),
                       reason=f"같은 영화·경품 건 {_ids([t])}({t.get('StartDate')}) 의 정정: " + (" · ".join(basis) or "근거 없음 → 확인 질문"))
            if len(mine) > 1:
                out["ask"] = f"정정 대상 확인 필요: 같은 영화·경품 건 {_ids(mine)} 중 {_ids([t])} 에 붙임"
            elif not basis:
                out["ask"] = "같은 건인지 확인 필요: 별도 회차면 무시 후 새 건 등록"
        others = [e for e in cands + [e for e in same if e.get("Status") != CLOSED]
                  if a.dept != UNASSIGNED and _dept_of(e) not in (a.dept, UNASSIGNED)]
        if out["action"] == "create" and others:
            notes.append(f"확인필요: 다른 부서에 같은 영화·경품 건 있음 ({_ids({e['ID']: e for e in others}.values())})")

    if out["action"] == "create":
        out["key"] = f"{out['department']}|{suffix}"
        out["keyChanged"] = False
        t = None
    else:
        # 붙일 건의 키. 부서 없는 옛 키면 부서를 붙인 키로 고쳐 쓴다. 정정 건의 키는 담당자가 [정정 반영] 할 때 바뀐다
        t = next(e for e in events if e.get("ID") == out["eventId"])
        out["key"] = f"{_dept_of(t)}|{_suffix_of(t) or suffix}"
        out["keyChanged"] = out["key"] != str(t.get("EventKey") or "")

    def item(field=None, before=None, after=None, ask=None):
        i = {"field": field, "before": None if field is None else _show(before), "after": None if field is None else _show(after),
             "ask": ask, "mailId": int(a.mail_id) if str(a.mail_id or "").isdigit() else a.mail_id,
             "receivedAt": a.received, "subject": a.subject, "status": "대기"}
        return {k: v for k, v in i.items() if v is not None and v != ""} | ({"before": ""} if field and _empty(before) else {})

    fill, items = {}, []
    if t is not None:
        early = str(t.get("Status") or "") in OPEN_STATUS
        for k, v in mail.items():
            if _empty(v) or (k == "PrizeName" and out["match"] == "also" and not a.was_prize):
                continue  # --also 는 약칭·괄호 차이만 있는 같은 경품
            b = t.get(k)
            if _empty(b):
                if early:
                    fill[k] = v
                else:
                    items.append(item(k, b, v, out.get("ask")))
            elif not _same(k, b, v):
                items.append(item(k, b, v, out.get("ask")))
        if out.get("ask") and not any(i.get("field") for i in items):
            items.append(item(ask=out["ask"]))
    items += [item(ask=n) for n in notes]

    prev = _note_items(t.get("CorrectionNote")) if t is not None else []
    seen = {_item_key(i) for i in prev}
    new = [i for i in items if _item_key(i) not in seen]
    allitems = prev + new
    out.update(fill=fill, corrections=new, correctionNote=json.dumps(allitems, ensure_ascii=False) if allitems else "",
               correctionPending=any(i.get("status", "대기") == "대기" for i in allitems),
               fallback=[_line(i) for i in new], correctionWords=words)
    ids = {e.get("ID") for e in same}
    out["same_day"] = [_brief(e) for e in pool if e.get("StartDate") == a.start and e.get("ID") not in ids]
    print(json.dumps(out, ensure_ascii=False, indent=1))


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("route")
    r.add_argument("--members", nargs="+", required=True)
    r.add_argument("--mailbox", default="")
    r.add_argument("--text")
    s = sub.add_parser("special")
    s.add_argument("--text", required=True)
    m = sub.add_parser("match")
    m.add_argument("--events", nargs="+", required=True)
    m.add_argument("--dept", required=True)
    m.add_argument("--movie", required=True)
    m.add_argument("--start", required=True)
    m.add_argument("--prize", required=True)
    m.add_argument("--also", action="append", default=[])
    m.add_argument("--set", action="append", default=[], help="메일에서 뽑은 값 컬럼=값 (메일에 실제로 있는 값만)")
    m.add_argument("--was-start", help="메일에 적힌 이전 시작일 (정정 메일)")
    m.add_argument("--was-prize", help="메일에 적힌 이전 경품명 (정정 메일)")
    m.add_argument("--text", help="메일 제목·본문 파일 (정정 단어 찾기)")
    m.add_argument("--mail-id", default="")
    m.add_argument("--received", default="")
    m.add_argument("--subject", default="")
    f = sub.add_parser("fmt")
    f.add_argument("--special", default="", help="건의 SpecialFormat")
    f.add_argument("--format", action="append", default=[], help="EventMovies FormatCode (여러 번)")
    a = ap.parse_args()
    {"route": route, "special": special, "match": match, "fmt": fmt}[a.cmd](a)


if __name__ == "__main__":
    main()
