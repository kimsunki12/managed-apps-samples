"""MSX 에서 계정 식별자(accountid GUID · TPID)를 조회한다.

폴더 이름에 쓸 값을 확정하기 위한 조회다.
  - accountid  : 회사를 가르는 열쇠 (GUID 36자)
  - msp_mstopparentid : TPID — 그룹 단위. 계열사가 공유한다

실행 전 az 토큰이 필요하다.
  az account get-access-token --resource https://<msx-org>.crm.dynamics.com \
     --tenant <TENANT_ID>
"""

import json
import os
import sys
import urllib.parse
import urllib.request

BASE = "https://<msx-org>.crm.dynamics.com/api/data/v9.2/"
TOKEN = os.environ.get("MSXTOKEN")

# 저장소에 폴더가 필요한 계정. VOC 30건에 등장한 이름 그대로.
TARGETS = [
    "CustomerA", "CustomerB", "CustomerC", "CustomerD", "CustomerE",
    "CustomerF", "CustomerG", "CustomerH",
]


def get(path):
    req = urllib.request.Request(BASE + path, headers={
        "Authorization": "Bearer " + TOKEN,
        "Accept": "application/json",
        "OData-MaxVersion": "4.0",
        "OData-Version": "4.0",
        "Prefer": "odata.maxpagesize=300",
    })
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:400]
        raise RuntimeError(f"{e.code} {body}") from None


def search(term):
    q = ("accounts?$select=accountid,name,accountnumber,msp_mstopparentid,statecode"
         "&$filter=contains(name,'%s')&$top=50" % term)
    return get(urllib.parse.quote(q, safe="?&=$,'()"))["value"]


def main():
    if not TOKEN:
        print("MSXTOKEN 없음")
        sys.exit(1)
    out = {}
    for t in TARGETS:
        try:
            rows = search(t)
        except Exception as e:
            print(f"[{t}] 실패: {e}")
            continue
        out[t] = rows
        print(f"\n===== {t}  ({len(rows)}건)")
        for r in rows[:20]:
            state = "" if r.get("statecode") == 0 else "  [비활성]"
            print(f"  {r['accountid']}  TPID={str(r.get('msp_mstopparentid')):>10s}  "
                  f"{r['name']}{state}")
    with open(r'<TEMP_DIR>\msx_accounts.json', 'w',
              encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
