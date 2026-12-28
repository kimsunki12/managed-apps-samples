"""E2E 테스트 도우미 (Graph). az login 필요.
  python e2e.py status            # 리스트 현황
  python e2e.py insert 1 [2 3 4]  # 테스트 메일 넣기 (insert_test_mails.js 의 메일 번호)
  python e2e.py set-status {이벤트ID} {상태}   # 실무자 단계 대신 상태 변경
"""
import datetime
import json
import re
import subprocess
import sys
import urllib.request

SITE = "contoso.sharepoint.com:/teams/Contoso_Demo"
G = "https://graph.microsoft.com/v1.0"
JS = __file__.replace("e2e.py", "insert_test_mails.js")


def token():
    return subprocess.run("az account get-access-token --resource https://graph.microsoft.com --query accessToken -o tsv",
                          shell=True, capture_output=True, text=True).stdout.strip()


T = token()


def call(url, method="GET", body=None):
    req = urllib.request.Request(url if url.startswith("http") else G + url, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": "Bearer " + T, "Content-Type": "application/json",
                                          "Prefer": "HonorNonIndexedQueriesWarningMayFailRandomly"})
    try:
        with urllib.request.urlopen(req) as r:
            t = r.read()
            return json.loads(t) if t else {}
    except urllib.error.HTTPError as e:
        sys.exit(f"HTTP {e.code} {e.read().decode()[:500]}")


SID = call(f"/sites/{SITE}")["id"]
LISTS = {x["displayName"]: x["id"] for x in call(f"/sites/{SID}/lists?$select=displayName,id")["value"]}


def items(name, top=200):
    out, url = [], f"/sites/{SID}/lists/{LISTS[name]}/items?$expand=fields&$top={top}"
    while url:
        r = call(url)
        out += [x["fields"] for x in r["value"]]
        url = r.get("@odata.nextLink")
    return out


def mails():
    src = open(JS, encoding="utf-8").read()
    out = []
    for m in re.finditer(r'Title: "(.*?)",\s*Sender: "(.*?)", Body:\s*`(.*?)`', src, re.S):
        out.append({"Title": m[1], "Sender": m[2], "Body": m[3]})
    return out


def status():
    for f in items("IntakeMails"):
        print(f"MAIL {f['id']:>3} | {f.get('ProcessStatus',''):6} | {f.get('Title','')[:40]} | {(f.get('ProcessNote') or '')[:80]}")
    for f in items("Events"):
        print(f"EVT  {f['id']:>3} | {f.get('Status',''):8} | {f.get('MovieTitle','')} | {f.get('PrizeName','')} | Q={f.get('Quantity')} | "
              f"{f.get('StartDate','')}~{f.get('EndDate','')} | COS={f.get('COSEventNo','') or ''} | miss={f.get('MissingFields','') or ''} | err={f.get('LastError','') or ''}")
    es = items("EventSites")
    if es:
        by = {}
        for s in es:
            by.setdefault(s.get("EventId"), []).append(s)
        for k, v in by.items():
            print(f"SITES ev={k}: {len(v)}곳, Draft합={sum(float(x.get('DraftQty') or 0) for x in v):.0f}, Final합={sum(float(x.get('FinalQty') or 0) for x in v):.0f}")
    for f in items("ActivityLog")[-15:]:
        print(f"LOG  ev={f.get('EventId','')} | {f.get('Title','')} | {f.get('FromStatus','')}→{f.get('ToStatus','')} | {(f.get('Detail') or '')[:80]}")


def insert(nums):
    ms = mails()
    stamp = datetime.datetime.now().strftime("%H%M%S")
    for n in nums:
        m = dict(ms[n - 1], MessageId=f"TEST-{stamp}-{n}", ReceivedAt=datetime.datetime.utcnow().strftime("%Y-%m-%dT%H:%M:%SZ"),
                 Mailbox="TEST", ProcessStatus="신규")
        r = call(f"/sites/{SID}/lists/{LISTS['IntakeMails']}/items", "POST", {"fields": m})
        print("추가", r["id"], m["Title"])


def set_status(eid, st):
    call(f"/sites/{SID}/lists/{LISTS['Events']}/items/{eid}/fields", "PATCH", {"Status": st})
    print("OK", eid, st)


if __name__ == "__main__":
    c = sys.argv[1] if len(sys.argv) > 1 else "status"
    if c == "status":
        status()
    elif c == "insert":
        insert([int(x) for x in sys.argv[2:]] or [1, 2, 3, 4])
    elif c == "set-status":
        set_status(sys.argv[2], sys.argv[3])

