"""Build a compact intake / Agent / publication workflow without per-row loops."""

import argparse
import copy
import json
import os
import re
import sys
from pathlib import Path

from build_native_workflow import BATCH, RUN, RUN_ITEM, Builder, body, prop

# ── 환경에 따라 달라지는 값: Contoso 인수 시 이 블록만 바꾼다 (교체 표는 docs/HANDOVER.md 4.2절) ──
APP_URL = "https://play.managedapps.cloud.microsoft/apps/<APP_ID>"
SITE_HOST = "https://contoso.sharepoint.com"
# 사이트 경로. 결과 파일을 읽는 요청 주소와 검증 이력 목록 주소가 함께 쓴다
SITE_PATH = "/sites/Contoso_Demo"
LOG_LIST_URL = f"{SITE_HOST}{SITE_PATH}/Lists/CONTOSO_ValidationLogs"
# Office 365 Outlook 연결 참조의 논리 이름 (Dataverse connectionreferences). 비워 두면 검증 결과 알림 메일 단계를 흐름에 넣지 않는다.
# 코드를 고치지 않고 만들 때 --office365-reference 또는 환경 변수 CONTOSO_OFFICE365_REFERENCE로 채울 수도 있다
OFFICE365_REFERENCE = ""
OFFICE365_REFERENCE_ENV = "CONTOSO_OFFICE365_REFERENCE"
# 검증 결과 알림 수신자(관리자 한 명, PwC 29쪽 ②, 02 C2 미정). 주소는 코드·저장소에 두지 않고 만들 때 --notify-to 또는 이 환경 변수로 받는다
NOTIFY_TO_ENV = "CONTOSO_NOTIFY_TO"
ANY_OUTCOME = ["Succeeded", "Failed", "Skipped", "TimedOut"]
SINGLE_ADDRESS = re.compile(r"[^@\s;,<>\"']+@[^@\s;,<>\"']+\.[^@\s;,<>\"']+")


def check_recipient(office365, notify_to):
    """메일 단계의 받는 사람이 정확히 주소 한 개인지 확인한다. 오류 문구에는 주소를 싣지 않는다"""
    recipient = (notify_to or "").strip()
    if office365 and not recipient:
        raise ValueError(f"검증 결과 알림 메일을 넣으려면 받는 사람 주소 한 개가 필요합니다(--notify-to 또는 환경 변수 {NOTIFY_TO_ENV})")
    if recipient and not office365:
        raise ValueError(f"받는 사람 주소만 있고 Office 365 Outlook 연결 참조가 없습니다(--office365-reference 또는 환경 변수 {OFFICE365_REFERENCE_ENV})")
    if recipient and not SINGLE_ADDRESS.fullmatch(recipient):
        raise ValueError("받는 사람은 주소 한 개여야 합니다(여러 명 · 이름 붙은 주소 · 공백은 쓸 수 없음)")
    return recipient


def mail(b, group, name, to, subject, html):
    """Office 365 Outlook 메일 보내기(V2). 노드 모양은 SharePoint 커넥터 노드를 빌려 쓴다"""
    node, action_name = b.node("connector", name, group[0])
    parameters = {"emailMessage/To": to, "emailMessage/Subject": subject, "emailMessage/Body": html,
                  "emailMessage/Importance": "Normal"}
    config = node["data"]["config"]
    for key in ("parametersSchema", "iconUri", "brandColor"):
        config.pop(key, None)
    config.update({"apiName": "shared_office365", "displayName": "Office 365 Outlook", "operationName": "SendEmailV2",
                   "connectionName": "shared_office365", "parameters": dict(parameters)})
    b.attach(group, node, action_name, {"type": "OpenApiConnection", "inputs": {"parameters": parameters, "host": {
        "apiId": "/providers/Microsoft.PowerApps/apis/shared_office365", "connectionName": "shared_office365",
        "operationId": "SendEmailV2",
    }}})


def notify(b, claimable, to):
    """검증 결과 알림 (09 M2). 앞 단계가 어떻게 끝나든 실행을 다시 읽어 실패면 오류 사유, 공개면 검수 대상 수를 보낸다"""
    previous, previous_name = b.sequence[id(claimable[1])]
    final = b.http(claimable, "알림_결과_조회", RUN_ITEM)
    claimable[1]["알림_결과_조회"]["runAfter"] = {previous_name: ANY_OUTCOME}
    b.nodes[-1]["data"]["settings"] = {"runAfter": {previous["id"]: ANY_OUTCOME}}
    head = "<p>회차 @{" + BATCH + "} · 실행 @{" + RUN + "}</p>"
    links = (f'<p><a href="{APP_URL}">기술인증제 운영 앱 열기</a> · '
             f'<a href="{LOG_LIST_URL}">검증 이력 목록(CONTOSO_ValidationLogs)</a></p>')
    failed, other = b.branch(claimable, "알림_실패_확인", f"equals({prop(final, 'Status')}, 'Failed')", True)
    mail(b, failed, "실패_알림_메일", to, "[CONTOSO 검증] @{" + BATCH + "} 처리 실패",
         head + "<p><b>처리가 중단됐습니다.</b> 기존 공개 결과는 그대로입니다.</p>"
         "<p>오류: @{" + prop(final, "RunError") + "}</p>" + links)
    b.close(failed)
    published, skipped = b.branch(other, "알림_공개_확인", f"equals({prop(final, 'Status')}, 'AwaitingReview')", True)
    b.close(skipped)
    content = b.http(published, "결과_파일_조회",
                     "_api/web/GetFileByServerRelativePath(decodedurl='" + SITE_PATH + "/CONTOSO/@{" + BATCH + "}/@{" + RUN + "}/normalized.json')/$value")
    # 앱의 검수 대상 기준(reviewPolicy.ts): 데이터 이상·판정 불가 + 바이브 대상 직무 + 가점 보유. 진단 문장 점검 결과는 앱에서만 본다
    targets = b.query(published, "검수_대상_추리기", f"json(string({content}))?['candidates']",
                      "or(equals(item()?['review']?['required'], true), equals(item()?['isVibeTrack'], true), "
                      "greater(item()?['certBonus'], 0))", "true")
    mail(b, published, "공개_알림_메일", to,
         "[CONTOSO 검증] @{" + BATCH + "} 처리 완료 · 검수 대상 @{length(" + targets + ")}명",
         head + "<p><b>검증을 통과해 결과를 공개했습니다.</b> 담당자 검수를 기다립니다.</p>"
         "<p>결과 @{" + prop(final, "ResultCount") + "}명 중 검수 대상 @{length(" + targets + ")}명 "
         "(데이터 이상·판정 불가·바이브코딩 대상·자격증 가점 기준. 진단 문장 점검 결과는 앱에서 확인)</p>"
         "<p>안내 메일의 발송 결과와 반송은 발송 뒤에 따로 도착하므로 이 메일에 넣지 않았습니다. 반송은 앱에서 확인하세요.</p>" + links)
    b.close(published)
    b.close(other)


def build(baseline, office365_reference=None, notify_to=None):
    """notify_to: 검증 결과 알림 메일을 받을 주소 한 개. 연결 참조(office365_reference)와 함께 있을 때만 메일 단계가 들어간다"""
    office365 = OFFICE365_REFERENCE if office365_reference is None else office365_reference
    recipient = check_recipient(office365, notify_to)
    b = Builder(baseline)
    root = (None, b.root_actions)
    requested = b.http(root, "현재_요청_조회", RUN_ITEM)
    claimable, handled = b.branch(root, "처리_대기_확인",
        f"and(equals({prop(requested, 'Status')}, 'Queued'), equals({prop(requested, 'Title')}, {RUN}), "
        f"equals({prop(requested, 'BatchKey')}, {BATCH}))", True)
    b.close(handled)
    b.http(claimable, "요청_접수", RUN_ITEM, "POST", {
        "Status": "Running", "Step": 1, "StartedAt": "@utcNow()", "RunError": None,
    }, prop(requested, "odata.etag"))
    agent, agent_name = b.node("agent", "인증제_처리_Agent", claimable[0])
    prompt = '인증제 실행 한 건을 contoso-processing 스킬로 처리하세요. {"runId":"@{' + RUN + '}","workflowClaimed":true}'
    agent["data"]["config"]["instructions"] = prompt
    agent["data"]["config"]["instructionsRich"] = {"segments": [{"type": "static", "value": prompt}]}
    b.attach(claimable, agent, agent_name, {"type": "OpenApiConnection", "inputs": {
        "parameters": {"body/prompt": prompt, "body/agentId": "contoso_CertificationOperations"},
        "host": copy.deepcopy(b.agent_host),
    }})
    ready = b.http(claimable, "처리_결과_확인", RUN_ITEM)
    agent_outcomes = ["Succeeded", "Failed", "TimedOut"]
    claimable[1]["처리_결과_확인"]["runAfter"] = {agent_name: agent_outcomes}
    b.nodes[-1]["data"]["settings"] = {"runAfter": {agent["id"]: agent_outcomes}}
    publish, not_ready = b.branch(claimable, "결과_파일_준비_완료",
        f"and(equals({prop(ready, 'Status')}, 'Running'), equals({prop(ready, 'Step')}, 3), "
        f"equals({prop(ready, 'Title')}, {RUN}), equals({prop(ready, 'BatchKey')}, {BATCH}), "
        f"equals({prop(ready, 'ResultStorageVersion')}, 'files-v1'), greater({prop(ready, 'ResultCount')}, 0))", True)
    held, not_held = b.branch(not_ready, "검수_건수_확인",
        f"and(equals({prop(ready, 'Status')}, 'Running'), equals({prop(ready, 'Step')}, 5), "
        f"equals({prop(ready, 'Title')}, {RUN}), equals({prop(ready, 'BatchKey')}, {BATCH}), "
        f"equals({prop(ready, 'ResultStorageVersion')}, 'files-v1'), greater({prop(ready, 'ResultCount')}, 0))", True)
    b.http(held, "검수_건수_초과_보류", RUN_ITEM, "POST", {
        "Status": "Failed", "FinishedAt": "@utcNow()",
    }, prop(ready, "odata.etag"))
    b.audit(held, "검수_보류_이력", "REVIEW_LIMIT_EXCEEDED",
            "검수 대상이 기준 건수를 넘어 보류했습니다. 입력 파일과 규칙을 먼저 확인하세요.", severity="Warning")
    b.close(held)
    failed, unchanged = b.branch(not_held, "준비_실패_확인",
        f"and(equals({prop(ready, 'Status')}, 'Running'), equals({prop(ready, 'Title')}, {RUN}), "
        f"equals({prop(ready, 'BatchKey')}, {BATCH}))", True)
    b.close(unchanged)
    failure_message = "처리 Agent가 결과 파일 준비를 완료하지 못했습니다. 실행 이력의 도구·인증 오류를 확인하세요."
    b.http(failed, "미완료_요청_오류", RUN_ITEM, "POST", {
        "Status": "Failed", "RunError": failure_message, "FinishedAt": "@utcNow()",
    }, prop(ready, "odata.etag"))
    b.audit(failed, "처리_오류_이력", "PROCESSING_NOT_PREPARED", failure_message, severity="Error")
    b.close(failed)
    b.close(not_held)
    b.close(not_ready)
    batch = b.http(publish, "회차_확인",
        "_api/web/lists/getbytitle('CONTOSO_Batches')/items?$filter=Title eq '@{" + BATCH + "}'&$top=2")
    owned, superseded = b.branch(publish, "현재_요청만_공개",
        f"and(equals(length({batch}?['value']), 1), equals(first({batch}?['value'])?['PendingRunId'], {RUN}), "
        f"equals(first({batch}?['value'])?['Status'], 'Processing'))", True)
    b.close(superseded)
    b.http(owned, "실행_검수_대기", RUN_ITEM, "POST", {
        "Status": "AwaitingReview", "Step": 4, "FinishedAt": "@utcNow()", "RunError": None,
    }, prop(ready, "odata.etag"))
    b.http(owned, "결과_공개",
        "_api/web/lists/getbytitle('CONTOSO_Batches')/items(@{first(" + batch + "?['value'])?['Id']})",
        "POST", {"ActiveRunId": "@{" + RUN + "}", "PendingRunId": None, "Status": "Review"},
        "first(" + batch + "?['value'])?['odata.etag']")
    b.audit(owned, "공개_이력", "RESULT_FILES_PUBLISHED", "검증된 결과 파일을 검수 대상으로 공개했습니다. 사람 검수·PDF·메일 발송은 완료하지 않았습니다.")
    b.close(owned)
    b.close(publish)
    if office365:
        notify(b, claimable, recipient)
    b.close(claimable)
    if b.root_actions:
        first = b.nodes[2]
        b.link(b.root_if, first, b.root_if["data"]["outcomes"][0]["id"])
    document = b.render()
    if office365:
        reference = {"api": {"name": "shared_office365"}, "connection": {"connectionReferenceLogicalName": office365},
                     "runtimeSource": "embedded"}
        # 실행용(properties)과 디자이너용(associatedData) 사본을 같은 값으로 둔다 (Codex 리뷰 M1 P2)
        document["properties"]["connectionReferences"]["shared_office365"] = reference
        b.associated["graph"].setdefault("connectionReferences", {})["shared_office365"] = copy.deepcopy(reference)
    return document


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--office365-reference", help=f"Office 365 Outlook 연결 참조 논리 이름. 없으면 환경 변수 {OFFICE365_REFERENCE_ENV}. 둘 다 비면 검증 결과 알림 메일 단계를 넣지 않는다")
    parser.add_argument("--notify-to", help=f"검증 결과 알림을 받을 주소 한 개. 없으면 환경 변수 {NOTIFY_TO_ENV}. 연결 참조와 함께 줘야 한다")
    args = parser.parse_args()
    reference = args.office365_reference or os.environ.get(OFFICE365_REFERENCE_ENV) or None
    notify_to = args.notify_to or os.environ.get(NOTIFY_TO_ENV) or None
    try:
        result = build(json.loads(args.baseline.read_text(encoding="utf-8")), office365_reference=reference, notify_to=notify_to)
    except ValueError as error:
        parser.error(str(error))
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    if notify_to:
        print("주의: 만든 파일에 받는 사람 주소가 들어 있습니다. 저장소에 올리지 말고 가져온 뒤 지우세요.", file=sys.stderr)
    graph = next(iter(result["properties"]["definition"]["triggers"].values()))["metadata"]["associatedData"]["graph"]
    print(json.dumps({"output": str(args.output), "nodes": len(graph["nodes"]), "loops": sum(n["type"] == "loop" for n in graph["nodes"])}))


if __name__ == "__main__":
    main()
