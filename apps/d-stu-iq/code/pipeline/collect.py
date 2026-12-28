"""1-0. 수집 계층 — Outlook 메일 · 회의 기록

Phase 1 은 '이미 수집된 파일'을 거르는 단계였고,
이 모듈은 그 앞단 — 무엇을 어떻게 가져올지를 정의한다.

핵심 원칙
  서버(Graph)에서는 '확실한 노이즈'만 제외한다.
  고객 판정은 서버에서 불가능하므로 로컬에서 filter.py 로 처리한다.
  → 좁게 가져와서 놓치는 것보다, 넓게 가져와서 로컬에서 거르는 편이 안전하다.
"""

# ══════════════════════════════════════════════════════════════
# 1. 메일 수집
# ══════════════════════════════════════════════════════════════

MAIL_ENDPOINT = "/me/messages"

MAIL_SELECT = [
    "id", "conversationId", "internetMessageId",
    "subject", "from", "toRecipients", "ccRecipients",
    "receivedDateTime", "sentDateTime", "lastModifiedDateTime",
    "hasAttachments", "webLink", "bodyPreview", "body",
]

# 서버에서 제외 가능한 것 (Graph $filter 문법으로 검증 완료)
#   startswith 는 Graph 가 지원, contains 는 subject 에 미지원 → 로컬 처리
MAIL_EXCLUDE_PREFIX = [
    "수락:", "거절:", "잠정 수락:", "취소됨:", "업데이트됨:",
    "Accepted:", "Declined:", "Tentative:", "Canceled:", "Cancelled:",
    "New Time Proposed:",
]

# 뉴스레터·공지 발신 주소 (사용자별로 config 에서 보강)
MAIL_EXCLUDE_SENDERS = [
    "newsletter@contoso.com",       # Daily News Digest
    "hr-notice@contoso.com",        # 사내 HR 공지
]

MAIL_EXCLUDE_DOMAIN_SUFFIX = [
    "@service.microsoft.com",       # DL 자동 발송
]


def build_mail_filter(last_sync_iso, exclude_prefix=True):
    """Graph $filter 문자열 생성

    검증: not(startswith(subject,'수락:')) 형태가 실제로 동작함을 확인
    """
    parts = [f"receivedDateTime ge {last_sync_iso}"]
    if exclude_prefix:
        for p in MAIL_EXCLUDE_PREFIX:
            esc = p.replace("'", "''")
            parts.append(f"not(startswith(subject,'{esc}'))")
    return " and ".join(parts)


def build_mail_query(last_sync_iso, top=50):
    return {
        "endpoint": MAIL_ENDPOINT,
        "$select": ",".join(MAIL_SELECT),
        "$filter": build_mail_filter(last_sync_iso),
        "$orderby": "receivedDateTime asc",
        "$top": top,
    }


# ── 서버에서 걸러지지 않는 것 → 로컬 처리 ─────────────────────
#
#  아래는 Graph $filter 로 표현할 수 없어 filter.py 가 담당한다.
#    · 발신자가 뉴스레터 DL 인지          (from 필드 비교, $filter 지원 제한적)
#    · 제목/본문에 고객사명이 있는지        (contains 미지원)
#    · 참여자 도메인이 외부인지            (컬렉션 내부 비교 불가)
#    · 본문 길이                          (계산 필드)
#
#  결론: 서버 필터는 '회의 응답 메일' 제거 정도만 담당한다.
#        실측상 이것만으로 전체의 약 25% 가 줄어든다.


# ══════════════════════════════════════════════════════════════
# 2. 회의 수집
# ══════════════════════════════════════════════════════════════
#
#  경로 후보와 검증 상태
#
#  (A) Graph 캘린더 → onlineMeeting → transcripts
#      GET /me/events?$filter=start/dateTime ge ...
#      GET /me/onlineMeetings?$filter=joinWebUrl eq '...'
#      GET /me/onlineMeetings/{id}/transcripts
#      GET /me/onlineMeetings/{id}/transcripts/{tid}/content?$format=text/vtt
#
#      제약: transcripts 는 OnlineMeetingTranscript.Read.All 권한 필요.
#            일반적으로 애플리케이션 권한이며 사용자 위임 권한으로는 제한됨.
#            또한 회의 '주최자' 기준으로만 접근 가능한 경우가 많다.
#      상태: 미검증 — 권한 확인 필요
#
#  (B) WorkIQ 질의
#      "이 회의의 transcript 를 보여줘" 형태로 조회
#      상태: transcript·recap 존재 확인됨 (회의 3건에서 확인)
#            단, 원문 전체를 구조화된 형태로 받는지는 미검증
#
#  (C) Teams 회의 recap 페이지 (브라우저)
#      회의별 recap 화면에서 transcript 다운로드
#      상태: 팀원 한 명이 실제로 이 경로로 VTT 를 확보한 것으로 추정 → 확인 필요
#
#  (D) OneDrive/SharePoint 저장 파일
#      녹화 시 Recordings 폴더에 .mp4 와 .vtt 가 저장됨
#      상태: 본인 계정 Recordings 폴더는 비어 있음 (녹화 이력 없음)
#            타인이 주최한 회의는 주최자 OneDrive 에 저장되어 접근 불가
#
#  → 권장: (A) 를 1순위로 시도하고, 권한 문제 시 (C) 로 대체.
#          어느 쪽이든 '주최자만 가능' 제약이 있으면
#          팀원 각자가 자기 PC 에서 도는 구조가 필수 조건이 된다.

MEETING_SELECT = [
    "id", "iCalUId", "subject", "start", "end",
    "organizer", "attendees", "isOnlineMeeting", "onlineMeeting",
    "isCancelled", "webLink", "categories",
]

# 회의 제외 규칙 (로컬)
MEETING_EXCLUDE_KEYWORDS = [
    "on leave", "연차", "반차", "휴가", "OOF",
    "1:1", "Coffee Chat", "점심", "Lunch",
]


def build_meeting_query(start_iso, end_iso, top=50):
    return {
        "endpoint": "/me/calendarView",
        "startDateTime": start_iso,
        "endDateTime": end_iso,
        "$select": ",".join(MEETING_SELECT),
        "$orderby": "start/dateTime asc",
        "$top": top,
    }


def is_candidate_meeting(ev):
    """수집 대상 회의인지 판정 (로컬)"""
    subj = (ev.get("subject") or "")
    low = subj.lower()

    if ev.get("isCancelled"):
        return False, "cancelled"
    for k in MEETING_EXCLUDE_KEYWORDS:
        if k.lower() in low:
            return False, "personal_or_admin"
    if not ev.get("isOnlineMeeting"):
        return False, "not_online"       # transcript 자체가 없음
    if len(ev.get("attendees") or []) > 50:
        return False, "broadcast"        # 대규모 웨비나
    return True, None


# ══════════════════════════════════════════════════════════════
# 3. 증분 워터마크
# ══════════════════════════════════════════════════════════════

SYNC_STATE_SCHEMA = {
    "source_type": "mail | meeting",
    "scope": "mailbox / calendar id",
    "last_sync": "ISO datetime — 이 시각 이후만 수집",
    "last_ok": "ISO datetime — 마지막 성공 시각",
    "error_count": "int",
    "seen_ids": "set of source_id — 재처리 방지",
}

# 첫 실행 백필 기간
BACKFILL_DAYS = 30

# transcript 보존 한계 (아카이브 README 확인)
#   녹취 보존 정책상 약 2개월분만 존재.
#   3~5월 미팅은 캘린더 기록은 있으나 transcript 없음 (55건 중 8건만 확보)
#   → 매일 수집이 선택이 아니라 필수인 이유
TRANSCRIPT_RETENTION_DAYS = 60
