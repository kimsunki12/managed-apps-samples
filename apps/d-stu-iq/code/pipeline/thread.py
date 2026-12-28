"""1-4. 스레드 묶기

.eml 아카이브에는 conversationId 가 없으므로
References / In-Reply-To / 정규화 제목으로 묶는다.
운영(Graph) 시에는 conversationId 를 그대로 쓴다.
"""

import re


RE_PREFIX = re.compile(
    r"^\s*((RE|Re|답장|회신|FW|Fw|FWD|Fwd|전달|\[EXTERNAL\]|\[EXT\])\s*[:：]?\s*)+",
)


def norm_subject(s):
    prev = None
    cur = s or ""
    while prev != cur:
        prev = cur
        cur = RE_PREFIX.sub("", cur).strip()
    cur = re.sub(r"\s+", " ", cur)
    return cur.lower()


def thread_key(mail):
    refs = re.findall(r"<[^>]+>", mail.get("references", "") or "")
    if refs:
        return "ref:" + refs[0]
    if mail.get("in_reply_to"):
        return "ref:" + mail["in_reply_to"].strip()
    return "subj:" + norm_subject(mail["subject"])


def group_threads(mails):
    """스레드별로 묶고, 각 스레드의 최신 메시지를 대표로 삼는다"""
    buckets = {}
    for m in mails:
        buckets.setdefault(thread_key(m), []).append(m)

    threads = []
    for key, items in buckets.items():
        items.sort(key=lambda x: x.get("gold_date", ""))
        latest = items[-1]
        threads.append(dict(
            thread_key=key,
            subject_norm=norm_subject(latest["subject"]),
            n_messages=len(items),
            latest=latest,
            all_files=[i["file"] for i in items],
            date_from=items[0].get("gold_date", ""),
            date_to=latest.get("gold_date", ""),
        ))
    threads.sort(key=lambda t: t["date_to"])
    return threads
