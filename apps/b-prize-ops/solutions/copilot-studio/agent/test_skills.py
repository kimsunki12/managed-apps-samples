"""스킬 스크립트 로컬 검증: SharePoint 커넥터 응답 모양({"Value":..}, {"value":[..]})으로 넣어도 엔진과 같은 결과가 나오는지."""
import json
import os
import subprocess
import sys
import tempfile

A = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(A, "..", "engine"))
import master_data as md  # noqa: E402
from allocate import allocate  # noqa: E402

ok = True


def check(name, cond):
    global ok
    ok &= bool(cond)
    print(("PASS " if cond else "FAIL ") + name)


def sp(item):  # 선택 필드를 커넥터처럼 감싼다
    return {k: ({"Id": 0, "Value": v} if k in ("SalesTeam", "EventOp", "EventType") else v) for k, v in item.items()}


tmp = tempfile.mkdtemp()
p = lambda n: os.path.join(tmp, n)  # noqa: E731
event = {"Id": 1, "Title": "[군체] OT", "EventType": "전사대상", "MovieTitle": "군체", "Quantity": 3000,
         "StartDate": "2026-10-15", "EndDate": "2026-10-21", "PrizeName": "오리지널 티켓", "UntilExhausted": True,
         "PrizeDesc": "군체 오리지널 티켓 1종", "CustomerNotice": "관람 고객 대상 선착순 증정, 소진 시 종료",
         "RemainingItem": {"Value": "자체 폐기"}, "Shipper": "한진택배 / 김혜진 010-1234-5678", "COSEventNo": "MOCK-1"}
json.dump(sp(event), open(p("event.json"), "w", encoding="utf-8"), ensure_ascii=False)
json.dump({"value": [sp(t) for t in md.theaters()]}, open(p("theaters.json"), "w", encoding="utf-8"), ensure_ascii=False)
json.dump({"value": [dict(r, RuleGroup={"Value": r["RuleGroup"]}) for r in md.rules_rows()]},
          open(p("rules.json"), "w", encoding="utf-8"), ensure_ascii=False)
open(p("sales.csv"), "w", encoding="utf-8-sig").write("\ufeff" + open(os.path.join(A, "..", "engine", "ticketsales.csv"), encoding="utf-8-sig").read())  # BOM 중복 상황 재현

run = os.path.join(A, "skills", "fabrikam-allocation", "scripts", "run_allocation.py")
env = dict(os.environ, PYTHONIOENCODING="utf-8")
r = subprocess.run([sys.executable, run, "--event", p("event.json"), "--theaters", p("theaters.json"), "--rules",
                    p("rules.json"), "--sales", p("sales.csv"), "--out", p("result.json")], capture_output=True, text=True,
                   encoding="utf-8", env=env)
print(r.stdout.strip(), r.stderr.strip())
res = json.load(open(p("result.json"), encoding="utf-8"))
ref = allocate(event, md.theaters(), md.sales(), md.rules())
check("runner 성공", r.returncode == 0 and res["ok"])
check("엔진 직접 실행과 동일 (사이트·수량)", [(s["SiteCode"], s["DraftQty"]) for s in res["sites"]] ==
      [(s["SiteCode"], s["DraftQty"]) for s in ref["sites"]])
check("합계 3000", res["total"] == 3000)

bad = dict(json.load(open(p("rules.json"), encoding="utf-8")))
bad["value"] = [x for x in bad["value"] if x["Title"] != "ALLOC_UNIT"]
json.dump(bad, open(p("rules_bad.json"), "w", encoding="utf-8"), ensure_ascii=False)
r2 = subprocess.run([sys.executable, run, "--event", p("event.json"), "--theaters", p("theaters.json"), "--rules",
                     p("rules_bad.json"), "--sales", p("sales.csv"), "--out", p("r2.json")], capture_output=True,
                    text=True, encoding="utf-8", env=env)
check("규칙 누락 → 오류 종료 + 메시지", r2.returncode == 1 and "ALLOC_UNIT" in json.load(open(p("r2.json"), encoding="utf-8"))["error"])

# --- SharePoint MCP(Graph) 모양 ---
def graph(i, f):
    return {"id": str(i), "webUrl": f"https://x/{i}", "fields": dict(f, **{"@odata.etag": "e"})}


ev_g = graph(1, dict(event, StartDate="2026-10-14T15:00:00Z", EndDate="2026-10-20T15:00:00Z", Quantity=3000.0))
wrapped = [{"type": "text", "text": "ReferenceId: turn6doc1\n" + json.dumps(ev_g, ensure_ascii=False)}]
json.dump(wrapped, open(p("event_g.json"), "w", encoding="utf-8"), ensure_ascii=False)
th = md.theaters()
json.dump({"value": [graph(i + 1, t) for i, t in enumerate(th[:100])], "nextPageCursor": "c1"},
          open(p("th_p1.json"), "w", encoding="utf-8"), ensure_ascii=False)
json.dump({"value": [graph(i + 101, t) for i, t in enumerate(th[100:])]}, open(p("th_p2.json"), "w", encoding="utf-8"),
          ensure_ascii=False)
json.dump({"value": [graph(i + 1, r) for i, r in enumerate(md.rules_rows())]}, open(p("rules_g.json"), "w", encoding="utf-8"),
          ensure_ascii=False)
sys.path.insert(0, os.path.join(A, "common"))
import sp_items  # noqa: E402
ne = sp_items.load_obj(json.load(open(p("event_g.json"), encoding="utf-8")))[0]
check("MCP 텍스트 래퍼 + Z 날짜 → KST 날짜", ne.get("StartDate") == "2026-10-15" and ne.get("ID") == 1)
check("Graph 하이퍼링크 평탄화", sp_items.normalize({"id": "1", "fields": {"U": {"Url": "u", "Description": "d"}}}).get("U") == "u")
merged, cur = sp_items.load_files([p("th_p1.json"), p("th_p2.json")])
check("페이지 병합", len(merged) == len(th) and cur is None)
_, cur1 = sp_items.load_files([p("th_p1.json")])
check("nextPageCursor 감지", cur1 == "c1")

cli = os.path.join(A, "common", "sp_items.py")
subprocess.run([sys.executable, cli, p("th_p*.json"), "--out", p("theaters_g.json")], capture_output=True, text=True,
               encoding="utf-8", env=env)
r3 = subprocess.run([sys.executable, run, "--event", p("event_g.json"), "--theaters", p("theaters_g.json"), "--rules",
                     p("rules_g.json"), "--sales", p("sales.csv"), "--out", p("r3.json")], capture_output=True, text=True,
                    encoding="utf-8", env=env)
print(r3.stdout.strip(), r3.stderr.strip())
res3 = json.load(open(p("r3.json"), encoding="utf-8")) if os.path.exists(p("r3.json")) else {}
check("Graph 모양 입력도 동일 결과", r3.returncode == 0 and [(s["SiteCode"], s["DraftQty"]) for s in res3.get("sites", [])] ==
      [(s["SiteCode"], s["DraftQty"]) for s in ref["sites"]])

c = subprocess.run([sys.executable, cli, p("th_p1.json"), p("th_p2.json"), "--count"], capture_output=True, text=True,
                   encoding="utf-8", env=env)
check("CLI --count", c.stdout.strip().splitlines()[-1].strip().endswith(str(len(th))) if c.stdout.strip() else False)
code0 = th[0]["Title"]
c2 = subprocess.run([sys.executable, cli, p("th_p1.json"), "--where", f"Title={code0}", "--select", "Title"],
                    capture_output=True, text=True, encoding="utf-8", env=env)
try:
    got = json.loads(c2.stdout)
except Exception:
    got = None
check("CLI --where/--select", isinstance(got, list) and len(got) >= 1 and got[0].get("Title") == code0)
print("ALL PASS" if ok else "SOME FAILED")
sys.exit(0 if ok else 1)
