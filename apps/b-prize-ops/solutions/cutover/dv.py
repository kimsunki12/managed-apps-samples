"""CDX Dataverse 도우미: python -X utf8 dv.py get <path> | patchfile <compId> <localFile> | post <path> <jsonFile> | patch <path> <jsonFile> | publish"""
import json, subprocess, sys, urllib.request, urllib.error, os

ORG = "https://contoso-org1.crm.dynamics.com"
BOT = "<ID_036>"
here = os.path.dirname(os.path.abspath(__file__))
tok = subprocess.run([sys.executable, "-X", "utf8", os.path.join(here, "pp_token.py"), ORG + "/.default"],
                     capture_output=True, text=True, check=True).stdout


def call(method, path, body=None, headers=None):
    h = {"Authorization": "Bearer " + tok, "Accept": "application/json", "OData-Version": "4.0", "OData-MaxVersion": "4.0"}
    h.update(headers or {})
    req = urllib.request.Request(ORG + "/api/data/v9.2/" + path, data=body, method=method, headers=h)
    try:
        r = urllib.request.urlopen(req)
        t = r.read()
        return r.status, (json.loads(t) if t and t[:1] in b"{[" else t.decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:800]


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "get":
        s, r = call("GET", sys.argv[2])
        print(s); print(json.dumps(r, ensure_ascii=False, indent=1))
    elif cmd == "patchfile":
        data = open(sys.argv[3], "rb").read()
        s, r = call("PATCH", f"botcomponents({sys.argv[2]})/filedata", data,
                    {"Content-Type": "application/octet-stream", "x-ms-file-name": os.path.basename(sys.argv[3])})
        print(s, r)
    elif cmd in ("post", "patch"):
        body = open(sys.argv[3], "rb").read()
        s, r = call(cmd.upper(), sys.argv[2], body, {"Content-Type": "application/json; charset=utf-8", "Prefer": "return=representation"})
        print(s); print(json.dumps(r, ensure_ascii=False)[:600] if not isinstance(r, str) else r)
    elif cmd == "publish":
        s, r = call("POST", f"bots({BOT})/Microsoft.Dynamics.CRM.PvaPublish", b"{}", {"Content-Type": "application/json"})
        print(s, str(r)[:400])
