"""워크플로 'Fabrikam 경품이미지 수집' — 메일 첨부 이미지를 이벤트에 자동 연결하고, 없으면 사람에게 요청한다.

Events.Status 가 '정보입력대기' 이고 PrizeImageUrl 이 비어 있으면:
SourceMailIds 의 IntakeMails 첨부 중 첫 이미지 → GuideImages/prize 에 저장 → PrizeImageUrl 기록.
이미지가 없으면 MissingFields 에 '경품이미지' 를 추가 → 실무자가 앱(정보입력)에서 업로드.
AI 를 거치지 않는다 (LLM 으로 바이너리를 옮기면 느리고 손상됨).

메일 수집 계층(Cowork 등)은 메일 첨부를 IntakeMails 항목 첨부파일로 저장해야 한다.
사용법: python prize_flow.py [--dump out.json] [--create | --flow-id <id>]
"""
import argparse
import json

from guide_flow import CONFIG, T, call, sp

CONFIG = {**CONFIG,
          "intakemails": "<ID_090>",
          "prize_folder": "/GuideImages/prize",
          "image_ext": ["png", "jpg", "jpeg", "gif", "bmp", "webp"],
          "missing_label": "경품이미지"}
NAME = "Fabrikam 경품이미지 수집"
ID = "@triggerOutputs()?['body/ID']"


def definition():
    c = CONFIG
    missing = f"coalesce({T.format('MissingFields')},'')"
    ext = "toLower(last(split(item()?['DisplayName'],'.')))"
    log = lambda after, detail: sp("PostItem", {  # noqa: E731
        "table": c["activitylog"], "item/Title": "경품이미지 수집", "item/Actor": "Workflow", "item/EventId": ID,
        "item/FromStatus": "정보입력대기", "item/ToStatus": "정보입력대기", "item/Detail": detail}, after)
    found = {
        "첨부_내용": sp("GetAttachmentContent", {
            "table": c["intakemails"], "itemId": "@first(variables('이미지'))?['mail']",
            "attachmentId": "@first(variables('이미지'))?['Id']"}, {}),
        "이미지_저장": sp("CreateFile", {
            "folderPath": c["prize_folder"],
            "name": "@{triggerOutputs()?['body/ID']}_@{first(variables('이미지'))?['DisplayName']}",
            "body": "@body('첨부_내용')"}, {"첨부_내용": ["Succeeded"]}),
        "이미지_연결": sp("PatchItem", {
            "table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
            "item/PrizeImageUrl": "@{outputs('설정')?['site']}@{replace(body('이미지_저장')?['Path'],' ','%20')}"},
            {"이미지_저장": ["Succeeded"]}),
        "수집_기록": log({"이미지_연결": ["Succeeded"]},
                     "메일#@{first(variables('이미지'))?['mail']} 첨부 @{first(variables('이미지'))?['DisplayName']}"
                     " → @{body('이미지_저장')?['Path']}"),
    }
    not_found = {
        "입력_요청": sp("PatchItem", {
            "table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
            "item/MissingFields": f"@{{if(empty({missing}),outputs('설정')?['label'],"
                                  f"concat({missing},decodeUriComponent('%0A'),outputs('설정')?['label']))}}"}, {}),
        "요청_기록": log({"입력_요청": ["Succeeded"]},
                     "메일(@{triggerOutputs()?['body/SourceMailIds']})에 이미지 첨부 없음 → 실무자 입력 요청"),
    }
    try_actions = {
        "메일별": {"type": "Foreach", "runAfter": {},
                 "foreach": f"@split(replace(string(coalesce({T.format('SourceMailIds')},'')),' ',''),',')",
                 "actions": {
            "첨부_목록": sp("GetItemAttachments", {"table": c["intakemails"], "itemId": "@items('메일별')"}, {}),
            "이미지만": {"type": "Query", "runAfter": {"첨부_목록": ["Succeeded"]}, "inputs": {
                "from": "@body('첨부_목록')", "where": f"@contains(outputs('설정')?['ext'],{ext})"}},
            "이미지_추가": {"type": "Foreach", "runAfter": {"이미지만": ["Succeeded"]}, "foreach": "@body('이미지만')",
                       "actions": {"추가": {"type": "AppendToArrayVariable", "runAfter": {}, "inputs": {
                           "name": "이미지", "value": "@setProperty(item(),'mail',items('메일별'))"}}}},
        }, "runtimeConfiguration": {"concurrency": {"repetitions": 1}}},
        "이미지_있음": {"type": "If", "runAfter": {"메일별": ["Succeeded"]},
                    "expression": {"greater": ["@length(variables('이미지'))", 0]},
                    "actions": found, "else": {"actions": not_found}},
    }
    err = ("@{coalesce(first(body('실패_찾기'))?['outputs']?['body']?['message'],"
           "first(body('실패_찾기'))?['error']?['message'],'알 수 없음')}")
    catch = {
        "실패_찾기": {"type": "Query", "runAfter": {}, "inputs": {
            "from": "@result('처리')", "where": "@equals(item()?['status'],'Failed')"}},
        # 이미지 실패로 흐름을 멈추지 않는다: 사람 입력 요청 + 오류 내용만 남긴다
        "실패_입력요청": sp("PatchItem", {
            "table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
            "item/MissingFields": f"@{{concat({missing},if(empty({missing}),'',decodeUriComponent('%0A')),"
                                  "outputs('설정')?['label'])}",
            "item/LastError": "[경품이미지] " + err}, {"실패_찾기": ["Succeeded"]}),
        "실패_기록": log({"실패_입력요청": ["Succeeded"]}, "[경품이미지] " + err),
    }
    cond = (f"@and(equals(triggerOutputs()?['body/Status/Value'],'정보입력대기'),"
            f"empty(string(coalesce({T.format('PrizeImageUrl')},''))),"
            f"not(contains(string(coalesce({T.format('MissingFields')},'')),'{c['missing_label']}')))")
    return {
        "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
        "contentVersion": "1.0.0.0",
        "parameters": {"$authentication": {"defaultValue": {}, "type": "SecureObject"},
                       "$connections": {"defaultValue": {}, "type": "Object"}},
        "triggers": {"이벤트_수정": {
            "type": "OpenApiConnection", "recurrence": {"frequency": "Minute", "interval": 1},
            "splitOn": "@triggerOutputs()?['body/value']", "conditions": [{"expression": cond}],
            "inputs": {"host": {"apiId": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline",
                                "connectionName": "shared_sharepointonline", "operationId": "GetOnChangedItems"},
                       "parameters": {"dataset": c["site"], "table": c["events"]},
                       "authentication": "@parameters('$authentication')"}}},
        "actions": {
            "설정": {"type": "Compose", "runAfter": {}, "inputs": {
                "site": c["site"], "ext": c["image_ext"], "label": c["missing_label"]}},
            "이미지_변수": {"type": "InitializeVariable", "runAfter": {"설정": ["Succeeded"]},
                       "inputs": {"variables": [{"name": "이미지", "type": "array", "value": []}]}},
            "처리": {"type": "Scope", "runAfter": {"이미지_변수": ["Succeeded"]}, "actions": try_actions},
            "실패_처리": {"type": "Scope", "runAfter": {"처리": ["Failed", "TimedOut"]}, "actions": catch},
        },
    }


def flow_body():
    return {"properties": {
        "displayName": NAME, "state": "Started", "definition": definition(),
        "connectionReferences": {"shared_sharepointonline": {
            "connectionName": CONFIG["sp_connection"], "source": "Embedded",
            "id": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline", "tier": "NotSpecified"}}}}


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
        call("POST", f"{base}/{a.flow_id}/start?api-version=2016-11-01")
        print("STARTED")
    elif a.create:
        r = call("POST", f"{base}?api-version=2016-11-01", flow_body())
        print("CREATED", r.get("name"), r.get("properties", {}).get("state"))
