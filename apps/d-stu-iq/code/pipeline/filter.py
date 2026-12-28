"""1-2. 노이즈 제거 · 1-3. 고객 판정  (v2)

v1 대비 수정
  - 외부 도메인 중복 제거 (같은 회사 3명이어도 1회)
  - 발신자 도메인에 최고 가중치 (스레드의 주 상대방)
  - 제목 내 고객사명 가중치 상향 (대괄호 밖도 인정)
  - too_short 은 고객 신호가 전혀 없을 때만 적용
"""

import re
from accounts import (
    DOMAIN_TO_ACCOUNT, PARTNER_DOMAINS, BRACKET_IGNORE, all_alias_pairs,
)

ALIAS_PAIRS = all_alias_pairs()
INTERNAL_SUFFIX = ("microsoft.com",)

# 가중치
W_SENDER = 5     # 발신자가 외부 → 이 스레드의 주 상대방
W_SUBJECT = 4    # 제목에 고객사명
W_RECIPIENT = 2  # 수신·참조 외부 도메인 (회사 단위 중복 제거)
W_BODY = 1       # 본문 언급

RE_MEETING_REPLY = re.compile(
    r"^\s*(수락|거절|잠정 수락|취소됨|업데이트됨|"
    r"accepted|declined|tentative|cancell?ed|new time proposed)\s*[:：]",
    re.I,
)

NEWSLETTER_KEYWORDS = [
    "news digest", "newsletter", "win-wire", "winwire", "weekly report",
    "주간 리포트", "월간 리포트", "community call", "webinar", "unsubscribe",
]

ADMIN_KEYWORDS = [
    "인증 코드", "인증코드", "verification code", "security code",
    "법인카드", "경비", "expense report", "비밀번호", "password",
    "loop에 초대", "teams의 팀에 추가",
]

DL_SUFFIX = ("@service.microsoft.com",)
MIN_BODY = 200


def hard_noise(mail):
    """고객 신호와 무관하게 무조건 제외"""
    subj = mail["subject"] or ""
    low = subj.lower()

    if RE_MEETING_REPLY.match(subj):
        return "meeting_reply"
    for k in NEWSLETTER_KEYWORDS:
        if k in low:
            return "newsletter"
    for k in ADMIN_KEYWORDS:
        if k.lower() in low:
            return "admin"
    if any(mail["from_addr"].endswith(s) for s in DL_SUFFIX):
        return "dl_sender"
    return None


def _domain(addr):
    return addr.split("@")[1].lower() if "@" in addr else ""


def _lookup(domain):
    """도메인 → (고객사, 파트너)"""
    if domain in DOMAIN_TO_ACCOUNT:
        return DOMAIN_TO_ACCOUNT[domain], None
    if domain in PARTNER_DOMAINS:
        return None, PARTNER_DOMAINS[domain]
    for d, acc in DOMAIN_TO_ACCOUNT.items():
        root = d.split(".")[0]
        if domain.startswith(root + "."):
            return acc, None
    for d, p in PARTNER_DOMAINS.items():
        root = d.split(".")[0]
        if domain.startswith(root + "."):
            return None, p
    return None, None


def sender_signal(mail):
    d = _domain(mail["from_addr"])
    if not d or d.endswith(INTERNAL_SUFFIX):
        return None, None
    return _lookup(d)


def recipient_signal(mail):
    """수신·참조의 외부 도메인 — 회사 단위 중복 제거"""
    accounts, partners, unknown = set(), set(), set()
    sender = mail["from_addr"]
    for a in mail["participants"]:
        if a == sender:
            continue
        d = _domain(a)
        if not d or d.endswith(INTERNAL_SUFFIX):
            continue
        acc, p = _lookup(d)
        if acc:
            accounts.add(acc)
        elif p:
            partners.add(p)
        else:
            unknown.add(d)
    return sorted(accounts), sorted(partners), sorted(unknown)


def _find_accounts(text, limit=None):
    """텍스트에서 고객사명 탐지 — 긴 별칭 우선, 중복 제거"""
    hits, taken = [], []
    t = (text or "")[:limit] if limit else (text or "")
    for alias, account in ALIAS_PAIRS:
        if account in hits:
            continue
        if any(alias in prev for prev in taken):
            continue
        if alias in t:
            hits.append(account)
            taken.append(alias)
    return hits


def subject_signal(subject):
    """제목 내 고객사명 — 시스템 대괄호 태그 제거 후 탐색"""
    s = subject or ""
    for tok in re.findall(r"\[([^\]]{1,30})\]", s):
        if tok.strip().lower() in BRACKET_IGNORE:
            s = s.replace("[" + tok + "]", " ")
    return _find_accounts(s)


def classify(mail):
    reason = hard_noise(mail)
    if reason:
        return dict(keep=False, noise=reason, account=None, confidence=0,
                    signals={}, partners=[], candidates=[])

    acc_sender, p_sender = sender_signal(mail)
    acc_recip, p_recip, unknown = recipient_signal(mail)
    acc_subj = subject_signal(mail["subject"])
    acc_body = _find_accounts(mail["body_latest"], limit=4000)

    score = {}

    def add(acc, w):
        if acc:
            score[acc] = score.get(acc, 0) + w

    add(acc_sender, W_SENDER)
    for a in acc_subj:
        add(a, W_SUBJECT)
    for a in acc_recip:
        add(a, W_RECIPIENT)
    for a in acc_body:
        add(a, W_BODY)

    partners = sorted(set(([p_sender] if p_sender else []) + p_recip))
    sig = dict(sender=acc_sender, subject=acc_subj, recipient=acc_recip,
               body=acc_body, unknown_domains=unknown)

    if not score:
        noise = "too_short" if mail["body_len"] < MIN_BODY else "no_customer_signal"
        return dict(keep=False, noise=noise, account=None, confidence=0,
                    signals=sig, partners=partners, candidates=[])

    ranked = sorted(score.items(), key=lambda x: -x[1])
    top, top_score = ranked[0]
    second = ranked[1][1] if len(ranked) > 1 else 0
    margin = top_score - second
    conf = min(1.0, top_score / 9) * (1.0 if margin >= 2 else 0.6)
    sig["scores"] = dict(ranked)

    return dict(keep=True, noise=None, account=top, confidence=round(conf, 2),
                signals=sig, partners=partners,
                candidates=[a for a, _ in ranked])
