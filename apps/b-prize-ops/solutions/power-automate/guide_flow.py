"""워크플로 'Fabrikam 업무가이드 생성' 정의를 만들고 Power Automate 에 생성/갱신한다.

Events.Status 가 '업무가이드생성중' 이 되면: EventSites 조회 → HTML 작성 → OneDrive 임시폴더에 .html 저장
→ OneDrive '파일 변환'(PDF) → GuideImages 에 .pdf 저장 → 임시 .html 삭제
→ Events 갱신(GuideImageUrl, Status=업무가이드검수) → ActivityLog 기록. 실패 시 Status=오류.
AI 를 쓰지 않으므로 빠르고 결과가 항상 같다.

사용법: python guide_flow.py [--dump out.json] [--create | --flow-id <id>]
설정값은 CONFIG 한 곳에만 있다. 운영 사이트로 옮길 때 여기만 바꾼다.
"""
import argparse
import json
import subprocess
import urllib.error
import urllib.request

CONFIG = {
    "env": "<ENV_ID_ORIG>",
    "site": "https://contoso.sharepoint.com/teams/Contoso_Demo",
    "events": "<ID_087>",
    "eventsites": "<ID_088>",
    "activitylog": "<ID_089>",
    "guide_library": "<ID_179>",
    "guide_folder": "/GuideImages",
    "sp_connection": "shared-sharepointonl-<CONNECTION_ID_2>",
    "temp_folder": "/Fabrikam_temp",  # 실행 계정 OneDrive 의 임시 폴더 (HTML→PDF 변환용)
    "od_connection": "shared-onedriveforbu-<CONNECTION_ID_3>",
    # 업무가이드 양식 문구 (Fabrikam 운영 기준이 바뀌면 여기만 수정)
    "site_prefix": "Fabrikam ",
    "pay_method": "Quick Menu → 멤버십(7) → 이벤트 경품 지급 → 해당 프로모션 (선택) → 판매/예매번호 (선택) → "
                  "모바일/지류 티켓 (바코드 리딩) → 지급 가능 여부 확인 후 지급 처리",
    "app_qr_note": "* 영등포, 왕십리, 용산, 천안터미널, 울산삼산, 대구 APP 선착순 QR로 지급",
    "dispose_note": "※ 이벤트 종료 후 2주 이내 미수거 시 사이트 자체폐기 가능합니다.",
    "footer": "본문의 내용은 적합한 권한을 보유한 내부 임직원을 위한 것이며, 비밀정보 등을 포함하고 있을 수 있습니다. "
              "본 정보를 무단으로 열람, 사용, 공개, 배포하는 것은 엄격히 금지됩니다. 귀하가 만일 수신 의도된 임직원이 "
              "아닌 경우, 발신인에게 통지하고 원본과 모든 사본을 즉시 삭제하여 주시기 바랍니다.",
}
NAME = "Fabrikam 업무가이드 생성"
T = "triggerOutputs()?['body/{}']"
CFG = "outputs('설정')?['{}']"


def sp(op, params, run_after):
    return {"type": "OpenApiConnection", "runAfter": run_after, "inputs": {
        "host": {"apiId": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline",
                 "connectionName": "shared_sharepointonline", "operationId": op},
        "parameters": {"dataset": CONFIG["site"], **_nest(params)},
        "authentication": "@parameters('$authentication')"}}


def od(op, params, run_after):
    return {"type": "OpenApiConnection", "runAfter": run_after, "inputs": {
        "host": {"apiId": "/providers/Microsoft.PowerApps/apis/shared_onedriveforbusiness",
                 "connectionName": "shared_onedriveforbusiness", "operationId": op},
        "parameters": params, "authentication": "@parameters('$authentication')"}}


def _nest(params):
    """item/A/B 형태를 item 객체로 묶는다 (테이블 스키마를 런타임에만 알 때 필요)."""
    out = {}
    for k, v in params.items():
        if k.startswith("item/"):
            cur = out.setdefault("item", {})
            *path, last = k.split("/")[1:]
            for p in path:
                cur = cur.setdefault(p, {})
            cur[last] = v
        else:
            out[k] = v
    return out


def esc(expr):
    return f"replace(replace(replace(string(coalesce({expr},'')),'&','&amp;'),'<','&lt;'),'>','&gt;')"


def kst(field):
    f = T.format(field)
    # 커넥터가 사이트 시간대 기준 날짜(예: 2026-10-15T00:00:00)를 주므로 날짜 부분만 쓴다
    return f"if(empty({f}),'',substring(string({f}),0,10))"


def q(s):
    return s.replace("'", "''")


def md(date_expr):
    """'yyyy-MM-dd' 식 → 6/10(수)"""
    return (f"concat(formatDateTime({date_expr},'M/d'),'(',"
            f"split('일,월,화,수,목,금,토',',')[dayOfWeek({date_expr})],')')")


def bullet(label, value_expr, value_class=""):
    cls = f' class="{value_class}"' if value_class else ""
    return (f"if(empty(string(coalesce({value_expr},''))),'',concat('<p class=\"b\">■&nbsp;&nbsp;{label} : <span{cls}>',"
            f"{value_expr},'</span></p>'))")


# Fabrikam '현장이벤트 공유' 양식(가로 A4): 좌측 내용 / 우측 경품입고수량 / 하단 키워드·고지문
CSS = ("@page{size:A4 landscape;margin:12mm}body{font-family:'Malgun Gothic',sans-serif;color:#222;font-size:12px}"
       ".logo{text-align:right;color:#e71a0f;font-size:22px;font-weight:bold;font-style:italic;margin:0}"
       ".bar{border-top:3px solid #e71a0f;margin:2px 0 0}table{border-collapse:collapse}"
       ".frame{width:100%;border:1px solid #333}.frame>tbody>tr>td{border:1px solid #333;vertical-align:top}"
       ".lbl{width:44px;text-align:center;vertical-align:middle!important;font-size:14px}"
       ".greet{font-size:15px;line-height:1.7;margin:8px 0 10px}.b{margin:3px 0 3px 8px;font-size:13px}"
       ".blue{color:#1f3fd6;font-weight:bold}.strong{font-weight:bold}.note{color:#1f3fd6;font-style:italic;font-size:11px}"
       ".img{margin:4px 0 4px 30px;max-height:230px}.pay{width:96%;margin:4px 0 0 14px;font-size:11px}"
       ".pay th,.pay td{border:1px solid #555;padding:3px 5px}.pay th{width:70px;font-weight:normal;text-align:center}"
       ".qty{margin:6px 0 0 30px;font-size:13px}.qty th,.qty td{border:1px solid #555;padding:2px 8px}"
       ".qty th{background:#d9d9d9;font-weight:normal}.qty td.n{text-align:right}h3{font-size:14px;margin:8px 0 0 8px}"
       ".kw td{border:1px solid #333;padding:10px 8px;font-size:12px}.foot{font-size:8px;color:#666;margin-top:6px}")


def definition():
    c = CONFIG
    sites = "body('극장_조회')?['value']"
    v = lambda f: esc(T.format(f))  # noqa: E731
    start, end = kst("StartDate"), kst("EndDate")
    owner = f"coalesce({T.format('Assignee/DisplayName')},'담당자')"
    period = (f"if(empty({T.format('StartDate')}),'',concat({md(start)},'~',{md(end)},"
              f"if(empty(string(coalesce({T.format('Shipper')},''))),'',concat('<br>[입고 일정 : ~ ',"
              f"{md(f'addDays({start},-1)')},'까지 / ',{v('Shipper')},']'))))")
    basis = (f"concat(if(empty(string(coalesce({T.format('MaxPerCustomer')},''))),'',"
             f"concat('1인 ',string({T.format('MaxPerCustomer')}),'개 ')),"
             f"if(equals({T.format('UntilExhausted')},true),'선착순 증정 (소진 시 종료)','증정'))")
    img = (f"if(empty(string(coalesce({T.format('PrizeImageUrl')},''))),'',concat('<p class=\"b\">■&nbsp;&nbsp;특전이미지</p>"
           "<img class=\"img\" src=\"',outputs('이미지_src'),'\">'))")
    remain = T.format("RemainingItem/Value")
    chk = lambda val: f"if(equals({remain},'{val}'),'☑','☐')"  # noqa: E731
    left = ("concat('<p class=\"greet\">안녕하십니까, ',"
            f"{esc(owner)},'입니다.<br>&lt;',{v('MovieTitle')},'&gt; 현장 이벤트 관련하여 공유 드립니다.</p>',"
            + ",".join([
                bullet("영화", f"concat('&lt;',{v('MovieTitle')},'&gt;')"),
                bullet("경품 내용", f"concat('&lt;',{v('MovieTitle')},'&gt; ',{v('PrizeName')})", "blue"),
                bullet("증정 기간", period),
                bullet("증정 기준", basis, "strong"),
                bullet("고객 안내", v("CustomerNotice")),
            ]) + f",{img},"
            "'<p class=\"note\">※ 경품 (지급/회수 방법)</p><table class=\"pay\"><tr><th>경품<br>지급 방법</th>"
            "<td colspan=\"2\">',outputs('설정')?['pay_method'],'</td></tr><tr><th>경품<br>(회수/폐기)</th><td>',"
            f"{chk('회수')},' 배급사 회수',if(empty(string(coalesce({T.format('Distributor')},''))),'',"
            f"concat(' (',{v('Distributor')},')')),'</td><td>',{chk('폐기')},' 폐기: 자체 폐기</td></tr>"
            f"<tr><th>담당자</th><td colspan=\"2\" style=\"text-align:center\">',{esc(owner)},'</td></tr></table>"
            "<p class=\"note\">',outputs('설정')?['dispose_note'],'</p>')")
    right = ("concat('<h3>■ 경품입고수량</h3><table class=\"qty\"><tr><th>극장</th><th>',"
             f"{v('PrizeName')},'</th></tr>',join(body('극장_행'),''),'<tr><th>합계</th><td class=\"n\">',"
             "formatNumber(float(outputs('합계')),'#,##0'),'</td></tr></table>')")
    kw = lambda e: f"concat('<td># ',{e},'</td>')"  # noqa: E731
    keywords = ("concat(" + ",".join([
        kw(f"replace({v('MovieTitle')},' ','')"), kw(v("PrizeName")),
        kw(f"if(equals({T.format('UntilExhausted')},true),'선착순 증정','증정')"),
        kw(f"if(equals({remain},'폐기'),'자체폐기','배급사회수')"), kw(f"concat('담당자: ',{esc(owner)})"),
    ]) + ")")
    html = ("@concat('<html><head><meta charset=\"utf-8\"><style>" + q(CSS) + "</style></head><body>"
            "<p class=\"logo\">Fabrikam</p><div class=\"bar\"></div><table class=\"frame\"><tr>"
            "<td class=\"lbl\">내용</td><td style=\"width:55%\">',outputs('좌측'),'</td><td>',outputs('우측'),"
            "'</td></tr></table><table class=\"frame kw\"><tr><td class=\"lbl\">키워드</td>',outputs('키워드'),"
            "'</tr></table><p class=\"foot\">',outputs('설정')?['footer'],'</p></body></html>')")
    title = T.format("MovieTitle")
    for ch in '\\/:*?"<>|#%':
        title = f"replace({title},'{ch}','_')"
    ID = "@triggerOutputs()?['body/ID']"
    url = "@{outputs('설정')?['site']}@{outputs('설정')?['folder']}/@{uriComponent(outputs('파일명'))}.pdf"

    try_actions = {
        "극장_조회": sp("GetItems", {"table": CONFIG["eventsites"],
                                    "$filter": f"EventId eq @{{{T.format('ID')}}} and FinalQty gt 0",
                                    "$orderby": "Title asc", "$top": 500}, {}),
        "극장_행": {"type": "Select", "runAfter": {"극장_조회": ["Succeeded"]}, "inputs": {
            "from": "@" + sites,
            "select": "@concat('<tr><td>',outputs('설정')?['site_prefix'],"
                      + esc("item()?['Title']")
                      + ",'</td><td class=\"n\">',formatNumber(float(item()?['FinalQty']),'#,##0'),'</td></tr>')"}},
        "수량": {"type": "Select", "runAfter": {"극장_행": ["Succeeded"]}, "inputs": {
            "from": "@" + sites, "select": "@float(item()?['FinalQty'])"}},
        "합계": {"type": "Compose", "runAfter": {"수량": ["Succeeded"]},
                "inputs": "@xpath(xml(json(concat('{\"r\":{\"q\":',string(body('수량')),'}}'))),'sum(/r/q)')"},
        "파일명": {"type": "Compose", "runAfter": {"합계": ["Succeeded"]},
                 "inputs": f"@{{concat({T.format('ID')},'_',{T.format('YearWeek')},'_',{title})}}"},
        # 사이트 내부 이미지는 변환 서버가 권한 때문에 못 읽으므로 내용을 data URI 로 HTML 에 넣는다
        "이미지_확인": {"type": "If", "runAfter": {"파일명": ["Succeeded"]},
                    "expression": {"and": [{"startsWith": [f"@string(coalesce({T.format('PrizeImageUrl')},''))",
                                                           "@outputs('설정')?['site']"]}]},
                    "actions": {"이미지_가져오기": sp("GetFileContentByPath", {
                        "path": f"@decodeUriComponent(replace({T.format('PrizeImageUrl')},outputs('설정')?['site'],''))",
                        "inferContentType": True}, {})},
                    "else": {"actions": {}}},
        "이미지_src": {"type": "Compose", "runAfter": {"이미지_확인": ["Succeeded"]}, "inputs": (
            "@if(equals(actions('이미지_가져오기')?['status'],'Succeeded'),concat('data:',"
            "actions('이미지_가져오기')?['outputs']?['body']?['$content-type'],';base64,',"
            "actions('이미지_가져오기')?['outputs']?['body']?['$content']),"
            f"string(coalesce({T.format('PrizeImageUrl')},'')))")},
        "좌측": {"type": "Compose", "runAfter": {"이미지_src": ["Succeeded"]}, "inputs": "@" + left},
        "우측": {"type": "Compose", "runAfter": {"좌측": ["Succeeded"]}, "inputs": "@" + right},
        "키워드": {"type": "Compose", "runAfter": {"우측": ["Succeeded"]}, "inputs": "@" + keywords},
        "HTML": {"type": "Compose", "runAfter": {"키워드": ["Succeeded"]}, "inputs": html},
        "HTML_임시저장": od("CreateFile", {"folderPath": CONFIG["temp_folder"],
                                         "name": "@{outputs('파일명')}_@{workflow()?['run']?['name']}.html",
                                         "body": "@outputs('HTML')"}, {"HTML": ["Succeeded"]}),
        "PDF_변환": od("ConvertFile", {"id": "@body('HTML_임시저장')?['Id']", "type": "PDF"},
                     {"HTML_임시저장": ["Succeeded"]}),
        "PDF_저장": sp("CreateFile", {"folderPath": CONFIG["guide_folder"], "name": "@{outputs('파일명')}.pdf",
                                     "body": "@body('PDF_변환')"}, {"PDF_변환": ["Succeeded"]}),
        "HTML_삭제": od("DeleteFile", {"id": "@body('HTML_임시저장')?['Id']"}, {"PDF_저장": ["Succeeded"]}),
        "이벤트_갱신": sp("PatchItem", {"table": CONFIG["events"], "id": ID,
                                      "item/Title": f"@{T.format('Title')}", "item/Status/Value": "업무가이드검수",
                                      "item/GuideImageUrl": url, "item/LastError": ""},
                        {"HTML_삭제": ["Succeeded", "Failed"]}),
        "기록": sp("PostItem", {"table": CONFIG["activitylog"], "item/Title": "업무가이드 생성",
                               "item/Actor": "Workflow", "item/EventId": ID,
                               "item/FromStatus": "업무가이드생성중", "item/ToStatus": "업무가이드검수",
                               "item/Detail": f"@{{outputs('파일명')}}.pdf / 극장 @{{length({sites})}}곳 / "
                                              "합계 @{outputs('합계')} / " + url},
                  {"이벤트_갱신": ["Succeeded"]}),
    }
    err = ("@{coalesce(first(body('실패_찾기'))?['outputs']?['body']?['message'],"
           "first(body('실패_찾기'))?['error']?['message'],'알 수 없음')}")
    catch = {
        "실패_찾기": {"type": "Query", "runAfter": {}, "inputs": {
            "from": "@result('처리')", "where": "@equals(item()?['status'],'Failed')"}},
        "오류_표시": sp("PatchItem", {"table": CONFIG["events"], "id": ID,
                                    "item/Title": f"@{T.format('Title')}", "item/Status/Value": "오류",
                                    "item/LastError": "[가이드] " + err}, {"실패_찾기": ["Succeeded"]}),
        "오류_기록": sp("PostItem", {"table": CONFIG["activitylog"], "item/Title": "업무가이드 생성",
                                    "item/Actor": "Workflow", "item/EventId": ID,
                                    "item/FromStatus": "업무가이드생성중", "item/ToStatus": "오류",
                                    "item/Detail": "[가이드] " + err}, {"오류_표시": ["Succeeded"]}),
    }
    return {
        "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
        "contentVersion": "1.0.0.0",
        "parameters": {"$authentication": {"defaultValue": {}, "type": "SecureObject"},
                       "$connections": {"defaultValue": {}, "type": "Object"}},
        "triggers": {"이벤트_수정": {
            "type": "OpenApiConnection", "recurrence": {"frequency": "Minute", "interval": 1},
            "splitOn": "@triggerOutputs()?['body/value']",
            "conditions": [{"expression": "@equals(triggerOutputs()?['body/Status/Value'],'업무가이드생성중')"}],
            "inputs": {"host": {"apiId": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline",
                                "connectionName": "shared_sharepointonline", "operationId": "GetOnChangedItems"},
                       "parameters": {"dataset": c["site"], "table": c["events"]},
                       "authentication": "@parameters('$authentication')"}}},
        "actions": {
            "설정": {"type": "Compose", "runAfter": {}, "inputs": {
                "site": c["site"], "events": c["events"], "eventsites": c["eventsites"],
                "activitylog": c["activitylog"], "library": c["guide_library"], "folder": c["guide_folder"],
                **{k: c[k] for k in ("site_prefix", "pay_method", "dispose_note", "footer")}}},
            "처리": {"type": "Scope", "runAfter": {"설정": ["Succeeded"]}, "actions": try_actions},
            "실패_처리": {"type": "Scope", "runAfter": {"처리": ["Failed", "TimedOut"]}, "actions": catch},
        },
    }


def flow_body():
    return {"properties": {
        "displayName": NAME, "state": "Started", "definition": definition(),
        "connectionReferences": {
            "shared_sharepointonline": {
                "connectionName": CONFIG["sp_connection"], "source": "Embedded",
                "id": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline", "tier": "NotSpecified"},
            "shared_onedriveforbusiness": {
                "connectionName": CONFIG["od_connection"], "source": "Embedded",
                "id": "/providers/Microsoft.PowerApps/apis/shared_onedriveforbusiness", "tier": "NotSpecified"}}}}


def call(method, url, body=None):
    tok = subprocess.check_output("az account get-access-token --resource https://service.flow.microsoft.com/ "
                                  "--query accessToken -o tsv", shell=True, text=True).strip()
    req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code}: {e.read().decode()[:3000]}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump")
    ap.add_argument("--create", action="store_true")
    ap.add_argument("--flow-id")
    a = ap.parse_args()
    if a.dump:
        json.dump(flow_body(), open(a.dump, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    base = f"https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/{CONFIG['env']}/flows"
    if a.flow_id:
        print("UPDATED", call("PATCH", f"{base}/{a.flow_id}?api-version=2016-11-01", flow_body()).get("name"))
        call("POST", f"{base}/{a.flow_id}/start?api-version=2016-11-01")  # 수정하면 꺼지므로 다시 켠다
        print("STARTED")
    elif a.create:
        r = call("POST", f"{base}?api-version=2016-11-01", flow_body())
        print("CREATED", r.get("name"), r.get("properties", {}).get("state"))
