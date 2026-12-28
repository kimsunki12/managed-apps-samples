"""출력 스키마 정의 — STU_IQ_스키마.png 기준

LLM 은 이 구조의 JSON 을 출력한다.
"""

# ── 폼 실측 (2026-08-18 · responsepage 확인) ──
#
#  Q1 만 필수(*). Q2~Q9 는 모두 선택 항목이다.
#  Q1 지시문: "가능하면 고객 표현 그대로 · 해석·평가 ❌ → 말한 내용과 맥락 중심"
#             "'~인 것 같아요' 같은 멘트도 OK"
#  → 폼이 요구하는 것은 축자 인용이 아니라 '해석·평가를 넣지 않은 전달'이다.
#    다만 환각 검사(게이트 ①)를 성립시키려면 원문 대조가 가능한 축자 문장이 필요하므로
#    verbatim(축자) 과 q1_text(폼 제출문) 을 분리해 둔다.
#  Q2(고객사명)는 선택지가 없는 자유 입력이라 표기가 흔들린다 → 별칭 정규화로 채운다.
#  Q1 은 '고객 발언'과 '개인 사용 경험'을 함께 받지만, 이 파이프라인은 전자만 생성한다.

# ── 폼 선택지 원문 (변경 금지 · 복붙 호환을 위해 이모지 포함) ──

Q3_JOURNEY = [
    "도입 검토 단계 (가치·적합성 논의)",
    "PoC / 파일럿 단계 (기술·환경 검증)",
    "초기 사용 단계 (제한적 사용자/업무 적용)",
    "확산·전사 적용 검토 단계",
    "실제 운영 단계 (핵심 프로세스 연계)",
    "계약·갱신·비용 협의 단계",
]

Q4_AREA = [
    "업무 효율 / 생산성 체감",
    "사용자 경험(UX) / 사용 난이도",
    "기능 범위 / 시나리오 커버리지",
    "기존 시스템·데이터와의 연동 / 확장성",
    "성능 / 안정성 / 정확도",
    "보안 / 권한 관리 / 감사·규정 준수",
    "가격 / 라이선스 / 비용 구조",
    "운영·관리 편의성 (관리자 관점)",
    "가이드 / 문서 / 교육 / 지원 체계",
    "ROI / 투자 대비 효과",
    "경쟁 솔루션(타사 AI, 협업 도구 등)과의 성능 / 기능 차이",
]

Q5_NATURE = [
    "✅ 현재 제품의 강점으로 확인 가능 (레퍼런스/스토리화 가능)",
    "🔧 단기 개선을 통해 체감도를 높일 수 있는 이슈",
    "🧩 중장기 로드맵 검토가 필요한 구조적 과제",
    "📘 기능 문제라기보다 가이드·교육·커뮤니케이션 보완으로 해소 가능",
    "⚠️ 세일즈/딜 의사결정에 직접 영향을 줄 수 있는 이슈",
    "💡 즉각적 조치보다는 니즈·아이디어 탐색 차원의 인풋",
]

Q6_PRIORITY = [
    "🔥 즉각적인 개선 또는 대응 필요",
    "⏳ 단기 로드맵 내 검토 필요",
    "🧭 중장기적으로 참고",
    "📝 인풋 아카이빙 목적",
]

Q7_IMPACT = [
    "구매/도입 여부에 직접적인 영향",
    "도입은 가능하나 조건/보완 필요",
    "장기 검토에는 영향, 단기 결정에는 제한적",
    "참고 수준 (결정에는 큰 영향 없음)",
]

Q8_RECURRENCE = [
    "여러 고객에게서 반복적으로 들음",
    "몇 차례 유사 사례가 있었음",
    "이번이 처음 들은 케이스",
    "특정 산업/환경에 한정된 이슈로 보임",
]

Q9_NEXT = [
    "PoC/검토를 계속 진행 중",
    "추가 자료/설명 요청",
    "내부 검토 후 보류",
    "대안 솔루션 검토",
    "도입/확산을 결정",
    "아직 후속 액션 없음",
    "실제 장애물로 인식되어 진행이 중단됨",
]

# ── UAT Action Category 33종 (getCosmosDropdownData 실측) ──
UAT_CATEGORY = [
    "Bug", "Business", "Business Development", "Business Performance",
    "Business Planning", "Capacity", "Communication", "Consumption",
    "Customer", "Delivery", "ECIF Pre-Approval", "Engineering",
    "Feature Request", "Fiscal Priority", "GearUp & Resources",
    "General Feedback", "Investment/Resource", "Legal / Compliance",
    "Marketing", "Offerings", "Partner", "Readiness", "Reliability",
    "Reporting", "Retirement", "Sales", "Service Availability", "SMC",
    "Support", "Technical", "Tooling", "None", "Other",
]

# ── 라우팅 규칙 (2축 독립 판정) ────────────────────────────────
#
#  축 A · UAT 승격    : Q5 가 🔧(단기 개선) 또는 🧩(중장기 구조 과제)
#  축 B · Escalation  : Q5 가 ⚠️(딜 영향)  또는  Q7 이 "구매/도입 여부에 직접적인 영향"
#
#  두 축은 서로 배타적이지 않다. 한 건이 UAT 이면서 동시에 Escalation 일 수 있다.
#  (실제 사례: CustomerA 의 기능 차단 건은 UAT 로 등록되면서
#   동시에 딜 의사결정에 직접 영향을 준 Escalation 대상이었다)

NATURE_TO_UAT = {
    "🔧 단기 개선을 통해 체감도를 높일 수 있는 이슈":
        ["Bug", "Reliability", "Service Availability", "Capacity", "Communication"],
    "🧩 중장기 로드맵 검토가 필요한 구조적 과제":
        ["Feature Request"],
}

NATURE_ESCALATION = "⚠️ 세일즈/딜 의사결정에 직접 영향을 줄 수 있는 이슈"
IMPACT_ESCALATION = "구매/도입 여부에 직접적인 영향"


# ── 이슈 카탈로그 (미구현 · 자리만 정의) ──────────────────────
#
#  Q8(특수/반복)은 한 건만 봐서는 답할 수 없다. 과거 기록 전체와 대조해야 하는데,
#  레코드 수는 계속 늘어나므로 레코드끼리 비교하는 방식은 확장되지 않는다.
#  대신 같은 취지의 발언을 하나의 '이슈'로 묶고, 레코드는 issue_id 만 들고 있는다.
#
#  Q8 은 레코드에 고정하지 않는다. 시간이 지나면 답이 바뀌기 때문이다.
#    8/12 CustomerC 크레딧 건 → 당시 CustomerA 1곳뿐이라 "몇 차례 유사 사례가 있었음"
#    9/03 CustomerH 가 같은 이슈 제기 → 3곳이 되어 "여러 고객에게서 반복적으로 들음" 이 맞음
#  레코드에 박아두면 아무도 건드리지 않았는데 값이 낡는다.
#  → 저장은 issue_id, 표시할 때는 카탈로그에서 계산, 폼 제출 시점 값만 스냅샷.
#
#  카탈로그 도입 후 Q8 은 서로 다른 고객사 수로 기계적으로 결정된다.
#    3곳 이상 → 여러 고객에게서 반복적으로 들음
#    2곳      → 몇 차례 유사 사례가 있었음
#    1곳      → 이번이 처음 들은 케이스
#    산업이 한 곳으로 몰리면 → 특정 산업/환경에 한정된 이슈로 보임

def new_issue_id(record_id, occurred_at):
    """이슈 카탈로그 키를 만든다.

    순번(ISS-001…)은 쓰지 않는다. STU IQ 는 여러 담당자 PC 에서 각자 실행되므로
    중앙 카운터 없이 순번을 발급하면 서로 다른 이슈에 같은 번호가 붙는다.
    또 재실행 때 번호가 밀려 멱등(같은 입력 → 같은 결과)이 깨진다.

    대신 그 이슈를 처음 만든 레코드에서 값을 파생시킨다.
      ISS-20260805-a3f2
          └ 최초 발견일   └ record_id 해시 4자리
    같은 입력이면 언제 어느 PC 에서 돌려도 같은 값이 나온다.
    """
    import hashlib
    d = (occurred_at or "").replace("-", "")
    h = hashlib.sha1(record_id.encode("utf-8")).hexdigest()[:4]
    return f"ISS-{d}-{h}"


def route_of(nature, deal_impact=None):
    """(route_to 문자열, uat_category 후보) 반환

    route_to 는 'voc' 를 기본으로 하고 해당하는 축을 뒤에 덧붙인다.
      voc
      voc+uat
      voc+escalation
      voc+uat+escalation
    """
    parts = ["voc"]
    cats = NATURE_TO_UAT.get(nature)
    if cats:
        parts.append("uat")
    if nature == NATURE_ESCALATION or deal_impact == IMPACT_ESCALATION:
        parts.append("escalation")
    return "+".join(parts), cats


# ── 출력 JSON 구조 ──
OUTPUT_SHAPE = {
    "meeting_summary": {
        "title": "str",
        "when": "str",
        "account": "str",
        "attendees_customer": ["str"],
        "attendees_ms": ["str"],
        "key_points": ["str"],
        "decisions": ["str"],
        "action_items": [{"owner": "str", "task": "str", "due": "str"}],
    },
    "records": [{
        # ① 공통
        "record_id": "str",
        "issue_id": "str|null  (이슈 카탈로그 키. 카탈로그 도입 전에는 항상 null)",
        "account": "str",
        "tpid": "str|null",
        "opportunity_id": "str|null",
        "owner": "str",
        "occurred_at": "YYYY-MM-DD",
        "source_type": "email|meeting|teams",
        "source_id": "str",
        "source_link": "str|null",
        # ② VOC
        "voc": {
            "verbatim": "str  (원문에 실제로 등장한 문장의 축자 인용. 환각 검사 기준값)",
            "q1_text": "str  (폼 Q1 제출용 문장. verbatim 을 '~라고 했어요' 형태로 옮겨 적은 것. 해석·평가 금지)",
            "speaker": "str",
            "evidence_ts": "str|null  (VTT 시각)",
            "journey_stage": "Q3 중 택1",
            "improve_area": ["Q4 중 복수"],
            "nature": "Q5 중 택1",
            "priority": "Q6 중 택1",
            "deal_impact": "Q7 중 택1",
            "recurrence": "Q8 중 택1",
            "next_action": "Q9 중 택1",
        },
        # 라우팅 결과 (2축 독립)
        "route_to": "voc | voc+uat | voc+escalation | voc+uat+escalation",
        # ③ UAT (route 에 uat 포함될 때만)
        "uat": {
            "title": "str",
            "description": "str",
            "workaround": "str",
            "customer_impact": "str (2000자 이내)",
            "desired_outcome": "str (2000자 이내)",
            "action_category": "33종 중 택1",
            "uat_priority": "P1~P5",
            "products": ["str"],
        },
        # ④ MSX (영업 정보 변화가 있을 때만)
        "msx": {
            "change_type": "new_opportunity | update",
            "stage_change": "str|null",
            "value_change": "str|null",
            "close_date_change": "str|null",
            "milestone_update": "str|null",
            "activity_log": "str|null",
            "next_step": "str|null",
        },
    }],
}
