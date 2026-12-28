"""SharePoint 도구 응답 → 평평한 항목 배열 (조회·필터는 여기서만 한다).

SharePoint MCP 의 listListItems 는 필터가 없어서 리스트 전체를 읽은 뒤 샌드박스에서 거른다.
지원하는 응답 모양:
  - SharePoint MCP (Graph): {"value":[{"id":"3","webUrl":..,"fields":{...}}], "nextPageCursor":..}
    MCP 결과 래퍼({"content":[{"type":"text","text":"<JSON>"}]}) 나 앞뒤에 글자가 붙은 텍스트도 허용
  - SharePoint 커넥터: {"value":[{"ID":3, "SalesTeam":{"Value":"영남"}, ...}]}

사용법:
  python sp_items.py page1.json [page2.json ...] [--where 키=값] [--where 키!=값] [--where 키>숫자]
                     [--sort 키 | --sort -키] [--top N] [--select a,b] [--unique 키] [--out items.json] [--count]
  - 여러 페이지 파일을 한꺼번에 넣으면 합친다 (nextPageCursor 로 읽은 페이지들).
  - 여러 값 컬럼(예: DeptMembers.Departments)은 --where 키=값 이 "값을 포함" 으로 동작한다.
  - --unique 키: 거른 결과에 같은 키 값이 2건 이상이면 오류로 멈춘다.
    규칙은 부서별로 두 벌이므로 AllocationRules 는 --where Department=<부서> --unique Title 로 읽는다.
  - 날짜/시간(UTC "…Z")은 --tz 시간대(기본 9 = KST)로 바꾼다. 자정이면 날짜만("2026-10-15") 남긴다.
  - 이벤트 연결은 숫자 컬럼 "EventId" 를 쓴다 (조회 컬럼 Event 는 MCP 로 저장되지 않음). 사람 컬럼은 "AssigneeLookupId" 로 온다.
"""
import argparse
import glob
import json
import re
import sys
from datetime import datetime, timedelta, timezone

_ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")


def _parse_text(text):
    text = text.lstrip("\ufeff").strip()
    try:
        return json.loads(text)
    except ValueError:
        pass
    dec = json.JSONDecoder()
    best = None
    for m in re.finditer(r"[\[{]", text):
        try:
            obj, end = dec.raw_decode(text, m.start())
        except ValueError:
            continue
        if best is None or end - m.start() > best[1]:
            best = (obj, end - m.start())
    if best is None:
        raise ValueError("응답에서 JSON 을 찾지 못했습니다")
    return best[0]


def _find_items(obj):
    """응답 객체에서 항목 목록을 찾는다. → (list, nextPageCursor)"""
    if isinstance(obj, str):
        return _find_items(_parse_text(obj))
    if isinstance(obj, list):
        if obj and all(isinstance(x, dict) and x.get("type") == "text" and "text" in x for x in obj):
            items, cur = [], None
            for x in obj:
                i, c = _find_items(x["text"])
                items += i
                cur = cur or c
            return items, cur
        return obj, None
    if isinstance(obj, dict):
        cur = obj.get("nextPageCursor") or obj.get("@odata.nextLink")
        for k in ("value", "items", "listItems"):
            if isinstance(obj.get(k), list):
                return obj[k], cur
        for k in ("content", "result", "text", "body"):
            if k in obj:
                try:
                    items, c = _find_items(obj[k])
                    return items, cur or c
                except ValueError:
                    pass
        if "fields" in obj or "ID" in obj or "Id" in obj or "id" in obj:
            return [obj], cur
    raise ValueError("응답에서 항목 목록을 찾지 못했습니다")


def _local(v, tz):
    if isinstance(v, str) and _ISO_Z.match(v):
        t = datetime.strptime(v[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
        t = t.astimezone(timezone(timedelta(hours=tz)))
        return t.strftime("%Y-%m-%d") if (t.hour, t.minute, t.second) == (0, 0, 0) else t.isoformat()
    return v


def normalize(item, tz=9):
    if isinstance(item.get("fields"), dict):
        out = {}
        for k, v in item["fields"].items():
            if k.startswith("@odata"):
                continue
            if isinstance(v, dict) and "Url" in v:  # 하이퍼링크 컬럼
                v = v["Url"]
            out[k] = v
        iid = item.get("id", out.get("id"))
        if iid is not None and str(iid).isdigit():
            out["ID"] = int(iid)
        if item.get("webUrl"):
            out["webUrl"] = item["webUrl"]
    else:
        out = {}
        for k, v in item.items():
            if isinstance(v, dict) and "Value" in v:
                v = v["Value"]
            elif isinstance(v, list):  # 커넥터의 여러 값 선택 컬럼: [{"Value": "IMC"}, ...]
                v = [x["Value"] if isinstance(x, dict) and "Value" in x else x for x in v]
            out[k] = v
        if "ID" not in out and str(out.get("Id", out.get("id", ""))).isdigit():
            out["ID"] = int(out.get("Id", out.get("id")))
    return {k: _local(v, tz) for k, v in out.items()}


def load_obj(obj, tz=9):
    items, _ = _find_items(obj)
    return [normalize(x, tz) for x in items]


def load_files(paths, tz=9):
    out, cursor = [], None
    for p in paths:
        with open(p, encoding="utf-8-sig") as f:
            items, cursor = _find_items(f.read())
        out += [normalize(x, tz) for x in items]
    return out, cursor


def _num(x):
    if isinstance(x, bool):
        return None
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def _match(item, cond):
    m = re.match(r"^([^!=<>]+)(!=|>=|<=|=|>|<)(.*)$", cond)
    if not m:
        sys.exit(f"ERROR --where 형식 오류: {cond}")
    k, op, want = m.groups()
    have = item.get(k)
    if isinstance(have, list):  # 여러 값 컬럼: = 는 포함, != 는 미포함
        if op not in ("=", "!="):
            return False
        hit = any(_match({k: x}, f"{k}={want}") for x in have)
        return hit if op == "=" else not hit
    if isinstance(have, bool):
        have = str(have).lower()
    hn, wn = _num(have), _num(want)
    if op in (">", "<", ">=", "<="):
        if hn is None or wn is None:
            return False
        return {">": hn > wn, "<": hn < wn, ">=": hn >= wn, "<=": hn <= wn}[op]
    eq = (hn == wn) if (hn is not None and wn is not None) else (str("" if have is None else have) == want)
    return eq if op == "=" else not eq


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("files", nargs="+")
    ap.add_argument("--where", action="append", default=[])
    ap.add_argument("--sort")
    ap.add_argument("--top", type=int)
    ap.add_argument("--select")
    ap.add_argument("--unique")
    ap.add_argument("--out")
    ap.add_argument("--count", action="store_true")
    ap.add_argument("--tz", type=float, default=9)
    a = ap.parse_args()

    files = sorted({f for pat in a.files for f in (glob.glob(pat) or [pat])})
    items, cursor = load_files(files, a.tz)
    items = [x for x in items if all(_match(x, c) for c in a.where)]
    if a.unique:
        seen, dup = set(), []
        for x in items:
            v = str(x.get(a.unique) or "")
            if v in seen and v not in dup:
                dup.append(v)
            seen.add(v)
        if dup:
            sys.exit(f"ERROR {a.unique} 가 같은 항목이 2건 이상입니다: {', '.join(dup[:5])}"
                     " (AllocationRules 라면 --where Department=<부서> 조건을 붙이세요)")
    if a.sort:
        key, rev = a.sort.lstrip("-"), a.sort.startswith("-")
        items.sort(key=lambda x: (_num(x.get(key)) is None, _num(x.get(key)) or 0, str(x.get(key) or "")), reverse=rev)
    if a.top:
        items = items[: a.top]
    if a.select:
        cols = a.select.split(",")
        items = [{c: x.get(c) for c in cols} for x in items]
    if cursor:
        print(f"WARN 마지막 파일에 nextPageCursor 가 있습니다. 다음 페이지를 더 읽어야 합니다: {cursor}", file=sys.stderr)
    if a.count:
        print(len(items))
        return
    text = json.dumps(items, ensure_ascii=False, indent=1)
    if a.out:
        with open(a.out, "w", encoding="utf-8") as f:
            f.write(text)
        print(f"OK {len(items)}건 → {a.out}")
    else:
        print(text)


if __name__ == "__main__":
    main()
