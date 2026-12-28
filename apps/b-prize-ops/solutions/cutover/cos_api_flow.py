"""COS 등록 도구 워크플로(573d5a75…)를 Mock 에서 Fabrikam DEV API 호출로 바꾼다.

  python -X utf8 cos_api_flow.py --dry-run   # 정의 생성(키는 ***) + 로컬 시뮬레이션 + p9 본문 비교
  python -X utf8 cos_api_flow.py --deploy    # %TEMP%\\fabrikam_k.txt 의 키를 넣어 배포 (키는 화면에 찍지 않는다)

흐름(한 줄): 입력 → 기본값 → 코드표 → 값 → 대상극장 → 대상영화 → 누락 → 누락정리 → 극장번호_확인
           → 상품 → 상품_완성 → 요청본문 → COS_등록_API → 응답 → 판정 → Respond_to_the_agent
극장번호_확인 은 COS 극장번호(fabrikamSiteNo)가 빈 극장이 하나라도 있으면 일부러 실패해 API 호출을 건너뛰게 한다.
"""
import argparse
import copy
import json
import os
import sys
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
WF_ID = "<ID_079>"
API_URL = "https://dev-openapi.fabrikam.co.kr/gateway/FabrikamMsCopilotAPI/oap/saprmEvnt/createSaprmEvnt"
KEY_FILE = os.path.join(os.environ.get("TEMP", HERE), "fabrikam_k.txt")
ALL = ["Succeeded", "Failed", "TimedOut", "Skipped"]
DATA_OP = "providers/Microsoft.ProcessSimple/operationGroups/DataOperation"
RESPOND = "Respond_to_the_agent"

# ---------- 식 조각 ----------
EV = "outputs('입력')?['event']"
PZ = "outputs('입력')?['prize']"
DF = "outputs('입력')?['prize']?['defaults']"
B = "outputs('기본값')"
V = "outputs('값')"
N = "actions('누락정리')?['outputs']"
H = "actions('COS_등록_API')"
R = "actions('응답')?['outputs']"


def s(x):
    """null 이면 '' 인 문자열."""
    return f"string(coalesce({x},''))"


def ts(x):
    return f"trim({s(x)})"


def ymd(x):
    return f"replace(take({s(x)},10),'-','')"


def code(group, x):
    return f"coalesce(outputs('코드표')?['{group}']?[{ts(x)}],{ts(x)})"


def qty(x):
    return f"string(int(first(split({s(x)},'.'))))"


def yn(x, yes="createArray('Y','YES','TRUE','예','1')"):
    return f"if(contains({yes},toUpper({ts(x)})),'Y','N')"


DEFAULT_KEYS = ["구매인정매출유형", "구매인정일구분", "공휴일구매인정", "구매인정요일", "동일회차지급제한",
                "발권티켓수_최소", "발권티켓수_최대", "무료티켓여부", "이벤트지급구분"]

CODES = {
    "지급구분": {"판매번호": "04", "회원가입판매번호": "05"},
    "매출유형": {"발매": "02", "상품": "03", "ALL": "04", "전체": "04"},
    "인정일": {"상영일": "01", "판매일": "02", "상영+판매일": "03", "상영일+판매일": "03"},
    "공휴일": {"인정": "1", "불가": "0"},
    "무료티켓": {"YES": "Y", "Y": "Y", "예": "Y", "포함": "Y", "NO": "N", "N": "N", "아니오": "N", "미포함": "N"},
    "클럽등급": {"일반": "01", "아티스트": "02"},
    "잔여": {"자체 폐기": "01", "자체폐기": "01", "폐기": "01", "회수(행랑발송)": "02",
             "회수(배급사 회수)": "03", "회수(배급사회수)": "03", "회수": "03"},
}


def days_expr():
    d = f"replace({ts(B + chr(63) + '[' + chr(39) + '구매인정요일' + chr(39) + ']')},' ','')"
    bits = ",".join(f"if(contains(split({d},','),'{c}'),'1','0')" for c in "일월화수목금토")
    is_bits = f"and(equals(length({d}),7),empty(replace(replace({d},'0',''),'1','')))"
    return f"@if({is_bits},{d},concat({bits}))"


def build_actions(key):
    a = {}
    a["입력"] = {"type": "Compose", "inputs": "@json(trim(string(triggerBody()?['text'])))"}
    a["기본값"] = {"type": "Compose", "inputs": {
        k: f"@{ts(f'coalesce({DF}?[{chr(39)}{k}{chr(39)}],{DF}?[{chr(39)}COS_{k}{chr(39)}])')}" for k in DEFAULT_KEYS}}
    a["코드표"] = {"type": "Compose", "inputs": CODES}
    a["값"] = {"type": "Compose", "inputs": {
        "start": f"@{ymd(EV + chr(63) + '[' + chr(39) + 'startDate' + chr(39) + ']')}",
        "end": f"@{ymd(EV + chr(63) + '[' + chr(39) + 'endDate' + chr(39) + ']')}",
        "paydiv": f"@{code('지급구분', B + '?[' + chr(39) + '이벤트지급구분' + chr(39) + ']')}",
        "salitm": f"@{code('매출유형', B + '?[' + chr(39) + '구매인정매출유형' + chr(39) + ']')}",
        "rcgnDiv": f"@{code('인정일', B + '?[' + chr(39) + '구매인정일구분' + chr(39) + ']')}",
        "hldy": f"@{code('공휴일', B + '?[' + chr(39) + '공휴일구매인정' + chr(39) + ']')}",
        "free": f"@{code('무료티켓', 'toUpper(' + ts(B + '?[' + chr(39) + '무료티켓여부' + chr(39) + ']') + ')')}",
        "days": days_expr(),
        "samseq": f"@{B}?['동일회차지급제한']",
        "tktMin": f"@{B}?['발권티켓수_최소']",
        "tktMax": f"@{B}?['발권티켓수_최대']",
        "clubGrade": f"@{code('클럽등급', PZ + '?[' + chr(39) + 'certClub' + chr(39) + ']')}",
        "chrgr": f"@if(empty({ts(EV + '?[' + chr(39) + 'assigneeEmpId' + chr(39) + ']')}),'ab0000',"
                 f"{ts(EV + '?[' + chr(39) + 'assigneeEmpId' + chr(39) + ']')})",
        "exhs": f"@{yn(EV + '?[' + chr(39) + 'untilExhausted' + chr(39) + ']', chr(99) + 'reateArray(' + chr(39) + 'TRUE' + chr(39) + ',' + chr(39) + 'Y' + chr(39) + ',' + chr(39) + 'YES' + chr(39) + ',' + chr(39) + '예' + chr(39) + ',' + chr(39) + '1' + chr(39) + ')')}",
        "remn": f"@if(empty({ts(PZ + '?[' + chr(39) + 'remainingItem' + chr(39) + ']')}),'03',"
                f"{code('잔여', PZ + '?[' + chr(39) + 'remainingItem' + chr(39) + ']')})",
    }}
    sites = "coalesce(outputs('입력')?['sites'],json('[]'))"
    st = ymd("item()?['start']")
    en = ymd("item()?['end']")
    a["대상극장"] = {"type": "Select", "inputs": {"from": f"@{sites}", "select": {
        "spmtlSeq": "1",
        "siteNo": f"@{ts(chr(105) + 'tem()?[' + chr(39) + 'fabrikamSiteNo' + chr(39) + ']')}",
        "apsrtDt": f"@concat(if(empty({st}),{V}?['start'],{st}),'000000')",
        "apendDt": f"@concat(if(empty({en}),{V}?['end'],{en}),'235959')",
        "basInvntQty": f"@{qty(chr(105) + 'tem()?[' + chr(39) + 'initialQty' + chr(39) + ']')}",
        "siteDdMaxpayQty": f"@{qty('coalesce(item()?[' + chr(39) + 'dailyMaxQty' + chr(39) + '],item()?[' + chr(39) + 'initialQty' + chr(39) + '])')}",
        "fcfsPayYn": f"@{yn(chr(105) + 'tem()?[' + chr(39) + 'firstCome' + chr(39) + ']')}",
    }}}
    a["대상영화"] = {"type": "Select", "inputs": {
        "from": "@coalesce(outputs('입력')?['movies'],json('[]'))",
        "select": {"spmtlSeq": "1", "movProdNo": f"@{ts(chr(105) + 'tem()?[' + chr(39) + 'movieCode' + chr(39) + ']')}"}}}
    a["누락"] = {"type": "Select", "inputs": {
        "from": f"@{sites}",
        "select": f"@if(empty({ts(chr(105) + 'tem()?[' + chr(39) + 'fabrikamSiteNo' + chr(39) + ']')}),"
                  f"concat(replace({s('coalesce(item()?[' + chr(39) + 'name' + chr(39) + '],item()?[' + chr(39) + 'siteCode' + chr(39) + '],' + chr(39) + '?' + chr(39) + ')')},'|','/'),'|'),'')"}}
    j = "join(body('누락'),'')"
    cnt = f"sub(length(split({j},'|')),1)"
    a["누락정리"] = {"type": "Compose", "inputs": {
        "count": f"@{cnt}",
        "total": f"@length({sites})",
        "names": f"@join(take(split({j},'|'),min({cnt},5)),', ')",
    }}
    a["극장번호_확인"] = {"type": "Compose", "inputs":
        "@int(if(and(equals(outputs('누락정리')?['count'],0),greater(outputs('누락정리')?['total'],0)),'1','극장번호없음'))"}
    a["상품"] = {"type": "Compose", "inputs": {
        "spmtlSeq": "1",
        "spmtlProdNo": f"@{ts(PZ + '?[' + chr(39) + 'prizeNo' + chr(39) + ']')}",
        "onlnExpoNm": f"@take({ts(PZ + '?[' + chr(39) + 'name' + chr(39) + ']')},200)",
        "payStartDt": f"@concat({V}?['start'],'000000')",
        "payEndDt": f"@concat({V}?['end'],'235959')",
        "salitmClsCd": f"@{V}?['salitm']",
        "pchRcgnStartYmd": f"@{V}?['start']",
        "pchRcgnEndYmd": f"@{V}?['end']",
        "pchRcgnDdDivCd": f"@{V}?['rcgnDiv']",
        "hldyPchaplClsCd": f"@{V}?['hldy']",
        "pchtgtDaywVal": f"@{V}?['days']",
        "samseqPayLmtQty": f"@{V}?['samseq']",
        "tktgMinQty": f"@{V}?['tktMin']",
        "tktgMaxQty": f"@{V}?['tktMax']",
        "fcrgTktInclsYn": f"@{V}?['free']",
        "remnFrgiftProcMthCd": f"@{V}?['remn']",
    }}
    desc = ts(PZ + "?['description']")
    note = ts(PZ + "?['customerNotice']")
    p0 = "outputs('상품')"
    p1 = f"if(empty({desc}),{p0},setProperty({p0},'spmtlDsc',take({desc},1000)))"
    p2 = f"if(empty({note}),{p1},setProperty({p1},'stfGudocCont',take({note},1000)))"
    p3 = (f"if(equals({V}?['paydiv'],'05'),setProperty(setProperty({p2},'clubCd','00002'),"
          f"'clubCusgdComCdval',{V}?['clubGrade']),{p2})")
    a["상품_완성"] = {"type": "Compose", "inputs": f"@{p3}"}
    name = ts(EV + "?['name']")
    a["요청본문"] = {"type": "Compose", "inputs": {
        "coCd": "A420",
        "evntPaydivCd": f"@{V}?['paydiv']",
        "saprmEvntNm": f"@take({name},300)",
        "evntOnlnExpoNm": f"@take(if(empty({ts(EV + chr(63) + '[' + chr(39) + 'onlineName' + chr(39) + ']')}),{name},"
                          f"{ts(EV + chr(63) + '[' + chr(39) + 'onlineName' + chr(39) + ']')}),300)",
        "onexpoYn": "N",
        "evntStartYmd": f"@{V}?['start']",
        "evntEndYmd": f"@{V}?['end']",
        "exhsYn": f"@{V}?['exhs']",
        "evntCont": f"@take(if(empty({ts(EV + chr(63) + '[' + chr(39) + 'description' + chr(39) + ']')}),{name},"
                    f"{ts(EV + chr(63) + '[' + chr(39) + 'description' + chr(39) + ']')}),4000)",
        "evntChrgrID": f"@{V}?['chrgr']",
        "saprmEvntProd": ["@outputs('상품_완성')"],
        "saprmEvntTgtsite": "@body('대상극장')",
        "saprmEvntTgtmov": "@body('대상영화')",
    }}
    a["COS_등록_API"] = {"type": "Http", "inputs": {
        "method": "POST", "uri": API_URL,
        "headers": {"Fabrikam-APIKey": key, "Content-Type": "application/json; charset=utf-8"},
        "body": "@outputs('요청본문')",
        "retryPolicy": {"type": "none"}},
        "runtimeConfiguration": {"secureData": {"properties": ["inputs"]}}}
    hb = f"{H}?['outputs']?['body']"
    a["응답"] = {"type": "Compose", "inputs": f"@json(if(empty({s(hb)}),'{{}}',{s(hb)}))", "_ra": ALL}

    ok = (f"and(equals({H}?['status'],'Succeeded'),equals({s(R + '?[' + chr(39) + 'statusCode' + chr(39) + ']')},'0'),"
          f"equals({s(R + chr(63) + '[' + chr(39) + 'data' + chr(39) + ']?[' + chr(39) + 'resultCode' + chr(39) + ']')},'0'),"
          f"not(empty({s(R + chr(63) + '[' + chr(39) + 'data' + chr(39) + ']?[' + chr(39) + 'saprmEvntNo' + chr(39) + ']')})))")
    evno = s(R + "?['data']?['saprmEvntNo']")
    cntN = f"int(coalesce({N}?['count'],0))"
    first_err = "coalesce(" + ",".join(
        f"actions('{x}')?['error']?['message']" for x in
        ["기본값", "코드표", "값", "대상극장", "대상영화", "누락", "누락정리", "상품", "상품_완성", "요청본문"]) + ",'날짜·수량 형식 확인')"
    msg = (
        f"if(not(equals(actions('입력')?['status'],'Succeeded')),'입력(payload) JSON 을 읽지 못했습니다',"
        f"if(equals(actions('극장번호_확인')?['status'],'Failed'),"
        f"if(equals({N}?['total'],0),'대상 극장이 없습니다 (COS 는 대상 극장이 필수)',"
        f"concat('COS 극장번호 없는 극장 ',string({cntN}),'곳: ',{s(N + '?[' + chr(39) + 'names' + chr(39) + ']')},"
        f"if(greater({cntN},5),concat(' 외 ',string(sub({cntN},5)),'곳'),''),"
        f"' (극장 목록의 Fabrikam 극장 번호를 채운 뒤 다시 시도)')),"
        f"if(equals({H}?['status'],'Skipped'),concat('요청 본문을 만들지 못했습니다: ',take(string({first_err}),200)),"
        f"if(not(equals({H}?['status'],'Succeeded')),concat('COS 호출 실패: ',{s(H + chr(63) + '[' + chr(39) + 'outputs' + chr(39) + ']?[' + chr(39) + 'statusCode' + chr(39) + ']')},' ',"
        f"take(trim(concat({s(hb)},' ',{s(H + chr(63) + '[' + chr(39) + 'error' + chr(39) + ']?[' + chr(39) + 'message' + chr(39) + ']')})),200)),"
        f"if({ok},concat('COS 등록 완료 #',{evno}),"
        f"concat('COS 응답 오류 ',{s(R + chr(63) + '[' + chr(39) + 'statusCode' + chr(39) + ']')},'/',"
        f"{s(R + chr(63) + '[' + chr(39) + 'data' + chr(39) + ']?[' + chr(39) + 'resultCode' + chr(39) + ']')},': ',"
        f"take({s('coalesce(' + R + chr(63) + '[' + chr(39) + 'data' + chr(39) + ']?[' + chr(39) + 'resultMsg' + chr(39) + '],' + R + chr(63) + '[' + chr(39) + 'statusMessage' + chr(39) + '],' + R + chr(63) + '[' + chr(39) + 'message' + chr(39) + '],' + hb + ')')},300)))))))")
    a["판정"] = {"type": "Compose", "inputs": {"ok": f"@{ok}", "eventNo": f"@{evno}", "message": f"@take({msg},500)"},
                 "_ra": ALL}
    return a


ORDER = ["입력", "기본값", "코드표", "값", "대상극장", "대상영화", "누락", "누락정리", "극장번호_확인",
         "상품", "상품_완성", "요청본문", "COS_등록_API", "응답", "판정"]

RESP_BODY = {"text": "@if(equals(actions('판정')?['outputs']?['ok'],true),'true','false')",
             "text_1": "@string(coalesce(actions('판정')?['outputs']?['eventNo'],''))",
             "text_2": "@string(coalesce(actions('판정')?['outputs']?['message'],'COS 워크플로 내부 오류'))"}


def build(key):
    live = json.load(open(os.path.join(HERE, "_cos_live.json"), encoding="utf-8"))
    tpl = json.load(open(os.path.join(HERE, "_http_template.json"), encoding="utf-8"))
    body = copy.deepcopy(live)
    d = body["properties"]["definition"]
    trig = d["triggers"]["manual"]
    ad = trig["metadata"]["associatedData"]
    if isinstance(ad, str):
        ad = json.loads(ad)
    g = ad["graph"]
    start = next(n for n in g["nodes"] if n["type"] == "start")
    resp_node = next(n for n in g["nodes"] if n["id"].startswith("builtinFunction-877f364c"))
    y = start["position"]["y"]
    x = start["position"]["x"]

    acts = build_actions(key)
    new_actions, nodes, edges, mapping, ids = {}, [start], [], {}, {}
    prev_name, prev_id = None, start["id"]
    for name in ORDER:
        act = acts[name]
        ra_states = act.pop("_ra", ["Succeeded"])
        x += 316
        disp = name.replace("_", " ")
        if act["type"] == "Http":
            nid = f"builtinFunction-{uuid.uuid4()}"
            node = copy.deepcopy(tpl["node"])
            node.update({"id": nid, "name": disp, "position": {"x": x, "y": y}})
            node["data"]["config"]["parameters"] = copy.deepcopy(act["inputs"])
            node["data"]["settings"] = {"secureInputs": {"isSupported": True, "value": True},
                                        "secureOutputs": {"isSupported": True, "value": False}}
        else:
            nid = f"builtinFunction-{uuid.uuid4()}"
            op = "composeNew" if act["type"] == "Compose" else "select"
            params = {"inputs": act["inputs"]} if act["type"] == "Compose" else dict(act["inputs"])
            node = {"id": nid, "name": disp, "type": "builtinFunction", "version": 1, "position": {"x": x, "y": y},
                    "data": {"config": {"operationId": op, "operationName": op,
                                        "displayName": "Compose" if op == "composeNew" else "Select",
                                        "category": DATA_OP, "categoryDisplayName": "Data Operations",
                                        "iconUri": "https://logicappsv2resources.blob.core.windows.net/icons/compose.svg",
                                        "brandColor": "#8c6cff", "parameters": copy.deepcopy(params)},
                             "outcomes": [{"id": "default", "label": "Default"}]},
                    "measured": {"width": 240, "height": 66}}
        if prev_name:
            act["runAfter"] = {prev_name: list(ra_states)}
            if ra_states != ["Succeeded"]:
                node["data"].setdefault("settings", {})["runAfter"] = {prev_id: list(ra_states)}
        else:
            act["runAfter"] = {}
        act["metadata"] = {"description": disp, "nodeId": nid}
        new_actions[name] = act
        nodes.append(node)
        edges.append({"id": f"edge-{prev_id}-{nid}", "source": prev_id, "target": nid})
        mapping[nid] = [name]
        ids[name] = nid
        prev_name, prev_id = name, nid

    resp_act = copy.deepcopy(d["actions"][RESPOND])
    resp_act["inputs"]["body"] = copy.deepcopy(RESP_BODY)
    resp_act["runAfter"] = {"판정": list(ALL)}
    new_actions[RESPOND] = resp_act
    x += 316
    rn = copy.deepcopy(resp_node)
    rn["position"] = {"x": x, "y": y}
    rn["data"]["config"]["parameters"]["body"] = copy.deepcopy(RESP_BODY)
    rn["data"]["settings"] = {"runAfter": {prev_id: list(ALL)}}
    rn.pop("selected", None)
    nodes.append(rn)
    edges.append({"id": f"edge-{prev_id}-{rn['id']}", "source": prev_id, "target": rn["id"]})
    mapping[rn["id"]] = [RESPOND]

    d["actions"] = new_actions
    g["nodes"], g["edges"] = nodes, edges
    ad["nodeActionMapping"] = mapping
    trig["metadata"]["associatedData"] = ad
    return body


# ---------- 로컬 시뮬레이션 ----------
def sample_payload(**over):
    p = {
        "event": {"name": "[MS 테스트] 다극장·다영화 확인", "onlineName": "[MS 테스트] 다극장·다영화 확인",
                  "onlineVisible": False, "startDate": "2026-12-01", "endDate": "2026-12-07T00:00:00",
                  "untilExhausted": False, "description": "Microsoft 연동 테스트입니다. 실제 이벤트 아님",
                  "prizeImageUrl": "", "assignee": "a@b.c", "assigneeEmpId": " ab0000 "},
        "prize": {"name": "[MS 테스트] 경품", "prizeNo": "2025040000298", "remainingItem": "01",
                  "certClub": "", "maxPerCustomer": None, "maxPerCustomerDaily": None,
                  "description": "", "customerNotice": "",
                  "defaults": {"구매인정매출유형": "발매", "구매인정일구분": "상영일", "공휴일구매인정": "인정",
                               "구매인정요일": "일, 월,화,수,목,금,토", "동일회차지급제한": "8",
                               "발권티켓수_최소": "1", "발권티켓수_최대": "8", "무료티켓여부": "YES",
                               "이벤트지급구분": "판매번호"}},
        "sites": [{"no": 1, "siteCode": "10", "name": "극장A", "start": "2026-12-01", "end": "2026-12-07",
                   "initialQty": 20.0, "dailyMaxQty": 20, "firstCome": "N", "fabrikamSiteNo": "0010"},
                  {"no": 2, "siteCode": "138", "name": "극장B", "start": "", "end": None,
                   "initialQty": 15, "dailyMaxQty": None, "firstCome": False, "fabrikamSiteNo": "0013"}],
        "movies": [{"movieCode": "20040389"}, {"movieCode": " 20039823"}],
    }
    for k, v in over.items():
        p[k] = v
    return p


def simulate(body, payload, http=None, text=None):
    sys.path.insert(0, HERE)
    import cos_sim
    defn = body["properties"]["definition"]
    if http is None:
        http = lambda inp: (200, {"statusCode": 0, "data": {"resultCode": "0", "resultMsg": "정상 처리되었습니다.",
                                                             "saprmEvntNo": "202612019999"}})
    run = cos_sim.Run(defn, {"text": text if text is not None else json.dumps(payload, ensure_ascii=False)}, http)
    res = run.run()
    out = res[RESPOND].get("outputs", {}).get("body") if res[RESPOND]["status"] == "Succeeded" else res[RESPOND]
    return run, res, out


def self_test(body):
    p9 = json.load(open(os.path.join(HERE, "..", "fabrikam_api_test", "p9_multi.json"), encoding="utf-8"))["body"]
    fails = []

    def check(label, cond, extra=""):
        print(("  OK   " if cond else "  FAIL ") + label + (f"  -> {extra}" if extra and not cond else ""))
        if not cond:
            fails.append(label)

    print("[1] p9 와 같은 값 → 요청 본문이 p9 와 같아야 함")
    run, res, out = simulate(body, sample_payload())
    sent = run.http_calls[0]["body"] if run.http_calls else None
    check("API 1회 호출", len(run.http_calls) == 1, [k for k, v in res.items() if v["status"] != "Succeeded"])
    if sent:
        diff = [k for k in set(p9) | set(sent) if p9.get(k) != sent.get(k)]
        check("본문 p9 동일", not diff, json.dumps({k: (p9.get(k), sent.get(k)) for k in diff}, ensure_ascii=False)[:1500])
    check("응답 ok/번호", out == {"text": "true", "text_1": "202612019999", "text_2": "COS 등록 완료 #202612019999"}, out)
    check("헤더 키 자리", run.http_calls and run.http_calls[0]["headers"]["Fabrikam-APIKey"] == "***")

    print("[2] 극장번호 빈 극장 2곳 → API 안 부름")
    p = sample_payload()
    p["sites"][0]["fabrikamSiteNo"] = ""
    p["sites"][1].pop("fabrikamSiteNo")
    run, res, out = simulate(body, p)
    check("API 호출 없음", not run.http_calls)
    check("메시지", out["text"] == "false" and out["text_2"].startswith("COS 극장번호 없는 극장 2곳: 극장A, 극장B"), out)

    print("[3] 극장 7곳 모두 번호 없음 → 5곳 + '외 2곳'")
    p = sample_payload(sites=[{"name": f"극장{i}", "initialQty": 10} for i in range(7)])
    run, res, out = simulate(body, p)
    check("메시지", "7곳: 극장0, 극장1, 극장2, 극장3, 극장4 외 2곳" in out["text_2"] and not run.http_calls, out)

    print("[4] 대상 극장 0곳 → API 안 부름")
    run, res, out = simulate(body, sample_payload(sites=[]))
    check("메시지", out["text"] == "false" and out["text_2"].startswith("대상 극장이 없습니다") and not run.http_calls, out)

    print("[5] payload 가 JSON 아님")
    run, res, out = simulate(body, None, text="not json")
    check("메시지", out["text"] == "false" and out["text_2"].startswith("입력(payload)") and not run.http_calls, out)

    print("[6] 수량이 숫자 아님 → 요청 본문 실패")
    p = sample_payload()
    p["sites"][0]["initialQty"] = "열개"
    run, res, out = simulate(body, p)
    check("메시지", out["text"] == "false" and out["text_2"].startswith("요청 본문을 만들지 못했습니다") and not run.http_calls, out)

    print("[7] COS 오류 응답(7001)")
    run, res, out = simulate(body, sample_payload(),
                             http=lambda i: (200, {"statusCode": 7001, "statusMessage": "필수값 누락", "data": None}))
    check("메시지", out["text"] == "false" and out["text_2"].startswith("COS 응답 오류 7001/: 필수값 누락"), out)

    print("[8] HTTP 500")
    run, res, out = simulate(body, sample_payload(), http=lambda i: (500, "gateway error"))
    check("메시지", out["text"] == "false" and out["text_2"].startswith("COS 호출 실패: 500 gateway error"), out)

    print("[9] 응답이 JSON 아닌 글자")
    run, res, out = simulate(body, sample_payload(), http=lambda i: (200, "<html>maintenance</html>"))
    check("메시지", out["text"] == "false" and "<html>maintenance</html>" in out["text_2"], out)

    print("[10] 실제 규칙값(최대 99, 잔여 '자체 폐기', 설명·안내문, 담당 빈칸, 소진 시까지)")
    p = sample_payload()
    p["prize"]["defaults"]["발권티켓수_최대"] = "99"
    p["prize"]["defaults"] = {"COS_" + k: v for k, v in p["prize"]["defaults"].items()}
    p["prize"].update(remainingItem="자체 폐기", description="설명" * 600, customerNotice="안내")
    p["event"].update(assigneeEmpId="", untilExhausted=True)
    run, res, out = simulate(body, p)
    sent = run.http_calls[0]["body"] if run.http_calls else {}
    prod = (sent.get("saprmEvntProd") or [{}])[0]
    check("값", prod.get("tktgMaxQty") == "99" and prod.get("remnFrgiftProcMthCd") == "01"
          and len(prod.get("spmtlDsc", "")) == 1000 and prod.get("stfGudocCont") == "안내"
          and sent.get("evntChrgrID") == "ab0000" and sent.get("exhsYn") == "Y" and "clubCd" not in prod,
          json.dumps(sent, ensure_ascii=False)[:800])

    print("[11] 회원가입판매번호 → 클럽 코드 추가, 영화 0편")
    p = sample_payload(movies=[])
    p["prize"]["defaults"]["이벤트지급구분"] = "회원가입판매번호"
    p["prize"]["certClub"] = "아티스트"
    run, res, out = simulate(body, p)
    sent = run.http_calls[0]["body"] if run.http_calls else {}
    prod = (sent.get("saprmEvntProd") or [{}])[0]
    check("값", sent.get("evntPaydivCd") == "05" and prod.get("clubCd") == "00002"
          and prod.get("clubCusgdComCdval") == "02" and sent.get("saprmEvntTgtmov") == [], sent)
    return fails


# ---------- 배포 ----------
def deploy(body):
    sys.path.insert(0, HERE)
    from dv import call
    h = {"Content-Type": "application/json; charset=utf-8"}
    xml = f"<importexportxml><workflows><workflow>{{{WF_ID}}}</workflow></workflows></importexportxml>"
    s1, r1 = call("POST", "PublishXml", json.dumps({"ParameterXml": xml}).encode(), h)
    print("PublishXml", s1)
    s2, r2 = call("PATCH", f"workflows({WF_ID})", json.dumps({"clientdata": json.dumps(body, ensure_ascii=False)},
                                                              ensure_ascii=False).encode("utf-8"), h)
    print("PATCH", s2, "" if s2 < 300 else str(r2)[:600])
    if s2 >= 300:
        return False
    s3, r3 = call("GET", f"workflows({WF_ID})?$select=clientdata,statecode,statuscode,modifiedon")
    cd = json.loads(r3["clientdata"])
    names = list(cd["properties"]["definition"]["actions"])
    print("GET", s3, "state", r3["statecode"], r3["statuscode"], r3["modifiedon"])
    print("actions:", ", ".join(names))
    return names == ORDER + [RESPOND]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--deploy", action="store_true")
    a = ap.parse_args()
    masked = build("***")
    json.dump(masked, open(os.path.join(HERE, "_cos_api_def_masked.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    fails = self_test(masked)
    print("시뮬레이션:", "모두 통과" if not fails else f"실패 {len(fails)}건")
    if fails or not a.deploy:
        return
    key = open(KEY_FILE, encoding="utf-8").read().strip()
    if not key:
        raise SystemExit("키 파일이 비어 있음")
    print("배포 결과:", "OK" if deploy(build(key)) else "확인 필요")


if __name__ == "__main__":
    main()
