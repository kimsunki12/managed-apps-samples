"""Phase 1 실행 · 채점

사용: python run_phase1.py
"""

import os
import re
import sys
import json
import collections

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from parse import parse_eml, parse_vtt
from filter import classify
from thread import group_threads

ARCHIVE = r"<ONEDRIVE_DIR>\ABS_IQ\CustomerA_Archive"
MAILDIR = os.path.join(ARCHIVE, "01_메일_eml")
VTTDIR = os.path.join(ARCHIVE, "02_회의록_recap", "raw_transcript")
OUT = r"<REPO_DIR>\stu-iq\out"

os.makedirs(OUT, exist_ok=True)
BAR = "─" * 68


def norm_account(a):
    """정답 라벨과 예측을 비교 가능한 형태로 정규화"""
    if not a:
        return ""
    a = re.sub(r"\s*\([^)]*\)", "", a).strip()
    return a.replace(" ", "").replace("·", "")


def main():
    # ── 1-1. 파싱 ─────────────────────────────────────────
    mails = []
    fail = []
    for fn in sorted(os.listdir(MAILDIR)):
        if not fn.endswith(".eml"):
            continue
        try:
            mails.append(parse_eml(os.path.join(MAILDIR, fn)))
        except Exception as e:
            fail.append((fn, str(e)[:60]))

    print(BAR)
    print(f"1-1. 파싱     : {len(mails)}/{len(mails)+len(fail)} 성공"
          f"  (실패 {len(fail)})")
    for f, e in fail:
        print(f"         ✗ {f[:50]} — {e}")

    # ── 1-2 + 1-3. 필터 · 판정 ────────────────────────────
    for m in mails:
        m["result"] = classify(m)

    kept = [m for m in mails if m["result"]["keep"]]
    dropped = [m for m in mails if not m["result"]["keep"]]
    noise_kinds = collections.Counter(m["result"]["noise"] for m in dropped)

    print(BAR)
    print(f"1-2. 노이즈   : {len(dropped)}건 제외 / {len(mails)}건")
    for k, v in noise_kinds.most_common():
        print(f"         - {k:22s} {v}")

    # 채점: 아카이브는 전부 고객 메일이므로 제외 = 오제거
    print(BAR)
    print(f"1-3. 고객판정 : 통과 {len(kept)} / {len(mails)}"
          f"  (재현율 {len(kept)/len(mails)*100:.1f}%)")

    ok = bad = 0
    errors = []
    for m in kept:
        gold = norm_account(m["gold_account"])
        pred = norm_account(m["result"]["account"])
        # 정답 라벨이 예측을 포함하거나 그 반대여도 정답 처리
        if gold and pred and (gold == pred or gold in pred or pred in gold):
            ok += 1
        else:
            bad += 1
            errors.append(m)

    acc = ok / len(kept) * 100 if kept else 0
    print(f"         고객사 매칭 정확도 : {ok}/{len(kept)} = {acc:.1f}%")

    # 전체 기준 (오제거 포함)
    total_acc = ok / len(mails) * 100
    print(f"         전체 기준          : {ok}/{len(mails)} = {total_acc:.1f}%")

    if errors:
        print(f"\n  ▸ 오매칭 {len(errors)}건")
        for m in errors[:15]:
            print(f"      정답 {m['gold_account'][:18]:20s} → "
                  f"예측 {str(m['result']['account'])[:18]:20s} | "
                  f"{m['subject'][:38]}")

    if dropped:
        print(f"\n  ▸ 오제거 {len(dropped)}건 (전부 고객 메일이므로 0이어야 함)")
        for m in dropped[:15]:
            print(f"      [{m['result']['noise']:18s}] {m['subject'][:50]}")

    # 신뢰도 분포
    print(BAR)
    conf = [m["result"]["confidence"] for m in kept]
    if conf:
        hi = sum(1 for c in conf if c >= 0.8)
        mid = sum(1 for c in conf if 0.5 <= c < 0.8)
        lo = sum(1 for c in conf if c < 0.5)
        print(f"     신뢰도 분포 : 높음(≥0.8) {hi} / 중간 {mid} / 낮음(<0.5) {lo}")

    # 파트너 감지
    pcount = collections.Counter(
        p for m in kept for p in m["result"]["partners"])
    if pcount:
        print(f"     파트너 참여 : " +
              ", ".join(f"{k} {v}건" for k, v in pcount.most_common()))

    # 미등록 외부 도메인
    unk = collections.Counter(
        d for m in mails for d in m["result"]["signals"].get("unknown_domains", []))
    if unk:
        print(f"     미등록 도메인 TOP5 : " +
              ", ".join(f"{k}({v})" for k, v in unk.most_common(5)))

    # ── 1-4. 스레드 묶기 ──────────────────────────────────
    threads = group_threads(kept)
    multi = [t for t in threads if t["n_messages"] > 1]
    print(BAR)
    print(f"1-4. 스레드   : {len(kept)}건 → {len(threads)}개 스레드"
          f"  (2건 이상 묶인 스레드 {len(multi)}개)")
    for t in sorted(multi, key=lambda x: -x["n_messages"])[:5]:
        print(f"         {t['n_messages']}건  {t['subject_norm'][:52]}")

    # ── 1-5. VTT 파서 ────────────────────────────────────
    vtts = []
    for fn in sorted(os.listdir(VTTDIR)):
        if fn.endswith(".vtt"):
            vtts.append(parse_vtt(os.path.join(VTTDIR, fn)))

    print(BAR)
    print(f"1-5. VTT      : {len(vtts)}건 파싱")
    for v in vtts:
        print(f"         {v['duration']:>8s} | 발화 {v['n_turns']:3d}회 | "
              f"화자 {len(v['speakers']):2d}명 | {v['title'][:36]}")

    # ── 저장 ──────────────────────────────────────────────
    json.dump(
        [dict(file=m["file"], gold=m["gold_account"],
              pred=m["result"]["account"], conf=m["result"]["confidence"],
              keep=m["result"]["keep"], noise=m["result"]["noise"],
              subject=m["subject"], signals=m["result"]["signals"],
              partners=m["result"]["partners"]) for m in mails],
        open(os.path.join(OUT, "phase1_mails.json"), "w", encoding="utf-8"),
        ensure_ascii=False, indent=1)

    json.dump(
        [dict(key=t["thread_key"], subject=t["subject_norm"],
              n=t["n_messages"], files=t["all_files"],
              account=t["latest"]["result"]["account"],
              date_from=t["date_from"], date_to=t["date_to"]) for t in threads],
        open(os.path.join(OUT, "phase1_threads.json"), "w", encoding="utf-8"),
        ensure_ascii=False, indent=1)

    json.dump(
        [dict(file=v["file"], date=v["date"], title=v["title"],
              n_turns=v["n_turns"], speakers=v["speakers"],
              duration=v["duration"]) for v in vtts],
        open(os.path.join(OUT, "phase1_vtt.json"), "w", encoding="utf-8"),
        ensure_ascii=False, indent=1)

    print(BAR)
    print(f"저장 → {OUT}")
    print(BAR)
    print("【 요약 】")
    print(f"  재현율(고객 메일 보존) : {len(kept)}/{len(mails)} "
          f"= {len(kept)/len(mails)*100:.1f}%   (목표 100%)")
    print(f"  고객사 매칭 정확도     : {acc:.1f}%              (목표 90%+)")
    print(f"  오제거                 : {len(dropped)}건             (목표 0건)")
    print(BAR)


if __name__ == "__main__":
    main()
