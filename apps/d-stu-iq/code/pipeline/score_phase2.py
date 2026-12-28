"""Phase 2 검증 — 추출 결과를 정답 회의록과 대조

1) 환could 검사 : verbatim 이 원문에 실제로 있는가
2) 선택지 검사 : 폼 원문과 글자 그대로 일치하는가
3) 재현율      : 정답 회의록의 고객 VoC 항목을 몇 개나 찾았는가
"""

import os
import re
import json
import sys
import difflib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import schema as S

ARCHIVE = r"<ONEDRIVE_DIR>\ABS_IQ\CustomerA_Archive"
RECAPDIR = os.path.join(ARCHIVE, "02_회의록_recap")
VTTDIR = os.path.join(RECAPDIR, "raw_transcript")

ALL_CHOICES = {
    "q3_journey_stage": S.Q3_JOURNEY,
    "q5_nature": S.Q5_NATURE,
    "q6_priority": S.Q6_PRIORITY,
    "q7_deal_impact": S.Q7_IMPACT,
    "q9_next_action": S.Q9_NEXT,
}


def norm(s):
    """비교용 정규화 — 공백·따옴표·강조 제거"""
    s = re.sub(r"[*_`]", "", s or "")
    s = re.sub(r"[\u201c\u201d\u2018\u2019\"']", "", s)
    s = re.sub(r"\s+", "", s)
    return s.lower()


def load_gold_voc(recap_path):
    """정답 회의록의 '## 고객 VoC / 요청사항' 항목 추출"""
    with open(recap_path, encoding="utf-8") as f:
        txt = f.read()
    m = re.search(r"##\s*고객 VoC[^\n]*\n(.*?)(?=\n##\s|\Z)", txt, re.S)
    if not m:
        return []
    items = []
    for line in m.group(1).split("\n"):
        line = line.strip()
        if line.startswith("- ") and "해당 없음" not in line:
            items.append(line[2:].strip())
    return items


def check_hallucination(records, source_text):
    """verbatim 이 원문에 존재하는지 — 부분 일치 허용"""
    src = norm(source_text)
    out = []
    for r in records:
        v = (r.get("voc") or {}).get("q1_verbatim", "")
        nv = norm(v)
        if not nv:
            out.append((v, "empty", 0.0))
            continue
        # 핵심 조각(10자 이상)이 원문에 있는지
        found = nv in src
        if not found:
            # 슬라이딩 부분 일치
            best = 0.0
            for i in range(0, max(1, len(nv) - 12), 6):
                frag = nv[i:i + 14]
                if frag and frag in src:
                    best = max(best, 1.0)
            found = best > 0
        out.append((v[:70], "OK" if found else "NOT_FOUND", 1.0 if found else 0.0))
    return out


def check_choices(records):
    """선택지가 폼 원문과 글자 그대로 일치하는지"""
    bad = []
    for i, r in enumerate(records):
        voc = r.get("voc") or {}
        for field, choices in ALL_CHOICES.items():
            val = voc.get(field)
            if val is None:
                continue
            if val not in choices:
                bad.append((i, field, val))
        for a in (voc.get("q4_improve_area") or []):
            if a not in S.Q4_AREA:
                bad.append((i, "improve_area", a))
    return bad


def check_routing(records):
    """route_to 가 Q5 규칙과 맞는지"""
    bad = []
    for i, r in enumerate(records):
        nature = (r.get("voc") or {}).get("q5_nature")
        expect, _ = S.route_of(nature) if nature else ("voc", None)
        got = r.get("route_to")
        if got != expect:
            bad.append((i, nature, got, expect))
    return bad


def bigrams(s):
    s = norm(s)
    return set(s[i:i + 2] for i in range(len(s) - 1))


def recall_vs_gold(records, gold_items, thresh=0.42):
    """정답 VoC 항목 커버 여부

    정답은 사람이 쓴 '요약문', 예측은 '원문 인용'이라 문자열이 다르다.
    한국어 문자 2-gram 겹침 비율(overlap coefficient)로 의미 근접도를 본다.
    비교 대상에는 verbatim 뿐 아니라 UAT 제목·설명도 포함한다.
    """
    preds = []
    for r in records:
        voc = r.get("voc") or {}
        txt = voc.get("q1_verbatim", "") or ""
        uat = r.get("uat") or {}
        if uat:
            txt += " " + (uat.get("title") or "") + " " + (uat.get("description") or "")
        txt += " " + " ".join(voc.get("q4_improve_area") or [])
        preds.append((bigrams(txt), r.get("record_id", "?")))

    hit, miss = [], []
    for g in gold_items:
        bg = bigrams(g)
        if not bg:
            continue
        best, who = 0.0, None
        for bp, rid in preds:
            if not bp:
                continue
            inter = len(bg & bp)
            score = inter / max(1, min(len(bg), len(bp)))
            if score > best:
                best, who = score, rid
        rec = (g[:60], round(best, 2), who)
        (hit if best >= thresh else miss).append(rec)
    return hit, miss


def report(result_path, vtt_name, recap_name):
    with open(result_path, encoding="utf-8") as f:
        data = json.load(f)
    records = data.get("records", [])

    with open(os.path.join(VTTDIR, vtt_name), encoding="utf-8") as f:
        source = f.read()
    gold = load_gold_voc(os.path.join(RECAPDIR, recap_name))

    bar = "─" * 66
    print(bar)
    print(f"추출 레코드 : {len(records)}건   /   정답 VoC 항목 : {len(gold)}건")

    print(bar)
    hall = check_hallucination(records, source)
    nf = [h for h in hall if h[1] != "OK"]
    print(f"① 환각 검사   : {len(hall)-len(nf)}/{len(hall)} 원문 확인됨"
          f"   (환각 {len(nf)}건)")
    for v, st, _ in nf:
        print(f"      ✗ {st}: {v}")

    print(bar)
    bad = check_choices(records)
    print(f"② 선택지 일치 : {'전부 일치' if not bad else str(len(bad))+'건 불일치'}")
    for i, f_, v in bad[:10]:
        print(f"      ✗ [{i}] {f_} = {v[:50]}")

    print(bar)
    rbad = check_routing(records)
    print(f"③ 라우팅 규칙 : {'전부 일치' if not rbad else str(len(rbad))+'건 불일치'}")
    for i, n, got, exp in rbad[:10]:
        print(f"      ✗ [{i}] {str(n)[:28]} → {got} (기대 {exp})")

    print(bar)
    hit, miss = recall_vs_gold(records, gold)
    rec = len(hit) / len(gold) * 100 if gold else 0
    print(f"④ 재현율      : {len(hit)}/{len(gold)} = {rec:.1f}%")
    if hit:
        print("      찾은 항목:")
        for g, s, who in hit:
            print(f"      OK ({s}) {who} | {g}")
    if miss:
        print("      놓친 항목:")
        for g, s, who in miss:
            print(f"      -- ({s}) {g}")

    print(bar)
    print("【 요약 】")
    print(f"  환각률   : {len(nf)/max(1,len(hall))*100:.1f}%   (목표 0%)")
    print(f"  선택지   : {len(bad)}건 불일치  (목표 0건)")
    print(f"  라우팅   : {len(rbad)}건 불일치  (목표 0건)")
    print(f"  재현율   : {rec:.1f}%          (목표 80%+)")
    print(bar)


if __name__ == "__main__":
    report(
        sys.argv[1] if len(sys.argv) > 1
        else r"<REPO_DIR>\stu-iq\out\phase2_customer_b.json",
        "2026-07-03-CustomerB Power Platform meeting.vtt",
        "2026-07-03-CustomerB Power Platform meeting.md",
    )
