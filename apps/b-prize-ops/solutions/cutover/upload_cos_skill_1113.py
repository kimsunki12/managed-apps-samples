"""COS 스킬 SKILL.md 한 파일만 CDX 에이전트에 반영하고 게시한다 (11/13 사번→월드ID 문구)."""
import os, sys, hashlib
sys.argv = [sys.argv[0], "--dry"]  # upload_skills 모듈의 dry 경로를 피하려고 직접 구현
here = os.path.dirname(os.path.abspath(__file__))
import importlib.util, json, subprocess, urllib.request, urllib.error
ORG = "https://contoso-org1.crm.dynamics.com"; BOT = "<ID_036>"
SID = "<ID_060>"
P = os.path.join(here, "..", "agent", "skills", "fabrikam-cos-register", "SKILL.md")
BK = os.path.join(here, "backup_skills_1113"); os.makedirs(BK, exist_ok=True)
tok = subprocess.run([sys.executable, "-X", "utf8", os.path.join(here, "pp_token.py"), ORG + "/.default"], capture_output=True, text=True, check=True).stdout
def call(m, path, body=None, h=None, raw=False):
    hh = {"Authorization": "Bearer " + tok, "Accept": "application/json", "OData-Version": "4.0", "OData-MaxVersion": "4.0"}; hh.update(h or {})
    try:
        r = urllib.request.urlopen(urllib.request.Request(ORG + "/api/data/v9.2/" + path, data=body, method=m, headers=hh)); t = r.read()
        return r.status, (t if raw else (json.loads(t) if t and t[:1] in b"{[" else t))
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:500]
s, r = call("GET", f"botcomponents?$filter=componenttype%20eq%2014%20and%20_parentbotcomponentid_value%20eq%20{SID}&$select=botcomponentid,name")
assert s == 200, r
cid = [c["botcomponentid"] for c in r["value"] if c["name"] == "./SKILL.md"]
assert len(cid) == 1, r["value"]; cid = cid[0]
s, old = call("GET", f"botcomponents({cid})/filedata/$value", raw=True); assert s == 200, old
bk = os.path.join(BK, "fabrikam-cos-register__SKILL.md")
if not os.path.exists(bk): open(bk, "wb").write(old)
print("backup", len(old), "bytes, 사번 in old:", "사번".encode() in old)
new = open(P, "rb").read()
s, res = call("PATCH", f"botcomponents({cid})/filedata", new, {"Content-Type": "application/octet-stream", "x-ms-file-name": "SKILL.md"})
print("upload", s); assert s in (200, 204), res
s, chk = call("GET", f"botcomponents({cid})/filedata/$value", raw=True)
print("verify same:", hashlib.sha256(chk).hexdigest() == hashlib.sha256(new).hexdigest(), "사번 in new:", "사번".encode() in chk)
s, res = call("POST", f"bots({BOT})/Microsoft.Dynamics.CRM.PvaPublish", b"{}", {"Content-Type": "application/json"})
print("publish", s)
s, b = call("GET", f"bots({BOT})?$select=publishedon"); print("publishedon", b.get("publishedon") if isinstance(b, dict) else b)
