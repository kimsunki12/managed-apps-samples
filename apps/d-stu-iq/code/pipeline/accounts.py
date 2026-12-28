"""고객사 사전 — 도메인·별칭 매핑

원래는 고객사 아카이브 실측으로 확보한 매핑이었다.
공개본에서는 실제 고객사·파트너 이름과 도메인을 자리표시자로 바꿨다.
운영 시에는 MSX 거래 목록에서 자동 생성하도록 대체한다.
"""

# 도메인 → 고객사
DOMAIN_TO_ACCOUNT = {
    "customer-a.com": "CustomerA (GroupA)",
    "customer-a-sub.com": "CustomerA (GroupA)",
    "customer-b.com": "CustomerB",
    "customer-c.co.kr": "CustomerC",
    "customer-d.com": "CustomerD",
    "customer-e.ai": "CustomerE",
    "customer-e.io": "CustomerE",
}

# 파트너·컨설팅 도메인 — 고객이 아님. 별도 표시
PARTNER_DOMAINS = {
    "partner-a.com": "PartnerA",
    "partner-a.co.kr": "PartnerA",
    "partner-b.com": "PartnerB",
    "partner-c.co.kr": "PartnerC",
}

# 고객사 → 별칭 목록 (본문·제목 문자열 매칭용)
# 긴 것부터 매칭해야 오탐이 없다 (CustomerA Group > CustomerA)
ACCOUNT_ALIASES = {
    "CustomerA (GroupA)": [
        "CustomerA Group", "CustomerA", "고객사A", "GroupA",
    ],
    "CustomerB": ["CustomerB", "고객사B"],
    "CustomerC": ["CustomerC", "고객사C"],
    "CustomerD": ["CustomerD", "고객사 D", "고객사D"],
    "CustomerE": ["CustomerE", "고객사E"],
}

# 대괄호에서 무시할 시스템 태그
BRACKET_IGNORE = {
    "external", "ext", "microsoft", "ms", "요청", "문의", "공유", "안내",
    "긴급", "필독", "placeholder", "확인 요청", "일정 문의", "진행 공유",
}


def all_alias_pairs():
    """(별칭, 고객사) 목록 — 긴 별칭 우선 정렬"""
    pairs = []
    for account, aliases in ACCOUNT_ALIASES.items():
        for a in aliases:
            pairs.append((a, account))
    pairs.sort(key=lambda x: -len(x[0]))
    return pairs
