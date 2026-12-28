"""검증용 JSON 을 저장소에 올릴 형태(.md)로 내보낸다.

문서 라이브러리 📗 Knowledge 의 구조를 그대로 따른다.

    accounts/{TPID}_{그룹}/{회사}/voc.md   회사별 VOC (deals.md 와 같은 방식)
    _issues.md                             사람이 읽는 이슈 목록
    _system/issues.json                    기계가 읽는 이슈 카탈로그

Q8 은 voc.md 에 적되 카탈로그에서 계산한 값을 쓴다.
레코드 자체에는 여전히 Q8 이 없다 — 원본은 카탈로그 하나뿐이다.
"""

import json
import os
import sys
from collections import OrderedDict, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "out")
sys.path.insert(0, HERE)
import form as F

DEST = r'<ONEDRIVE_DIR>\ABS_IQ\0818\VOC_저장소_예시'

# 계정 식별자는 MSX 실측값을 쓴다 (out/_accounts.json).
# 폴더는 accounts/{TPID}_{그룹}/{accountid}_{회사}/ 로 가른다.
#   - TPID 는 그룹 단위라 회사를 못 가른다. 한 그룹(GroupA) 계열 6개사가 TPID 하나를 공유한다.
#   - 회사는 accountid(GUID)로 가른다. 이름이 바뀌어도 같은 폴더를 찾는다.
#     계정번호는 짧지만 유일성을 확인하지 못했고, 실제로 동명 계정이 흔하다
#     (한 그룹 안에서 동명 계정 5개 · 3개가 모두 같은 TPID).
ACCT = json.load(open(os.path.join(OUT, "_accounts.json"), encoding="utf-8"))
GROUPS = ACCT["groups"]
ACCOUNTS = ACCT["accounts"]
UNKNOWN = "_TPID미확보"


def safe(name):
    for ch in '\\/:*?"<>|':
        name = name.replace(ch, "")
    return name.strip()


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def voc_md(account, records, cat):
    a = ACCOUNTS.get(account)
    L = []
    L.append(f"# {account} — VOC\n")
    if a:
        L.append(f"- MSX 계정명: {a['msx_name']}")
        L.append(f"- accountid: `{a['accountid']}`")
        L.append(f"- TPID: `{a['tpid']}` ({GROUPS.get(a['tpid'], '?')}) — 그룹 단위")
        if a.get("confidence"):
            L.append(f"- ⚠ {a['confidence']}: {a.get('note', '')}")
        elif a.get("note"):
            L.append(f"- 비고: {a['note']}")
    else:
        L.append("- ⚠ MSX 계정 식별자 미확보")
    L.append("")
    L.append(f"레코드 {len(records)}건 · 생성 2026-08-18\n")
    L.append("> Q8(특수/반복)은 이 파일에서 판단하지 않는다. "
             "`_system/issues.json` 이 고객사 수를 세어 계산한 값을 옮겨 적은 것이다.\n")
    L.append("---\n")

    for r in sorted(records, key=lambda x: x["occurred_at"]):
        v = r["voc"]
        rows, why = F.form_answers(r, cat)
        q = dict(rows)
        iid = r.get("issue_id") or "(이슈 미배정 — 사람 판단 대기)"

        L.append(f"## {r['record_id']}")
        L.append("")
        L.append(f"- 이슈: `{iid}`")
        L.append(f"- 일자: {r['occurred_at']} · 출처: {r['source_type']} · "
                 f"라우팅: **{r['route_to']}**")
        L.append(f"- 근거: `{r['source_id']}`")
        if v.get("speaker"):
            L.append(f"- 발언자: {v['speaker']}")
        L.append("")
        L.append("| | 답 |")
        L.append("|---|---|")
        L.append(f"| **Q1** 써보니 어떠셨어요? | {q['Q1']} |")
        L.append(f"| **Q2** 고객사 | {q['Q2']} |")
        L.append(f"| **Q3** 여정 단계 | {q['Q3'] or '—'} |")
        L.append(f"| **Q4** 개선 영역 | {' · '.join(q['Q4'] or []) or '—'} |")
        L.append(f"| **Q5** 발언 성격 | {q['Q5'] or '—'} |")
        L.append(f"| **Q6** 우선순위 | {q['Q6'] or '—'} |")
        L.append(f"| **Q7** 의사결정 영향 | {q['Q7'] or '—'} |")
        L.append(f"| **Q8** 특수/반복 | {q['Q8'] or '—'} <br>ㄴ {why} |")
        L.append(f"| **Q9** 다음 액션 | {q['Q9'] or '—'} |")
        L.append("")

        if v.get("q1_verbatim"):
            L.append("<details><summary>Q1 원문 — 이 발언을 옮겨 적은 것 (폼에는 제출하지 않음)</summary>")
            L.append("")
            L.append(f"출처: `{v.get('q1_origin', r['source_id'])}`")
            L.append("")
            L.append(f"> {v['q1_verbatim']}")
            L.append("")
            L.append("</details>")
            L.append("")
        else:
            L.append(f"<sub>Q1 근거: `{v.get('q1_origin', r['source_id'])}` "
                     f"— 원문이 요약 상태로 수집되어 축자 인용 없음</sub>")
            L.append("")

        u = r.get("uat")
        if u:
            L.append(f"**UAT 초안 — {u['action_category']} / {u['uat_priority']}**")
            L.append("")
            L.append(f"- 제목: {u['title']}")
            L.append(f"- 내용: {u['description']}")
            L.append(f"- 우회: {u['workaround']}")
            L.append(f"- 고객 영향: {u['customer_impact']}")
            L.append(f"- 원하는 결과: {u['desired_outcome']}")
            L.append(f"- 제품: {', '.join(u['products'])}")
            L.append("")
        L.append("---")
        L.append("")
    return "\n".join(L)


def issues_md(cat_raw):
    L = []
    L.append("# 이슈 목록\n")
    L.append(f"이슈 {cat_raw['issue_count']}개 · 레코드 {cat_raw['record_count']}건 · "
             f"보류 {cat_raw['held_count']}건 · 생성 {cat_raw['generated_at']}\n")
    L.append("> 같은 취지의 VOC 를 하나로 묶은 것. Q8 은 여기서 고객사 수로 계산한다.\n")
    L.append("> " + cat_raw["caveat"] + "\n")

    L.append("## Q8 판정 규칙\n")
    L.append("| 고객사 수 | Q8 |")
    L.append("|---|---|")
    for k, v in cat_raw["q8_rule"].items():
        L.append(f"| {k} | {v} |")
    L.append("")

    L.append("## 이슈\n")
    L.append("| 이슈 | 곳 | 건 | 고객사 | 최초 | 최근 | Q8 (현재) |")
    L.append("|---|---:|---:|---|---|---|---|")
    for i in cat_raw["issues"]:
        L.append(f"| **{i['title']}**<br>`{i['issue_id']}` | {i['account_count']} | "
                 f"{i['record_count']} | {', '.join(i['accounts'])} | "
                 f"{i['first_seen']} | {i['last_seen']} | {i['q8_now']} |")
    L.append("")

    sc = [i for i in cat_raw["issues"] if i.get("source_claimed")]
    if sc:
        L.append("## 저장소 밖 고객사가 원문에 언급된 이슈\n")
        L.append("아래 이슈는 위 표의 '곳' 숫자가 실제보다 작다. "
                 "발언 안에서 다른 고객사가 지목되었으나 그 회사의 레코드는 아직 없다.\n")
        for i in sc:
            c = i["source_claimed"]
            L.append(f"- `{i['issue_id']}` {i['title']}")
            L.append(f"  - 추가 언급: {', '.join(c['accounts'])}")
            L.append(f"  - 근거: \"{c['quote']}\" — {c['source']}")
        L.append("")

    if cat_raw["held"]:
        L.append("## 보류 — 어느 이슈로 볼지 미정\n")
        L.append("억지로 묶으면 '몇 곳에서 나왔다'는 숫자가 오염되고 "
                 "그 숫자로 Escalation 우선순위를 정하므로 붙이지 않았다.\n")
        for h in cat_raw["held"]:
            L.append(f"- `{h['record_id']}` — {h['reason']}")
        L.append("")
    return "\n".join(L)


def main():
    recs, cat = F.load()
    cat_raw = json.load(open(os.path.join(OUT, "_issues.json"), encoding="utf-8"))

    by_acct = defaultdict(list)
    for r in recs.values():
        by_acct[r["account"]].append(r)

    made = []
    for account, rows in sorted(by_acct.items()):
        a = ACCOUNTS.get(account)
        if a:
            grp = f"{a['tpid']}_{GROUPS.get(a['tpid'], 'unknown')}"
            leaf = f"{a['accountid']}_{a['folder_label']}"
        else:
            grp, leaf = UNKNOWN, safe(account)
        rel = os.path.join("accounts", grp, leaf, "voc.md")
        write(os.path.join(DEST, rel), voc_md(account, rows, cat))
        made.append((rel, account, len(rows)))

    write(os.path.join(DEST, "_issues.md"), issues_md(cat_raw))
    write(os.path.join(DEST, "_system", "issues.json"),
          json.dumps(cat_raw, ensure_ascii=False, indent=2))
    write(os.path.join(DEST, "_system", "accounts.json"),
          json.dumps(ACCT, ensure_ascii=False, indent=2))

    print(f"내보냄: {DEST}\n")
    for rel, acct, n in made:
        print(f"  {rel}   {n}건")
    print(f"\n  _issues.md · _system/issues.json · _system/accounts.json")
    print(f"  총 {sum(n for _, _, n in made)}건")


if __name__ == "__main__":
    main()
