# nested app frame helper: python app2.py text [n] | click <regex> | eval <js> | shot <path>
import sys, time, json
sys.path.insert(0, r"..\fabrikam_video")
import cdp
class F(cdp.Tab):
    def __init__(s,t):
        s.ws=cdp.websocket.create_connection(t["webSocketDebuggerUrl"],timeout=90,suppress_origin=True); s.n=cdp.itertools.count(1)
def fr():
    for t in cdp.targets():
        if t.get("type")=="iframe" and "apps-cb18e124" in t.get("url","").replace("<APP_ID_CDX>","cb18e124"):
            return F(t)
D = "document.querySelector('iframe').contentDocument"
cmd = sys.argv[1]
f = fr()
if cmd == "text":
    n = int(sys.argv[2]) if len(sys.argv)>2 else 3000
    print(f.js(f"{D}.body.innerText.slice(0,{n})"))
elif cmd == "click":
    rx = json.dumps(sys.argv[2])
    js = f"""(()=>{{const d={D};const r=new RegExp({rx});
    const els=[...d.querySelectorAll('button,a,[role=button],[role=tab],td,div,span,li')].filter(e=>e.offsetParent!==null&&r.test((e.innerText||'').trim()));
    els.sort((a,b)=>(a.innerText||'').length-(b.innerText||'').length);
    const e=els[0]; if(!e) return 'none'; e.scrollIntoView({{block:'center'}}); e.click(); return 'ok '+e.tagName+' '+(e.innerText||'').trim().slice(0,60);}})()"""
    print(f.js(js)); time.sleep(float(sys.argv[3]) if len(sys.argv)>3 else 3)
elif cmd == "eval":
    print(f.js(sys.argv[2].replace("$D", D)))
