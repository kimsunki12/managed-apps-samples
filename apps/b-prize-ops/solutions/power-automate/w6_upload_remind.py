"""W6 'Fabrikam 운영계획 업로드 알림' 워크플로 생성/갱신.

매시 정각(한국 시간)에 깨어나 AllocationRules 의 UPLOAD_REMIND_DAY / TIME / TO 를 읽는다.
지금이 그 요일·시(분은 무시)이면 다음 주(오늘+7일의 ISO 주차) 운영계획이 MasterUploads 에 있는지 본다
(DataKind=운영계획, UploadStatus≠취소, YearWeek=대상 주차). 없으면 받는 사람에게 메일을 보내고 ActivityLog 에 남긴다.
앱(lib/freshness.ts reminderState)과 같은 규칙: 알림일 다음 주 계획이 대상.

CDX 에는 Teams 연결 참조가 비어 있어 Outlook(공유 연결)으로 보낸다. Contoso 이식 때 Teams 로 바꿀 수 있다.
받는 사람이 실제 Contoso 주소이므로 기본은 '끈 상태'로 저장한다(--activate 를 줄 때만 켬).

사용: python -X utf8 w6_upload_remind.py [--test --test-to <주소> --test-week 2026-W49] [--name <이름>] [--activate] [--dry-run]
  --test       : 요일·시각 검사를 건너뛰고, 켜자마자 1번 실행되는 시험용(받는 사람 --test-to 로 고정)
  --test-week  : 시험 때 대상 주차를 강제로 지정 (메일 경로 확인용)
"""
import argparse, json, os, subprocess, sys, urllib.error, urllib.parse, urllib.request

DV = "https://contoso-org1.crm.dynamics.com"
SITE = "https://contosocdx.sharepoint.com/sites/Contoso_Demo"
RULES = "<ID_013>"
UPLOADS = "<ID_233>"
LOG = "<ID_010>"
APP_URL = "https://play.managedapps.cloud.microsoft/apps/<APP_ID_CDX>"
NAME = "Fabrikam 운영계획 업로드 알림"
REF_OUTLOOK = "new_sharedoffice365_fdac3e10"
REF_SP = "new_sharedsharepointonline_1b473664"
TZ = "Korea Standard Time"
DEFAULT = {"DAY": "금", "TIME": "15:00", "TO": "담당자F <user02@b-customer.example>"}
DAYS = {"월": 1, "화": 2, "수": 3, "목": 4, "금": 5, "토": 6, "일": 7, "mon": 1, "tue": 2, "wed": 3, "thu": 4,
        "fri": 5, "sat": 6, "sun": 7, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7}
HERE = os.path.dirname(os.path.abspath(__file__))


def host(api, op):
    return {"apiId": f"/providers/Microsoft.PowerApps/apis/{api}", "operationId": op, "connectionName": api}


def compose(expr, after):
    return {"type": "Compose", "inputs": expr, "runAfter": {after: ["Succeeded"]} if after else {}}


def q(s):
    """식 안 문자열 리터럴 (작은따옴표 이스케이프)."""
    return "'" + s.replace("'", "''") + "'"


def build(test=False, test_to=None, test_week=None):
    rule = lambda k: f"coalesce(first(body('규칙_{k}'))?['RuleValue'], {q(DEFAULT[k])})"
    a = {}
    a["규칙_읽기"] = {"type": "OpenApiConnection", "runAfter": {},
                  "inputs": {"parameters": {"dataset": SITE, "table": RULES,
                                            "$filter": "startswith(Title,'UPLOAD_REMIND_')", "$top": 20},
                             "host": host("shared_sharepointonline", "GetItems")}}
    prev = "규칙_읽기"
    for k in ("DAY", "TIME", "TO"):
        a[f"규칙_{k}"] = {"type": "Query", "runAfter": {prev: ["Succeeded"]},
                        "inputs": {"from": "@body('규칙_읽기')?['value']",
                                   "where": f"@equals(item()?['Title'], 'UPLOAD_REMIND_{k}')"}}
        prev = f"규칙_{k}"
    a["지금"] = compose(f"@convertFromUtc(utcNow(), {q(TZ)}, 'yyyy-MM-ddTHH:mm:ss')", prev)
    a["요일표"] = compose(DAYS, "지금")
    a["설정_요일"] = compose(
        f"@coalesce(outputs('요일표')?[substring(concat(trim({rule('DAY')}), ' '), 0, 1)], "
        f"outputs('요일표')?[toLower(substring(concat(trim({rule('DAY')}), '   '), 0, 3))], 5)", "요일표")
    a["설정_시"] = compose(f"@int(first(split(trim({rule('TIME')}), ':')))", "설정_요일")
    a["오늘_요일"] = compose("@if(equals(dayOfWeek(outputs('지금')), 0), 7, dayOfWeek(outputs('지금')))", "설정_시")
    prev = "오늘_요일"
    if not test:
        a["알림_시각_아님"] = {
            "type": "If", "runAfter": {prev: ["Succeeded"]},
            "expression": {"or": [
                {"not": {"equals": ["@outputs('오늘_요일')", "@outputs('설정_요일')"]}},
                {"not": {"equals": ["@int(formatDateTime(outputs('지금'), 'HH'))", "@outputs('설정_시')"]}}]},
            "actions": {"끝_시각아님": {"type": "Terminate", "runAfter": {}, "inputs": {"runStatus": "Succeeded"}}},
            "else": {"actions": {}}}
        prev = "알림_시각_아님"
    # 대상 주차 = 오늘+7일의 ISO 주차 (목요일이 속한 해/주)
    a["대상일"] = compose("@addDays(outputs('지금'), 7, 'yyyy-MM-dd')", prev)
    a["대상_요일"] = compose("@if(equals(dayOfWeek(outputs('대상일')), 0), 7, dayOfWeek(outputs('대상일')))", "대상일")
    a["대상_목"] = compose("@addDays(outputs('대상일'), sub(4, outputs('대상_요일')), 'yyyy-MM-dd')", "대상_요일")
    a["대상_주번호"] = compose("@add(div(sub(dayOfYear(outputs('대상_목')), 1), 7), 1)", "대상_목")
    week_expr = ("@concat(formatDateTime(outputs('대상_목'), 'yyyy'), '-W', "
                 "if(less(outputs('대상_주번호'), 10), '0', ''), string(outputs('대상_주번호')))")
    a["대상_주차"] = compose(f"@{q(test_week)}" if test_week else week_expr, "대상_주번호")
    a["대상_월"] = compose("@addDays(outputs('대상일'), sub(1, outputs('대상_요일')), 'yyyy-MM-dd')", "대상_주차")
    a["대상_일"] = compose("@addDays(outputs('대상_월'), 6, 'yyyy-MM-dd')", "대상_월")
    a["업로드_조회"] = {"type": "OpenApiConnection", "runAfter": {"대상_일": ["Succeeded"]},
                    "inputs": {"parameters": {"dataset": SITE, "table": UPLOADS,
                                              "$filter": "YearWeek eq '@{outputs('대상_주차')}'", "$top": 100},
                               "host": host("shared_sharepointonline", "GetItems")}}
    a["유효_운영계획"] = {"type": "Query", "runAfter": {"업로드_조회": ["Succeeded"]},
                     "inputs": {"from": "@body('업로드_조회')?['value']",
                                "where": "@and(equals(item()?['DataKind']?['Value'], '운영계획'), "
                                         "not(equals(item()?['UploadStatus']?['Value'], '취소')))"}}
    a["이미_있음"] = {"type": "If", "runAfter": {"유효_운영계획": ["Succeeded"]},
                  "expression": {"greater": ["@length(body('유효_운영계획'))", 0]},
                  "actions": {"끝_이미있음": {"type": "Terminate", "runAfter": {}, "inputs": {"runStatus": "Succeeded"}}},
                  "else": {"actions": {}}}
    nl = "decodeUriComponent('%0A')"
    a["받는사람_조각"] = {"type": "Select", "runAfter": {"이미_있음": ["Succeeded"]},
                     "inputs": {"from": f"@split(replace(replace({rule('TO')}, ',', ';'), {nl}, ';'), ';')",
                                "select": "@trim(if(contains(item(), '<'), first(split(last(split(item(), '<')), '>')), "
                                          "last(split(trim(item()), ' '))))"}}
    a["받는사람_주소"] = {"type": "Query", "runAfter": {"받는사람_조각": ["Succeeded"]},
                     "inputs": {"from": "@body('받는사람_조각')", "where": "@contains(item(), '@')"}}
    to = q(test_to) if test else "join(body('받는사람_주소'), ';')"
    a["받는사람"] = compose(f"@{to}", "받는사람_주소")
    md = lambda o: f"formatDateTime(outputs('{o}'), 'M/d')"
    a["메일_보내기"] = {"type": "OpenApiConnection", "runAfter": {"받는사람": ["Succeeded"]},
                    "inputs": {"parameters": {
                        "emailMessage/To": "@{outputs('받는사람')}",
                        "emailMessage/Subject": ("[시험] " if test else "") +
                        "[Fabrikam 현장경품] @{outputs('대상_주차')} 스크린운영계획 업로드 요청 "
                        f"(@{{{md('대상_월')}}}~@{{{md('대상_일')}}})",
                        "emailMessage/Body": (
                            "<p>안녕하세요.</p>"
                            f"<p>다음 주(@{{{md('대상_월')}}}~@{{{md('대상_일')}}}, @{{outputs('대상_주차')}}) "
                            "스크린운영계획이 아직 현장경품 앱에 올라오지 않았습니다.</p>"
                            "<p>앱의 <b>기준정보 &gt; 운영계획</b>에서 파일을 올려 주세요. "
                            f"<a href=\"{APP_URL}\">현장경품 앱 열기</a></p>"
                            "<p>이미 올리셨다면 이 메일은 무시해 주세요.</p>"
                            "<p style=\"color:#888\">이 메일은 기준정보 규칙(UPLOAD_REMIND_DAY/TIME/TO)에 정한 시각에 자동으로 보내집니다.</p>"),
                        "emailMessage/Importance": "Normal"},
                        "host": host("shared_office365", "SendEmailV2")}}
    a["기록"] = {"type": "OpenApiConnection", "runAfter": {"메일_보내기": ["Succeeded"]},
               "inputs": {"parameters": {
                   "dataset": SITE, "table": LOG,
                   "item/Title": ("[시험] " if test else "") + "운영계획 업로드 알림 보냄",
                   "item/Actor": "업로드 알림 워크플로",
                   "item/Detail": "@{outputs('대상_주차')} 운영계획 없음 → 메일: @{outputs('받는사람')}",
                   "item/Department/Value": "공통"},
                   "host": host("shared_sharepointonline", "PostItem")}}
    if test:
        trigger = {"type": "Recurrence", "recurrence": {"frequency": "Week", "interval": 1, "timeZone": TZ}}
    else:
        trigger = {"type": "Recurrence",
                   "recurrence": {"frequency": "Hour", "interval": 1, "startTime": "2026-11-19T00:00:00", "timeZone": TZ}}
    definition = {
        "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
        "contentVersion": "1.0.0.0",
        "parameters": {"$authentication": {"defaultValue": {}, "type": "SecureObject"},
                       "$connections": {"defaultValue": {}, "type": "Object"}},
        "triggers": {"매시_정각": trigger} if not test else {"켜면_1회": trigger},
        "actions": a,
        "outputs": {},
    }
    refs = {
        "shared_office365": {"api": {"name": "shared_office365"},
                             "connection": {"connectionReferenceLogicalName": REF_OUTLOOK}, "runtimeSource": "embedded"},
        "shared_sharepointonline": {"api": {"name": "shared_sharepointonline"},
                                    "connection": {"connectionReferenceLogicalName": REF_SP}, "runtimeSource": "embedded"},
    }
    return {"properties": {"connectionReferences": refs, "definition": definition}, "schemaVersion": "1.0.0.0"}


def token():
    return subprocess.run([sys.executable, "-X", "utf8", os.path.join(HERE, "..", "cutover", "pp_token.py"),
                           DV + "/.default"], capture_output=True, text=True, check=True).stdout.strip()


TOK = None


def dv(method, path, body=None):
    global TOK
    TOK = TOK or token()
    req = urllib.request.Request(f"{DV}/api/data/v9.2/{urllib.parse.quote(path, safe='/?=&$,()')}", method=method,
                                 data=json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None,
                                 headers={"Authorization": f"Bearer {TOK}", "Content-Type": "application/json; charset=utf-8",
                                          "OData-Version": "4.0", "Prefer": "return=representation"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            t = r.read().decode("utf-8")
            return r.status, (json.loads(t) if t else {})
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8")[:1500]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--test", action="store_true")
    ap.add_argument("--test-to", default="admin@contosocdx.onmicrosoft.com")
    ap.add_argument("--test-week")
    ap.add_argument("--name")
    ap.add_argument("--activate", action="store_true")
    ap.add_argument("--deactivate", action="store_true")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    name = a.name or (NAME + (" (시험)" if a.test else ""))
    flow = build(a.test, a.test_to, a.test_week)
    if a.dry_run:
        print(json.dumps(flow, ensure_ascii=False, indent=2))
        return
    cd = json.dumps(flow, ensure_ascii=False)
    s, r = dv("GET", f"workflows?$select=workflowid,name,statecode&$filter=name eq '{name}' and category eq 5")
    rows = r.get("value", []) if isinstance(r, dict) else []
    if rows:
        wid = rows[0]["workflowid"]
        if rows[0]["statecode"] == 1:
            print("OFF", dv("PATCH", f"workflows({wid})", {"statecode": 0, "statuscode": 1})[0])
        s, r = dv("PATCH", f"workflows({wid})", {"clientdata": cd})
        print("PATCH", s, r if s >= 300 else "")
    else:
        body = {"name": name, "category": 5, "type": 1, "primaryentity": "none", "scope": 4, "mode": 0,
                "runas": 1, "ondemand": False, "subprocess": False, "triggeroncreate": False,
                "description": "매시 정각에 업로드 알림 규칙(요일·시각)을 보고, 다음 주 운영계획이 없으면 받는 사람에게 메일을 보낸다.",
                "clientdata": cd}
        s, r = dv("POST", "workflows", body)
        print("POST", s, r if s >= 300 else r.get("workflowid"))
        if s >= 300:
            return
        wid = r["workflowid"]
    if a.activate:
        s, r = dv("PATCH", f"workflows({wid})", {"statecode": 1, "statuscode": 2})
        print("ACTIVATE", s, r if s >= 300 else "")
    if a.deactivate:
        s, r = dv("PATCH", f"workflows({wid})", {"statecode": 0, "statuscode": 1})
        print("DEACTIVATE", s, r if s >= 300 else "")
    print("workflowid", wid)


if __name__ == "__main__":
    main()
