"""워크플로 정의(Compose·Select·Http·Response, 한 줄 실행)를 로컬에서 흉내 내는 작은 실행기.
cos_api_flow.py 가 만든 식이 실제로 어떤 요청 본문을 만드는지 배포 전에 확인하는 용도다.
Http 는 실제로 부르지 않고 http_mock(본문) 함수의 반환값을 응답으로 쓴다."""
import json
import re

ALL = ["Succeeded", "Failed", "TimedOut", "Skipped"]


class ExprError(Exception):
    pass


_TOK = re.compile(r"\s*(?:(\d+\.\d+|\d+)|('(?:[^']|'')*')|([A-Za-z_][A-Za-z0-9_]*)|(\?\[|[()\[\],]))")


def _tokens(s):
    pos, out = 0, []
    while pos < len(s):
        if s[pos:].strip() == "":
            break
        m = _TOK.match(s, pos)
        if not m:
            raise ExprError(f"토큰 오류: {s[pos:pos + 20]!r}")
        num, st, ident, sym = m.groups()
        if num:
            out.append(("num", float(num) if "." in num else int(num)))
        elif st:
            out.append(("str", st[1:-1].replace("''", "'")))
        elif ident:
            out.append(("id", ident))
        else:
            out.append(("sym", sym))
        pos = m.end()
    return out


def _str(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "True" if v else "False"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    return str(v)


def _empty(v):
    return v is None or (isinstance(v, (str, list, dict)) and len(v) == 0)


def _int(v):
    try:
        return int(str(v).strip()) if not isinstance(v, (int, float)) or isinstance(v, bool) else int(v)
    except ValueError:
        raise ExprError(f"int() 변환 실패: {v!r}")


def _json(v):
    if isinstance(v, (dict, list)):
        return v
    try:
        return json.loads(v)
    except Exception:
        raise ExprError(f"json() 변환 실패: {str(v)[:40]!r}")


def _set(o, k, v):
    if not isinstance(o, dict):
        raise ExprError("setProperty 대상이 객체가 아님")
    o = dict(o)
    o[k] = v
    return o


def _substring(s, i, n=None):
    if i < 0 or (n is not None and (n < 0 or i + n > len(s))):
        raise ExprError("substring 범위 오류")
    return s[i:] if n is None else s[i:i + n]


def _need(v, what):
    if v is None:
        raise ExprError(f"{what}: null")
    return v


def _cmp(a, b):
    if a is None or b is None:
        raise ExprError("비교 대상이 null")
    return a, b


FUNCS = {
    "string": lambda v: _str(v),
    "trim": lambda v: _need(v, "trim").strip() if isinstance(v, str) else _need(None, "trim(문자열 아님)"),
    "coalesce": lambda *a: next((x for x in a if x is not None), None),
    "take": lambda c, n: c[:max(0, _int(n))],
    "skip": lambda c, n: c[max(0, _int(n)):],
    "replace": lambda s, a, b: str(s).replace(a, b),
    "concat": lambda *a: "".join(_str(x) for x in a),
    "equals": lambda a, b: (type(a) is bool) == (type(b) is bool) and a == b,
    "empty": _empty,
    "not": lambda v: not v,
    "and": lambda *a: all(a),
    "or": lambda *a: any(a),
    "contains": lambda c, v: (v in c) if c is not None else False,
    "split": lambda s, d: str(s).split(d),
    "join": lambda a, d: d.join(_str(x) for x in a),
    "length": lambda c: len(c),
    "sub": lambda a, b: a - b,
    "add": lambda a, b: a + b,
    "min": lambda *a: min(a),
    "greater": lambda a, b: (lambda x, y: x > y)(*_cmp(a, b)),
    "int": _int,
    "first": lambda c: c[0] if c else None,
    "toUpper": lambda s: str(s).upper(),
    "toLower": lambda s: str(s).lower(),
    "createArray": lambda *a: list(a),
    "json": _json,
    "setProperty": _set,
    "indexOf": lambda s, t: str(s).find(t),
    "lastIndexOf": lambda s, t: str(s).rfind(t),
    "substring": _substring,
    "if": lambda c, a, b: a if c else b,
}


class Run:
    def __init__(self, definition, trigger_body, http_mock):
        self.d = definition
        self.trigger_body = trigger_body
        self.http_mock = http_mock
        self.results = {}
        self.item = None
        self.http_calls = []

    # ---- 식 평가 ----
    def _parse(self, toks, i):
        kind, val = toks[i]
        if kind == "num" or kind == "str":
            v, i = val, i + 1
        elif kind == "id":
            if val in ("true", "false", "null"):
                v, i = {"true": True, "false": False, "null": None}[val], i + 1
            else:
                name = val
                if toks[i + 1] != ("sym", "("):
                    raise ExprError(f"함수 호출이 아님: {name}")
                i += 2
                args = []
                if toks[i] != ("sym", ")"):
                    while True:
                        a, i = self._parse(toks, i)
                        args.append(a)
                        if toks[i] == ("sym", ","):
                            i += 1
                            continue
                        break
                if toks[i] != ("sym", ")"):
                    raise ExprError(f"닫는 괄호 없음: {name}")
                i += 1
                v = self._call(name, args)
        else:
            raise ExprError(f"예상치 못한 토큰: {val}")
        while i < len(toks) and toks[i] in (("sym", "?["), ("sym", "[")):
            safe = toks[i][1] == "?["
            k, i = self._parse(toks, i + 1)
            if toks[i] != ("sym", "]"):
                raise ExprError("] 없음")
            i += 1
            if v is None:
                if not safe:
                    raise ExprError(f"null 에서 [{k!r}] 접근")
                continue
            if isinstance(v, dict):
                if k not in v and not safe:
                    raise ExprError(f"속성 없음: {k}")
                v = v.get(k)
            elif isinstance(v, list):
                v = v[k] if isinstance(k, int) and k < len(v) else None
            else:
                raise ExprError(f"{type(v).__name__} 에서 [{k!r}] 접근")
        return v, i

    def _call(self, name, args):
        if name == "triggerBody":
            return self.trigger_body
        if name == "item":
            return self.item
        if name in ("outputs", "body", "actions"):
            r = self.results.get(args[0])
            if r is None:
                raise ExprError(f"없는 action: {args[0]}")
            if name == "actions":
                return {"status": r["status"], "outputs": r.get("outputs"), "error": r.get("error")}
            if r["status"] != "Succeeded" and r.get("outputs") is None:
                raise ExprError(f"{name}('{args[0]}') : 상태 {r['status']}")
            o = r.get("outputs")
            return o.get("body") if name == "body" and isinstance(o, dict) and "body" in o else o
        if name not in FUNCS:
            raise ExprError(f"모르는 함수: {name}")
        return FUNCS[name](*args)

    def expr(self, s):
        toks = _tokens(s)
        v, i = self._parse(toks, 0)
        if i != len(toks):
            raise ExprError(f"식 끝에 남은 토큰: {toks[i:]}")
        return v

    def value(self, v):
        if isinstance(v, dict):
            return {k: self.value(x) for k, x in v.items()}
        if isinstance(v, list):
            return [self.value(x) for x in v]
        if isinstance(v, str):
            if v.startswith("@") and not v.startswith("@{") and not v.startswith("@@"):
                return self.expr(v[1:])
            if "@{" in v:
                out, pos = [], 0
                for m in re.finditer(r"@\{", v):
                    if m.start() < pos:
                        continue
                    out.append(v[pos:m.start()])
                    depth, j = 1, m.end()
                    while depth:
                        c = v[j]
                        if c == "'":
                            j = v.index("'", j + 1)
                            while v[j + 1:j + 2] == "'":
                                j = v.index("'", j + 2)
                        elif c == "{":
                            depth += 1
                        elif c == "}":
                            depth -= 1
                        j += 1
                    out.append(_str(self.expr(v[m.end():j - 1])))
                    pos = j
                out.append(v[pos:])
                return "".join(out)
        return v

    # ---- 실행 ----
    def run(self):
        acts = self.d["actions"]
        pending = list(acts)
        while pending:
            progressed = False
            for name in list(pending):
                ra = acts[name].get("runAfter") or {}
                if any(p not in self.results for p in ra):
                    continue
                pending.remove(name)
                progressed = True
                if not all(self.results[p]["status"] in st for p, st in ra.items()):
                    self.results[name] = {"status": "Skipped"}
                    continue
                self._exec(name, acts[name])
            if not progressed:
                raise SystemExit(f"runAfter 순환 또는 없는 선행 action: {pending}")
        return self.results

    def _exec(self, name, a):
        try:
            t = a["type"]
            if t == "Compose":
                out = self.value(a["inputs"])
            elif t == "Select":
                src = self.value(a["inputs"]["from"])
                rows = []
                for it in src:
                    self.item = it
                    rows.append(self.value(a["inputs"]["select"]))
                self.item = None
                out = {"body": rows}
            elif t == "Http":
                inp = self.value(a["inputs"])
                self.http_calls.append(inp)
                status, body = self.http_mock(inp)
                out = {"statusCode": status, "body": body}
                if status >= 400:
                    self.results[name] = {"status": "Failed", "outputs": out}
                    return
            elif t == "Response":
                out = {"body": self.value(a["inputs"]["body"])}
            else:
                raise ExprError(f"지원하지 않는 type {t}")
            self.results[name] = {"status": "Succeeded", "outputs": out}
        except ExprError as e:
            self.results[name] = {"status": "Failed", "error": {"code": "InvalidTemplate", "message": str(e)}}
        except (TypeError, ValueError, KeyError, IndexError, AttributeError) as e:
            self.results[name] = {"status": "Failed",
                                  "error": {"code": "InvalidTemplate", "message": f"{type(e).__name__}: {e}"}}
