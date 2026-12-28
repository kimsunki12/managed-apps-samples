"""예약 발송 흐름(FL-M02·FL-M03·FL-M04)의 판정을 오프라인에서 실제로 계산해 보는 시험.

흐름 JSON의 표현식과 동작 연결을 작은 해석기로 돌려, 발송 직전 판정·승인 인정·예약 분기·도래 건 추리기가
src/domain/scheduledSend.ts(실행 가능한 명세)와 같은 결과를 내는지 대조한다.
해석기는 Power Automate 엔진의 근사일 뿐이다(함수·동작 일부만 구현하고 일부는 더 엄격하게 동작).
라이브 환경에서 실행해 보는 것을 대신하지 않으며, 구조 검사는 test_flow_environment.py에 있다.
"""
from __future__ import annotations

import json
import operator
import re
import shutil
import subprocess
import unittest
from datetime import date
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote, unquote

ROOT = Path(__file__).resolve().parents[1]
FLOW_DIR = ROOT.parent / "solutions" / "HRResultNotice_workflows"
SPEC_TS = ROOT / "src" / "domain" / "scheduledSend.ts"

# ── 시각: .NET ticks(0001-01-01부터 100ns 단위) ──
TICKS_PER_SECOND = 10_000_000
TICKS_PER_MS = 10_000
TICKS_PER_MINUTE = 60 * TICKS_PER_SECOND
TICKS_PER_DAY = 86_400 * TICKS_PER_SECOND
EPOCH_TICKS = (date(1970, 1, 1).toordinal() - 1) * TICKS_PER_DAY
MINUTE_MS = 60_000

_ISO = re.compile(r"^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))?)?(?:Z|[+-]00:00)?$")


class ExpressionError(Exception):
    """표현식 계산 오류. 실제 흐름에서는 그 동작이 InvalidTemplate으로 실패하는 경우에 해당한다"""


@lru_cache(maxsize=8192)
def ticks_of(text):
    if not isinstance(text, str):
        raise ExpressionError(f"ticks: 문자열이 필요함 ({type(text).__name__})")
    m = _ISO.match(text)
    if not m:
        raise ExpressionError(f"시각으로 읽을 수 없음: {text!r}")
    y, mo, d, h, mi, s, frac = m.groups()
    days = date(int(y), int(mo), int(d)).toordinal() - 1
    seconds = int(h or 0) * 3600 + int(mi or 0) * 60 + int(s or 0)
    return days * TICKS_PER_DAY + seconds * TICKS_PER_SECOND + int((frac or "0").ljust(7, "0"))


def text_of_ticks(t):
    days, rest = divmod(t, TICKS_PER_DAY)
    d = date.fromordinal(days + 1)
    seconds, frac = divmod(rest, TICKS_PER_SECOND)
    h, rem = divmod(seconds, 3600)
    mi, s = divmod(rem, 60)
    return f"{d.year:04d}-{d.month:02d}-{d.day:02d}T{h:02d}:{mi:02d}:{s:02d}.{frac:07d}Z"


def ticks_from_ms(ms_value):
    return EPOCH_TICKS + ms_value * TICKS_PER_MS


def ms_of_iso(text):
    return (ticks_of(text) - EPOCH_TICKS) // TICKS_PER_MS


def iso_of_ms(ms_value):
    """초 단위 ISO 문자열(yyyy-MM-ddTHH:mm:ssZ). 밀리초는 버림"""
    return text_of_ticks(ticks_from_ms(ms_value))[:19] + "Z"


def format_ticks(t, fmt):
    days, rest = divmod(t, TICKS_PER_DAY)
    d = date.fromordinal(days + 1)
    h, rem = divmod(rest // TICKS_PER_SECOND, 3600)
    mi, s = divmod(rem, 60)
    parts = {"yyyy": f"{d.year:04d}", "MM": f"{d.month:02d}", "dd": f"{d.day:02d}",
             "HH": f"{h:02d}", "mm": f"{mi:02d}", "ss": f"{s:02d}"}
    out, i = [], 0
    while i < len(fmt):
        for token, value in parts.items():
            if fmt.startswith(token, i):
                out.append(value)
                i += len(token)
                break
        else:
            if fmt[i] not in "TZ -:/.":
                raise ExpressionError(f"지원하지 않는 서식 문자: {fmt[i]!r}")
            out.append(fmt[i])
            i += 1
    return "".join(out)


# ── 표현식: 토큰 → 구문 트리 ──
_TOKEN = re.compile(
    r"\s*(?:(?P<str>'(?:[^']|'')*')"
    r"|(?P<num>-?\d+(?:\.\d+)?)"
    r"|(?P<qidx>\?\[)"
    r"|(?P<lb>\[)"
    r"|(?P<rb>\])"
    r"|(?P<lp>\()"
    r"|(?P<rp>\))"
    r"|(?P<comma>,)"
    r"|(?P<dot>\.[A-Za-z_]\w*)"
    r"|(?P<name>[A-Za-z_]\w*))"
)


def tokenize(source):
    pos, out = 0, []
    while pos < len(source):
        m = _TOKEN.match(source, pos)
        if not m:
            if source[pos:].strip() == "":
                break
            raise ExpressionError(f"읽을 수 없는 부분: {source[pos:pos + 24]!r}")
        pos = m.end()
        out.append((m.lastgroup, m.group(m.lastgroup)))
    return out


class _Parser:
    def __init__(self, tokens):
        self.tokens, self.i = tokens, 0

    def peek(self):
        return self.tokens[self.i][0] if self.i < len(self.tokens) else None

    def take(self, kind=None):
        if self.i >= len(self.tokens) or (kind and self.tokens[self.i][0] != kind):
            raise ExpressionError(f"{kind or '식'}이(가) 필요한데 {self.tokens[self.i:self.i + 1]}")
        self.i += 1
        return self.tokens[self.i - 1]

    def parse(self):
        node = self.expr()
        if self.i != len(self.tokens):
            raise ExpressionError(f"남은 부분: {self.tokens[self.i:]}")
        return node

    def expr(self):
        kind, value = self.take()
        if kind == "str":
            node = ("str", value[1:-1].replace("''", "'"))
        elif kind == "num":
            node = ("num", float(value) if "." in value else int(value))
        elif kind == "name" and self.peek() == "lp":
            self.take("lp")
            args = []
            if self.peek() != "rp":
                args.append(self.expr())
                while self.peek() == "comma":
                    self.take()
                    args.append(self.expr())
            self.take("rp")
            node = ("call", value, tuple(args))
        elif kind == "name" and value in ("true", "false", "null"):
            node = ("lit", {"true": True, "false": False, "null": None}[value])
        else:
            raise ExpressionError(f"식을 시작할 수 없음: {kind} {value}")
        while self.peek() in ("qidx", "lb", "dot"):
            kind, value = self.take()
            if kind == "dot":
                node = ("idx", node, ("str", value[1:]), False)
                continue
            key = self.expr()
            self.take("rb")
            node = ("idx", node, key, kind == "qidx")
        return node


@lru_cache(maxsize=None)
def parse_expression(source):
    return _Parser(tokenize(source)).parse()


@lru_cache(maxsize=None)
def interpolation_segments(text):
    """문자열을 ('lit', 글)과 ('expr', 식) 조각으로 나눈다. @{ } 안의 따옴표 속 중괄호는 무시한다"""
    out, buf, i = [], [], 0
    while i < len(text):
        if not text.startswith("@{", i):
            buf.append(text[i])
            i += 1
            continue
        if buf:
            out.append(("lit", "".join(buf)))
            buf = []
        j, depth, quoted = i + 2, 1, False
        while j < len(text):
            c = text[j]
            if quoted:
                if c == "'":
                    if text[j + 1:j + 2] == "'":
                        j += 1
                    else:
                        quoted = False
            elif c == "'":
                quoted = True
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    break
            j += 1
        else:
            raise ExpressionError(f"닫히지 않은 @{{ }}: {text[i:i + 40]!r}")
        out.append(("expr", text[i + 2:j]))
        i = j + 1
    if buf:
        out.append(("lit", "".join(buf)))
    return tuple(out)


def expression_sources(text):
    """문자열 하나에서 계산해야 할 식 원문 목록(전체가 식이거나 @{ } 조각)"""
    if text.startswith("@@"):
        return []
    if text.startswith("@") and not text.startswith("@{"):
        return [text[1:]]
    return [value for kind, value in interpolation_segments(text) if kind == "expr"]


# ── 함수 ──
ARITY = {
    "actions": (1, 1), "add": (2, 2), "addDays": (2, 3), "addMinutes": (2, 3), "addProperty": (3, 3), "and": (2, None),
    "body": (1, 1), "coalesce": (1, None), "concat": (1, None), "contains": (2, 2),
    "convertTimeZone": (3, 4), "createArray": (1, None), "decodeUriComponent": (1, 1), "div": (2, 2),
    "empty": (1, 1), "endsWith": (2, 2), "equals": (2, 2), "first": (1, 1), "formatDateTime": (1, 3), "greater": (2, 2),
    "greaterOrEquals": (2, 2), "if": (3, 3), "indexOf": (2, 2), "int": (1, 1), "item": (0, 0), "items": (1, 1),
    "join": (2, 2), "json": (1, 1), "last": (1, 1), "length": (1, 1), "less": (2, 2), "lessOrEquals": (2, 2),
    "not": (1, 1), "or": (2, None), "outputs": (1, 1), "parameters": (1, 1), "rand": (2, 2),
    "replace": (3, 3), "result": (1, 1), "split": (2, 2), "startsWith": (2, 2), "string": (1, 1), "sub": (2, 2),
    "substring": (3, 3), "ticks": (1, 1), "toLower": (1, 1), "triggerBody": (0, 0), "triggerOutputs": (0, 0),
    "trim": (1, 1), "union": (2, None), "uriComponent": (1, 1), "utcNow": (0, 1), "variables": (1, 1),
    "workflow": (0, 0),
}


def _txt(v, fn):
    if not isinstance(v, str):
        raise ExpressionError(f"{fn}: 문자열이 필요함 ({type(v).__name__})")
    return v


def _num(v, fn):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        raise ExpressionError(f"{fn}: 숫자가 필요함 ({type(v).__name__})")
    return v


def _flag(v, fn):
    if not isinstance(v, bool):
        raise ExpressionError(f"{fn}: true/false가 필요함 ({type(v).__name__})")
    return v


def to_text(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "True" if v else "False"
    if isinstance(v, str):
        return v
    if isinstance(v, (int, float)):
        return str(v)
    return json.dumps(v, ensure_ascii=False, separators=(",", ":"))


def values_equal(a, b):
    """문자열은 대소문자를 구분하고, 형식이 다르면 같지 않다(예외 없이 false)"""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a == b
    return type(a) is type(b) and a == b


def _compare(op, a, b, fn):
    if isinstance(a, str) and isinstance(b, str):
        return op(a, b)
    return op(_num(a, fn), _num(b, fn))


def _div(a, b):
    a, b = _num(a, "div"), _num(b, "div")
    if b == 0:
        raise ExpressionError("div: 0으로 나눔")
    quotient = abs(int(a)) // abs(int(b))
    return quotient if (a >= 0) == (b > 0) else -quotient


def _all(*args):
    flags = [_flag(x, "and") for x in args]
    return all(flags)


def _any(*args):
    flags = [_flag(x, "or") for x in args]
    return any(flags)


def _empty(v):
    if v is None:
        return True
    if isinstance(v, (str, list, dict)):
        return len(v) == 0
    raise ExpressionError(f"empty: 지원하지 않는 형식 {type(v).__name__}")


def _length(v):
    if isinstance(v, (str, list, dict)):
        return len(v)
    raise ExpressionError(f"length: 지원하지 않는 형식 {type(v).__name__}")


def _first(v):
    if isinstance(v, (str, list)):
        return v[0] if v else (None if isinstance(v, list) else "")
    raise ExpressionError(f"first: 지원하지 않는 형식 {type(v).__name__}")


def _contains(collection, value):
    if isinstance(collection, str):
        return _txt(value, "contains") in collection
    if isinstance(collection, list):
        return any(values_equal(value, x) for x in collection)
    if isinstance(collection, dict):
        return value in collection
    raise ExpressionError(f"contains: 지원하지 않는 형식 {type(collection).__name__}")


def _add_property(obj, key, value):
    if not isinstance(obj, dict):
        raise ExpressionError("addProperty: 개체가 필요함")
    if key in obj:
        raise ExpressionError(f"addProperty: 이미 있는 속성 {key!r}")
    return {**obj, key: value}


def _format_datetime(ts, fmt=None):
    t = ticks_of(_txt(ts, "formatDateTime"))
    return text_of_ticks(t) if fmt is None else format_ticks(t, _txt(fmt, "formatDateTime"))


def _convert_time_zone(ts, source, target, fmt=None):
    if (source, target) != ("UTC", "Korea Standard Time") or fmt is None:
        raise NotImplementedError("convertTimeZone은 UTC → Korea Standard Time과 서식 인수만 지원")
    return format_ticks(ticks_of(_txt(ts, "convertTimeZone")) + 9 * 3600 * TICKS_PER_SECOND, _txt(fmt, "convertTimeZone"))


def _add_minutes(ts, count, fmt=None):
    t = ticks_of(_txt(ts, "addMinutes")) + int(_num(count, "addMinutes")) * TICKS_PER_MINUTE
    return text_of_ticks(t) if fmt is None else format_ticks(t, fmt)


def _add_days(ts, count, fmt=None):
    t = ticks_of(_txt(ts, "addDays")) + int(_num(count, "addDays")) * TICKS_PER_DAY
    return text_of_ticks(t) if fmt is None else format_ticks(t, fmt)


def _substring(text, start, length):
    """범위를 벗어나면 오류(실제 흐름도 그 동작이 실패한다). 인수는 3개로 고정"""
    text = _txt(text, "substring")
    start, length = int(_num(start, "substring")), int(_num(length, "substring"))
    if start < 0 or length < 0 or start + length > len(text):
        raise ExpressionError(f"substring: 범위를 벗어남 (글자 수 {len(text)}, 시작 {start}, 개수 {length})")
    return text[start:start + length]


def _last(v):
    if isinstance(v, (str, list)):
        return v[-1] if v else (None if isinstance(v, list) else "")
    raise ExpressionError(f"last: 지원하지 않는 형식 {type(v).__name__}")


def _join(items, separator):
    if not isinstance(items, list):
        raise ExpressionError("join: 배열이 필요함")
    return _txt(separator, "join").join(to_text(x) for x in items)


def _split(text, delimiter):
    if not _txt(delimiter, "split"):
        raise ExpressionError("split: 구분 문자가 비어 있음")
    return _txt(text, "split").split(delimiter)


def _union(*collections):
    """배열은 같은 값을 한 번만 남기고 이어 붙이고, 개체는 뒤에 온 값이 앞의 같은 이름을 덮어쓴다"""
    if all(isinstance(c, list) for c in collections):
        merged = []
        for collection in collections:
            merged.extend(item for item in collection if not any(values_equal(item, kept) for kept in merged))
        return merged
    if all(isinstance(c, dict) for c in collections):
        return {key: value for c in collections for key, value in c.items()}
    raise ExpressionError("union: 모두 배열이거나 모두 개체여야 함")


def _int(value):
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ExpressionError(f"int: 지원하지 않는 형식 {type(value).__name__}")
    try:
        return int(value)
    except ValueError:
        raise ExpressionError(f"int: 정수로 바꿀 수 없음 {value!r}") from None


PURE = {
    "add": lambda a, b: _num(a, "add") + _num(b, "add"),
    "addDays": _add_days,
    "addMinutes": _add_minutes,
    "addProperty": _add_property,
    "and": _all,
    "coalesce": lambda *a: next((x for x in a if x is not None), None),
    "concat": lambda *a: "".join(to_text(x) for x in a),
    "contains": _contains,
    "convertTimeZone": _convert_time_zone,
    "createArray": lambda *a: list(a),
    "decodeUriComponent": lambda s: unquote(_txt(s, "decodeUriComponent")),
    "div": _div,
    "empty": _empty,
    "endsWith": lambda s, x: _txt(s, "endsWith").lower().endswith(_txt(x, "endsWith").lower()),
    "equals": values_equal,
    "first": _first,
    "formatDateTime": _format_datetime,
    "greater": lambda a, b: _compare(operator.gt, a, b, "greater"),
    "greaterOrEquals": lambda a, b: _compare(operator.ge, a, b, "greaterOrEquals"),
    "indexOf": lambda s, x: _txt(s, "indexOf").lower().find(_txt(x, "indexOf").lower()),
    "int": _int,
    "join": _join,
    "json": lambda s: json.loads(s) if isinstance(s, str) else s,
    "last": _last,
    "length": _length,
    "less": lambda a, b: _compare(operator.lt, a, b, "less"),
    "lessOrEquals": lambda a, b: _compare(operator.le, a, b, "lessOrEquals"),
    "not": lambda x: not _flag(x, "not"),
    "or": _any,
    "rand": lambda low, high: _num(low, "rand"),  # 무작위 대신 항상 아래 끝을 돌려 시험을 고정한다
    "replace": lambda s, a, b: _txt(s, "replace").replace(_txt(a, "replace"), _txt(b, "replace")),
    "split": _split,
    "startsWith": lambda s, x: _txt(s, "startsWith").lower().startswith(_txt(x, "startsWith").lower()),
    "string": to_text,
    "sub": lambda a, b: _num(a, "sub") - _num(b, "sub"),
    "substring": _substring,
    "ticks": ticks_of,
    "toLower": lambda s: _txt(s, "toLower").lower(),
    "trim": lambda s: _txt(s, "trim").strip(),
    "union": _union,
    "uriComponent": lambda s: quote(_txt(s, "uriComponent"), safe=""),
}

ENV_VALUES = {
    "cto_HRNoticeSite": "https://example.com/sites/hr-notice",
    "cto_HRNoticeList": "aaaaaaaa-0000-4000-8000-000000000001",
    "cto_HRRecipientList": "bbbbbbbb-0000-4000-8000-000000000002",
    "cto_HRNoticeSenderMailbox": "sender@example.com",
}
NOTICE_LIST_GUID = ENV_VALUES["cto_HRNoticeList"]
CONDITION_OPERATORS = {"and", "or", "not", "equals", "greater", "greaterOrEquals", "less", "lessOrEquals", "contains"}
EMPTY_FLOW = {"properties": {"definition": {"parameters": {}, "actions": {}}}}
_MISSING = object()


class Fail:
    """조회·쓰기·호출이 실패한 것으로 꾸밀 때 쓰는 응답. status_code·body는 실패 응답을 읽는 식(outputs)을 시험할 때만 준다"""

    def __init__(self, status="Failed", message="", status_code=None, body=None):
        self.status, self.message, self.status_code, self.body = status, message, status_code, body


class TerminateRun(Exception):
    def __init__(self, action, status, code, message):
        super().__init__(f"{action}: {status} {code}")
        self.action, self.status, self.code, self.message = action, status, code, message


class StopRun(Exception):
    """본 발송 선점까지 확인한 뒤 시험이 일부러 실행을 멈출 때"""


def _topological(actions):
    seen, order = set(), []
    while len(order) < len(actions):
        for name, spec in actions.items():
            deps = spec.get("runAfter", {})
            outside = [d for d in deps if d not in actions]
            if outside:
                raise ValueError(f"{name}: 같은 묶음에 없는 선행 동작 {outside}")
            if name not in seen and all(d in seen for d in deps):
                seen.add(name)
                order.append(name)
                break
        else:
            raise ValueError("runAfter가 순환하거나 끊어져 있음")
    return order


def index_value(base, key, optional):
    if base is None:
        if optional:
            return None
        raise ExpressionError("null에서 값을 읽을 수 없음")
    if isinstance(base, dict) and isinstance(key, str) and key in base:
        return base[key]
    if isinstance(base, list) and isinstance(key, int) and not isinstance(key, bool) and 0 <= key < len(base):
        return base[key]
    if optional and isinstance(base, (dict, list)):
        return None
    raise ExpressionError(f"읽을 수 없는 위치: {key!r}")


def walk_actions(actions):
    """(이름, 정의)를 묶음·조건·반복·분기 안쪽까지 차례로 돌려준다"""
    for name, spec in actions.items():
        yield name, spec
        branches = [spec.get("actions", {}), spec.get("else", {}).get("actions", {}), spec.get("default", {}).get("actions", {})]
        branches += [case.get("actions", {}) for case in spec.get("cases", {}).values()]
        for branch in branches:
            yield from walk_actions(branch)


def find_action(actions, name):
    return next((spec for key, spec in walk_actions(actions) if key == name), None)


class Run:
    """흐름 하나를 한 번 실행해 보는 작은 해석기.

    canned: 동작 이름 → 응답(값, 함수(run, 인수), 또는 Fail). 조회·승인 응답은 반드시 정해 줘야 하고
    쓰기·메일·자식 흐름 호출은 정하지 않으면 성공으로 본다. hooks: 동작이 끝난 직후 부르는 함수(시계 조작용).
    stop_after: 그 동작이 성공하면 실행을 멈춘다(발송시작_선점 이후 실제 발송은 흉내 내지 않음).
    soft_errors: 참이면 식 오류(ExpressionError)가 시험을 멈추지 않고 그 동작만 Failed로 남는다. 실제 흐름은 식 오류가 난 동작만
    실패하므로, 그 실패를 받아 처리하는 갈래를 시험할 때만 켠다. 꺼 두면 식이 잘못된 것을 시험이 바로 알아챈다.
    """

    def __init__(self, flow, *, now_ms, trigger_body=None, trigger_outputs=None, canned=None, stop_after=(), hooks=None,
                 soft_errors=False):
        self.definition = flow["properties"]["definition"]
        self.now_ms, self.trigger_body, self.trigger_outputs = now_ms, trigger_body, trigger_outputs
        self.canned, self.stop_after, self.hooks = canned or {}, set(stop_after), hooks or {}
        self.soft_errors = soft_errors
        self.results, self.log, self.trace, self.loops, self.variables = {}, [], [], [], {}
        self.status_codes = {}
        self.terminated = self.stopped_at = None
        self._orders = {}

    # 실행
    def execute(self):
        try:
            self.exec_group(self.definition["actions"])
        except TerminateRun as terminated:
            self.terminated = terminated
        except StopRun:
            pass
        return self

    def order(self, actions):
        if id(actions) not in self._orders:
            self._orders[id(actions)] = _topological(actions)
        return self._orders[id(actions)]

    def exec_group(self, actions):
        for name in self.order(actions):
            spec = actions[name]
            if all(self.results[pred]["status"] in allowed for pred, allowed in spec.get("runAfter", {}).items()):
                self.exec_action(name, spec)
            else:
                self.results[name] = {"status": "Skipped", "type": spec["type"], "body": None}

    def group_status(self, actions):
        failed = any(self.results[n]["status"] in ("Failed", "TimedOut") for n in actions)
        return "Failed" if failed else "Succeeded"

    def exec_action(self, name, spec):
        handler = getattr(self, "do_" + spec["type"], None)
        if handler is None:
            raise NotImplementedError(f"{name}: 동작 종류 {spec['type']}은(는) 시뮬레이터가 지원하지 않음")
        self.trace.append(name)
        try:
            status, body = handler(name, spec)
        except ExpressionError:
            if not self.soft_errors:
                raise
            status, body = "Failed", None
        self.results[name] = {"status": status, "type": spec["type"], "body": body}
        if name in self.hooks:
            self.hooks[name](self)
        if name in self.stop_after and status == "Succeeded":
            self.stopped_at = name
            raise StopRun()

    # 동작 종류
    def do_Compose(self, name, spec):
        return "Succeeded", self.evaluate(spec["inputs"])

    def do_Scope(self, name, spec):
        self.exec_group(spec["actions"])
        return self.group_status(spec["actions"]), None

    def do_If(self, name, spec):
        taken = _flag(self.condition(spec["expression"]), name)
        branch = spec.get("actions", {}) if taken else spec.get("else", {}).get("actions", {})
        self.exec_group(branch)
        return self.group_status(branch), taken

    def do_Foreach(self, name, spec):
        items = self.evaluate(spec["foreach"])
        if not isinstance(items, list):
            raise ExpressionError(f"{name}: 반복 대상이 배열이 아님")
        failed = False
        for item in items:
            self.loops.append((name, item))
            try:
                self.exec_group(spec["actions"])
            finally:
                self.loops.pop()
            failed = failed or self.group_status(spec["actions"]) == "Failed"
        return ("Failed" if failed else "Succeeded"), None

    def _each(self, name, spec, key, keep=None):
        out = []
        for item in self.evaluate(spec["inputs"]["from"]):
            self.loops.append((name, item))
            try:
                value = self.evaluate(spec["inputs"][key])
            finally:
                self.loops.pop()
            if keep is None:
                out.append(value)
            elif _flag(value, name):
                out.append(item)
        return "Succeeded", out

    def do_Query(self, name, spec):
        return self._each(name, spec, "where", keep=True)

    def do_Select(self, name, spec):
        return self._each(name, spec, "select")

    def do_Terminate(self, name, spec):
        inputs = self.evaluate(spec["inputs"])
        error = inputs.get("runError") or {}
        raise TerminateRun(name, inputs.get("runStatus"), error.get("code"), error.get("message"))

    def do_Table(self, name, spec):
        """HTML 표만 지원한다. 값은 이스케이프하지 않고 머리글 행과 값 행을 이어 붙인다"""
        inputs = spec["inputs"]
        if inputs.get("format") != "HTML":
            raise NotImplementedError(f"{name}: Table 형식 {inputs.get('format')}은(는) 지원하지 않음")
        rows = []
        for item in self.evaluate(inputs["from"]):
            self.loops.append((name, item))
            try:
                rows.append([to_text(self.evaluate(column["value"])) for column in inputs["columns"]])
            finally:
                self.loops.pop()
        head = "".join(f"<th>{column['header']}</th>" for column in inputs["columns"])
        body = "".join("<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>" for cells in rows)
        return "Succeeded", f"<table><tr>{head}</tr>{body}</table>"

    def do_Wait(self, name, spec):
        self.effect("wait", name, interval=self.evaluate(spec["inputs"]["interval"]))
        return "Succeeded", None

    def do_InitializeVariable(self, name, spec):
        for variable in spec["inputs"]["variables"]:
            self.variables[variable["name"]] = self.evaluate(variable.get("value"))
        return "Succeeded", None

    def do_IncrementVariable(self, name, spec):
        target = spec["inputs"]["name"]
        if target not in self.variables:
            raise ExpressionError(f"{name}: 선언되지 않은 변수 {target}")
        self.variables[target] += _num(self.evaluate(spec["inputs"]["value"]), name)
        return "Succeeded", None

    def do_AppendToArrayVariable(self, name, spec):
        target = spec["inputs"]["name"]
        if not isinstance(self.variables.get(target), list):
            raise ExpressionError(f"{name}: 배열 변수가 아니거나 선언되지 않음 {target}")
        self.variables[target].append(self.evaluate(spec["inputs"]["value"]))
        return "Succeeded", None

    def do_Switch(self, name, spec):
        value = self.evaluate(spec["expression"])
        matched = next((case for case in spec.get("cases", {}).values() if values_equal(value, case["case"])), None)
        branch = (matched or spec.get("default", {})).get("actions", {})
        self.exec_group(branch)
        return self.group_status(branch), value

    def do_Response(self, name, spec):
        self.effect("response", name, body=self.evaluate(spec["inputs"]))
        return "Succeeded", None

    def do_OpenApiConnection(self, name, spec):
        operation = spec["inputs"]["host"]["operationId"]
        params = self.evaluate(spec["inputs"].get("parameters", {}))
        if operation in ("SendEmailV2", "SharedMailboxSendEmailV2"):
            return self._effect_call(name, params, "mail", {
                "to": params.get("emailMessage/To"), "subject": params.get("emailMessage/Subject"),
                "body": params.get("emailMessage/Body"), "mailbox": params.get("emailMessage/MailboxAddress")})
        if operation == "HttpRequest" and params.get("parameters/method") != "GET":
            headers, body = params.get("parameters/headers") or {}, params.get("parameters/body")
            if isinstance(body, str):
                body = json.loads(body)
            return self._effect_call(name, params, "write", {
                "method": params.get("parameters/method"), "uri": params.get("parameters/uri"),
                "headers": headers, "if_match": headers.get("IF-MATCH"), "body": body})
        if operation in ("GetItems", "GetItem", "HttpRequest", "UserProfile_V2"):
            canned = self.canned.get(name, _MISSING)
            if canned is _MISSING:
                raise LookupError(f"조회 응답이 정의되지 않음: {name}")
            return self._effect_call(name, params, "read", {"params": params}, canned)
        raise NotImplementedError(f"{name}: 연결 동작 {operation}은(는) 지원하지 않음")

    def do_OpenApiConnectionWebhook(self, name, spec):
        params = self.evaluate(spec["inputs"].get("parameters", {}))
        canned = self.canned.get(name, _MISSING)
        if canned is _MISSING:
            raise LookupError(f"승인 응답이 정의되지 않음: {name}")
        return self._effect_call(name, params, "approval", {"params": params}, canned)

    def do_Workflow(self, name, spec):
        body = self.evaluate(spec["inputs"].get("body"))
        return self._effect_call(name, body, "call", {"body": body, "reference": spec["inputs"]["host"]["workflowReferenceName"]})

    def _effect_call(self, name, params, kind, data, canned=_MISSING):
        """응답을 정하고(함수면 호출) 결과를 기록한다. 쓰기·메일은 성공했을 때만 효과로 남긴다"""
        if canned is _MISSING:
            canned = self.canned.get(name, {})
        if callable(canned):
            canned = canned(self, params)
        failed = isinstance(canned, Fail)
        if not (failed and kind in ("write", "mail")):
            self.effect(kind, name, ok=not failed, **data)
        self.status_codes[name] = canned.status_code if failed else 200
        return (canned.status if failed else "Succeeded"), (canned.body if failed else canned)

    def effect(self, kind, action, ok=True, **data):
        self.log.append({"kind": kind, "action": action, "ok": ok, **data})

    # 결과 읽기
    def effects(self, kind, action=None, ok=True):
        return [e for e in self.log if e["kind"] == kind and (action is None or e["action"] == action)
                and (ok is None or e["ok"] == ok)]

    @property
    def mails(self):
        return self.effects("mail")

    @property
    def writes(self):
        return self.effects("write")

    @property
    def calls(self):
        return self.effects("call", ok=None)

    def status(self, name):
        return self.results.get(name, {}).get("status", "NotRun")

    def ran(self, name):
        return self.status(name) in ("Succeeded", "Failed", "TimedOut")

    def value(self, name):
        return self._result(name)["body"]

    # 식 계산
    def evaluate(self, node):
        if isinstance(node, str):
            return self.template(node)
        if isinstance(node, dict):
            return {k: self.evaluate(v) for k, v in node.items()}
        if isinstance(node, list):
            return [self.evaluate(v) for v in node]
        return node

    def template(self, text):
        if text.startswith("@@"):
            return text[1:]
        if text.startswith("@") and not text.startswith("@{"):
            return self.eval_ast(parse_expression(text[1:]))
        segments = interpolation_segments(text)
        if all(kind == "lit" for kind, _ in segments):
            return text
        return "".join(v if kind == "lit" else to_text(self.eval_ast(parse_expression(v))) for kind, v in segments)

    def expression(self, source):
        return self.eval_ast(parse_expression(source))

    def condition(self, node):
        if isinstance(node, dict) and len(node) == 1 and next(iter(node)) in CONDITION_OPERATORS:
            (operator_name, operands), = node.items()
            if operator_name == "not":
                operands = [operands] if not isinstance(operands, list) else operands
            return PURE[operator_name](*[self.condition(x) for x in operands])
        return self.evaluate(node)

    def eval_ast(self, node):
        kind = node[0]
        if kind in ("str", "num", "lit"):
            return node[1]
        if kind == "idx":
            return index_value(self.eval_ast(node[1]), self.eval_ast(node[2]), node[3])
        return self.call(node[1], node[2])

    def call(self, name, arg_nodes):
        if name not in ARITY:
            raise ExpressionError(f"알 수 없는 함수: {name}")
        low, high = ARITY[name]
        if len(arg_nodes) < low or (high is not None and len(arg_nodes) > high):
            raise ExpressionError(f"{name}: 인수 개수 {len(arg_nodes)}")
        if name == "if":
            test = self.eval_ast(arg_nodes[0])
            return self.eval_ast(arg_nodes[1] if _flag(test, "if") else arg_nodes[2])
        args = [self.eval_ast(a) for a in arg_nodes]
        method = getattr(self, "fn_" + name, None)
        if method:
            return method(*args)
        if name not in PURE:
            raise NotImplementedError(f"{name}은(는) 시뮬레이터가 지원하지 않음")
        return PURE[name](*args)

    def _result(self, name):
        found = self.results.get(name)
        if found is None or found["status"] == "Skipped":
            raise ExpressionError(f"실행되지 않은 동작을 참조함: {name}")
        return found

    def fn_body(self, name):
        found = self._result(name)
        if found["type"] == "Compose":
            raise ExpressionError(f"body({name}): Compose는 outputs()로 읽는다")
        return found["body"]

    def fn_outputs(self, name):
        found = self._result(name)
        if found["type"] == "Compose":
            return found["body"]
        if found["type"] in ("OpenApiConnection", "OpenApiConnectionWebhook", "Workflow"):
            return {"statusCode": self.status_codes.get(name, 200), "headers": {}, "body": found["body"]}
        raise NotImplementedError(f"outputs({name}): {found['type']}은(는) 지원하지 않음")

    def fn_actions(self, name):
        found = self.results.get(name)
        if found is None:
            raise ExpressionError(f"실행 기록이 없는 동작: {name}")
        return {"name": name, "status": found["status"]}

    def fn_result(self, name):
        scope = find_action(self.definition["actions"], name)
        if scope is None or scope["type"] != "Scope":
            raise ExpressionError(f"result({name}): 묶음(Scope)이 아님")
        return [{"name": child, "status": self.results[child]["status"]} for child in scope["actions"]]

    def fn_items(self, name):
        for loop_name, item in reversed(self.loops):
            if loop_name == name:
                return item
        raise ExpressionError(f"items({name}): 그 반복 밖에서는 쓸 수 없음")

    def fn_item(self):
        if not self.loops:
            raise ExpressionError("item(): 반복 안에서만 쓸 수 있음")
        return self.loops[-1][1]

    def fn_triggerBody(self):
        return self.trigger_body

    def fn_triggerOutputs(self):
        return self.trigger_outputs

    def fn_parameters(self, name):
        declared = self.definition.get("parameters", {}).get(name)
        if declared is None:
            raise ExpressionError(f"선언되지 않은 매개변수: {name}")
        return ENV_VALUES[declared["metadata"]["schemaName"]]

    def fn_variables(self, name):
        if name not in self.variables:
            raise ExpressionError(f"선언되지 않은 변수: {name}")
        return self.variables[name]

    def fn_utcNow(self, fmt=None):
        text = text_of_ticks(ticks_from_ms(self.now_ms))
        return text if fmt is None else format_ticks(ticks_of(text), fmt)

    def fn_workflow(self):
        return {"name": "flow-id", "tags": {"environmentName": "env-id"}, "run": {"name": "run-id"}}


_FLOWS = {}


def load_flow(name):
    if name not in _FLOWS:
        _FLOWS[name] = json.loads((FLOW_DIR / f"{name}.json").read_text(encoding="utf-8"))
    return _FLOWS[name]


def evaluate_text(source, now_ms=0, results=None):
    """식 한 줄을 빈 흐름에서 계산한다(해석기 자체 점검용)"""
    run = Run(EMPTY_FLOW, now_ms=now_ms)
    run.results.update(results or {})
    return run.expression(source)


# ── 시험 자료 (합성 값만 쓴다) ──
SENDER, OWNER, APPROVER, SAMPLE_MAIL = "sender@example.com", "owner@example.com", "approver@example.com", "sample@example.com"
T_ISO = "2026-11-12T01:00:00Z"  # 2026-11-12 10:00 KST
T = ms_of_iso(T_ISO)
ROLLOVER_ISO = "2026-11-12T16:30:00Z"  # KST로는 다음 날 01:30
RECIPIENT_MODIFIED = ("2026-11-10T02:00:00Z", "2026-11-10T03:30:00Z", "2026-11-09T23:00:00Z")
REVERT_BODY = {"NoticeStatus": "작성중", "ApprovedBy": "", "ApprovedAt": None, "ApprovedSnapshot": ""}
SNAPSHOT_FIELDS = ("NoticeCode", "SenderMailbox", "MailSubject", "BodyHtml",
                   "Label1", "Label2", "Label3", "Label4", "Label5",
                   "Format1", "Format2", "Format3", "Format4", "Format5")
ALL_STATUSES = ("작성중", "검증완료", "승인요청", "예약됨", "발송중", "발송종료", "중단", "앱쓰기중")
M03_ENDS = {"미승인_종료": "quiet", "조회실패_종료": "read_failed", "테스트수신자_없음_종료": "no_recipient",
            "지연_종료": "late", "변경_종료": "changed", "점검장애_종료": "check_error", "중복실행_종료": "claim_lost"}
APPROVE = {"outcome": "Approve", "responses": [{"responder": {"email": APPROVER}, "comments": ""}]}
REJECT = {"outcome": "Reject", "responses": [{"responder": {"email": APPROVER}, "comments": "보완이 필요합니다"}]}
SAMPLE_ROW = {"Title": "홍길동", "RecipientEmail": SAMPLE_MAIL, "Value1": "92.5", "Value2": "A", "PersonalBodyHtml": ""}


def make_notice(status, **over):
    notice = {
        "ID": 7, "@odata.etag": '"3"', "Title": "2026년 1차 결과 안내", "NoticeCode": "CONTOSO-2026-1",
        "NoticeStatus": {"Value": status}, "SenderMailbox": SENDER,
        "MailSubject": "[기술인증] {{Name}}님 결과 안내",
        "BodyHtml": "<p>{{Name}}님 결과</p>\n<table>{{ResultTable}}</table>",
        "Label1": "총점", "Label2": "등급", "Label3": None, "Label4": "",
        "Format1": "{v}점", "Format2": "", "Format3": "", "Format4": "", "Format5": "",
        "ScheduledAt": None, "ApprovedBy": APPROVER, "ApprovedAt": "2026-11-11T05:00:00Z", "ApprovedSnapshot": "",
        "TestRecipient": OWNER, "ApproverEmails": APPROVER,
    }
    notice.update(over)
    return notice


def make_recipients(modified=RECIPIENT_MODIFIED):
    """SharePoint가 Modified 내림차순으로 돌려주는 대상자 지문 조회 결과(ID·Modified만)"""
    rows = [{"Id": i + 1, "Modified": m} for i, m in enumerate(modified)]
    return sorted(rows, key=lambda r: r["Modified"], reverse=True)


def spec_snapshot(notice, recipients):
    """scheduledSend.ts에 적힌 v1 형식을 손으로 다시 만든 것: 키 순서가 고정된 한 줄 JSON, 값은 모두 문자열"""
    body = {"v": "v1"}
    for key in SNAPSHOT_FIELDS:
        value = notice.get(key)
        body[key] = "" if value is None else str(value)
    scheduled = notice.get("ScheduledAt")
    body["ScheduledAt"] = scheduled[:19] + "Z" if scheduled else ""
    body["RecipientCount"] = str(len(recipients))
    body["RecipientLatest"] = max((r["Modified"] for r in recipients), default="")
    return json.dumps(body, ensure_ascii=False, separators=(",", ":"))


def run_m03(notice, recipients, now_ms, canned=None, hooks=None):
    """FL-M03을 발송시작_선점까지 돌린다(그 뒤의 실제 발송은 흉내 내지 않는다)"""
    answers = {"안내_조회": notice, "대상자지문_조회": {"value": recipients}}
    answers.update(canned or {})
    return Run(load_flow("FL-M03"), now_ms=now_ms, trigger_body={"number": notice["ID"]}, canned=answers,
               stop_after=("발송시작_선점",), hooks=hooks).execute()


def m03_outcome(run):
    if run.stopped_at == "발송시작_선점":
        return "send"
    if run.terminated is None:
        raise AssertionError("FL-M03이 종료 동작도 발송 선점도 거치지 않고 끝남: " + " > ".join(run.trace))
    return M03_ENDS[run.terminated.action]


def flow_snapshot(notice, recipients, now_ms=T):
    """FL-M03이 이 안내·대상자로 계산하는 스냅샷"""
    probe = {**notice, "NoticeStatus": {"Value": "승인요청"}, "ApprovedBy": APPROVER,
             "ApprovedAt": iso_of_ms(now_ms - MINUTE_MS), "TestRecipient": OWNER}
    run = Run(load_flow("FL-M03"), now_ms=now_ms, trigger_body={"number": notice["ID"]},
              canned={"안내_조회": probe, "대상자지문_조회": {"value": recipients}}, stop_after=("스냅샷_계산",)).execute()
    return run.value("스냅샷_계산")


def approved_notice(status="예약됨", scheduled=T_ISO, recipients=None, **over):
    """승인을 받은 직후의 안내. ApprovedSnapshot은 원래 내용의 스냅샷이고, over로 준 값은 승인 뒤에 바뀐 것으로 본다"""
    recipients = make_recipients() if recipients is None else recipients
    notice = make_notice(status, ScheduledAt=scheduled)
    notice["ApprovedSnapshot"] = flow_snapshot(notice, recipients)
    notice.update(over)
    return notice


def run_m02(now_ms, *, scheduled=None, recipients=None, changes=None, recipients_after=None, status_after="승인요청",
            approval=APPROVE, samples=(SAMPLE_ROW,), count=3, editor=OWNER, canned=None, hooks=None, **notice_over):
    """FL-M02를 승인 응답이 온 뒤까지 돌린다. changes·recipients_after·status_after는 승인 응답이 올 때 다시 읽은 값"""
    recipients = make_recipients() if recipients is None else recipients
    notice = make_notice("검증완료", ScheduledAt=scheduled, ApprovedBy="", ApprovedAt=None, **notice_over)
    after = {**notice, **(changes or {}), "NoticeStatus": {"Value": status_after}, "@odata.etag": '"5"'}
    answers = {
        "안내_조회": notice, "대상자지문_조회": {"value": recipients}, "샘플_조회": {"value": list(samples)},
        "대상자_조회": {"value": [{"ID": i + 1} for i in range(count)]}, "승인_요청": approval,
        "안내_재조회": after, "대상자지문_재조회": {"value": recipients if recipients_after is None else recipients_after},
    }
    answers.update(canned or {})
    trigger = {"body/ID": 7, "body/RunRequest/Value": "테스트승인 요청", "body/Editor/Email": editor}
    return Run(load_flow("FL-M02"), now_ms=now_ms, trigger_outputs=trigger, canned=answers, hooks=hooks).execute()


def run_m04(rows, now_ms=T, canned=None):
    answers = {"예약_조회": {"value": rows}}
    answers.update(canned or {})
    return Run(load_flow("FL-M04"), now_ms=now_ms, canned=answers).execute()


def run_m01(editor=OWNER, status="작성중", canned=None, **notice_over):
    """FL-M01을 실행가능_확인까지만 돌린다(그 뒤의 대상자 점검은 흉내 내지 않는다)"""
    notice = make_notice(status, ApprovedBy="", ApprovedAt=None, **notice_over)
    answers = {"안내_조회": notice}
    answers.update(canned or {})
    trigger = {"body/ID": 7, "body/RunRequest/Value": "검증 요청", "body/Editor/Email": editor}
    return Run(load_flow("FL-M01"), now_ms=T, trigger_outputs=trigger, canned=answers,
               stop_after=("실행가능_확인",)).execute()


NODE = shutil.which("node")


def run_spec(jobs):
    """scheduledSend.ts의 함수·상수를 Node로 한꺼번에 부른다. jobs는 fn과 args를 가진 항목 또는 const 이름 목록"""
    script = (
        "const chunks = [];"
        "for await (const c of process.stdin) chunks.push(c);"
        "const jobs = JSON.parse(Buffer.concat(chunks).toString('utf8'));"
        "const mod = await import(process.argv[1]);"
        "process.stdout.write(JSON.stringify(jobs.map((j) => (j.fn ? mod[j.fn](...j.args) : mod[j.const]))));"
    )
    done = subprocess.run([NODE, "--input-type=module", "-e", script, SPEC_TS.as_uri()],
                          input=json.dumps(jobs).encode("utf-8"), capture_output=True, timeout=180)
    if done.returncode != 0:
        raise RuntimeError(done.stderr.decode("utf-8", "replace"))
    return json.loads(done.stdout.decode("utf-8"))


def verdict_outcome(check):
    """scheduledSend.ts의 판정 결과를 FL-M03이 끝나는 모습(m03_outcome)으로 옮긴다"""
    if check["verdict"] == "blocked" and "TestRecipient" in check["reason"]:
        return "no_recipient"
    return {"send": "send", "late": "late", "changed": "changed", "wait": "quiet", "blocked": "quiet"}[check["verdict"]]


def subjects(run):
    return [m["subject"] for m in run.mails]


# ── 해석기 자체 점검: 시험 결과를 믿을 수 있는 근거 ──
class EngineSelfTests(unittest.TestCase):
    def test_ticks_follow_the_dotnet_epoch(self):
        self.assertEqual(EPOCH_TICKS, 621355968000000000)
        self.assertEqual(ticks_of("0001-01-01T00:00:00Z"), 0)
        self.assertEqual(ticks_of("2018-01-01T00:00:00.0000000Z"), 636503616000000000)

    def test_times_round_trip_with_seven_fraction_digits(self):
        self.assertEqual(text_of_ticks(ticks_of("2026-11-12T01:02:03Z")), "2026-11-12T01:02:03.0000000Z")
        self.assertEqual(iso_of_ms(ms_of_iso("2026-11-12T01:02:03Z") + 999), "2026-11-12T01:02:03Z")

    def test_format_and_zone_conversion(self):
        self.assertEqual(evaluate_text("formatDateTime('2026-11-12T01:02:03Z', 'yyyy-MM-ddTHH:mm:ss')"), "2026-11-12T01:02:03")
        zone = "convertTimeZone('{}', 'UTC', 'Korea Standard Time', 'yyyy-MM-dd HH:mm')"
        self.assertEqual(evaluate_text(zone.format(T_ISO)), "2026-11-12 10:00")
        self.assertEqual(evaluate_text(zone.format(ROLLOVER_ISO)), "2026-11-13 01:30")

    def test_add_minutes_moves_both_directions(self):
        self.assertEqual(evaluate_text("addMinutes('2026-11-12T01:00:00Z', -10)"), "2026-11-12T00:50:00.0000000Z")
        self.assertEqual(evaluate_text("addMinutes('2026-11-12T00:00:00Z', 60)"), "2026-11-12T01:00:00.0000000Z")

    def test_add_days_and_the_utc_offset_form_of_a_timestamp(self):
        self.assertEqual(evaluate_text("addDays('2026-11-12T01:00:00Z', -7)"), "2026-11-05T01:00:00.0000000Z")
        self.assertEqual(ticks_of("2026-11-12T01:00:00+00:00"), ticks_of("2026-11-12T01:00:00Z"))
        with self.assertRaises(ExpressionError):
            ticks_of("2026-11-12T10:00:00+09:00")

    def test_starts_with_ends_with_and_index_of_ignore_case_but_contains_does_not(self):
        self.assertTrue(evaluate_text("startsWith('Postmaster@x.com', 'postmaster@')"))
        self.assertTrue(evaluate_text("endsWith('A@B.COM.', '.')"))
        self.assertEqual(evaluate_text("indexOf('Hello', 'LL')"), 2)
        self.assertEqual(evaluate_text("indexOf('Hello', 'z')"), -1)
        self.assertFalse(evaluate_text("contains('Hello', 'hello')"))

    def test_substring_needs_three_arguments_inside_the_text_and_last_reads_the_end(self):
        self.assertEqual(evaluate_text("substring('hello world', 6, 5)"), "world")
        for source in ("substring('abc', 1, 5)", "substring('abc', 1)", "substring('abc', -1, 1)"):
            with self.subTest(source=source), self.assertRaises(ExpressionError):
                evaluate_text(source)
        self.assertEqual(evaluate_text("last(split('a@b.com', '@'))"), "b.com")

    def test_uri_component_encodes_all_but_unreserved_characters_with_upper_case_hex(self):
        self.assertEqual(evaluate_text("uriComponent('a@b.com')"), "a%40b.com")
        self.assertEqual(evaluate_text("uriComponent('a+b-c_d~e')"), "a%2Bb-c_d~e")
        self.assertEqual(evaluate_text("uriComponent('가')"), "%EA%B0%80")

    def test_templates_keep_values_typed_only_when_the_whole_text_is_an_expression(self):
        run = Run(EMPTY_FLOW, now_ms=0)
        self.assertEqual(run.template("@add(1, 2)"), 3)
        self.assertEqual(run.template("a@{add(1, 2)}b"), "a3b")
        self.assertEqual(run.template("@@add"), "@add")
        self.assertEqual(run.template("{{Name}}"), "{{Name}}")
        self.assertEqual(run.template("@{concat('}', 'x')}"), "}x")

    def test_optional_index_gives_null_but_a_plain_index_on_a_missing_key_is_an_error(self):
        self.assertIsNone(evaluate_text("json('{}')?['x']"))
        self.assertIsNone(evaluate_text("json('{}')?['x']?['y']"))
        with self.assertRaises(ExpressionError):
            evaluate_text("json('{}')['x']")

    def test_equals_is_case_sensitive_and_type_strict(self):
        self.assertTrue(evaluate_text("equals('abc', 'abc')"))
        self.assertFalse(evaluate_text("equals('Abc', 'abc')"))
        self.assertFalse(evaluate_text("equals(1, '1')"))
        self.assertTrue(evaluate_text("equals(empty(''), true)"))

    def test_if_evaluates_only_the_taken_branch_and_and_or_need_booleans(self):
        self.assertEqual(evaluate_text("if(true, 'ok', div(1, 0))"), "ok")
        with self.assertRaises(ExpressionError):
            evaluate_text("and('x', true)")

    def test_coalesce_treats_empty_text_as_a_value(self):
        self.assertEqual(evaluate_text("coalesce(json('{}')?['x'], '', 'z')"), "")
        self.assertEqual(evaluate_text("coalesce(json('{}')?['x'], 'z')"), "z")

    def test_split_cuts_on_the_delimiter_and_keeps_empty_pieces(self):
        self.assertEqual(evaluate_text("split('a;b;;c', ';')"), ["a", "b", "", "c"])
        self.assertEqual(evaluate_text("split('', ';')"), [""])
        with self.assertRaises(ExpressionError):
            evaluate_text("split('a', '')")

    def test_contains_needs_a_whole_element_in_a_list_but_only_a_piece_in_text(self):
        self.assertTrue(evaluate_text("contains(split('a@b.com;c@d.com', ';'), 'a@b.com')"))
        self.assertFalse(evaluate_text("contains(split('aa@b.com;c@d.com', ';'), 'a@b.com')"))
        self.assertTrue(evaluate_text("contains('aa@b.com', 'a@b.com')"))

    def test_add_property_refuses_an_existing_key(self):
        with self.assertRaises(ExpressionError):
            evaluate_text("addProperty(addProperty(json('{}'), 'a', 1), 'a', 2)")

    def test_div_truncates_toward_zero(self):
        self.assertEqual(evaluate_text("div(7, 2)"), 3)
        self.assertEqual(evaluate_text("div(-7, 2)"), -3)
        self.assertEqual(evaluate_text("div(36000010000, 600000000)"), 60)

    def test_string_of_an_object_is_one_compact_line_with_escaped_newlines_only(self):
        self.assertEqual(evaluate_text("string(addProperty(json('{}'), 'a', '가\n나'))"), '{"a":"가\\n나"}')

    def test_unknown_functions_and_wrong_argument_counts_are_errors(self):
        for source in ("noSuchFunction(1)", "ticks('a', 'b')", "concat()", "if(true, 1)"):
            with self.subTest(source=source), self.assertRaises(ExpressionError):
                evaluate_text(source)

    def test_body_of_a_compose_is_refused_so_flows_must_read_it_with_outputs(self):
        results = {"합성": {"status": "Succeeded", "type": "Compose", "body": "x"}}
        self.assertEqual(evaluate_text("outputs('합성')", results=results), "x")
        with self.assertRaises(ExpressionError):
            evaluate_text("body('합성')", results=results)

    def test_union_keeps_one_copy_of_equal_array_items_and_lets_later_objects_win(self):
        self.assertEqual(evaluate_text("union(createArray(1, 2), createArray(2, 3), createArray(3, 4))"), [1, 2, 3, 4])
        self.assertEqual(evaluate_text("union(json('{\"a\":1}'), json('{\"a\":2,\"b\":3}'))"), {"a": 2, "b": 3})
        with self.assertRaises(ExpressionError):
            evaluate_text("union(createArray(1), json('{}'))")

    def test_int_reads_numbers_and_numeric_text_and_rand_is_pinned_for_repeatable_runs(self):
        self.assertEqual(evaluate_text("int('42')"), 42)
        self.assertEqual(evaluate_text("int(coalesce(json('{}')?['x'], 500))"), 500)
        with self.assertRaises(ExpressionError):
            evaluate_text("int('abc')")
        self.assertEqual(evaluate_text("add(60, rand(0, 30))"), 60)


class EngineActionTests(unittest.TestCase):
    """해석기가 FL-M03의 발송 반복·마무리를 돌리려고 갖춘 동작 종류(표·변수·분기·실패 응답)"""

    @staticmethod
    def mini_run(actions, **options):
        flow = {"properties": {"definition": {"parameters": {}, "actions": actions}}}
        return Run(flow, now_ms=0, **options).execute()

    def test_table_builds_one_html_row_per_item_and_variables_count_up(self):
        run = self.mini_run({
            "셈": {"type": "InitializeVariable", "inputs": {"variables": [{"name": "N", "type": "integer", "value": 0}]}},
            "증가": {"type": "IncrementVariable", "inputs": {"name": "N", "value": 2}, "runAfter": {"셈": ["Succeeded"]}},
            "표": {"type": "Table", "runAfter": {"증가": ["Succeeded"]}, "inputs": {
                "from": "@createArray(json('{\"n\":\"가\",\"v\":1}'), json('{\"n\":\"나\",\"v\":2}'))", "format": "HTML",
                "columns": [{"header": "이름", "value": "@item()?['n']"}, {"header": "값", "value": "@item()?['v']"}]}},
            "읽기": {"type": "Compose", "inputs": "@variables('N')", "runAfter": {"표": ["Succeeded"]}},
        })
        self.assertEqual(run.value("읽기"), 2)
        self.assertEqual(run.value("표"), "<table><tr><th>이름</th><th>값</th></tr>"
                                          "<tr><td>가</td><td>1</td></tr><tr><td>나</td><td>2</td></tr></table>")
        with self.assertRaises(ExpressionError):
            self.mini_run({"증가": {"type": "IncrementVariable", "inputs": {"name": "없음", "value": 1}}})

    def test_switch_runs_the_matching_case_or_else_the_default(self):
        def trace(value):
            return self.mini_run({"분기": {
                "type": "Switch", "expression": value,
                "cases": {"가": {"case": "A", "actions": {"가_갈래": {"type": "Compose", "inputs": 1}}}},
                "default": {"actions": {"기본_갈래": {"type": "Compose", "inputs": 2}}}}}).trace

        self.assertEqual(trace("A"), ["분기", "가_갈래"])
        self.assertEqual(trace("Z"), ["분기", "기본_갈래"])

    def test_a_soft_error_fails_only_that_action_and_actions_and_result_report_it(self):
        actions = {
            "묶음": {"type": "Scope", "actions": {
                "첫째": {"type": "Compose", "inputs": 1},
                "둘째": {"type": "Compose", "inputs": "@div(1, 0)", "runAfter": {"첫째": ["Succeeded"]}},
                "셋째": {"type": "Compose", "inputs": 3, "runAfter": {"둘째": ["Succeeded"]}}}},
            "결과": {"type": "Compose", "inputs": "@result('묶음')", "runAfter": {"묶음": ["Failed"]}},
            "셋째_상태": {"type": "Compose", "inputs": "@actions('셋째')?['status']", "runAfter": {"결과": ["Succeeded"]}},
        }
        run = self.mini_run(actions, soft_errors=True)
        self.assertEqual([r["status"] for r in run.value("결과")], ["Succeeded", "Failed", "Skipped"])
        self.assertEqual([r["name"] for r in run.value("결과")], ["첫째", "둘째", "셋째"])
        self.assertEqual(run.value("셋째_상태"), "Skipped")
        with self.assertRaises(ExpressionError):
            self.mini_run(actions)

    def test_a_failed_connection_action_keeps_its_status_code_and_error_body_for_outputs(self):
        actions = {
            "보내기": {"type": "OpenApiConnection", "inputs": {
                "parameters": {"emailMessage/To": "a@example.com"},
                "host": {"operationId": "SendEmailV2", "connectionName": "shared_office365", "apiId": "x"}}},
            "코드": {"type": "Compose", "inputs": "@outputs('보내기')?['statusCode']", "runAfter": {"보내기": ["Succeeded", "Failed"]}},
            "문구": {"type": "Compose", "inputs": "@outputs('보내기')?['body']?['error']?['message']",
                   "runAfter": {"코드": ["Succeeded"]}},
        }
        failed = self.mini_run(actions, canned={"보내기": Fail("Failed", "거절", status_code=429, body={"error": {"message": "너무 많음"}})})
        self.assertEqual((failed.status("보내기"), failed.value("코드"), failed.value("문구")), ("Failed", 429, "너무 많음"))
        self.assertEqual(failed.mails, [])
        ok = self.mini_run(actions)
        self.assertEqual((ok.status("보내기"), ok.value("코드"), ok.value("문구")), ("Succeeded", 200, None))
        self.assertEqual(len(ok.mails), 1)

    def test_values_can_be_appended_to_an_array_variable_only_after_it_is_declared(self):
        run = self.mini_run({
            "목록": {"type": "InitializeVariable", "inputs": {"variables": [{"name": "L", "type": "array", "value": []}]}},
            "하나": {"type": "AppendToArrayVariable", "inputs": {"name": "L", "value": "가"}, "runAfter": {"목록": ["Succeeded"]}},
            "둘": {"type": "AppendToArrayVariable", "inputs": {"name": "L", "value": "@concat('나', '다')"}, "runAfter": {"하나": ["Succeeded"]}},
            "읽기": {"type": "Compose", "inputs": "@join(variables('L'), '|')", "runAfter": {"둘": ["Succeeded"]}},
        })
        self.assertEqual(run.value("읽기"), "가|나다")
        with self.assertRaises(ExpressionError):
            self.mini_run({"하나": {"type": "AppendToArrayVariable", "inputs": {"name": "없음", "value": 1}}})

    def test_a_directory_lookup_is_a_read_the_test_must_answer_like_any_other(self):
        actions = {"주소록_확인": {"type": "OpenApiConnection", "inputs": {
            "parameters": {"id": "a@example.com"},
            "host": {"operationId": "UserProfile_V2", "connectionName": "shared_office365users", "apiId": "x"}}}}
        with self.assertRaises(LookupError):
            self.mini_run(actions)
        self.assertEqual(self.mini_run(actions, canned={"주소록_확인": {"displayName": "가"}}).value("주소록_확인"), {"displayName": "가"})
        missing = self.mini_run(actions, canned={"주소록_확인": Fail("Failed", "없음", status_code=404)})
        self.assertEqual((missing.status("주소록_확인"), missing.status_codes["주소록_확인"]), ("Failed", 404))


class FlowExpressionSyntaxTests(unittest.TestCase):
    """흐름 JSON의 모든 표현식이 읽히고, 알려진 함수를 맞는 인수 개수로 쓰는지"""

    @classmethod
    def strings(cls, node, path=""):
        if isinstance(node, str):
            yield path, node
        elif isinstance(node, dict):
            for key, value in node.items():
                if key != "description":
                    yield from cls.strings(value, f"{path}/{key}")
        elif isinstance(node, list):
            for i, value in enumerate(node):
                yield from cls.strings(value, f"{path}[{i}]")

    def check_tree(self, node, where):
        if node[0] == "call":
            _, name, args = node
            self.assertIn(name, ARITY, f"{where}: 알 수 없는 함수 {name}")
            low, high = ARITY[name]
            self.assertGreaterEqual(len(args), low, f"{where}: {name} 인수 부족")
            self.assertTrue(high is None or len(args) <= high, f"{where}: {name} 인수 초과")
            for arg in args:
                self.check_tree(arg, where)
        elif node[0] == "idx":
            self.check_tree(node[1], where)
            self.check_tree(node[2], where)

    def test_every_expression_in_every_flow_parses_with_known_functions(self):
        counts = {}
        for flow in ("FL-M01", "FL-M02", "FL-M03", "FL-M04", "FL-M05"):
            for path, text in self.strings(load_flow(flow)):
                for source in expression_sources(text):
                    with self.subTest(flow=flow, path=path):
                        self.check_tree(parse_expression(source), f"{flow}{path}")
                    counts[flow] = counts.get(flow, 0) + 1
        self.assertGreater(counts.get("FL-M03", 0), 100)
        self.assertGreater(counts.get("FL-M02", 0), 100)
        self.assertGreater(counts.get("FL-M04", 0), 5)


class PreSendCheckSimulationTests(unittest.TestCase):
    """FL-M03이 발송 직전에 하는 단일 판정을 시나리오별로 실제로 돌려 본다"""

    CHANGES = (
        ("본문", {"BodyHtml": "<p>{{Name}}님 결과(수정)</p>"}, None),
        ("본문 대소문자만", {"BodyHtml": "<p>{{name}}님 결과</p>\n<table>{{ResultTable}}</table>"}, None),
        ("제목", {"MailSubject": "[기술인증] {{Name}}님 결과"}, None),
        ("라벨", {"Label1": "합계"}, None),
        ("표시형식", {"Format2": "{v}등급"}, None),
        ("보내는 사서함", {"SenderMailbox": "other@example.com"}, None),
        ("예약 시각 앞당김", {"ScheduledAt": iso_of_ms(T - 10 * MINUTE_MS)}, None),
        ("예약 시각 늦춤", {"ScheduledAt": iso_of_ms(T + 2 * MINUTE_MS)}, None),
        ("대상자 추가", {}, make_recipients(RECIPIENT_MODIFIED + ("2026-11-11T01:00:00Z",))),
        ("대상자 삭제", {}, make_recipients(RECIPIENT_MODIFIED[:2])),
        ("대상자 저장만", {}, make_recipients(("2026-11-10T02:00:00Z", "2026-11-11T09:00:00Z", "2026-11-09T23:00:00Z"))),
    )

    def setUp(self):
        self.recipients = make_recipients()

    def scheduled(self, now_ms, **over):
        return run_m03(approved_notice(**over), self.recipients, now_ms)

    def immediate(self, now_ms, **over):
        over.setdefault("ApprovedAt", T_ISO)
        return run_m03(approved_notice(status="승인요청", scheduled=None, **over), self.recipients, now_ms)

    def assert_sent(self, run):
        self.assertEqual(m03_outcome(run), "send")
        claim = run.effects("write", "발송시작_선점")
        self.assertEqual(len(claim), 1)
        self.assertEqual((claim[0]["if_match"], claim[0]["body"]), ('"3"', {"NoticeStatus": "발송중"}))
        self.assertEqual((len(run.writes), run.mails, run.calls), (1, [], []))

    def assert_quiet(self, run):
        self.assertEqual(m03_outcome(run), "quiet")
        self.assertEqual((run.writes, run.mails), ([], []))
        self.assertEqual(run.terminated.status, "Cancelled")

    def assert_reverted(self, run, outcome, action, subject):
        self.assertEqual(m03_outcome(run), outcome)
        self.assertEqual([w["action"] for w in run.writes], [action])
        write = run.writes[0]
        self.assertEqual(write["if_match"], '"3"')
        self.assertEqual(write["body"], REVERT_BODY)
        self.assertEqual(write["uri"], f"_api/web/lists(guid'{NOTICE_LIST_GUID}')/items(7)")
        self.assertEqual(len(run.mails), 1)
        self.assertEqual(run.mails[0]["to"], OWNER)
        self.assertEqual(run.mails[0]["subject"], f"{subject} 2026년 1차 결과 안내")
        self.assertEqual(run.terminated.status, "Cancelled")
        self.assertFalse(run.ran("발송시작_선점"))
        self.assertFalse(run.ran("대상자_조회"))

    def test_the_caller_is_answered_first_and_the_allowed_delay_is_sixty_minutes(self):
        run = self.scheduled(T + MINUTE_MS)
        self.assertEqual(run.trace[:3], ["허용_지연_분", "즉시_응답", "안내_조회"])
        self.assertEqual(run.value("허용_지연_분"), 60)
        self.assertEqual(len(run.effects("response")), 1)

    def test_before_the_scheduled_time_it_ends_quietly_without_running_the_check(self):
        run = self.scheduled(T - 1)
        self.assert_quiet(run)
        self.assertEqual(run.terminated.action, "미승인_종료")
        self.assertFalse(run.ran("발송전_점검"))

    def test_from_the_scheduled_time_until_the_allowed_delay_it_starts_sending(self):
        for offset in (0, 1, 5 * MINUTE_MS, 59 * MINUTE_MS, 60 * MINUTE_MS):
            with self.subTest(offset_ms=offset):
                self.assert_sent(self.scheduled(T + offset))

    def test_past_the_allowed_delay_it_refuses_reverts_and_tells_the_owner(self):
        for offset in (60 * MINUTE_MS + 1, 61 * MINUTE_MS, 3 * 60 * MINUTE_MS):
            with self.subTest(offset_ms=offset):
                run = self.scheduled(T + offset)
                self.assert_reverted(run, "late", "지연_되돌리기", "[예약 미발송]")
                minutes = offset // MINUTE_MS
                self.assertIn(f"예약 시각을 {minutes}분 넘겨 자동 발송하지 않았습니다. 확인 후 검증부터 다시 하세요", run.mails[0]["body"])
                self.assertIn("2026-11-12 10:00 KST", run.mails[0]["body"])

    def test_a_change_after_approval_blocks_the_send_and_asks_for_reapproval(self):
        for label, over, recipients in self.CHANGES:
            with self.subTest(change=label):
                run = run_m03(approved_notice(**over), recipients or self.recipients, T + 5 * MINUTE_MS)
                self.assert_reverted(run, "changed", "변경_되돌리기", "[발송 보류]")
                self.assertIn("승인 뒤 본문·대상자·예약 시각이 바뀌어 발송하지 않았습니다. 검증부터 다시 하세요", run.mails[0]["body"])

    def test_columns_only_the_staff_see_do_not_block_the_send(self):
        for over in ({"Title": "다른 제목"}, {"ApproverEmails": "x@example.com"}, {"TestRecipient": "owner2@example.com"}):
            with self.subTest(over=over):
                self.assert_sent(self.scheduled(T + MINUTE_MS, **over))

    def test_statuses_that_are_not_waiting_for_a_send_end_quietly(self):
        # 예약 취소(작성중)·긴급 중단(중단) 뒤 점검이 도착한 경우와 이미 발송 중이거나 끝난 경우
        for status in ("작성중", "검증완료", "발송중", "발송종료", "중단", "앱쓰기중"):
            with self.subTest(status=status):
                self.assert_quiet(run_m03(approved_notice(status=status), self.recipients, T + MINUTE_MS))

    def test_missing_approval_records_end_quietly(self):
        for over in ({"ApprovedBy": ""}, {"ApprovedBy": None}, {"ApprovedAt": None}, {"ApprovedBy": "", "ApprovedAt": None}):
            with self.subTest(over=over):
                self.assert_quiet(self.scheduled(T + MINUTE_MS, **over))

    def test_an_approval_without_a_stored_snapshot_counts_as_changed(self):
        for value in ("", None, "v0|옛 형식"):
            with self.subTest(snapshot=value):
                self.assert_reverted(self.scheduled(T + MINUTE_MS, ApprovedSnapshot=value), "changed", "변경_되돌리기", "[발송 보류]")

    def test_too_late_wins_over_changed(self):
        self.assert_reverted(self.scheduled(T + 61 * MINUTE_MS, BodyHtml="바뀜"), "late", "지연_되돌리기", "[예약 미발송]")

    def test_clearing_the_scheduled_time_after_approval_counts_as_changed(self):
        self.assert_reverted(self.scheduled(T + MINUTE_MS, ScheduledAt=None), "changed", "변경_되돌리기", "[발송 보류]")

    def test_empty_test_recipient_stops_without_sending_or_writing(self):
        for value in ("", None, "   "):
            with self.subTest(recipient=value):
                run = self.scheduled(T + MINUTE_MS, TestRecipient=value)
                self.assertEqual(m03_outcome(run), "no_recipient")
                self.assertEqual((run.terminated.status, run.terminated.code), ("Failed", "TestRecipientEmpty"))
                self.assertEqual((run.writes, run.mails), ([], []))
        self.assert_quiet(self.scheduled(T - MINUTE_MS, TestRecipient=""))

    def test_immediate_path_sends_only_within_ten_minutes_of_approval(self):
        for offset in (0, 10 * MINUTE_MS - 1):
            with self.subTest(offset_ms=offset):
                self.assert_sent(self.immediate(T + offset))
        for offset in (10 * MINUTE_MS, 11 * MINUTE_MS):
            with self.subTest(offset_ms=offset):
                self.assert_quiet(self.immediate(T + offset))

    def test_immediate_path_also_compares_the_snapshot(self):
        run = self.immediate(T + MINUTE_MS, BodyHtml="바뀜")
        self.assert_reverted(run, "changed", "변경_되돌리기", "[발송 보류]")

    def test_a_past_scheduled_time_does_not_delay_the_immediate_path(self):
        # 승인을 요청할 때 이미 지난 예약 시각은 즉시 모드이므로 허용 지연을 따지지 않는다
        notice = approved_notice(status="승인요청", scheduled=iso_of_ms(T - 3 * 60 * MINUTE_MS), ApprovedAt=T_ISO)
        self.assert_sent(run_m03(notice, self.recipients, T + MINUTE_MS))

    def test_a_failure_while_checking_stops_the_run_before_anything_is_sent(self):
        run = run_m03(approved_notice(), self.recipients, T + MINUTE_MS,
                      canned={"대상자지문_조회": Fail("Failed", "읽기 오류")})
        self.assertEqual(m03_outcome(run), "check_error")
        self.assertEqual((run.terminated.status, run.terminated.code), ("Failed", "PreSendCheckFailed"))
        self.assertEqual(run.writes, [])
        self.assertEqual([(m["to"], m["subject"]) for m in run.mails], [(OWNER, "[장애] 결과안내 발송 전 점검 오류")])

    def test_losing_the_claim_ends_without_sending(self):
        run = run_m03(approved_notice(), self.recipients, T + MINUTE_MS, canned={"발송시작_선점": Fail("Failed", "412")})
        self.assertEqual(m03_outcome(run), "claim_lost")
        self.assertEqual((run.terminated.status, run.writes, run.mails), ("Cancelled", [], []))
        self.assertFalse(run.ran("대상자_조회"))

    def test_an_unreadable_notice_ends_the_run_as_failed_without_sending(self):
        run = run_m03(approved_notice(), self.recipients, T + MINUTE_MS, canned={"안내_조회": Fail("Failed", "404")})
        self.assertEqual(m03_outcome(run), "read_failed")
        self.assertEqual((run.terminated.status, run.terminated.code), ("Failed", "NoticeReadFailed"))
        self.assertEqual((run.writes, run.mails), ([], []))

    def test_the_same_notice_called_twice_is_sent_only_once(self):
        class Store:
            """결과안내 한 행: 쓸 때마다 ETag가 바뀌고, 맞지 않는 IF-MATCH는 거절한다"""

            def __init__(self, notice):
                self.notice, self.version, self.claims = notice, 3, 0

            def read(self):
                return {**self.notice, "@odata.etag": f'"{self.version}"'}

            def claim(self, run, params):
                if params["parameters/headers"]["IF-MATCH"] != f'"{self.version}"':
                    return Fail("Failed", "412")
                self.version, self.claims = self.version + 1, self.claims + 1
                self.notice = {**self.notice, "NoticeStatus": {"Value": "발송중"}}
                return {}

        store = Store(approved_notice())
        stale = store.read()
        now = T + MINUTE_MS
        runs = [run_m03(stale, self.recipients, now, canned={"발송시작_선점": store.claim}),
                run_m03(stale, self.recipients, now, canned={"발송시작_선점": store.claim})]
        runs.append(run_m03(store.read(), self.recipients, T + 6 * MINUTE_MS, canned={"발송시작_선점": store.claim}))
        self.assertEqual([m03_outcome(r) for r in runs], ["send", "claim_lost", "quiet"])
        self.assertEqual(store.claims, 1)


class ApprovalSimulationTests(unittest.TestCase):
    """FL-M02: 승인을 요청할 때의 갈래·문구와 승인 응답을 인정하는 조건을 시나리오별로 돌려 본다"""

    BEFORE = T - 3 * 60 * MINUTE_MS  # 예약 시각의 3시간 전
    TEST_MAIL_SUBJECT = "[테스트] 실제 수신자: 홍길동 <sample@example.com> | [기술인증] 홍길동님 결과 안내"
    CHANGES = (
        ("본문", {"BodyHtml": "바뀜"}, None),
        ("본문 대소문자만", {"BodyHtml": "<p>{{name}}님 결과</p>\n<table>{{ResultTable}}</table>"}, None),
        ("제목", {"MailSubject": "바뀜"}, None),
        ("라벨", {"Label2": "분류"}, None),
        ("표시형식", {"Format1": "{v}"}, None),
        ("보내는 사서함", {"SenderMailbox": "other@example.com"}, None),
        ("예약 시각", {"ScheduledAt": iso_of_ms(T + 90 * MINUTE_MS)}, None),
        ("대상자 추가", {}, make_recipients(RECIPIENT_MODIFIED + ("2026-11-11T01:00:00Z",))),
        ("대상자 삭제", {}, make_recipients(RECIPIENT_MODIFIED[:2])),
        ("대상자 저장만", {}, make_recipients(("2026-11-10T02:00:00Z", "2026-11-11T09:00:00Z", "2026-11-09T23:00:00Z"))),
    )

    @staticmethod
    def details(run):
        return run.effects("approval")[0]["params"]["WebhookApprovalCreationInput/details"]

    @staticmethod
    def write_names(run):
        return [w["action"] for w in run.writes]

    def assert_not_approved(self, run):
        self.assertEqual(run.calls, [])
        self.assertFalse(run.ran("승인정보_기록"))
        self.assertFalse(run.ran("예약_기록"))

    def test_the_claims_come_first_and_only_the_second_one_uses_the_wildcard(self):
        run = run_m02(T)
        claims = run.writes[:2]
        self.assertEqual([(w["action"], w["if_match"]) for w in claims], [("요청_선점", '"3"'), ("승인요청_선점", "*")])
        self.assertEqual(claims[0]["body"], {"RunRequest": None})
        self.assertEqual(claims[1]["body"], {"NoticeStatus": "승인요청", "ApprovedBy": "", "ApprovedAt": None, "ApprovedSnapshot": ""})

    def test_the_snapshot_is_taken_before_the_test_mails_and_compared_after_the_response(self):
        order = {name: i for i, name in enumerate(run_m02(T).trace)}
        self.assertLess(order["승인요청_선점"], order["스냅샷_계산"])
        self.assertLess(order["스냅샷_계산"], order["테스트메일_발송"])
        self.assertLess(order["테스트메일_발송"], order["승인_요청"])
        self.assertLess(order["승인_요청"], order["스냅샷_재계산"])
        self.assertLess(order["스냅샷_재계산"], order["승인_인정_확인"])

    def test_the_test_mail_still_goes_to_the_owner_from_the_sender_mailbox(self):
        mail = run_m02(T).effects("mail", "테스트메일_발송")[0]
        self.assertEqual((mail["to"], mail["mailbox"]), (OWNER, SENDER))
        self.assertEqual(mail["subject"], self.TEST_MAIL_SUBJECT)
        self.assertIn("<tr><td>총점</td><td>92.5점</td></tr>", mail["body"])
        self.assertNotIn("{{", mail["body"])

    def test_the_request_still_lists_the_people_the_test_and_the_mailbox(self):
        text = self.details(run_m02(T))
        for line in ("**발송 대상**: 3명", "**테스트 메일**: 1통을 owner@example.com에게 발송했습니다.", "**보내는 사서함**: sender@example.com"):
            self.assertIn(line, text)
        params = run_m02(T).effects("approval")[0]["params"]
        self.assertEqual(params["WebhookApprovalCreationInput/assignedTo"], APPROVER)
        self.assertEqual(params["WebhookApprovalCreationInput/title"], "[발송 승인] 2026년 1차 결과 안내")

    def test_immediate_mode_when_the_time_is_blank_or_already_passed(self):
        for label, scheduled in (("비어 있음", None), ("빈 문자열", ""), ("이미 지남", iso_of_ms(T - 60 * MINUTE_MS)), ("정확히 지금", T_ISO)):
            with self.subTest(case=label):
                run = run_m02(T, scheduled=scheduled)
                text = self.details(run)
                self.assertTrue(text.startswith("발송 시작 예정 승인 직후 · 대상 3명\n\n"))
                self.assertTrue(text.endswith("승인하면 바로 개별 발송이 시작됩니다."))
                self.assertEqual(self.write_names(run), ["요청_선점", "승인요청_선점", "승인정보_기록"])
                record = run.writes[2]
                self.assertEqual(record["if_match"], '"5"')
                self.assertEqual(sorted(record["body"]), ["ApprovedAt", "ApprovedBy", "ApprovedSnapshot"])
                self.assertEqual(record["body"]["ApprovedBy"], APPROVER)
                self.assertEqual(ticks_of(record["body"]["ApprovedAt"]), ticks_from_ms(T))
                self.assertEqual(record["body"]["ApprovedSnapshot"], run.value("스냅샷_계산"))
                self.assertEqual([c["body"] for c in run.calls], [{"number": 7}])
                self.assertFalse(run.ran("예약_기록"))
                self.assertEqual(subjects(run), [self.TEST_MAIL_SUBJECT])

    def test_scheduled_mode_shows_the_kst_time_and_only_reserves(self):
        cases = (("오전 10시", T_ISO, "2026-11-12 10:00 KST"), ("날짜가 넘어감", ROLLOVER_ISO, "2026-11-13 01:30 KST"),
                 ("1초 뒤", iso_of_ms(self.BEFORE + 1000), "2026-11-12 07:00 KST"))
        for label, scheduled, shown in cases:
            with self.subTest(case=label):
                run = run_m02(self.BEFORE, scheduled=scheduled)
                text = self.details(run)
                self.assertTrue(text.startswith(f"발송 시작 예정 {shown} · 대상 3명\n\n"))
                self.assertTrue(text.endswith("승인하면 위 일정에 개별 발송이 시작됩니다."))
                self.assertEqual(self.write_names(run), ["요청_선점", "승인요청_선점", "예약_기록"])
                record = run.writes[2]
                self.assertEqual(record["if_match"], '"5"')
                self.assertEqual(record["body"]["NoticeStatus"], "예약됨")
                self.assertEqual(record["body"]["ApprovedBy"], APPROVER)
                self.assertEqual(ticks_of(record["body"]["ApprovedAt"]), ticks_from_ms(self.BEFORE))
                self.assertEqual(record["body"]["ApprovedSnapshot"], run.value("스냅샷_계산"))
                self.assertEqual(run.calls, [])
                self.assertFalse(run.ran("승인정보_기록"))
                confirm = run.mails[-1]
                self.assertEqual((confirm["to"], confirm["subject"]), (OWNER, "[예약 완료] 2026년 1차 결과 안내"))
                self.assertIn(f"발송 시작 예정 {shown} · 대상 3명", confirm["body"])

    def test_the_headline_counts_the_people_who_will_receive_the_notice(self):
        for count in (1, 3, 900):
            with self.subTest(count=count):
                self.assertTrue(self.details(run_m02(T, count=count)).startswith(f"발송 시작 예정 승인 직후 · 대상 {count}명\n\n"))

    def test_an_approval_that_arrives_after_the_scheduled_time_still_reserves(self):
        def later(run):
            run.now_ms = T + 5 * MINUTE_MS

        run = run_m02(T - MINUTE_MS, scheduled=T_ISO, hooks={"승인_요청": later})
        self.assertEqual(self.write_names(run)[-1], "예약_기록")
        self.assertEqual(run.calls, [])

    def test_a_change_after_the_request_voids_the_approval(self):
        for mode, now, scheduled in (("즉시", T, None), ("예약", self.BEFORE, T_ISO)):
            for label, changes, recipients_after in self.CHANGES:
                with self.subTest(mode=mode, change=label):
                    run = run_m02(now, scheduled=scheduled, changes=changes, recipients_after=recipients_after)
                    self.assertEqual(self.write_names(run), ["요청_선점", "승인요청_선점", "승인무효_되돌리기"])
                    revert = run.writes[2]
                    self.assertEqual((revert["if_match"], revert["body"]), ('"5"', REVERT_BODY))
                    self.assertEqual((run.mails[-1]["to"], run.mails[-1]["subject"]), (OWNER, "[승인 무효] 2026년 1차 결과 안내"))
                    self.assert_not_approved(run)

    def test_clearing_the_scheduled_time_while_waiting_also_voids_a_reservation(self):
        run = run_m02(self.BEFORE, scheduled=T_ISO, changes={"ScheduledAt": None})
        self.assertEqual(self.write_names(run)[-1], "승인무효_되돌리기")
        self.assert_not_approved(run)

    def test_columns_only_the_staff_see_do_not_void_the_approval(self):
        for changes in ({"Title": "다른 제목"}, {"ApproverEmails": "x@example.com"}, {"TestRecipient": "owner2@example.com"}):
            with self.subTest(changes=changes):
                run = run_m02(self.BEFORE, scheduled=T_ISO, changes=changes)
                self.assertEqual(self.write_names(run)[-1], "예약_기록")

    def test_a_status_change_while_waiting_is_never_overwritten(self):
        for status in ("작성중", "검증완료", "중단", "발송중", "예약됨"):
            for changes in ({}, {"BodyHtml": "바뀜"}):
                with self.subTest(status=status, changed=bool(changes)):
                    run = run_m02(self.BEFORE, scheduled=T_ISO, status_after=status, changes=changes)
                    self.assertEqual(self.write_names(run), ["요청_선점", "승인요청_선점"])
                    self.assertEqual(run.mails[-1]["subject"], "[승인 보류] 2026년 1차 결과 안내")
                    self.assertIn(f"「{status}」", run.mails[-1]["body"])
                    self.assert_not_approved(run)

    def test_rejection_reverts_and_notifies_without_sending(self):
        run = run_m02(T, approval=REJECT)
        self.assertEqual(self.write_names(run), ["요청_선점", "승인요청_선점", "거부_되돌리기"])
        self.assertEqual((run.writes[2]["if_match"], run.writes[2]["body"]), ("*", {"NoticeStatus": "작성중"}))
        self.assertEqual(run.mails[-1]["subject"], "[승인 거부] 2026년 1차 결과 안내")
        self.assertIn("보완이 필요합니다", run.mails[-1]["body"])
        self.assertFalse(run.ran("안내_재조회"))
        self.assert_not_approved(run)

    def test_timeout_reverts_and_notifies_without_sending(self):
        run = run_m02(T, canned={"승인_요청": Fail("TimedOut", "시간 초과")})
        revert = run.effects("write", "시간초과_되돌리기")
        self.assertEqual([(w["if_match"], w["body"]) for w in revert], [("*", {"NoticeStatus": "작성중"})])
        self.assertIn("[승인 시간 초과] 2026년 1차 결과 안내", subjects(run))
        self.assertFalse(run.ran("승인_여부"))
        self.assert_not_approved(run)

    def test_a_failed_confirmation_mail_after_the_reservation_reverts_through_the_failure_handler(self):
        run = run_m02(self.BEFORE, scheduled=T_ISO, canned={"예약확인_메일": Fail("Failed", "메일 오류")})
        self.assertEqual(self.write_names(run), ["요청_선점", "승인요청_선점", "예약_기록", "상태_되돌리기"])
        self.assertEqual(run.mails[-1]["subject"], "[실패] 테스트 발송/승인 요청 · 2026년 1차 결과 안내")

    def test_failing_to_read_again_after_the_response_approves_nothing(self):
        for step in ("안내_재조회", "대상자지문_재조회"):
            with self.subTest(step=step):
                run = run_m02(self.BEFORE, scheduled=T_ISO, canned={step: Fail("Failed", "읽기 오류")})
                self.assertIn("상태_되돌리기", self.write_names(run))
                self.assert_not_approved(run)

    def test_failing_to_take_the_first_snapshot_stops_before_any_mail_or_approval(self):
        run = run_m02(T, canned={"대상자지문_조회": Fail("Failed", "읽기 오류")})
        self.assertEqual(run.effects("approval", ok=None), [])
        self.assertEqual([m["action"] for m in run.mails], ["실패메일_발송"])
        self.assertEqual(self.write_names(run), ["요청_선점", "승인요청_선점", "상태_되돌리기"])
        self.assert_not_approved(run)

    def test_runs_that_are_not_ready_end_before_claiming_the_notice(self):
        cases = (
            ("검증완료가 아님", {"NoticeStatus": {"Value": "작성중"}}, "미검증_종료", "Cancelled"),
            ("요청한 사람이 담당자가 아님", {"editor": "other@example.com"}, "미검증_종료", "Cancelled"),
            ("TestRecipient가 비어 있음", {"TestRecipient": "", "editor": APPROVER}, "테스트수신자_없음_종료", "Failed"),
        )
        for label, kwargs, action, status in cases:
            with self.subTest(case=label):
                run = run_m02(T, **kwargs)
                self.assertEqual((run.terminated.action, run.terminated.status), (action, status))
                self.assertEqual(self.write_names(run), ["요청_선점"])
                self.assertEqual((run.mails, run.effects("approval", ok=None)), ([], []))

    def test_the_three_snapshots_agree_with_each_other_and_with_the_written_spec(self):
        odd_body = '<p>"따옴표" \\ 역슬래시\n줄바꿈 & 😀 {{Name}}</p>'
        cases = (
            ("기본", None, make_recipients(), {}),
            ("예약 시각 있음", T_ISO, make_recipients(), {}),
            ("대상자 없음", T_ISO, [], {}),
            ("특수문자", None, make_recipients(), {"BodyHtml": odd_body, "Label3": "기타", "Format3": "{v}%"}),
        )
        for label, scheduled, recipients, over in cases:
            with self.subTest(case=label):
                run = run_m02(self.BEFORE, scheduled=scheduled, recipients=recipients, **over)
                notice = make_notice("검증완료", ScheduledAt=scheduled, ApprovedBy="", ApprovedAt=None, **over)
                first = run.value("스냅샷_계산")
                self.assertEqual(run.value("스냅샷_재계산"), first)
                self.assertEqual(first, spec_snapshot(notice, recipients))
                self.assertEqual(flow_snapshot(notice, recipients), first)


class RequesterGuardTests(unittest.TestCase):
    """FL-M01 · FL-M02: 실행을 요청한 사람(Editor)의 이메일이 비었거나 담당자 목록의 주소와 정확히 같지 않으면 막는다.
    예전 식은 목록 전체 글자에서 요청자 주소를 찾아서, 빈 주소는 늘 통과했고 a@b.com은 aa@b.com 목록에서도 통과했다"""

    FLOWS = ("FL-M01", "FL-M02")
    GATE = {"FL-M01": "실행가능_확인", "FL-M02": "검증완료_확인"}
    BLOCKED_BY = {"FL-M01": "실행불가_종료", "FL-M02": "미검증_종료"}

    def check(self, flow, editor, **over):
        """요청자 확인을 통과하면 True. 막히면 흐름이 취소로 끝나고 요청 선점 말고는 쓰기·메일·승인이 없어야 한다"""
        run = run_m01(editor=editor, **over) if flow == "FL-M01" else run_m02(T, editor=editor, **over)
        if run.status(self.GATE[flow]) == "Succeeded":
            return True
        self.assertEqual((run.terminated.action, run.terminated.status), (self.BLOCKED_BY[flow], "Cancelled"))
        self.assertEqual([w["action"] for w in run.writes], ["요청_선점"])
        self.assertEqual((run.mails, run.effects("approval", ok=None)), ([], []))
        return False

    def each(self, cases, expected):
        for flow in self.FLOWS:
            for label, editor, over in cases:
                with self.subTest(flow=flow, case=label):
                    self.assertEqual(self.check(flow, editor, **over), expected)

    def test_a_missing_requester_address_is_blocked(self):
        self.each((("빈 문자열", "", {}), ("null", None, {}), ("공백뿐", "   ", {})), False)

    def test_a_missing_requester_address_is_blocked_even_when_both_lists_are_empty(self):
        # 목록이 모두 비면 쪼갠 조각에 빈 조각이 생겨 빈 주소와 같아진다. 빈 값 검사가 따로 막아야 한다
        self.each((("빈 목록", "", {"ApproverEmails": "", "TestRecipient": ""}),
                   ("null 목록", None, {"ApproverEmails": None, "TestRecipient": None}),
                   ("구분자만 있는 목록", "", {"ApproverEmails": ";", "TestRecipient": ""})), False)

    def test_part_of_an_address_never_matches(self):
        self.each((
            ("목록 주소 앞에 글자가 더 붙음", "a@b.com", {"ApproverEmails": "aa@b.com"}),
            ("목록 주소 뒤에 글자가 더 붙음", "a@b.com", {"ApproverEmails": "a@b.com.kr"}),
            ("도메인 조각", "b.com", {"ApproverEmails": "a@b.com"}),
            ("주소의 앞부분", "approver", {}),
            ("주소의 뒷부분", "pprover@example.com", {}),
            ("구분자를 끼운 주소", "approver@example.com;x@y.com", {"ApproverEmails": "approver@example.com;x@y.com"}),
        ), False)

    def test_an_exact_address_passes_ignoring_case_and_spaces(self):
        self.each((
            ("승인자", APPROVER, {}),
            ("테스트 수신자(담당자 본인)", OWNER, {}),
            ("요청자 쪽 대소문자와 앞뒤 공백", "  Approver@Example.COM ", {}),
            ("목록 쪽 대소문자", APPROVER, {"ApproverEmails": "Approver@EXAMPLE.com"}),
            ("목록 쪽 앞뒤 공백", APPROVER, {"ApproverEmails": "  approver@example.com  "}),
            ("승인자 목록이 비어 있고 테스트 수신자와 같음", OWNER, {"ApproverEmails": ""}),
            ("승인자 목록이 null", OWNER, {"ApproverEmails": None}),
        ), True)

    def test_several_approvers_are_compared_one_by_one(self):
        approvers = {"ApproverEmails": "a@b.com; c@d.com ;E@F.com;"}
        self.each([(f"목록의 {who}", who, approvers) for who in ("a@b.com", "c@d.com", "e@f.com")], True)
        self.each((("목록에 없음", "x@y.com", approvers), ("한 주소의 조각", "c@d.co", approvers),
                   ("두 주소를 이어 붙임", "a@b.com;c@d.com", approvers)), False)
        self.each((("쉼표로 적은 목록", "c@d.com", {"ApproverEmails": "a@b.com, c@d.com"}),), True)

    def test_the_state_condition_still_applies_next_to_the_requester_check(self):
        for status in ALL_STATUSES:
            with self.subTest(flow="FL-M01", status=status):
                self.assertEqual(run_m01(status=status).status("실행가능_확인") == "Succeeded",
                                 status in ("작성중", "검증완료", "발송종료", "중단"))
            with self.subTest(flow="FL-M02", status=status):
                self.assertEqual(run_m02(T, NoticeStatus={"Value": status}).status("검증완료_확인") == "Succeeded",
                                 status == "검증완료")

    def test_both_flows_use_the_same_requester_conditions(self):
        def conditions(flow):
            gate = load_flow(flow)["properties"]["definition"]["actions"][self.GATE[flow]]
            return [item["equals"] for item in gate["expression"]["and"]][1:]

        self.assertEqual(len(conditions("FL-M01")), 2)
        self.assertEqual(conditions("FL-M01"), conditions("FL-M02"))


class PollingSimulationTests(unittest.TestCase):
    """FL-M04: 5분마다 예약됨 행을 읽어 도래한 건만 FL-M03에 넘긴다"""

    @staticmethod
    def row(number, scheduled, recipient=OWNER):
        return {"ID": number, "Title": f"안내 {number}", "ScheduledAt": scheduled, "TestRecipient": recipient,
                "NoticeStatus": {"Value": "예약됨"}}

    def numbers(self, run):
        return [c["body"]["number"] for c in run.calls]

    def test_it_asks_for_reserved_rows_only_and_compares_dates_inside_the_flow(self):
        run = run_m04([])
        read = run.effects("read", "예약_조회")[0]["params"]
        self.assertEqual(read["$filter"], "NoticeStatus eq '예약됨'")
        self.assertEqual((read["dataset"], read["table"]), (ENV_VALUES["cto_HRNoticeSite"], ENV_VALUES["cto_HRNoticeList"]))
        self.assertEqual((run.calls, run.writes, run.mails), ([], [], []))

    def test_only_due_rows_are_handed_to_fl_m03_in_the_listed_order(self):
        rows = [
            self.row(1, iso_of_ms(T - 3 * 60 * MINUTE_MS)), self.row(2, T_ISO), self.row(3, iso_of_ms(T + 1000)),
            self.row(4, None), self.row(5, ""), self.row(6, iso_of_ms(T - 1000)), self.row(7, iso_of_ms(T + 24 * 60 * MINUTE_MS)),
        ]
        run = run_m04(rows)
        self.assertEqual(self.numbers(run), [1, 2, 4, 5, 6])
        self.assertEqual((run.writes, run.mails), ([], []))

    def test_a_long_overdue_row_is_still_handed_over_because_only_fl_m03_judges_the_delay(self):
        self.assertEqual(self.numbers(run_m04([self.row(1, iso_of_ms(T - 30 * 24 * 60 * MINUTE_MS))])), [1])

    def test_the_call_goes_to_the_same_child_flow_as_the_immediate_path(self):
        self.assertEqual(run_m04([self.row(1, T_ISO)]).calls[0]["reference"], run_m02(T).calls[0]["reference"])

    def test_a_failed_call_alerts_only_that_notices_owner_and_the_loop_goes_on(self):
        def second_fails(run, body):
            return Fail("Failed", "호출 오류") if body["number"] == 2 else {}

        rows = [self.row(1, T_ISO), self.row(2, T_ISO, recipient="owner2@example.com"), self.row(3, T_ISO)]
        run = run_m04(rows, canned={"본발송_호출": second_fails})
        self.assertEqual(self.numbers(run), [1, 2, 3])
        self.assertEqual([c["ok"] for c in run.calls], [True, False, True])
        self.assertEqual([(m["to"], m["subject"]) for m in run.mails], [("owner2@example.com", "[예약 발송 호출 실패] 안내 2")])
        self.assertEqual(run.writes, [])

    def test_no_alert_goes_out_when_the_notice_has_no_alert_address(self):
        for value in ("", None, "   "):
            with self.subTest(recipient=value):
                run = run_m04([self.row(1, T_ISO, recipient=value)], canned={"본발송_호출": Fail("Failed", "호출 오류")})
                self.assertEqual((self.numbers(run), run.mails, run.writes), ([1], [], []))

    def cycle(self, notice):
        """결과안내 한 행을 공유하는 FL-M04 → FL-M03 한 바퀴. 선점·되돌리기는 행의 상태를 실제로 바꾼다"""
        recipients = make_recipients()
        store = {"notice": notice, "claims": 0, "mails": []}

        def set_status(status):
            store["notice"] = {**store["notice"], "NoticeStatus": {"Value": status}}

        def reserved(run, params):
            row = store["notice"]
            return {"value": [row] if row["NoticeStatus"]["Value"] == "예약됨" else []}

        def claim(run, params):
            set_status("발송중")
            store["claims"] += 1
            return {}

        def revert(run, params):
            set_status("작성중")
            return {}

        def poll(now_ms):
            polled = run_m04([], now_ms=now_ms, canned={"예약_조회": reserved})
            for _ in polled.calls:
                done = run_m03(store["notice"], recipients, now_ms,
                               canned={"발송시작_선점": claim, "지연_되돌리기": revert, "변경_되돌리기": revert})
                store["mails"] += subjects(done)
            return len(polled.calls)

        return store, poll, set_status

    def test_the_whole_cycle_starts_once_at_the_scheduled_time(self):
        store, poll, _ = self.cycle(approved_notice())
        self.assertEqual([poll(T - 5 * MINUTE_MS), poll(T - 1)], [0, 0])
        self.assertEqual(poll(T), 1)
        self.assertEqual((store["claims"], store["notice"]["NoticeStatus"]["Value"]), (1, "발송중"))
        self.assertEqual([poll(T + 5 * MINUTE_MS), poll(T + 10 * MINUTE_MS)], [0, 0])
        self.assertEqual((store["claims"], store["mails"]), (1, []))

    def test_a_short_outage_is_absorbed_by_the_allowed_delay(self):
        store, poll, _ = self.cycle(approved_notice())
        self.assertEqual(poll(T + 45 * MINUTE_MS), 1)
        self.assertEqual((store["claims"], store["mails"]), (1, []))

    def test_a_long_outage_sends_nothing_alerts_once_and_goes_back_to_drafting(self):
        store, poll, _ = self.cycle(approved_notice())
        self.assertEqual(poll(T + 61 * MINUTE_MS), 1)
        self.assertEqual((store["claims"], store["notice"]["NoticeStatus"]["Value"]), (0, "작성중"))
        self.assertEqual(store["mails"], ["[예약 미발송] 2026년 1차 결과 안내"])
        self.assertEqual([poll(T + 66 * MINUTE_MS), poll(T + 71 * MINUTE_MS)], [0, 0])
        self.assertEqual(len(store["mails"]), 1)

    def test_cancelling_or_stopping_a_reservation_means_it_is_never_picked_up(self):
        for status in ("작성중", "중단"):
            with self.subTest(status=status):
                store, poll, set_status = self.cycle(approved_notice())
                set_status(status)
                self.assertEqual([poll(T), poll(T + 5 * MINUTE_MS)], [0, 0])
                self.assertEqual((store["claims"], store["mails"]), (0, []))

    def test_an_edit_before_the_scheduled_time_is_caught_by_the_final_check(self):
        store, poll, _ = self.cycle(approved_notice(BodyHtml="<p>몰래 고침</p>"))
        self.assertEqual(poll(T), 1)
        self.assertEqual((store["claims"], store["notice"]["NoticeStatus"]["Value"]), (0, "작성중"))
        self.assertEqual(store["mails"], ["[발송 보류] 2026년 1차 결과 안내"])
        self.assertEqual(poll(T + 5 * MINUTE_MS), 0)


@unittest.skipUnless(NODE, "Node가 없어 scheduledSend.ts와 대조할 수 없습니다")
class SpecAgreementTests(unittest.TestCase):
    """흐름 표현식(시뮬레이터)과 실행 가능한 명세(scheduledSend.ts)에 같은 입력을 주고 같은 답이 나오는지 대조한다"""

    BEFORE = T - 3 * 60 * MINUTE_MS
    SCHEDULES = {
        "없음": None, "지금": T_ISO, "10분 전": iso_of_ms(T - 10 * MINUTE_MS), "정확히 허용 지연": iso_of_ms(T - 60 * MINUTE_MS),
        "허용 지연 1초 초과": iso_of_ms(T - 60 * MINUTE_MS - 1000), "3시간 전": iso_of_ms(T - 180 * MINUTE_MS),
        "1초 뒤": iso_of_ms(T + 1000), "5분 뒤": iso_of_ms(T + 5 * MINUTE_MS),
    }
    APPROVALS = {
        "방금": (APPROVER, iso_of_ms(T - MINUTE_MS)), "9분 59초 전": (APPROVER, iso_of_ms(T - 599_000)),
        "정확히 10분 전": (APPROVER, iso_of_ms(T - 600_000)), "3일 전": (APPROVER, iso_of_ms(T - 3 * 24 * 60 * MINUTE_MS)),
        "승인자 없음": ("", iso_of_ms(T - MINUTE_MS)), "승인 시각 없음": (APPROVER, None), "기록 없음": ("", None),
    }

    def test_the_constants_and_the_column_list_are_the_ones_the_flows_use(self):
        late, window, version, fields = run_spec([{"const": name} for name in (
            "SCHEDULE_LATE_MINUTES", "IMMEDIATE_APPROVAL_WINDOW_MINUTES", "SNAPSHOT_VERSION", "SNAPSHOT_NOTICE_FIELDS")])
        run = run_m03(approved_notice(), make_recipients(), T)
        self.assertEqual(late, run.value("허용_지연_분"))
        gate = json.dumps(load_flow("FL-M03")["properties"]["definition"]["actions"]["승인_확인"], ensure_ascii=False)
        self.assertEqual([int(n) for n in re.findall(r"addMinutes\(utcNow\(\), -(\d+)\)", gate)], [window])
        self.assertEqual(version, "v1")
        self.assertEqual(tuple(fields), SNAPSHOT_FIELDS)

    def test_the_pre_send_decision_agrees_for_every_combination(self):
        recipients = make_recipients()
        current = {name: flow_snapshot(make_notice("승인요청", ScheduledAt=sched), recipients) for name, sched in self.SCHEDULES.items()}
        cases, runs, jobs = [], [], []
        waiting = ("승인요청", "예약됨")
        for status in ALL_STATUSES:
            # 승인요청·예약됨이 아닌 상태는 다른 입력과 무관하게 조용히 끝나므로 일부 조합만 본다
            full = status in waiting
            approvals = self.APPROVALS if full else {name: self.APPROVALS[name] for name in ("방금", "기록 없음")}
            schedules = self.SCHEDULES if full else {name: self.SCHEDULES[name] for name in ("없음", "지금", "5분 뒤")}
            for a_name, (by, at) in approvals.items():
                for s_name, sched in schedules.items():
                    snapshots = (("같음", current[s_name]), ("다름", current[s_name] + "x"), ("없음", "")) if full else (("같음", current[s_name]),)
                    owners = (("있음", OWNER), ("공백", "   ")) if full else (("있음", OWNER),)
                    for k_name, approved in snapshots:
                        for r_name, recipient in owners:
                            notice = make_notice(status, ScheduledAt=sched, ApprovedBy=by, ApprovedAt=at,
                                                 ApprovedSnapshot=approved, TestRecipient=recipient)
                            runs.append(run_m03(notice, recipients, T))
                            cases.append((status, a_name, s_name, k_name, r_name))
                            jobs.append({"fn": "checkBeforeSend", "args": [{
                                "status": status, "approvedBy": by, "approvedAt": at, "scheduledAt": sched, "approvedSnapshot": approved,
                                "currentSnapshot": current[s_name], "testRecipient": recipient, "nowMs": T}]})
        checks = run_spec(jobs)
        quiet_statuses = len(ALL_STATUSES) - len(waiting)
        self.assertEqual(len(cases), len(waiting) * len(self.APPROVALS) * len(self.SCHEDULES) * 3 * 2 + quiet_statuses * 2 * 3)
        self.assertEqual(len(checks), len(cases))
        mismatches = []
        for case, run, check in zip(cases, runs, checks):
            reverted = [w["action"] for w in run.writes if w["action"] in ("지연_되돌리기", "변경_되돌리기")]
            expected, actual = verdict_outcome(check), m03_outcome(run)
            if expected != actual or bool(reverted) != check["revert"]:
                mismatches.append((case, f"명세 {expected}/되돌림 {check['revert']}", f"흐름 {actual}/되돌림 {bool(reverted)}"))
            elif check["verdict"] in ("late", "changed") and check["reason"] not in run.mails[-1]["body"]:
                mismatches.append((case, "알림 문장", run.mails[-1]["body"]))
        self.assertEqual(mismatches[:10], [], f"어긋난 조합 {len(mismatches)}건 / 전체 {len(cases)}건")

    def test_the_mode_the_headline_and_the_branch_agree_at_request_time(self):
        count = 3
        cases = (
            ("없음", T, None), ("빈 문자열", T, ""), ("이미 지남", T, iso_of_ms(T - 60 * MINUTE_MS)), ("정확히 지금", T, T_ISO),
            ("1초 뒤", T, iso_of_ms(T + 1000)), ("3시간 뒤", self.BEFORE, T_ISO), ("날짜가 넘어감", T, ROLLOVER_ISO),
        )
        runs = [run_m02(now, scheduled=scheduled, count=count) for _, now, scheduled in cases]
        jobs = []
        for (_, now, scheduled), run in zip(cases, runs):
            mode = run.value("발송_방식")
            jobs += [{"fn": "modeAt", "args": [scheduled, now]}, {"fn": "approvalHeadline", "args": [mode, scheduled, count]},
                     {"fn": "approvalFooter", "args": [mode]}, {"fn": "afterApproval", "args": [mode]}]
        answers = run_spec(jobs)
        for index, ((label, _, _), run) in enumerate(zip(cases, runs)):
            mode_ts, headline, footer, after = answers[4 * index:4 * index + 4]
            with self.subTest(case=label):
                self.assertEqual(mode_ts, run.value("발송_방식"))
                self.assertEqual(headline, run.value("승인_첫줄"))
                self.assertTrue(run.value("승인_끝줄").endswith(footer))
                self.assertEqual(after["startNow"], bool(run.calls))
                booked = run.effects("write", "예약_기록")
                self.assertEqual(after["status"] == "예약됨", bool(booked))
                if booked:
                    self.assertEqual(booked[0]["body"]["NoticeStatus"], after["status"])

    def test_the_approval_acceptance_agrees_for_every_status_and_change(self):
        statuses = ("승인요청", "중단", "작성중", "예약됨", "발송중")
        changes = [("변경 없음", {}, None)] + list(ApprovalSimulationTests.CHANGES)
        setups = (("즉시", T, None), ("예약", self.BEFORE, T_ISO))
        cases, runs, jobs = [], [], []
        for status in statuses:
            for c_name, change, recipients_after in changes:
                for m_name, now, scheduled in setups:
                    run = run_m02(now, scheduled=scheduled, changes=change, recipients_after=recipients_after, status_after=status)
                    runs.append(run)
                    cases.append((status, c_name, m_name))
                    jobs.append({"fn": "judgeApproval", "args": [{
                        "statusNow": status, "snapshotAtRequest": run.value("스냅샷_계산"), "snapshotAtApproval": run.value("스냅샷_재계산")}]})
        for case, run, verdict in zip(cases, runs, run_spec(jobs)):
            with self.subTest(case=case):
                if run.ran("승인정보_기록") or run.ran("예약_기록"):
                    seen = "accepted"
                elif run.ran("승인무효_되돌리기"):
                    seen = "void"
                elif run.ran("승인보류_메일"):
                    seen = "held"
                else:
                    seen = "none"
                wanted = "accepted" if verdict["accepted"] else ("void" if verdict["revert"] else "held")
                self.assertEqual(seen, wanted)
                if wanted == "held":
                    self.assertIn(f"「{case[0]}」", run.mails[-1]["body"])
                if wanted == "void":
                    self.assertIn(verdict["reason"].split(". ")[0], run.mails[-1]["body"])

    def test_the_due_filter_agrees(self):
        values = [None, "", iso_of_ms(T - 180 * MINUTE_MS), iso_of_ms(T - 1000), T_ISO, iso_of_ms(T + 1000),
                  iso_of_ms(T + 5 * MINUTE_MS), iso_of_ms(T + 24 * 60 * MINUTE_MS)]
        due = run_spec([{"fn": "isDue", "args": [value, T]} for value in values])
        rows = [PollingSimulationTests.row(i + 1, value) for i, value in enumerate(values)]
        self.assertEqual([c["body"]["number"] for c in run_m04(rows).calls], [i + 1 for i, flag in enumerate(due) if flag])

    def test_the_minutes_late_in_the_alert_agree(self):
        scheduled = [iso_of_ms(T - seconds * 1000) for seconds in (61 * 60, 90 * 60 + 30, 3 * 3600, 3601, 24 * 3600 + 59)]
        minutes = run_spec([{"fn": "lateMinutesOf", "args": [value, T]} for value in scheduled])
        for value, expected in zip(scheduled, minutes):
            with self.subTest(scheduled=value):
                run = run_m03(approved_notice(scheduled=value), make_recipients(), T)
                found = re.search(r"예약 시각을 (\d+)분 넘겨", run.mails[-1]["body"])
                self.assertIsNotNone(found)
                self.assertEqual(int(found.group(1)), expected)

    def test_the_snapshot_text_agrees_with_the_written_format_and_the_flows(self):
        odd_body = '<p>"따옴표" \\ 역슬래시\n줄바꿈\t탭 & 😀 {{Name}}</p>'
        cases = (
            ("기본", make_notice("검증완료"), make_recipients()),
            ("예약 시각 있음", make_notice("검증완료", ScheduledAt=ROLLOVER_ISO), make_recipients()),
            ("대상자 없음", make_notice("검증완료", ScheduledAt=T_ISO), []),
            ("특수문자", make_notice("검증완료", BodyHtml=odd_body, Label3="기타", Format3="{v}%", MailSubject="[기술인증] \"{{Name}}\""), make_recipients()),
        )
        built = run_spec([{"fn": "buildSnapshot", "args": [notice, recipients]} for _, notice, recipients in cases])
        for (label, notice, recipients), text in zip(cases, built):
            with self.subTest(case=label):
                self.assertEqual(text, spec_snapshot(notice, recipients))
                self.assertEqual(text, flow_snapshot(notice, recipients))


if __name__ == "__main__":
    unittest.main()
