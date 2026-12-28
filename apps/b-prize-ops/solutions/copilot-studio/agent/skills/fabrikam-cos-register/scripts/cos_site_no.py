"""배분 결과 극장(sites.json)마다 COS 극장번호(Theaters.FabrikamSiteNo)를 붙인다.

  python3 scripts/cos_site_no.py sites.json theaters_p*.json --out sites.json

- 앱 극장코드(SiteCode)로 Theaters 를 찾아 FabrikamSiteNo 를 그대로 복사한다. 앞자리 0 을 붙이거나
  SiteCode 를 대신 쓰지 않는다 (앱 코드와 COS 번호는 체계가 다르다).
- 못 찾거나 비어 있으면 FabrikamSiteNo="" 로 둔다. COS 도구가 API 를 부르지 않고 "극장번호 없는 극장 N곳" 을 돌려준다.
"""
import argparse
import glob
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from sp_items import load_files  # noqa: E402


def key(v):
    s = "" if v is None else str(v).strip()
    return s[:-2] if s.endswith(".0") and s[:-2].isdigit() else s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("sites")
    ap.add_argument("theaters", nargs="+")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    sites, _ = load_files([a.sites])
    files = sorted({f for pat in a.theaters for f in (glob.glob(pat) or [pat])})
    theaters, _ = load_files(files)
    no_by_code = {}
    for t in theaters:
        c = key(t.get("SiteCode"))
        if c:
            no_by_code[c] = key(t.get("FabrikamSiteNo"))
    missing = []
    for s in sites:
        s["FabrikamSiteNo"] = no_by_code.get(key(s.get("SiteCode")), "")
        if not s["FabrikamSiteNo"]:
            missing.append(str(s.get("Title") or s.get("SiteCode") or "?"))
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(sites, f, ensure_ascii=False, indent=1)
    print(f"극장 {len(sites)}곳 중 COS 극장번호 있음 {len(sites) - len(missing)}곳, 없음 {len(missing)}곳"
          + (f": {', '.join(missing[:10])}" + (" 외" if len(missing) > 10 else "") if missing else ""))


if __name__ == "__main__":
    main()
