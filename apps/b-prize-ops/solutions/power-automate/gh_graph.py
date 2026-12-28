"""Standard 흐름 정의를 'GitHub Copilot 워크플로'(디자이너 그래프 포함) 형식으로 바꿔 Dataverse 에 쓴다.

GitHub 워크플로는 definition(실행용) + trigger.metadata.associatedData.graph(디자이너용) 두 부분으로 저장된다.
그래프 형식은 공식 문서가 없어 디자이너가 만든 워크플로(ref_v2.json 등)를 보고 맞췄다.
Scope 노드가 없으므로 오류 처리는 '마지막 단계가 실패/건너뜀일 때 실행'(runAfter) 체인으로 만든다.

사용법: python gh_graph.py {guide|word|prize} --workflow-id <Dataverse workflowid> [--dump out.json]
"""
import argparse
import json
import subprocess
import urllib.error
import urllib.parse
import urllib.request
import uuid

import guide_flow

CONFIG = {
    "dataverse": "https://contoso-org2.crm.dynamics.com",
    "flow_env": guide_flow.CONFIG["env"],
    # start 노드를 복사해 올 워크플로 (같은 Events 트리거를 디자이너로 만든 W2)
    "start_template_workflow": "<ID_165>",
    # 솔루션 연결 참조 (워크플로가 쓰는 이름 → 논리 이름/연결)
    "conn": {
        "shared_sharepointonline": {"ref": "shared_sharepointonline-1",
                                    "logical": "new_sharedsharepointonline_1b473664",
                                    "connection": guide_flow.CONFIG["sp_connection"], "displayName": "SharePoint",
                                    "icon": "https://static.powerapps.com/resource/ppcr/releases/v1.0.1827/1.0.1827.4902/sharepointonline/icon.png",
                                    "color": "#036C70"},
        "shared_onedriveforbusiness": {"ref": "shared_onedriveforbusiness",
                                       "logical": "new_sharedonedriveforbusiness_95097",
                                       "connection": guide_flow.CONFIG["od_connection"],
                                       "displayName": "비즈니스용 OneDrive",
                                       "icon": "https://res-1.cdn.office.net/files/fabric-cdn-prod_20251008.001/assets/brand-icons/product/svg/onedrive_48x1.svg",
                                       "color": "#0078D4"},
        "shared_wordonlinebusiness": {"ref": "shared_wordonlinebusiness",
                                      "logical": "new_sharedwordonlinebusiness_2f817dde",
                                      "connection": "shared-wordonlinebus-<CONNECTION_ID_1>",
                                      "displayName": "Word Online(Business)",
                                      "icon": "https://static.powerapps.com/resource/ppcr/releases/v1.0.1828/1.0.1828.4973/wordonlinebusiness/icon.png",
                                      "color": ""},
    },
    # Word 양식 위치 (Word Online 커넥터 기준: 그룹/드라이브/드라이브 내 경로)
    "word": {"source": "groups/<ID_028>",
             "drive": "b!pZDx6Fsdw0OLXkpKTpRHhthBX1nkmDFKn2KhU56mAZo3wgtLwBqjTrOq6VKgXReU",
             "template": "/template/guide_template.docx",
             "schema_cache": "word_schema.json",
             # 커넥터 런타임 (양식의 입력란 ID 를 읽을 때만 사용)
             "runtime": "https://<ENV_ID>.environment.api.powerplatform.com/connectors/runtime/"
                        "invoke/scalegroups/firstrelease/scaleunits/firstrelease-001/apis/wordonlinebusiness/connections/"},
}
DATA_OP = "providers/Microsoft.ProcessSimple/operationGroups/DataOperation"
BUILTIN = {  # 정의 type → 디자이너 함수 노드
    "Compose": ("composeNew", "Compose", "compose.svg"),
    "Select": ("select", "Select", "compose.svg"),
}
ALL = ["Succeeded", "Failed", "TimedOut", "Skipped"]


def _flat(params, prefix=""):
    out = {}
    for k, v in params.items():
        if k == "item" and not prefix or prefix and isinstance(v, dict):
            out.update(_flat(v, f"{prefix}{k}/"))
        else:
            out[prefix + k] = v
    return out


class Graph:
    def __init__(self, name):
        self.name, self.nodes, self.edges, self.mapping, self.x = name, [], [], {}, 250

    def _pos(self, h=66):
        p = {"x": self.x, "y": 538}
        self.x += 316
        return p, {"width": 240, "height": h}

    def start(self, display, api, op, inputs, template=None):
        """template: 디자이너가 만든 같은 트리거의 start 노드 config (출력 스키마가 있어야 splitOn 이 유지된다)."""
        c = CONFIG["conn"][api]
        nid = f"start-{uuid.uuid4()}"
        pos, meas = self._pos()
        if template:
            data = json.loads(json.dumps(template["data"]))
            data["config"]["connector"]["inputs"] = inputs
            self.nodes.append({"id": nid, "name": display, "type": "start", "version": 1, "position": pos,
                               "data": data, "measured": meas})
            return nid
        self.nodes.append({"id": nid, "name": display, "type": "start", "version": 1, "position": pos,
                           "data": {"config": {"triggerType": "connector", "connector": {
                               "apiName": api, "operationName": op, "connectionName": c["ref"], "inputs": inputs,
                               "displayName": display, "iconUri": c["icon"], "brandColor": c["color"],
                               "operationType": "OpenApiConnection", "triggerBatchMode": "Batch"}},
                               "outcomes": [{"id": "default", "label": "Default"}]}, "measured": meas})
        return nid

    def if_else(self, display, action_name, expression):
        nid, cid = f"ifElse-{uuid.uuid4()}", str(uuid.uuid4())
        pos, meas = self._pos(169)
        self.nodes.append({"id": nid, "name": display, "type": "ifElse", "version": 1, "position": pos,
                           "data": {"config": {"conditions": [{"id": cid, "name": "If",
                                                               "expression": json.dumps(expression, ensure_ascii=False, indent=2)}]},
                                    "outcomes": [{"id": f"condition:{cid}", "label": "If"}, {"id": "else", "label": "Else"}]},
                           "measured": meas})
        self.mapping[nid] = [action_name]
        return nid, f"condition:{cid}"

    def action(self, display, action_name, act, ids, extra=None):
        """정의 action 하나를 노드로 만든다. ids: 지금까지의 action 이름→nodeId. extra: 노드 config 추가값."""
        t = act["type"]
        if t == "OpenApiConnection":
            api = act["inputs"]["host"]["apiId"].rsplit("/", 1)[1]
            c = CONFIG["conn"][api]
            act["inputs"]["host"]["connectionName"] = c["ref"]
            nid = f"connector-{uuid.uuid4()}"
            config = {"apiName": api, "displayName": c["displayName"], "iconUri": c["icon"], "brandColor": c["color"],
                      "operationName": act["inputs"]["host"]["operationId"], "operationType": "OpenApiConnection",
                      "connectionName": c["ref"], "parameters": _flat(act["inputs"]["parameters"])}
            ntype = "connector"
        elif t in BUILTIN:
            op, label, icon = BUILTIN[t]
            nid = f"builtinFunction-{uuid.uuid4()}"
            params = {"inputs": act["inputs"]} if t == "Compose" else dict(act["inputs"])
            config = {"operationId": op, "operationName": op, "displayName": label, "category": DATA_OP,
                      "categoryDisplayName": "Data Operations",
                      "iconUri": f"https://logicappsv2resources.blob.core.windows.net/icons/{icon}",
                      "brandColor": "#8c6cff", "parameters": params}
            ntype = "builtinFunction"
        else:
            raise SystemExit(f"지원하지 않는 action type: {t} ({action_name})")
        config.update(extra or {})
        pos, meas = self._pos()
        node = {"id": nid, "name": display, "type": ntype, "version": 1, "position": pos,
                "data": {"config": config, "outcomes": [{"id": "default", "label": "Default"}]}, "measured": meas}
        ra = act.get("runAfter") or {}
        if any(s != ["Succeeded"] for s in ra.values()):
            node["data"]["settings"] = {"runAfter": {ids[k]: v for k, v in ra.items()}}
        self.nodes.append(node)
        act["metadata"] = {"description": display, "nodeId": nid}
        self.mapping[nid] = [action_name]
        return nid

    def edge(self, src, tgt, handle=None):
        e = {"id": f"edge-{src}-{handle + '-' if handle else ''}{tgt}", "source": src, "target": tgt}
        if handle:
            e["sourceHandle"] = handle
        self.edges.append(e)

    def associated(self, conn_refs):
        return {"graph": {"name": self.name, "nodes": self.nodes, "edges": self.edges,
                          "connectionReferences": conn_refs}, "nodeActionMapping": self.mapping}


def conn_refs(apis):
    out = {}
    for api in apis:
        c = CONFIG["conn"][api]
        out[c["ref"]] = {"api": {"name": api}, "connection": {"connectionReferenceLogicalName": c["logical"]},
                         "runtimeSource": "embedded", "connectionName": c["connection"]}
    return out


def error_message(steps, skip=()):
    """처음 실패한 단계의 이름과 메시지 (Scope 의 result() 대신)."""
    expr = "'알 수 없음'"
    for name, display in reversed(steps):
        if name in skip:
            continue
        a = f"actions('{name}')"
        expr = (f"if(equals({a}?['status'],'Failed'),concat('{display}: ',string(coalesce({a}?['outputs']?['body']?['message'],"
                f"{a}?['error']?['message'],'오류'))),{expr})")
    return "@{" + expr + "}"


def build_guide():
    src = guide_flow.definition()
    trig = src["triggers"]["이벤트_수정"]
    proc = src["actions"]["처리"]["actions"]
    cond_expr = {"and": [{"equals": ["@triggerOutputs()?['body/Status/Value']", "업무가이드생성중"]}]}

    # Scope/If 를 풀어 한 줄로: 이미지 가져오기는 이미지가 없으면 실패하고, 이미지_src 가 그 결과를 보고 처리한다
    img = proc.pop("이미지_확인")["actions"]["이미지_가져오기"]
    order = [("설정", src["actions"]["설정"])]
    for k, v in proc.items():
        order.append((k, v))
        if k == "파일명":
            order.append(("이미지_가져오기", img))
    acts = dict(order)
    acts["설정"]["runAfter"] = {}
    acts["극장_조회"]["runAfter"] = {"설정": ["Succeeded"]}
    acts["이미지_가져오기"]["runAfter"] = {"파일명": ["Succeeded"]}
    acts["이미지_src"]["runAfter"] = {"이미지_가져오기": ALL}

    ID = "@triggerOutputs()?['body/ID']"
    T = "triggerOutputs()?['body/{}']"
    main = [(k, k.replace("_", " ")) for k, _ in order]
    msg = "[가이드] " + error_message(main, skip={"이미지_가져오기", "HTML_삭제"})
    sp = guide_flow.sp
    errs = [
        ("오류_표시", sp("PatchItem", {"table": guide_flow.CONFIG["events"], "id": ID,
                                     "item/Title": f"@{T.format('Title')}", "item/Status/Value": "오류",
                                     "item/LastError": msg}, {"기록": ["Failed", "TimedOut", "Skipped"]})),
        ("오류_기록", sp("PostItem", {"table": guide_flow.CONFIG["activitylog"], "item/Title": "업무가이드 생성",
                                     "item/Actor": "Workflow", "item/EventId": ID,
                                     "item/FromStatus": "업무가이드생성중", "item/ToStatus": "오류",
                                     "item/Detail": msg}, {"오류_표시": ["Succeeded"]})),
    ]
    order += errs

    g = Graph(f"{guide_flow.NAME}")
    start = g.start("항목 또는 파일이 수정될 때", "shared_sharepointonline", "GetOnChangedItems",
                    trig["inputs"]["parameters"])
    if_id, handle = g.if_else("업무가이드 생성 대상", "업무가이드_생성_대상", cond_expr)
    g.edge(start, if_id)
    ids, prev, branch = {}, None, {}
    for name, act in order:
        display = name.replace("_", " ")
        nid = g.action(display, name, act, ids)
        ids[name] = nid
        g.edge(prev or if_id, nid, None if prev else handle)
        prev = nid
        branch[name] = act
    branch["설정"].pop("runAfter", None)

    refs = conn_refs(["shared_sharepointonline", "shared_onedriveforbusiness"])
    trigger = dict(trig)
    trigger["inputs"]["host"]["connectionName"] = CONFIG["conn"]["shared_sharepointonline"]["ref"]
    trigger["metadata"] = {"associatedData": g.associated(refs)}
    defn = {k: v for k, v in src.items() if k not in ("triggers", "actions")}
    defn["triggers"] = {f"trigger_{start.replace('-', '_')}": trigger}
    defn["actions"] = {"업무가이드_생성_대상": {
        "type": "If", "expression": cond_expr, "actions": branch, "else": {"actions": {}},
        "metadata": {"description": "업무가이드 생성 대상", "nodeId": if_id}}}
    return {"properties": {"connectionReferences": refs, "definition": defn}, "schemaVersion": "1.0.0.0"}


def _token(resource):
    return subprocess.check_output(f"az account get-access-token --resource {resource} --query accessToken -o tsv",
                                   shell=True, text=True).strip()


def word_fields():
    """양식의 입력란 제목 → 커넥터 키(콘텐츠 컨트롤 ID). 양식을 Word 에서 고쳐도 다시 실행하면 맞춰진다."""
    w = CONFIG["word"]
    q = urllib.parse.urlencode({"source": w["source"], "drive": w["drive"], "file": w["template"]})
    url = f"{w['runtime']}{CONFIG['conn']['shared_wordonlinebusiness']['connection']}/api/templates/schema?{q}"
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {_token('https://apihub.azure.com')}"})
    try:
        with urllib.request.urlopen(req) as r:
            props = json.loads(r.read())["items"]["properties"]
        json.dump(props, open(CONFIG["word"]["schema_cache"], "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    except urllib.error.HTTPError as e:
        # 커넥터가 일시적으로 파일을 못 여는 경우가 있어 마지막으로 읽은 스키마를 쓴다
        print(f"양식 스키마 실시간 조회 실패 → 캐시 사용 ({e.read().decode()[:120]})")
        props = json.load(open(CONFIG["word"]["schema_cache"], encoding="utf-8"))
    return {v["x-ms-summary"]: k for k, v in props.items()}, props


def start_template(workflow_id):
    """디자이너가 만든 워크플로의 start 노드 (같은 SharePoint 트리거)."""
    cd = json.loads(dv("GET", f"workflows({workflow_id})?$select=clientdata")["clientdata"])
    trig = next(iter(cd["properties"]["definition"]["triggers"].values()))
    ad = trig["metadata"]["associatedData"]
    ad = json.loads(ad) if isinstance(ad, str) else ad
    return next(n for n in ad["graph"]["nodes"] if n["type"] == "start")


def word_action(op, params, run_after):
    return {"type": "OpenApiConnection", "runAfter": run_after, "inputs": {
        "host": {"apiId": "/providers/Microsoft.PowerApps/apis/shared_wordonlinebusiness",
                 "connectionName": "shared_wordonlinebusiness", "operationId": op},
        "parameters": {"source": CONFIG["word"]["source"], "drive": CONFIG["word"]["drive"], **params}}}


def blank_png():
    import base64
    import struct
    import zlib

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(b"\x00\xff\xff\xff")) + chunk(b"IEND", b""))
    return base64.b64encode(png).decode()


def word_values():
    """양식 입력란 제목 → 값 식. 고정 문구는 양식 문서에 있다."""
    T = guide_flow.T
    s = lambda f: f"string(coalesce({T.format(f)},''))"  # noqa: E731
    owner = f"coalesce({T.format('Assignee/DisplayName')},'담당자')"
    start, end = guide_flow.kst("StartDate"), guide_flow.kst("EndDate")
    md = guide_flow.md
    remain = T.format("RemainingItem/Value")
    chk = lambda val: f"@{{if(equals({remain},'{val}'),'☑','☐')}}"  # noqa: E731
    untilx = f"equals({T.format('UntilExhausted')},true)"
    img = "actions('이미지_가져오기')"
    return {
        "인사_담당자": f"@{{{owner}}}",
        "인사_영화": f"@{{{s('MovieTitle')}}}",
        "영화": f"@{{{s('MovieTitle')}}}",
        "경품내용": f"<@{{{s('MovieTitle')}}}> @{{{s('PrizeName')}}}",
        "증정기간": f"@{{if(empty({T.format('StartDate')}),'',concat({md(start)},'~',{md(end)}))}}",
        "입고일정": (f"@{{if(or(empty({T.format('StartDate')}),empty({s('Shipper')})),'',"
                 f"concat('[입고 일정 : ~ ',{md(f'addDays({start},-1)')},'까지 / ',{s('Shipper')},']'))}}"),
        "증정기준": f"@{{concat('1좌석당 1개 ',if({untilx},'선착순 증정 (소진 시 종료)','증정'))}}",
        "고객안내": f"@{{{s('CustomerNotice')}}}",
        "특전이미지": (f"@if(equals({img}?['status'],'Succeeded'),{img}?['outputs']?['body'],"
                  f"json('{{\"$content-type\":\"image/png\",\"$content\":\"{blank_png()}\"}}'))"),
        "회수": chk("회수(배급사 회수)"),
        "행랑": chk("회수(행랑발송)"),
        "폐기": chk("자체 폐기"),
        "배급사": f"@{{if(empty({s('Distributor')}),'',concat('(',{s('Distributor')},')'))}}",
        "담당자": f"@{{{owner}}}",
        "경품명": f"@{{{s('PrizeName')}}}",
        "극장목록": "@body('극장_표')",
        # 디자이너가 xpath/sum 을 모르므로 극장별 수량만큼 토큰을 만들어 개수를 센다
        "합계": ("@{formatNumber(if(empty(body('수량')),0,"
               "length(split(join(body('수량'),','),','))),'#,##0')}"),
        "키워드_영화": f"@{{replace({s('MovieTitle')},' ','')}}",
        "키워드_경품": f"@{{{s('PrizeName')}}}",
        "키워드_증정": f"@{{if({untilx},'선착순 증정','증정')}}",
        "키워드_회수": (f"@{{if(equals({remain},'자체 폐기'),'자체폐기',"
                   f"if(equals({remain},'회수(행랑발송)'),'행랑발송','배급사회수'))}}"),
        "키워드_담당자": f"담당자: @{{{owner}}}",
    }


def build_word_guide():
    """업무가이드: Word 양식 채우기 → .docx 저장 → PDF 변환·저장 → 이벤트 갱신."""
    c, T, sp = guide_flow.CONFIG, guide_flow.T, guide_flow.sp
    keys, props = word_fields()
    values = word_values()
    missing = set(values) - set(keys)
    if missing:
        raise SystemExit(f"양식에 없는 입력란: {sorted(missing)}")
    ID = "@triggerOutputs()?['body/ID']"
    title = T.format("MovieTitle")
    for ch in '\\/:*?"<>|#%':
        # 디자이너는 '\' 를 이스케이프로 읽으므로 인코딩으로 넣는다
        lit = "decodeUriComponent('%5C')" if ch == "\\" else f"'{ch}'"
        title = f"replace({title},{lit},'_')"
    lib_url = f"{c['site']}{c['guide_folder']}"
    url = f"{lib_url}/@{{uriComponent(outputs('파일명'))}}.pdf"
    docx_url = f"{lib_url}/@{{uriComponent(outputs('파일명'))}}.docx"
    sites = "@body('극장_조회')?['value']"
    order = [
        ("극장_조회", sp("GetItems", {"table": c["eventsites"],
                                    "$filter": f"EventId eq @{{{T.format('ID')}}} and FinalQty gt 0",
                                    "$orderby": "Title asc", "$top": 500}, {})),
        ("극장_표", {"type": "Select", "runAfter": {"극장_조회": ["Succeeded"]}, "inputs": {"from": sites, "select": {
            "극장": f"{c['site_prefix']}@{{item()?['Title']}}",
            "수량": "@{formatNumber(float(item()?['FinalQty']),'#,##0')}"}}}),
        ("수량", {"type": "Select", "runAfter": {"극장_표": ["Succeeded"]},
                "inputs": {"from": sites, "select": "@join(range(0,int(float(item()?['FinalQty']))),',')"}}),
        ("파일명", {"type": "Compose", "runAfter": {"수량": ["Succeeded"]},
                 "inputs": f"@{{concat({T.format('ID')},'_',{T.format('YearWeek')},'_',{title})}}"}),
        # 사이트 밖 주소이거나 이미지가 없으면 실패하고, 양식 채우기가 빈 이미지로 대신한다
        ("이미지_가져오기", sp("GetFileContentByPath", {
            "path": f"@decodeUriComponent(replace(string(coalesce({T.format('PrizeImageUrl')},'')),'{c['site']}',''))",
            "inferContentType": True}, {"파일명": ["Succeeded"]})),
        ("양식_채우기", word_action("CreateFileItem", {
            "file": CONFIG["word"]["template"], **{f"dynamicFileSchema/{keys[k]}": v for k, v in values.items()}},
            {"이미지_가져오기": ALL})),
        ("문서_저장", sp("CreateFile", {"folderPath": c["guide_folder"], "name": "@{outputs('파일명')}.docx",
                                     "body": "@body('양식_채우기')"}, {"양식_채우기": ["Succeeded"]})),
        ("PDF_변환", word_action("GetFilePDF", {"file": "/@{outputs('파일명')}.docx"}, {"문서_저장": ["Succeeded"]})),
        ("PDF_저장", sp("CreateFile", {"folderPath": c["guide_folder"], "name": "@{outputs('파일명')}.pdf",
                                     "body": "@body('PDF_변환')"}, {"PDF_변환": ["Succeeded"]})),
        ("이벤트_갱신", sp("PatchItem", {"table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
                                     "item/Status/Value": "업무가이드검수", "item/GuideImageUrl": url,
                                     "item/LastError": ""}, {"PDF_저장": ["Succeeded"]})),
        ("기록", sp("PostItem", {"table": c["activitylog"], "item/Title": "업무가이드 생성", "item/Actor": "Workflow",
                               "item/EventId": ID, "item/FromStatus": "업무가이드생성중", "item/ToStatus": "업무가이드검수",
                               "item/Detail": f"극장 @{{length(body('극장_조회')?['value'])}}곳 / PDF {url} / Word {docx_url}"},
                   {"이벤트_갱신": ["Succeeded"]})),
    ]
    order[0][1]["runAfter"] = {}
    main = [(k, k.replace("_", " ")) for k, _ in order]
    msg = "[가이드] " + error_message(main, skip={"이미지_가져오기"})
    order += [
        ("오류_표시", sp("PatchItem", {"table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
                                    "item/Status/Value": "오류", "item/LastError": msg},
                       {"기록": ["Failed", "TimedOut", "Skipped"]})),
        ("오류_기록", sp("PostItem", {"table": c["activitylog"], "item/Title": "업무가이드 생성", "item/Actor": "Workflow",
                                    "item/EventId": ID, "item/FromStatus": "업무가이드생성중", "item/ToStatus": "오류",
                                    "item/Detail": msg}, {"오류_표시": ["Succeeded"]})),
    ]
    for _, act in order:
        act["inputs"].pop("authentication", None) if isinstance(act.get("inputs"), dict) else None

    schema = {"dynamicFileSchema": {"type": "object", "required": [], "properties": {
        k: {**{kk: vv for kk, vv in v.items() if kk != "x-ms-summary"}, "title": v["x-ms-summary"],
            "x-ms-property-name-alias": k} for k, v in props.items()}}}
    g = Graph(f"{guide_flow.NAME}")
    trig_params = {"dataset": c["site"], "table": c["events"]}
    start = g.start("항목 또는 파일이 수정될 때", "shared_sharepointonline", "GetOnChangedItems", trig_params,
                    start_template(CONFIG["start_template_workflow"]))
    cond = {"and": [{"equals": ["@triggerOutputs()?['body/Status/Value']", "업무가이드생성중"]}]}
    if_id, handle = g.if_else("업무가이드 생성 대상", "업무가이드_생성_대상", cond)
    g.edge(start, if_id)
    ids, prev, branch = {}, None, {}
    for name, act in order:
        extra = {"resolvedDynamicSchemas": schema} if name == "양식_채우기" else None
        nid = g.action(name.replace("_", " "), name, act, ids, extra)
        ids[name] = nid
        g.edge(prev or if_id, nid, None if prev else handle)
        prev, branch[name] = nid, act
    branch["극장_조회"].pop("runAfter", None)

    apis = ["shared_sharepointonline", "shared_wordonlinebusiness"]
    refs = conn_refs(apis)
    trigger = {"type": "OpenApiConnection", "recurrence": {"frequency": "Minute", "interval": 1},
               "splitOn": "@triggerOutputs()?['body/value']",
               "inputs": {"host": {"apiId": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline",
                                   "connectionName": CONFIG["conn"]["shared_sharepointonline"]["ref"],
                                   "operationId": "GetOnChangedItems"},
                          "parameters": trig_params, "authentication": "@parameters('$authentication')"},
               "metadata": {"associatedData": g.associated(refs)}}
    defn = {k: v for k, v in guide_flow.definition().items() if k not in ("triggers", "actions")}
    defn["triggers"] = {f"trigger_{start.replace('-', '_')}": trigger}
    defn["actions"] = {"업무가이드_생성_대상": {
        "type": "If", "expression": cond, "actions": branch, "else": {"actions": {}},
        "metadata": {"description": "업무가이드 생성 대상", "nodeId": if_id}}}
    return {"properties": {"connectionReferences": refs, "definition": defn}, "schemaVersion": "1.0.0.0"}


def build_prize():
    """경품이미지 수집: 원본 메일 첨부를 한 번에 조회 → 첫 이미지 → 있으면 저장·연결, 없으면 실무자 입력 요청.
    반복문·변수 없이 SharePoint REST 한 번($expand=AttachmentFiles)과 Select 두 번으로 첫 이미지를 고른다."""
    import prize_flow
    c, T, sp = prize_flow.CONFIG, guide_flow.T, guide_flow.sp
    ID = "@triggerOutputs()?['body/ID']"
    label = c["missing_label"]
    missing = f"string(coalesce({T.format('MissingFields')},''))"
    ids = f"replace(string(coalesce({T.format('SourceMailIds')},'')),' ','')"
    filt = f"if(empty({ids}),'ID eq 0',concat('ID eq ',join(split({ids},','),' or ID eq ')))"
    # 디자이너가 xpath 를 모르므로 Select 로 처리한다:
    # 메일별 첨부 배열을 문자열로 → 이어 붙여 하나의 배열로 → 이미지면 'URL|' → 첫 번째 URL
    joined = "join(body('메일별_첨부'),'')"
    flat = (f"@json(if(empty({joined}),'[]',"
            f"replace(replace({joined},'[]',''),'][',',')))")
    exts = ",".join(f"'{e.lower()}'" for e in c["image_ext"])
    is_img = f"contains(createArray({exts}),toLower(last(split(item()?['FileName'],'.'))))"
    first = "@first(split(join(body('이미지_후보'),''),'|'))"
    url, parts = "outputs('첫_이미지')", "split(outputs('첫_이미지'),'/')"
    fname = f"last({parts})"
    # 첨부 ID = 사이트 기준 경로를 두 번 URL 인코딩한 값 (예: %252fLists%252f...)
    n = len(urllib.parse.urlparse(c["site"]).path)
    att_id = f"uriComponent(uriComponent(substring({url},{n},sub(length({url}),{n}))))"
    log = lambda after, detail: sp("PostItem", {  # noqa: E731
        "table": c["activitylog"], "item/Title": "경품이미지 수집", "item/Actor": "Workflow", "item/EventId": ID,
        "item/FromStatus": "정보입력대기", "item/ToStatus": "정보입력대기", "item/Detail": detail}, after)
    add_label = f"@{{if(empty({missing}),'{label}',concat({missing},decodeUriComponent('%0A'),'{label}'))}}"
    pre = [
        ("메일_첨부", sp("HttpRequest", {
            "parameters/method": "GET",
            "parameters/uri": (f"_api/web/lists(guid'{c['intakemails']}')/items?$select=ID,AttachmentFiles/FileName,"
                               f"AttachmentFiles/ServerRelativeUrl&$expand=AttachmentFiles&$filter=@{{{filt}}}"),
            "parameters/headers": {"Accept": "application/json;odata=nometadata"}}, {})),
        ("메일별_첨부", {"type": "Select", "runAfter": {"메일_첨부": ["Succeeded"]}, "inputs": {
            "from": "@body('메일_첨부')?['value']", "select": "@string(item()?['AttachmentFiles'])"}}),
        ("이미지_후보", {"type": "Select", "runAfter": {"메일별_첨부": ["Succeeded"]}, "inputs": {
            "from": flat, "select": f"@if({is_img},concat(item()?['ServerRelativeUrl'],'|'),'')"}}),
        ("첫_이미지", {"type": "Compose", "runAfter": {"이미지_후보": ["Succeeded"]}, "inputs": first}),
    ]
    found = [
        ("첨부_내용", sp("GetAttachmentContent", {
            "table": c["intakemails"], "itemId": f"@{{{parts}[sub(length({parts}),2)]}}",
            "attachmentId": f"@{{{att_id}}}"}, {})),
        ("이미지_저장", sp("CreateFile", {"folderPath": c["prize_folder"], "name": f"@{{triggerOutputs()?['body/ID']}}_@{{{fname}}}",
                                       "body": "@body('첨부_내용')"}, {"첨부_내용": ["Succeeded"]})),
        ("이미지_연결", sp("PatchItem", {"table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
                                      "item/PrizeImageUrl": f"{c['site']}@{{replace(body('이미지_저장')?['Path'],' ','%20')}}"},
                         {"이미지_저장": ["Succeeded"]})),
        ("수집_기록", log({"이미지_연결": ["Succeeded"]}, f"첨부 @{{{url}}} → @{{body('이미지_저장')?['Path']}}")),
    ]
    main = [(k, k.replace("_", " ")) for k, _ in found]
    msg = "[경품이미지] " + error_message(main)
    found += [
        # 이미지 처리 실패로 흐름을 멈추지 않는다: 실무자 입력 요청 + 오류 내용 기록
        ("실패_입력요청", sp("PatchItem", {"table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
                                       "item/MissingFields": add_label, "item/LastError": msg},
                          {"수집_기록": ["Failed", "TimedOut", "Skipped"]})),
        ("실패_기록", log({"실패_입력요청": ["Succeeded"]}, msg)),
    ]
    not_found = [
        ("입력_요청", sp("PatchItem", {"table": c["events"], "id": ID, "item/Title": f"@{T.format('Title')}",
                                    "item/MissingFields": add_label}, {})),
        ("요청_기록", log({"입력_요청": ["Succeeded"]},
                      "메일(@{triggerOutputs()?['body/SourceMailIds']})에 이미지 첨부 없음 → 실무자 입력 요청")),
    ]
    for _, act in pre + found + not_found:
        act["inputs"].pop("authentication", None) if isinstance(act.get("inputs"), dict) else None

    g = Graph(f"{prize_flow.NAME}")
    trig_params = {"dataset": c["site"], "table": c["events"]}
    start = g.start("항목 또는 파일이 수정될 때", "shared_sharepointonline", "GetOnChangedItems", trig_params,
                    start_template(CONFIG["start_template_workflow"]))
    cond = {"and": [
        {"equals": ["@triggerOutputs()?['body/Status/Value']", "정보입력대기"]},
        {"equals": [f"@string(coalesce({T.format('PrizeImageUrl')},''))", ""]},
        {"not": {"contains": [f"@{missing}", label]}}]}
    if_id, handle = g.if_else("경품이미지 수집 대상", "경품이미지_수집_대상", cond)
    g.edge(start, if_id)

    ids_, prev, branch = {}, None, {}
    for name, act in pre:
        nid = g.action(name.replace("_", " "), name, act, ids_)
        ids_[name] = nid
        g.edge(prev or if_id, nid, None if prev else handle)
        prev, branch[name] = nid, act
    branch["메일_첨부"].pop("runAfter", None)

    has = {"not": {"equals": ["@string(outputs('첫_이미지'))", ""]}}
    has_id, has_handle = g.if_else("이미지 있음", "이미지_있음", has)
    g.edge(prev, has_id)
    # 첨부 조회가 실패해도 '없음' 쪽으로 가서 실무자에게 입력을 요청한다
    g.nodes[-1]["data"]["settings"] = {"runAfter": {ids_["첫_이미지"]: ALL}}

    def chain(steps, handle_, y):
        out, p = {}, None
        for name, act in steps:
            nid = g.action(name.replace("_", " "), name, act, ids_)
            g.nodes[-1]["position"]["y"] = y
            ids_[name] = nid
            g.edge(p or has_id, nid, None if p else handle_)
            p, out[name] = nid, act
        out[steps[0][0]]["runAfter"] = {}
        return out

    x0 = g.x
    yes = chain(found, has_handle, 538)
    g.x = x0
    no = chain(not_found, "else", 760)
    g.x = max(g.x, x0)
    branch["이미지_있음"] = {"type": "If", "runAfter": {"첫_이미지": ALL}, "expression": has,
                          "actions": yes, "else": {"actions": no},
                          "metadata": {"description": "이미지 있음", "nodeId": has_id}}

    refs = conn_refs(["shared_sharepointonline"])
    trigger = {"type": "OpenApiConnection", "recurrence": {"frequency": "Minute", "interval": 1},
               "splitOn": "@triggerOutputs()?['body/value']",
               "inputs": {"host": {"apiId": "/providers/Microsoft.PowerApps/apis/shared_sharepointonline",
                                   "connectionName": CONFIG["conn"]["shared_sharepointonline"]["ref"],
                                   "operationId": "GetOnChangedItems"},
                          "parameters": trig_params, "authentication": "@parameters('$authentication')"},
               "metadata": {"associatedData": g.associated(refs)}}
    defn = {k: v for k, v in guide_flow.definition().items() if k not in ("triggers", "actions")}
    defn["triggers"] = {f"trigger_{start.replace('-', '_')}": trigger}
    defn["actions"] = {"경품이미지_수집_대상": {
        "type": "If", "expression": cond, "actions": branch, "else": {"actions": {}},
        "metadata": {"description": "경품이미지 수집 대상", "nodeId": if_id}}}
    return {"properties": {"connectionReferences": refs, "definition": defn}, "schemaVersion": "1.0.0.0"}


def dv(method, path, body=None):
    tok = subprocess.check_output(f"az account get-access-token --resource {CONFIG['dataverse']} --query accessToken -o tsv",
                                  shell=True, text=True).strip()
    req = urllib.request.Request(f"{CONFIG['dataverse']}/api/data/v9.2/{path}", method=method,
                                 data=json.dumps(body).encode() if body else None,
                                 headers={"Authorization": f"Bearer {tok}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code}: {e.read().decode()[:3000]}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("kind", choices=["guide", "word", "prize"])
    ap.add_argument("--workflow-id")
    ap.add_argument("--dump")
    a = ap.parse_args()
    body = {"guide": build_guide, "word": build_word_guide, "prize": build_prize}[a.kind]()
    if a.dump:
        json.dump(body, open(a.dump, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    if a.workflow_id:
        # 디자이너에서 열면 미게시 초안이 생겨 저장이 막히므로 먼저 게시한다
        dv("POST", "PublishXml", {"ParameterXml": f"<importexportxml><workflows><workflow>{{{a.workflow_id}}}"
                                                  "</workflow></workflows></importexportxml>"})
        dv("PATCH", f"workflows({a.workflow_id})", {"clientdata": json.dumps(body, ensure_ascii=False)})
        print("WRITTEN", a.workflow_id)
