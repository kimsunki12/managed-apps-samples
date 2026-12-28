"""앱이 메일 버튼의 링크로 받는 주소의 검사 (src/domain/explanationLinks.ts normalizeExplanationUrl의 Python 거울).

정오답(Monito) 개인 링크와 해설지 링크는 아래를 모두 만족해야 메일 버튼으로 쓰이고, 아니면 그 칸은 그 사람 메일에서 버튼 대신 회색 「링크 준비 중」 상자로 나간다.
- 공백·제어 문자·역슬래시가 없고, 「https://」 바로 뒤에 호스트가 온다
- URL로 해석되고 https이며, 호스트는 점으로 나뉜 이름 둘 이상, 각 이름 1~63자 영숫자·하이픈(앞뒤 하이픈 없음), 전체 253자 이하

앱 쪽 규칙을 바꾸면 이 파일과 test_link_rule.py의 예시표도 함께 바꾼다. 앱의 검사가 최종이며, 한글 도메인처럼 앱이 punycode로 바꿔 보는
주소는 파이썬 기본 IDNA 변환으로 같은 검사를 한다.
"""

import re
from urllib.parse import unquote, urlsplit

# JavaScript 정규식의 \s와 같은 공백 + 제어 문자 + 역슬래시
_BAD_CHARS = re.compile("[\\t\\n\\v\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff\\x00-\\x1f\\x7f\\\\]")
_HTTPS_THEN_HOST = re.compile(r"^https://[^/?#@]", re.IGNORECASE)
_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?")


def link_problem(url):
    """앱이 받는 https 주소면 None, 아니면 고칠 점을 한국어 한 줄로 돌려준다."""
    if not isinstance(url, str) or not url:
        return "비어 있다"
    if _BAD_CHARS.search(url) or not _HTTPS_THEN_HOST.match(url):
        return "https://로 시작하고 바로 뒤에 호스트가 오며 공백·역슬래시가 없어야 한다"
    try:
        parts = urlsplit(url)
        if parts.port is not None and not 0 <= parts.port <= 65535:
            raise ValueError("port")
        host = unquote(parts.hostname or "").lower()
        if not host.isascii():
            host = host.encode("idna").decode("ascii")
    except (ValueError, UnicodeError):
        return "URL로 해석되지 않는다"
    labels = host.split(".")
    if parts.scheme != "https" or len(host) > 253 or len(labels) < 2 or any(len(label) > 63 or not _LABEL.fullmatch(label) for label in labels):
        return "호스트는 점으로 나뉜 영문·숫자·하이픈 이름 둘 이상이어야 한다 (예: monito.example.com)"
    return None
