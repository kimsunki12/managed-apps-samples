"""스킬 파일을 CDX Copilot Studio 에이전트에 반영한다. --dry 이면 계획만 출력."""
import json, os, random, string, subprocess, sys, urllib.request, urllib.error

ORG = "https://contoso-org1.crm.dynamics.com"
BOT = "<ID_036>"
PREFIX = "cr75a_fabrikam_9t8aWJ"
here = os.path.dirname(os.path.abspath(__file__))
SK = os.path.join(here, "..", "agent", "skills")
BK = os.path.join(here, "backup_skills_1112", "dataverse")
dry = "--dry" in sys.argv
tok = subprocess.run([sys.executable, "-X", "utf8", os.path.join(here, "pp_token.py"), ORG + "/.default"],
                     capture_output=True, text=True, check=True).stdout


def call(method, path, body=None, headers=None, raw=False):
    h = {"Authorization": "Bearer " + tok, "Accept": "application/json", "OData-Version": "4.0", "OData-MaxVersion": "4.0"}
    h.update(headers or {})
    req = urllib.request.Request(ORG + "/api/data/v9.2/" + path, data=body, method=method, headers=h)
    try:
        r = urllib.request.urlopen(req)
        t = r.read()
        return r.status, (t if raw else (json.loads(t) if t and t[:1] in b"{[" else t.decode("utf-8", "replace")))
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")[:600]


SKILLS = {"<ID_049>": "fabrikam-mail-intake",
          "<ID_045>": "fabrikam-allocation",
          "<ID_060>": "fabrikam-cos-register"}

s, r = call("GET", f"botcomponents?$filter=componenttype eq 14 and _parentbotid_value eq {BOT}"
                   "&$select=botcomponentid,name,_parentbotcomponentid_value".replace(" ", "%20"))
assert s == 200, r
existing = {(c["_parentbotcomponentid_value"], c["name"]): c["botcomponentid"] for c in r["value"]}
os.makedirs(BK, exist_ok=True)

plan = []
for sid, folder in SKILLS.items():
    root = os.path.join(SK, folder)
    for dp, _, fs in os.walk(root):
        if "__pycache__" in dp:
            continue
        for f in fs:
            p = os.path.join(dp, f)
            name = "./" + os.path.relpath(p, root).replace(os.sep, "/")
            plan.append((sid, folder, name, p, existing.get((sid, name))))

for sid, folder, name, p, cid in plan:
    print(("UPDATE " if cid else "CREATE ") + folder + " " + name + " " + str(os.path.getsize(p)))
local_names = {(sid, n) for sid, _, n, _, _ in plan}
for k in existing:
    if k not in local_names:
        print("ONLY-IN-STUDIO (그대로 둠)", SKILLS.get(k[0]), k[1])
if dry:
    sys.exit(0)

for sid, folder, name, p, cid in plan:
    bkfile = os.path.join(BK, f"{folder}__{name[2:].replace('/', '_')}")
    if cid and os.path.exists(bkfile):
        pass
    elif cid:
        s, old = call("GET", f"botcomponents({cid})/filedata/$value", raw=True)
        if s == 200:
            open(bkfile, "wb").write(old)
        else:
            print("백업 실패", folder, name, s); sys.exit(1)
    else:
        leaf = os.path.basename(p)
        schema = f"{PREFIX}.file.{''.join(ch for ch in leaf.lower() if ch.isalnum())}_" + "".join(random.choices(string.ascii_letters + string.digits, k=5))
        body = json.dumps({"name": name, "componenttype": 14, "schemaname": schema,
                           "parentbotid@odata.bind": f"/bots({BOT})",
                           "ParentBotComponentId@odata.bind": f"/botcomponents({sid})"}).encode("utf-8")
        s, res = call("POST", "botcomponents", body, {"Content-Type": "application/json; charset=utf-8", "Prefer": "return=representation"})
        if s not in (200, 201):
            print("생성 실패", name, s, res); sys.exit(1)
        cid = res["botcomponentid"]
        print("  created", cid, schema)
    data = open(p, "rb").read()
    s, res = call("PATCH", f"botcomponents({cid})/filedata", data,
                  {"Content-Type": "application/octet-stream", "x-ms-file-name": os.path.basename(p)})
    print("  upload", folder, name, s)
    if s not in (200, 204):
        print(res); sys.exit(1)

desc = None
for line in open(os.path.join(SK, "fabrikam-mail-intake", "SKILL.md"), encoding="utf-8"):
    if line.startswith("description:"):
        desc = line.split(":", 1)[1].strip()
        break
s, res = call("PATCH", "botcomponents(<ID_049>)", json.dumps({"description": desc}, ensure_ascii=False).encode("utf-8"),
              {"Content-Type": "application/json; charset=utf-8"})
print("mail-intake description", s)
s, res = call("POST", f"bots({BOT})/Microsoft.Dynamics.CRM.PvaPublish", b"{}", {"Content-Type": "application/json"})
print("publish", s, str(res)[:300])
