"""1-1. 메일(.eml) · 회의자막(.vtt) 파서"""

import os
import re
import email
from email import policy
from email.parser import BytesParser
from email.header import decode_header, make_header


def _decode(v):
    if v is None:
        return ""
    try:
        return str(make_header(decode_header(str(v))))
    except Exception:
        return str(v)


def _clean(s):
    return re.sub(r"\s+", " ", s or "").strip()


def _addrs(msg, key):
    raw = msg.get_all(key, [])
    out = []
    for r in raw:
        out += re.findall(r"[\w\.\-\+']+@[\w\.\-]+\.\w+", str(r))
    # 중복 제거, 소문자
    seen, res = set(), []
    for a in out:
        a = a.lower()
        if a not in seen:
            seen.add(a)
            res.append(a)
    return res


def strip_quoted(body):
    """인용된 이전 대화 제거 — 최신 메시지 본문만"""
    markers = [
        r"\n-{2,}\s*Original Message\s*-{2,}",
        r"\n보낸 사람:",
        r"\nFrom:.*?\nSent:",
        r"\n_{10,}",
        r"\n다음 메시지에 대한 회신",
        r"\nOn .{5,60} wrote:",
    ]
    cut = len(body)
    for m in markers:
        mm = re.search(m, body)
        if mm:
            cut = min(cut, mm.start())
    return body[:cut]


def parse_eml(path):
    with open(path, "rb") as f:
        msg = BytesParser(policy=policy.default).parse(f)

    subject = _clean(_decode(msg.get("Subject")))
    frm = _addrs(msg, "From")
    to = _addrs(msg, "To")
    cc = _addrs(msg, "Cc")

    body = ""
    try:
        part = msg.get_body(preferencelist=("plain", "html"))
        if part:
            body = part.get_content()
            if part.get_content_type() == "text/html":
                body = re.sub(r"<(script|style)[^>]*>.*?</\1>", " ", body,
                              flags=re.S | re.I)
                body = re.sub(r"<[^>]+>", " ", body)
    except Exception:
        for p in msg.walk():
            if p.get_content_type() == "text/plain":
                try:
                    body = p.get_content()
                    break
                except Exception:
                    pass

    body = _clean(body)
    latest = _clean(strip_quoted(body))

    fn = os.path.basename(path)
    m = re.match(r"(\d{4}-\d{2}-\d{2})_(.+?)_(.*)\.eml$", fn)

    return dict(
        file=fn,
        path=path,
        gold_date=m.group(1) if m else "",
        gold_account=m.group(2) if m else "",   # 파일명 = 정답 라벨
        subject=subject,
        from_addr=frm[0] if frm else "",
        to=to,
        cc=cc,
        participants=sorted(set(frm + to + cc)),
        date=_clean(_decode(msg.get("Date"))),
        message_id=_clean(msg.get("Message-ID") or ""),
        in_reply_to=_clean(msg.get("In-Reply-To") or ""),
        references=_clean(msg.get("References") or ""),
        archive_note=_clean(_decode(msg.get("X-Archive-Note"))),
        body=body,
        body_latest=latest,
        body_len=len(body),
    )


VTT_LINE = re.compile(r"^\[(\d{2}:\d{2}:\d{2})\]\s*([^:]{1,60}?):\s*(.*)$")


def parse_vtt(path):
    """[00:00:28] 화자: 텍스트  형식 파싱"""
    turns = []
    with open(path, encoding="utf-8", errors="ignore") as f:
        for line in f:
            line = line.rstrip("\n")
            m = VTT_LINE.match(line.strip())
            if m:
                turns.append(dict(ts=m.group(1),
                                  speaker=m.group(2).strip(),
                                  text=m.group(3).strip()))
            elif turns and line.strip() and not line.startswith("**"):
                turns[-1]["text"] += " " + line.strip()

    fn = os.path.basename(path)
    m = re.match(r"(\d{4}-\d{2}-\d{2})-(.*)\.vtt$", fn)
    speakers = []
    for t in turns:
        if t["speaker"] not in speakers:
            speakers.append(t["speaker"])

    return dict(
        file=fn,
        path=path,
        date=m.group(1) if m else "",
        title=m.group(2) if m else fn,
        turns=turns,
        n_turns=len(turns),
        speakers=speakers,
        duration=turns[-1]["ts"] if turns else "",
        text="\n".join(f"[{t['ts']}] {t['speaker']}: {t['text']}" for t in turns),
    )
