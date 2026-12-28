# 9341 Edge 새 창(Contoso_Demo 사이트)에서 SharePoint 콘솔 스크립트를 실행하고 콘솔 출력을 모아 받는다.
# 사용: python -X utf8 sp_run.py open | whoami | backup | run <script.js> | eval <js>
import json, os, sys, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fabrikam_video"))
import cdp  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
TID = os.path.join(HERE, "sp_tid.txt")
SITE = "https://contosocdx.sharepoint.com/sites/Contoso_Demo"

CAPTURE = r"""(()=>{window.__log=[];if(!window.__cap){window.__cap=1;const o={};for(const k of ['log','warn','error','info']){o[k]=console[k];
console[k]=(...a)=>{try{window.__log.push(k[0].toUpperCase()+' '+a.filter(x=>!(typeof x==='string'&&x.startsWith('color:'))).map(x=>typeof x==='string'?x:(x&&x.message)?x.message:JSON.stringify(x)).join(' '))}catch(e){};o[k].apply(console,a)}}}
window.confirm=()=>false;window.prompt=()=>null;return 'cap'})()"""


def tab():
    tid = open(TID).read().strip()
    t = cdp.Tab(tid)
    t.ws.settimeout(1800)
    # 숨겨진 탭은 Edge가 얼려서 fetch·타이머가 멈춘다. 연결할 때마다 깨운다.
    t.call("Page.bringToFront")
    t.call("Page.setWebLifecycleState", state="active")
    t.call("Emulation.setFocusEmulationEnabled", enabled=True)
    return t


def main():
    cmd = sys.argv[1]
    if cmd == "open":
        tid = cdp.new_window(SITE)
        open(TID, "w").write(tid)
        print("opened", tid[:8])
        return
    t = tab()
    if cmd == "whoami":
        print(t.js("location.href"))
        print(t.js(f"fetch('{SITE}/_api/web/currentuser?$select=Title,Email,IsSiteAdmin',{{headers:{{Accept:'application/json;odata=nometadata'}}}}).then(r=>r.text())"))
    elif cmd == "backup":
        out = os.path.join(HERE, "backup_" + time.strftime("%m%d_%H%M"))
        os.makedirs(out, exist_ok=True)
        for lst in sys.argv[2:] or ["Events", "EventSites", "AllocationRules", "IntakeMails", "ActivityLog"]:
            js = f"""(async()=>{{const H={{Accept:'application/json;odata=nometadata'}};let u="{SITE}/_api/web/lists/getbytitle('{lst}')/items?$top=5000";const all=[];
            while(u){{const r=await (await fetch(u,{{headers:H}})).json();if(r['odata.error'])return JSON.stringify(r);all.push(...(r.value||[]));u=r['odata.nextLink']||null}}return JSON.stringify(all)}})()"""
            v = t.js(js)
            data = json.loads(v)
            json.dump(data, open(os.path.join(out, lst + ".json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
            print(lst, len(data) if isinstance(data, list) else str(data)[:200])
        print("backup ->", out)
    elif cmd == "run":
        src = open(sys.argv[2], encoding="utf-8").read()
        print(t.js(CAPTURE))
        t0 = time.time()
        r = t.js(src)
        print("eval:", r, f"({time.time() - t0:.0f}s)")
        for line in t.js("window.__log") or []:
            print(line)
    elif cmd == "eval":
        print(t.js(sys.argv[2]))


if __name__ == "__main__":
    main()
