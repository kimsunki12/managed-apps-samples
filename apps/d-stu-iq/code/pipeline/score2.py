"""Phase 2 채점 v2

자동 문자열 비교로는 '요약문(정답) vs 원문 인용(예측)' 대응을 판정할 수 없어
사람이 검증한 매핑 파일(phase2_mapping.json)을 기준으로 재현율을 계산한다.

기계적으로 검증 가능한 것은 그대로 자동 검사한다.
  ① 환각      : verbatim 이 원문에 실제 존재하는가
  ② 선택지    : 폼 원문과 글자 그대로 일치하는가
  ③ 라우팅    : Q5 → route_to 규칙이 맞는가
  ④ 재현율    : 매핑 파일 기준
"""

import os
import re
import sys
import json
import io

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import schema as S

ARCHIVE = r"<ONEDRIVE_DIR>\ABS_IQ\CustomerA_Archive"
VTTDIR = os.path.join(ARCHIVE, "02_회의록_recap", "raw_transcript")
OUT = r"<REPO_DIR>\stu-iq\out"

ALL_CHOICES = {
    "q3_journey_stage": S.Q3_JOURNEY,
    "q5_nature": S.Q5_NATURE,
    "q6_priority": S.Q6_PRIORITY,
    "q7_deal_impact": S.Q7_IMPACT,
    "q9_next_action": S.Q9_NEXT,
}

buf = io.StringIO()


def p(*a):
    print(*a, file=buf)


def norm(s):
    s = re.sub(r"[*_`]", "", s or "")
    s = re.sub(r"[\u201c\u201d\u2018\u2019\"']", "", s)
    return re.sub(r"\s+", "", s).lower()


def check_hallucination(records, source_text):
    src = norm(source_text)
    bad = []
    for r in records:
        v = (r.get("voc") or {}).get("q1_verbatim", "")
        nv = norm(v)
        if not nv:
            bad.append((r.get("record_id"), "empty", v))
            continue
        if nv in src:
            continue
        # 연속 20자 조각이 원문에 있는지
        ok = any(nv[i:i + 20] in src for i in range(0, max(1, len(nv) - 20), 5))
        if not ok:
            bad.append((r.get("record_id"), "NOT_FOUND", v[:60]))
    return bad


def check_choices(records):
    bad = []
    for r in records:
        rid = r.get("record_id")
        voc = r.get("voc") or {}
        for f, choices in ALL_CHOICES.items():
            v = voc.get(f)
            if v is not None and v not in choices:
                bad.append((rid, f, str(v)[:50]))
        for a in (voc.get("q4_improve_area") or []):
            if a not in S.Q4_AREA:
                bad.append((rid, "improve_area", a[:50]))
        uat = r.get("uat")
        if uat and uat.get("action_category") not in S.UAT_CATEGORY:
            bad.append((rid, "action_category", str(uat.get("action_category"))))
    return bad


def check_routing(records):
    bad = []
    for r in records:
        voc = r.get("voc") or {}
        nature = voc.get("q5_nature")
        impact = voc.get("q7_deal_impact")
        expect = S.route_of(nature, impact)[0] if nature else "voc"
        got = r.get("route_to")
        if got != expect:
            bad.append((r.get("record_id"), str(nature)[:24], got, expect))
        has_uat = bool(r.get("uat"))
        want_uat = "uat" in (got or "")
        if has_uat != want_uat:
            bad.append((r.get("record_id"), "uat객체", str(has_uat), str(want_uat)))
    return bad


def check_uat_limits(records):
    bad = []
    for r in records:
        u = r.get("uat")
        if not u:
            continue
        for f in ("customer_impact", "desired_outcome"):
            if len(u.get(f) or "") > 2000:
                bad.append((r.get("record_id"), f, len(u[f])))
    return bad


def run(result_file, vtt_name, mapping_key):
    with open(os.path.join(OUT, result_file), encoding="utf-8") as f:
        data = json.load(f)
    records = data.get("records", [])

    with open(os.path.join(VTTDIR, vtt_name), encoding="utf-8") as f:
        source = f.read()

    with open(os.path.join(OUT, "phase2_mapping.json"), encoding="utf-8") as f:
        mapping = json.load(f)[mapping_key]

    bar = "─" * 70
    p(bar)
    p(f"  {mapping_key}")
    p(bar)
    p(f"추출 레코드 {len(records)}건  /  정답 VoC 항목 {len(mapping['gold_items'])}건")
    p(bar)

    hall = check_hallucination(records, source)
    p(f"① 환각 검사   : {len(records)-len(hall)}/{len(records)} 원문 확인   (환각 {len(hall)}건)")
    for rid, st, v in hall:
        p(f"      X {rid} [{st}] {v}")

    bad = check_choices(records)
    p(f"② 선택지 일치 : {'전부 일치' if not bad else f'{len(bad)}건 불일치'}")
    for rid, f_, v in bad[:10]:
        p(f"      X {rid} {f_} = {v}")

    rbad = check_routing(records)
    p(f"③ 라우팅 규칙 : {'전부 일치' if not rbad else f'{len(rbad)}건 불일치'}")
    for row in rbad[:10]:
        p(f"      X {row}")

    lbad = check_uat_limits(records)
    p(f"④ 글자수 제한 : {'통과' if not lbad else f'{len(lbad)}건 초과'}")
    for rid, f_, n in lbad:
        p(f"      X {rid} {f_} {n}자")

    p(bar)
    gi = mapping["gold_items"]
    hit = [g for g in gi if g["matched"]]
    miss = [g for g in gi if not g["matched"]]
    rec = len(hit) / len(gi) * 100
    p(f"⑤ 재현율      : {len(hit)}/{len(gi)} = {rec:.1f}%   (사람 검증 매핑 기준)")
    for g in hit:
        p(f"      OK  [{g['idx']}] {g['gold'][:52]}")
        p(f"            -> {', '.join(g['matched'])}")
    for g in miss:
        p(f"      MISS[{g['idx']}] {g['gold'][:52]}")
        if g.get("miss_reason"):
            p(f"            사유: {g['miss_reason']}")

    extra = mapping.get("extra_records", [])
    if extra:
        p(bar)
        p(f"⑥ 정답에 없던 추가 추출 : {len(extra)}건")
        for e in extra:
            p(f"      + {e['record_id']} — {e['note']}")

    p(bar)
    p("【 요약 】")
    p(f"  환각률   : {len(hall)/max(1,len(records))*100:.1f}%      (목표 0%)")
    p(f"  선택지   : {len(bad)}건 불일치      (목표 0건)")
    p(f"  라우팅   : {len(rbad)}건 불일치      (목표 0건)")
    p(f"  글자수   : {len(lbad)}건 초과        (목표 0건)")
    p(f"  재현율   : {rec:.1f}%             (목표 80%+)")
    p(bar)


if __name__ == "__main__":
    CASES = [
        ("phase2_customer_b.json",
         "2026-07-03-CustomerB Power Platform meeting.vtt",
         "2026-07-03-CustomerB Power Platform meeting"),
        ("phase2_customer_a.json",
         "2026-08-05-[GroupA] CustomerA + 계열사 Copilot Studio (New UI) 관련 sync meeting.vtt",
         "2026-08-05-[GroupA] CustomerA + 계열사 Copilot Studio (New UI) 관련 sync meeting"),
    ]
    for c in CASES:
        run(*c)
        p("")
    with open(os.path.join(OUT, "score2.txt"), "w", encoding="utf-8") as f:
        f.write(buf.getvalue())
    print("written:", os.path.join(OUT, "score2.txt"))
