"""이슈 카탈로그 생성기

같은 취지의 VOC 를 하나의 이슈로 묶고, Q8(특수/반복)을 고객사 수로 계산한다.

Q8 은 레코드에 고정하지 않는다. 시간이 지나면 답이 바뀌기 때문이다.
레코드는 issue_id 만 들고 있고, Q8 은 이 카탈로그에서 파생시킨다.

클러스터 정의(CLUSTERS)는 현재 사람이 판단해 적는다. 30건 규모에서는 그게 정확하고,
자동 묶기를 넣으면 잘못 묶인 건을 검증할 방법이 없다. 건수가 늘면 후보 추천만
자동화하고 확정은 사람이 하는 방식으로 바꾼다.
"""

import json
import os
import sys
from collections import OrderedDict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import schema as S

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "out")
FILES = ["phase2_customer_b.json", "phase2_customer_a.json", "phase2_internal.json"]

# ── 이슈 정의 ────────────────────────────────────────────────
# title 은 고객 표현이 아니라 이슈를 식별하기 위한 이름이다.
CLUSTERS = [
    ("활용 시나리오·과제 매핑 가이드 부재 — 기능은 있으나 무엇에 쓸지 모름",
     ["voc-20260703-003", "voc-20260703-004", "voc-20260703-007", "voc-20260703-014"]),

    ("제품 영역별 기술 지원 요청 (Power Apps·Power BI·RPA)",
     ["voc-20260703-005", "voc-20260703-006", "voc-20260703-012"]),

    ("신규·개편 기능의 가이드/문서가 출시 시점에 없음",
     ["voc-20260703-008", "voc-20260805-007"]),

    ("자체 시도가 반복 실패 — 투입 시간 대비 결과가 나오지 않음",
     ["voc-20260703-001", "voc-20260703-002"]),

    ("로우코드·노코드의 학습 부담이 오히려 진입장벽",
     ["voc-20260703-009"]),

    ("온프레미스·기존 시스템 연동에 게이트웨이·방화벽 등 준비 부담이 큼",
     ["voc-20260703-010"]),

    ("타사 AI 대비 결과물 속도·품질이 선택 기준이 됨",
     ["voc-20260703-011"]),

    ("공유된 파일이 열리지 않음",
     ["voc-20260703-013"]),

    ("크레딧·비용을 계약/제품 단위로 구분해 관리·조회할 수 없음",
     ["voc-20260805-001", "voc-20260812-custc-001"]),

    ("사용량 기반 과금의 비용 예측 불가로 구매 의사결정이 지연됨",
     ["voc-20260805-002", "voc-20260812-credit-001", "voc-20260812-credit-002"]),

    ("환경 거버넌스 가이드·전략 부재로 환경 구성이 진척되지 않음",
     ["voc-20260805-003", "voc-20260805-004"]),

    ("과제 착수 전 개발 인력 대상 선행 교육 요청",
     ["voc-20260812-custd-003", "voc-20260813-custe-001"]),

    ("경영층 대상 현황 대시보드·가시화 에이전트 니즈",
     ["voc-20260812-custd-002"]),

    ("Teams 활용도 제고용 편의 기능 에이전트 니즈",
     ["voc-20260812-custd-001"]),

    ("Copilot Studio 도입 검토 요청",
     ["voc-20260805-005"]),

    ("교육을 매개로 전사 확산 방침이 선 사례 (강점)",
     ["voc-20260805-006"]),

    ("교육 후 생산성을 체감하고 타 부서 확산을 요청 (강점)",
     ["voc-20260807-custf-001"]),
]

# 어느 이슈로 볼지 확정하지 못한 건. issue_id 를 붙이지 않는다.
# 잘못 묶으면 "몇 곳에서 나왔다"는 숫자가 오염되고, 그 숫자로 Escalation 우선순위를
# 정하므로 애매한 것은 붙이지 않고 사람 판단으로 남긴다.
HOLD = {
    "voc-20260811-custg-001":
        "(예시) 비용 관련이라는 점만 같고 '비용 예측 불가로 결정이 지연된다'는 이슈와는 성격이 다름. "
        "불만이 아니라 구매 계획이므로 보류.",
}

# 원문에서 발화자가 직접 언급했지만 저장소에는 레코드가 없는 고객사.
# 카탈로그의 고객사 수 계산으로는 잡히지 않으므로 따로 기록한다.
# 이 값이 있으면 '1곳/2곳'이라는 숫자가 실제보다 작다는 뜻이다.
SOURCE_CLAIMS = {
    "사용량 기반 과금의 비용 예측 불가로 구매 의사결정이 지연됨": {
        "accounts": ["CustomerI(고객사명 미특정)", "CustomerF"],
        "quote": "(원문 인용 — 공개본에서 제거)",
        "source": "raw.md#(11) 회의 내 담당자 발언",
    },
    "경영층 대상 현황 대시보드·가시화 에이전트 니즈": {
        "accounts": ["(회의 중 익명 언급된 타 고객사)"],
        "quote": "(원문 인용 — 공개본에서 제거)",
        "source": "raw.md#(3) 회의 내 Microsoft 측 응답",
    },
}

# 카탈로그가 계산하므로 레코드에서 지우는 필드
DROP = ["q8_recurrence", "recurrence", "q8_basis", "q8_related_accounts",
        "q8_related_sources", "q8_confidence"]


def load_records():
    recs = OrderedDict()
    files = {}
    for f in FILES:
        p = os.path.join(OUT, f)
        d = json.load(open(p, encoding="utf-8"))
        files[f] = d
        for r in d["records"]:
            recs[r["record_id"]] = r
    return recs, files


def voc_of(r, key):
    """새 키(q5_nature)와 옛 키(nature)를 모두 읽는다."""
    v = r["voc"]
    return v.get("q" + key[0] + "_" + key[1], v.get(key[1]))


def derive_q8(n):
    """서로 다른 고객사 수로 Q8 을 결정한다."""
    if n >= 3:
        return "여러 고객에게서 반복적으로 들음"
    if n == 2:
        return "몇 차례 유사 사례가 있었음"
    return "이번이 처음 들은 케이스"


def main():
    recs, files = load_records()

    listed = [rid for _, ids in CLUSTERS for rid in ids]
    dup = [x for x in listed if listed.count(x) > 1]
    assert not dup, f"한 레코드가 여러 이슈에 들어감: {set(dup)}"
    missing = set(recs) - set(listed) - set(HOLD)
    assert not missing, f"어느 이슈에도 안 들어간 레코드: {missing}"
    unknown = set(listed) - set(recs)
    assert not unknown, f"존재하지 않는 레코드 참조: {unknown}"

    issues = []
    rid_to_issue = {}
    for title, ids in CLUSTERS:
        members = [recs[i] for i in ids]
        members.sort(key=lambda r: (r["occurred_at"], r["record_id"]))
        first = members[0]
        iid = S.new_issue_id(first["record_id"], first["occurred_at"])

        accounts = sorted({m["account"] for m in members})
        areas = []
        for m in members:
            v = m["voc"]
            for a in (v.get("q4_improve_area") or v.get("improve_area") or []):
                if a not in areas:
                    areas.append(a)

        # 레코드별 '그 시점 기준' 값.
        # 같은 이슈라도 8/05 건은 그때 1곳뿐이었으므로 "이번이 처음"이 맞고,
        # 8/12 건은 2곳이 되어 "몇 차례"가 맞다. 지금 값을 소급 적용하면 안 된다.
        member_rows = []
        for m in members:
            seen = {x["account"] for x in members if x["occurred_at"] <= m["occurred_at"]}
            member_rows.append(OrderedDict([
                ("record_id", m["record_id"]),
                ("account", m["account"]),
                ("occurred_at", m["occurred_at"]),
                ("account_count_as_of", len(seen)),
                ("q8_as_of", derive_q8(len(seen))),
            ]))

        issues.append(OrderedDict([
            ("issue_id", iid),
            ("title", title),
            ("accounts", accounts),
            ("account_count", len(accounts)),
            ("record_count", len(members)),
            ("first_seen", members[0]["occurred_at"]),
            ("last_seen", members[-1]["occurred_at"]),
            ("q4_areas", areas),
            ("q8_now", derive_q8(len(accounts))),
            ("source_claimed", SOURCE_CLAIMS.get(title)),
            ("members", member_rows),
            ("merged_into", None),
        ]))
        for m in members:
            rid_to_issue[m["record_id"]] = iid

    issues.sort(key=lambda x: (-x["account_count"], -x["record_count"], x["first_seen"]))

    catalog = OrderedDict([
        ("generated_at", "2026-08-18"),
        ("note",
         "레코드는 issue_id 만 들고 있고 Q8 은 이 카탈로그에서 계산한다. "
         "Q8 은 두 가지가 필요하다. q8_as_of 는 그 레코드 시점 기준 값으로 폼에 제출할 때 쓰고, "
         "q8_now 는 현재 기준 값으로 월간 집계·Escalation 우선순위에 쓴다. "
         "지금 값을 과거 레코드에 소급 적용하면 안 되므로 둘을 분리해 둔다. "
         "issue_id 는 최초 레코드에서 파생되므로 재실행·다른 PC 에서도 같은 값이 나온다."),
        ("q8_rule", {
            "3곳 이상": "여러 고객에게서 반복적으로 들음",
            "2곳": "몇 차례 유사 사례가 있었음",
            "1곳": "이번이 처음 들은 케이스",
        }),
        ("caveat",
         "여기서 '몇 곳'은 이 저장소에 쌓인 범위 안의 숫자다. "
         "저장소 밖에서 같은 이슈가 더 있을 수 있으므로 1곳이 곧 '실제로 한 곳뿐'을 뜻하지 않는다."),
        ("issue_count", len(issues)),
        ("record_count", len(recs)),
        ("held_count", len(HOLD)),
        ("issues", issues),
        ("held", [{"record_id": k, "reason": v} for k, v in HOLD.items()]),
    ])

    with open(os.path.join(OUT, "_issues.json"), "w", encoding="utf-8") as f:
        json.dump(catalog, f, ensure_ascii=False, indent=2)

    # 레코드에 issue_id 기록 · 카탈로그가 계산하는 Q8 필드는 제거
    dropped = 0
    for d in files.values():
        for r in d["records"]:
            r["issue_id"] = rid_to_issue.get(r["record_id"])
            for k in DROP:
                if k in r["voc"]:
                    del r["voc"][k]
                    dropped += 1
        fm = d.get("field_map")
        if fm:
            for k in DROP:
                fm.pop(k, None)
            fm["issue_id"] = ("폼 항목 아님 — 이슈 카탈로그 키. "
                              "Q8 은 _issues.json 에서 계산한다 (제출용 q8_as_of / 집계용 q8_now)")
    for name, d in files.items():
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=2)

    print(f"이슈 {len(issues)}개 · 레코드 {len(recs)}건 · 보류 {len(HOLD)}건")
    print(f"레코드에서 지운 Q8 필드 {dropped}개 (카탈로그가 계산)\n")

    print("─ 고객사 2곳 이상 ─")
    for i in issues:
        if i["account_count"] >= 2:
            print(f"  {i['issue_id']}  {i['account_count']}곳  {i['title'][:42]}")
            print(f"      {', '.join(i['accounts'])}")

    print("\n─ 같은 이슈 안에서 시점에 따라 Q8 이 달라지는 경우 ─")
    n = 0
    for i in issues:
        vals = {m["q8_as_of"] for m in i["members"]}
        if len(vals) > 1:
            n += 1
            print(f"  {i['issue_id']}  {i['title'][:42]}")
            for m in i["members"]:
                print(f"      {m['occurred_at']}  {m['account']:16s} "
                      f"{m['account_count_as_of']}곳 → {m['q8_as_of']}")
            print(f"      현재 기준(q8_now): {i['q8_now']}")
    if not n:
        print("  없음")

    print("\n─ 저장소 밖 고객사가 원문에 언급된 이슈 ─")
    for i in issues:
        sc = i["source_claimed"]
        if sc:
            print(f"  {i['issue_id']}  저장소 {i['account_count']}곳 "
                  f"+ 원문 언급 {len(sc['accounts'])}곳")
            print(f"      {', '.join(sc['accounts'])}")


if __name__ == "__main__":
    main()
