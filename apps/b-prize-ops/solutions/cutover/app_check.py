# 9341 Edge 의 내 창(sp_tid.txt)에서 Fabrikam 현장경품 앱을 열고 화면 글자와 스크린샷을 받는다.
# 사용: python -X utf8 app_check.py open | text [n] | shot <path> | click <정규식>
import os, sys, time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fabrikam_video"))
import cdp  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
APP = "<APP_ID_CDX>"
URL = f"https://play.managedapps.cloud.microsoft/apps/{APP}"


def page():
    return cdp.Tab(open(os.path.join(HERE, "sp_tid.txt")).read().strip())


class Frame(cdp.Tab):
    def __init__(s, target):
        s.ws = cdp.websocket.create_connection(target["webSocketDebuggerUrl"], timeout=90, suppress_origin=True)
        s.n = cdp.itertools.count(1)


def frame():
    key = "apps-" + APP.replace("-", "")
    for t in cdp.targets():
        if t.get("type") == "iframe" and key in t.get("url", ""):
            return Frame(t)
    return None


cmd = sys.argv[1]
if cmd == "open":
    p = page()
    p.call("Page.navigate", url=URL)
    time.sleep(int(sys.argv[2]) if len(sys.argv) > 2 else 25)
    print(p.js("location.href"))
    print("frame", bool(frame()))
elif cmd == "text":
    page().call("Page.setWebLifecycleState", state="active")
    f = frame()
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 2500
    print(f.js(f"document.body ? document.body.innerText.slice(0,{n}) : '(no body)'") if f else "no frame")
    if f:
        print("iframes in frame:", f.js("JSON.stringify([...document.querySelectorAll('iframe')].map(x=>x.src.slice(0,100)))"))
elif cmd == "shot":
    page().shot(sys.argv[2])
    print("saved")
elif cmd == "click":
    f = frame()
    print(f.click_text(sys.argv[2]))
    time.sleep(4)
