"""W0 'Fabrikam 메일 수집' 워크플로 생성/갱신.

Outlook 받은편지함에 새 메일이 오면 IntakeMails에 항목을 만들고 첨부를 붙인다.
사용: python -X utf8 w0_mail_intake.py [--mailbox <감시 메일함 주소>] [--shared] [--name <워크플로 이름>] [--activate] [--dry-run]

부서 배정(설계안 6.1): IntakeMails.Mailbox = "받은 메일함 주소" 를 DeptMembers.MemberEmail 과 맞춰 부서를 정한다.
  --mailbox 주소  : 이 워크플로가 지켜보는 메일함 주소를 Mailbox 에 고정값으로 넣는다 (권장).
                    부서별·사람별 메일함마다 워크플로를 하나씩 두면 같은 메일이 두 부서 메일함에 와도 부서마다 건이 하나씩 생긴다.
  (생략)          : 예전처럼 받는 사람(toRecipients) 전체를 넣는다. 두 부서 사람이 함께 받은 메일은 '두 부서 소속' 처럼 판단된다.
  --shared        : 공용메일함 트리거(SharedMailboxOnNewEmailV2, mailboxAddress=--mailbox)를 쓴다. --mailbox 가 꼭 있어야 한다.
  --name          : 메일함마다 워크플로를 따로 만들 때 이름 (기본 'Fabrikam 메일 수집').
  --dry-run       : Dataverse 에 쓰지 않고 정의 JSON 만 출력한다.
"""
import argparse, json, subprocess, sys, urllib.parse, urllib.request, urllib.error

DV = "https://contoso-org1.crm.dynamics.com"
SITE = "https://contosocdx.sharepoint.com/sites/Contoso_Demo"
INTAKE = "<ID_023>"
NAME = "Fabrikam 메일 수집"
REF_OUTLOOK = "new_sharedoffice365_fdac3e10"
REF_SP = "new_sharedsharepointonline_1b473664"

T = "triggerOutputs()?['body/{}']"


def host(api, op):
    return {"apiId": f"/providers/Microsoft.PowerApps/apis/{api}", "operationId": op, "connectionName": api}


def build(mailbox=None, shared=False):
    atts = "coalesce(triggerOutputs()?['body/attachments'], json('[]'))"
    if shared:
        if not mailbox:
            raise SystemExit("--shared 에는 --mailbox 가 필요합니다")
        # 공용메일함 트리거 (operationId·매개변수 이름은 대상 테넌트 커넥터에서 확인)
        trigger = {
            "type": "OpenApiConnectionNotification",
            "inputs": {"parameters": {"mailboxAddress": mailbox, "folderId": "Inbox", "includeAttachments": True},
                       "host": host("shared_office365", "SharedMailboxOnNewEmailV2")},
            "splitOn": "@triggerOutputs()?['body/value']",
        }
    else:
        trigger = {
            "type": "OpenApiConnectionNotification",
            "inputs": {"parameters": {"folderPath": "Inbox", "includeAttachments": True},
                       "host": host("shared_office365", "OnNewEmailV3")},
            "splitOn": "@triggerOutputs()?['body/value']",
        }
    mailbox_value = mailbox.strip().lower() if mailbox else "@{" + T.format("toRecipients") + "}"
    actions = {
        "첨부_필터": {"type": "Query", "runAfter": {},
                    "inputs": {"from": "@" + atts, "where": "@equals(item()?['isInline'], false)"}},
        "첨부_이름": {"type": "Select", "runAfter": {"첨부_필터": ["Succeeded"]},
                    "inputs": {"from": "@body('첨부_필터')", "select": "@item()?['name']"}},
        "메일_저장": {"type": "OpenApiConnection", "runAfter": {"첨부_이름": ["Succeeded"]},
                    "inputs": {"parameters": {
                        "dataset": SITE, "table": INTAKE,
                        "item/Title": "@{coalesce(" + T.format("subject") + ", '(제목 없음)')}",
                        "item/MessageId": "@{" + T.format("internetMessageId") + "}",
                        "item/Sender": "@{" + T.format("from") + "}",
                        "item/ReceivedAt": "@{" + T.format("receivedDateTime") + "}",
                        "item/Mailbox": mailbox_value,
                        "item/Body": "@{" + T.format("body") + "}",
                        "item/AttachmentInfo": "@{join(body('첨부_이름'), ', ')}",
                        "item/ProcessStatus/Value": "신규"},
                        "host": host("shared_sharepointonline", "PostItem")}},
        "첨부_반복": {"type": "Foreach", "foreach": "@body('첨부_필터')",
                    "runAfter": {"메일_저장": ["Succeeded"]},
                    "actions": {"첨부_저장": {"type": "OpenApiConnection", "runAfter": {},
                                            "inputs": {"parameters": {
                                                "dataset": SITE, "table": INTAKE,
                                                "itemId": "@outputs('메일_저장')?['body/ID']",
                                                "displayName": "@items('첨부_반복')?['name']",
                                                "body": "@base64ToBinary(items('첨부_반복')?['contentBytes'])"},
                                                "host": host("shared_sharepointonline", "CreateAttachment")}}}},
    }
    definition = {
        "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
        "contentVersion": "1.0.0.0",
        "parameters": {"$authentication": {"defaultValue": {}, "type": "SecureObject"},
                       "$connections": {"defaultValue": {}, "type": "Object"}},
        "triggers": {"새_메일이_도착하면": trigger},
        "actions": actions,
        "outputs": {},
    }
    refs = {
        "shared_office365": {"api": {"name": "shared_office365"},
                             "connection": {"connectionReferenceLogicalName": REF_OUTLOOK},
                             "runtimeSource": "embedded"},
        "shared_sharepointonline": {"api": {"name": "shared_sharepointonline"},
                                    "connection": {"connectionReferenceLogicalName": REF_SP},
                                    "runtimeSource": "embedded"},
    }
    return {"properties": {"connectionReferences": refs, "definition": definition}, "schemaVersion": "1.0.0.0"}


def token():
    return subprocess.check_output(
        f"az account get-access-token --resource {DV} --query accessToken -o tsv", shell=True, text=True).strip()


def dv(method, path, body=None):
    req = urllib.request.Request(f"{DV}/api/data/v9.2/{urllib.parse.quote(path, safe='/?=&$,()')}", method=method,
                                 data=json.dumps(body).encode("utf-8") if body is not None else None,
                                 headers={"Authorization": f"Bearer {token()}", "Content-Type": "application/json",
                                          "OData-Version": "4.0", "Prefer": "return=representation"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            t = r.read().decode("utf-8")
            return r.status, (json.loads(t) if t else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")[:1500]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mailbox")
    ap.add_argument("--shared", action="store_true")
    ap.add_argument("--name", default=NAME)
    ap.add_argument("--activate", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    if a.mailbox and "@" not in a.mailbox:
        raise SystemExit("--mailbox 는 메일 주소여야 합니다")
    if not a.mailbox:
        print("WARN: --mailbox 없음 → Mailbox 에 받는 사람 전체(toRecipients)를 넣습니다", file=sys.stderr)
    flow = build(a.mailbox, a.shared)
    if a.dry_run:
        print(json.dumps(flow, ensure_ascii=False, indent=2))
        return
    cd = json.dumps(flow, ensure_ascii=False)
    s, r = dv("GET", f"workflows?$select=workflowid,name,statecode&$filter=name eq '{a.name}'")
    rows = r.get("value", []) if isinstance(r, dict) else []
    if rows:
        wid = rows[0]["workflowid"]
        if rows[0]["statecode"] == 1:
            print(dv("PATCH", f"workflows({wid})", {"statecode": 0, "statuscode": 1})[0])
        s, r = dv("PATCH", f"workflows({wid})", {"clientdata": cd})
        print("PATCH", s, r if s >= 300 else "")
    else:
        body = {"name": a.name, "category": 5, "type": 1, "primaryentity": "none", "scope": 4, "mode": 0,
                "runas": 1, "ondemand": False, "subprocess": False, "triggeroncreate": False,
                "description": "Outlook 새 메일을 IntakeMails에 저장하고 첨부를 붙인다.", "clientdata": cd}
        s, r = dv("POST", "workflows", body)
        print("POST", s, r if s >= 300 else r.get("workflowid"))
        if s >= 300:
            return
        wid = r["workflowid"]
    if a.activate:
        s, r = dv("PATCH", f"workflows({wid})", {"statecode": 1, "statuscode": 2})
        print("ACTIVATE", s, r if s >= 300 else "")
    print("workflowid", wid)


if __name__ == "__main__":
    main()
