"""인사 파일의 표기를 표준 이름으로 맞추는 별칭표(backend/name_aliases.json)를 읽고 적용한다.

변환기(convert_real_inputs.py)가 쓴다. 두 가지를 맞춘다.
- 「신청분야」 절: 인사 파일의 「26년 신청 분야」 표기 → 표준 분야 이름 27개(standard_names.py). 표준 이름은 여기서 가져오므로 JSON에는
  표준 이름과 다른 표기(별칭)만 적는다. 대소문자 · 띄어쓰기 · 전각 문자만 다른 표기는 별칭 없이도 같은 이름으로 본다.
- 「자격증」 절: 인사 파일의 자격증 이름 → 기준 정보 통합파일 가점표(직무별 가점자격증)의 표기. 대소문자 · 공백 · 하이픈 · 밑줄 · 마침표
  차이는 적지 않아도 무시하고, 그 밖의 표기 차이는 「별칭」 묶음으로, 가점표에 구체 이름이 없는 분야는 「패턴」으로,
  가점표 분야 칸의 약칭이나 한 분야가 둘로 나뉜 표기는 「가점표 분야」로 맞춘다.
운영자가 JSON을 직접 고칠 수 있도록, 잘못 적으면 무엇을 고칠지 알려 주고 변환을 멈춘다.
이 모듈은 파이썬 3.9에서도 읽히는 문법만 쓴다.
"""
import json
import re
import unicodedata
from pathlib import Path

import standard_names as std

ALIAS_FILE = Path(__file__).resolve().parent / "name_aliases.json"
NOTE_KEY = "설명"
FIELD_SECTION = "신청분야"
CERT_SECTION = "자격증"
SECTIONS = (FIELD_SECTION, CERT_SECTION)
CERT_GROUPS = "별칭"
CERT_PATTERNS = "패턴"
CERT_LABELS = "가점표 분야"
CERT_KEYS = (CERT_GROUPS, CERT_PATTERNS, CERT_LABELS)
PATTERN_FIELD = "분야"
PATTERN_WORDS = "단어"
# 앱의 공지 분야 이름(가점표 분야 칸이 가리키는 이름). 표준 분야 이름 27개가 이 15개 가운데 하나에 속한다
NOTICE_FIELDS = tuple(dict.fromkeys(std.NOTICE_OF.values()))

# CertificateMatcher.resolve가 알려 주는 방법
AS_SPELLED = "표기"
BY_ALIAS = "별칭"
BY_PATTERN = "패턴"


class AliasFileError(ValueError):
    """별칭표 파일을 읽을 수 없거나 내용이 규칙에 맞지 않는다. 메시지에 고칠 곳이 적혀 있다."""


def field_key(value):
    """분야 표기를 견주는 키: 호환 정규화(NFKC) 뒤 모든 공백을 없애고 대소문자를 가리지 않는다."""
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value))).casefold()


_IGNORED_IN_CERTIFICATE = re.compile(r"[\s_.\-\u2010-\u2015\u2212]+")
_NUMBERED = re.compile(r"\d+[\s.)]*(?P<rest>\S.*)")
_TRAILING_NOTE = re.compile(r"\s*\([^)]*\)\s*$")


def cert_key(value):
    """자격증 이름을 견주는 키: 호환 정규화(NFKC) 뒤 공백 · 밑줄 · 마침표 · 하이픈(여러 모양)을 없애고 대소문자를 가리지 않는다.
    그 밖의 기호는 남겨 둔다(C#과 C++이 같아지지 않게)."""
    return _IGNORED_IN_CERTIFICATE.sub("", unicodedata.normalize("NFKC", str(value))).casefold()


def is_subheading(token, label):
    """가점표 칸의 「1 .QA」 · 「2. QA (DevOps)」처럼 번호가 붙은 분야 이름(뒤에 괄호 설명이 붙을 수 있다)은 자격증이 아닌 소제목이다."""
    found = _NUMBERED.fullmatch(unicodedata.normalize("NFKC", token).strip())
    if found is None:
        return False
    rest = found.group("rest")
    return (cert_key(rest) == cert_key(label)
            or cert_key(_TRAILING_NOTE.sub("", rest)) == cert_key(_TRAILING_NOTE.sub("", label)))


def _squeeze(value):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", str(value))).strip().casefold()


def _word_pattern(words):
    """낱말 가운데 하나가 영문 · 숫자로 이어지지 않은 채 이름 안에 들어 있는지 보는 식. 대소문자는 가리지 않는다.
    SAP는 「SAP 인증」 · 「SAP인증」에는 맞고 「SAPIENS」에는 맞지 않는다."""
    return re.compile(r"(?<![0-9a-z])(?:{})(?![0-9a-z])".format("|".join(re.escape(_squeeze(word)) for word in words)))


def _field_table(fields, label):
    """키 → 표준 분야 이름. 표준 이름 27개(자기 자신)에 별칭을 더하고, 한 표기가 두 분야를 가리키면 AliasFileError."""
    table = {field_key(name): name for name, _notice in std.STD_FIELDS}
    for standard, names in fields.items():
        for name in names:
            key = field_key(name)
            owner = table.get(key)
            if owner is not None and owner != standard:
                raise AliasFileError("{}: 「{}」의 별칭 「{}」는 「{}」의 표기이기도 합니다. 한 표기는 한 분야만 가리켜야 합니다.".format(
                    label, standard, name, owner))
            table[key] = standard
    return table


def _group_table(groups, label):
    """키 → 같은 자격증 묶음의 모든 키. 한 표기가 두 묶음에 걸치면 AliasFileError."""
    table, owner = {}, {}
    for number, group in enumerate(groups):
        members = frozenset(cert_key(name) for name in group)
        for name in group:
            key = cert_key(name)
            if owner.get(key, number) != number:
                raise AliasFileError("{}: 「{}」의 「{}」에서 「{}」가 두 묶음({} / {})에 모두 있습니다. 한 표기는 한 묶음에만 적습니다.".format(
                    label, CERT_SECTION, CERT_GROUPS, name, " = ".join(groups[owner[key]]), " = ".join(group)))
            owner[key] = number
            table[key] = members
    return table


def _label_table(labels, label):
    """키 → 앱의 공지 분야 이름. 공지 분야 이름 15개(자기 자신)에 가점표 분야 칸의 표기를 더하고, 한 표기가 두 분야를 가리키면 AliasFileError."""
    table = {cert_key(name): name for name in NOTICE_FIELDS}
    for notice, names in labels.items():
        for name in names:
            key = cert_key(name)
            owner = table.get(key)
            if owner is not None and owner != notice:
                raise AliasFileError("{}: 「{}」의 「{}」에서 「{}」의 표기 「{}」는 「{}」의 표기이기도 합니다. 한 표기는 한 분야만 가리켜야 합니다.".format(
                    label, CERT_SECTION, CERT_LABELS, notice, name, owner))
            table[key] = notice
    return table


def _pattern_table(patterns):
    """앱의 공지 분야 이름 → 낱말 식. 같은 분야의 패턴 항목이 여럿이면 낱말을 합친다."""
    words = {}
    for item in patterns:
        words.setdefault(item[PATTERN_FIELD], []).extend(item[PATTERN_WORDS])
    return {notice: _word_pattern(found) for notice, found in words.items()}


class Aliases:
    """읽어 둔 별칭표(파일에 적힌 그대로). source는 파일 이름이다.

    fields: {표준 분야 이름: [별칭…]} (신청분야 절)
    groups: [[같은 자격증의 표기…], …] (자격증 절의 별칭)
    patterns: [{"분야": 공지 분야 이름, "단어": [낱말…]}, …] (자격증 절의 패턴)
    labels: {공지 분야 이름: [가점표 분야 칸의 표기…]} (자격증 절의 가점표 분야)
    """

    def __init__(self, fields=None, source="name_aliases.json", groups=None, patterns=None, labels=None):
        self.fields = {standard: list(names) for standard, names in (fields or {}).items()}
        self.source = source
        self.groups = [list(group) for group in (groups or [])]
        self.patterns = [{PATTERN_FIELD: item[PATTERN_FIELD], PATTERN_WORDS: list(item[PATTERN_WORDS])} for item in (patterns or [])]
        self.labels = {notice: list(names) for notice, names in (labels or {}).items()}
        self._field_names = _field_table(self.fields, source)
        self._group_keys = _group_table(self.groups, source)
        _label_table(self.labels, source)
        self._patterns = _pattern_table(self.patterns)

    def field_name(self, value):
        """인사 파일의 신청분야 표기 → 표준 분야 이름. 표준 이름(대소문자·띄어쓰기 무시)이거나 별칭이면 그 이름, 아니면 None."""
        return self._field_names.get(field_key(value))

    def group_keys(self, key):
        """cert_key가 key인 자격증과 같은 자격증으로 적힌 표기들의 cert_key (묶음에 없으면 빈 집합)."""
        return self._group_keys.get(key, frozenset())

    def pattern_for(self, notice):
        """공지 분야의 낱말 식. 패턴이 없으면 None."""
        return self._patterns.get(notice)

    def recognized_names(self, table, notice):
        """가점표({분야 칸: [자격증…]}, 파일 차례)에서 공지 분야 notice의 인정 자격증을 모은다 → (이름 목록, 분야 칸을 찾았는가).

        분야 칸이 공지 분야 이름이거나 「가점표 분야」에 적힌 표기이면 그 분야의 것으로 합친다(대소문자 · 공백 무시).
        「1 .QA」 같은 소제목은 자격증이 아니므로 뺀다. 같은 이름은 한 번만 넣는다."""
        wanted = {cert_key(notice)} | {cert_key(name) for name in self.labels.get(notice, [])}
        names, found = [], False
        for label, items in table.items():
            if cert_key(label) not in wanted:
                continue
            found = True
            for item in items:
                if item not in names and not is_subheading(item, label):
                    names.append(item)
        return names, found

    def matcher(self, names, notice):
        return CertificateMatcher(self, names, notice)


class CertificateMatcher:
    """한 차수의 인정 자격증 목록(가점표 차례)을 기준으로, 사람이 가진 자격증 이름을 가점표의 표기에 맞춘다."""

    def __init__(self, aliases, names, notice):
        self.names = list(names)
        self._exact = set(self.names)
        self._by_key = {}
        for name in self.names:
            self._by_key.setdefault(cert_key(name), name)
        self._aliases = aliases
        self._pattern = aliases.pattern_for(notice)

    def resolve(self, name):
        """보유 자격증 이름 → (최종 이름, 방법).

        방법: None = 이름 그대로(이미 가점표 표기이거나 이 분야의 인정 자격증과 관계없다), AS_SPELLED = 공백 · 하이픈 · 대소문자만 달라
        가점표 표기로, BY_ALIAS = 별칭표에 같은 자격증으로 적혀 있어 가점표 표기로, BY_PATTERN = 패턴에 맞아 이름은 그대로 두고
        인정 목록에 더한다. 가점표 표기가 여럿이면 가점표에서 앞선 것을 쓴다."""
        if name in self._exact:
            return name, None
        key = cert_key(name)
        if key in self._by_key:
            return self._by_key[key], AS_SPELLED
        same = self._aliases.group_keys(key)
        for table_name in self.names:
            if cert_key(table_name) in same:
                return table_name, BY_ALIAS
        if self._pattern is not None and self._pattern.search(_squeeze(name)):
            return name, BY_PATTERN
        return name, None


def _strings(value, where, example='["SW(SE)(Web 개발)"]', key=field_key):
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise AliasFileError("{}: 값은 글자 목록이어야 합니다 (예: {}).".format(where, example))
    if any(not key(item) for item in value):
        raise AliasFileError("{}: 빈 별칭이 있습니다.".format(where))
    return value


def _parse_certificates(section, source):
    """「자격증」 절 → (묶음 목록, 패턴 목록, 가점표 분야 표기). 모양이 맞지 않으면 어디를 고칠지 적은 AliasFileError."""
    where = "{}: 「{}」".format(source, CERT_SECTION)
    if not isinstance(section, dict):
        raise AliasFileError('{}는 {{"{}": […], "{}": […], "{}": {{…}}}} 꼴이어야 합니다.'.format(where, *CERT_KEYS))
    unknown = [key for key in section if key not in CERT_KEYS]
    if unknown:
        raise AliasFileError("{}에 알 수 없는 항목 「{}」가 있습니다. 쓸 수 있는 항목: {}.".format(
            where, "」, 「".join(unknown), ", ".join(CERT_KEYS)))
    groups = section.get(CERT_GROUPS, [])
    if not isinstance(groups, list):
        raise AliasFileError('{}의 「{}」는 [["PCCP 3", "PCCP Lv.3"], …] 꼴(같은 자격증의 표기를 묶은 목록)이어야 합니다.'.format(where, CERT_GROUPS))
    for number, group in enumerate(groups, 1):
        spot = "{}의 「{}」 {}번째 묶음".format(where, CERT_GROUPS, number)
        _strings(group, spot, '["PCCP 3", "PCCP Lv.3"]', cert_key)
        if len(group) < 2:
            raise AliasFileError('{}에는 같은 자격증의 표기를 둘 이상 적습니다 (예: ["PCCP 3", "PCCP Lv.3"]).'.format(spot))
    patterns = section.get(CERT_PATTERNS, [])
    if not isinstance(patterns, list):
        raise AliasFileError('{}의 「{}」는 [{{"{}": "ERP", "{}": ["SAP"]}}, …] 꼴이어야 합니다.'.format(where, CERT_PATTERNS, PATTERN_FIELD, PATTERN_WORDS))
    for number, item in enumerate(patterns, 1):
        spot = "{}의 「{}」 {}번째 항목".format(where, CERT_PATTERNS, number)
        if not isinstance(item, dict) or set(item) != {PATTERN_FIELD, PATTERN_WORDS}:
            raise AliasFileError('{}은 {{"{}": "ERP", "{}": ["SAP"]}} 꼴이어야 합니다.'.format(spot, PATTERN_FIELD, PATTERN_WORDS))
        if item[PATTERN_FIELD] not in NOTICE_FIELDS:
            raise AliasFileError("{}의 「{}」 「{}」는 앱의 공지 분야 이름이 아닙니다. 쓸 수 있는 이름: {}.".format(
                spot, PATTERN_FIELD, item[PATTERN_FIELD], ", ".join(NOTICE_FIELDS)))
        words = _strings(item[PATTERN_WORDS], "{}의 「{}」".format(spot, PATTERN_WORDS), '["SAP"]', cert_key)
        if not words:
            raise AliasFileError('{}의 「{}」에는 낱말을 하나 이상 적습니다 (예: ["SAP"]).'.format(spot, PATTERN_WORDS))
    labels = section.get(CERT_LABELS, {})
    if not isinstance(labels, dict):
        raise AliasFileError('{}의 「{}」는 {{"QA": ["QA(DevOps)"], …}} 꼴(앱의 공지 분야 이름: 가점표 분야 칸에 적힌 표기들)이어야 합니다.'.format(where, CERT_LABELS))
    for notice, names in labels.items():
        if notice not in NOTICE_FIELDS:
            raise AliasFileError("{}의 「{}」 「{}」는 앱의 공지 분야 이름이 아닙니다. 쓸 수 있는 이름: {}.".format(
                where, CERT_LABELS, notice, ", ".join(NOTICE_FIELDS)))
        _strings(names, "{}의 「{}」의 「{}」".format(where, CERT_LABELS, notice), '["SEC"]', cert_key)
    return groups, patterns, labels


def parse(data, source="name_aliases.json"):
    """JSON에서 읽은 값 → Aliases. 모양이 맞지 않으면 어디를 고칠지 적은 AliasFileError."""
    if not isinstance(data, dict):
        raise AliasFileError("{}: 맨 바깥은 {{ … }} 꼴이어야 합니다.".format(source))
    unknown = [key for key in data if key != NOTE_KEY and key not in SECTIONS]
    if unknown:
        raise AliasFileError("{}: 알 수 없는 항목 「{}」가 있습니다. 쓸 수 있는 항목: {}.".format(
            source, "」, 「".join(unknown), ", ".join((NOTE_KEY,) + SECTIONS)))
    fields = data.get(FIELD_SECTION, {})
    if not isinstance(fields, dict):
        raise AliasFileError('{}: 「{}」는 {{"표준 분야 이름": ["별칭", …]}} 꼴이어야 합니다.'.format(source, FIELD_SECTION))
    for standard, names in fields.items():
        if standard not in std.NOTICE_OF:
            raise AliasFileError("{}: 「{}」의 「{}」는 표준 분야 이름이 아닙니다. 표준 분야 이름 {}개 중 하나(예: SW(WEB))를 적습니다.".format(
                source, FIELD_SECTION, standard, len(std.STD_FIELDS)))
        _strings(names, "{}: 「{}」의 「{}」".format(source, FIELD_SECTION, standard))
    groups, patterns, labels = _parse_certificates(data.get(CERT_SECTION, {}), source)
    return Aliases(fields, source, groups, patterns, labels)


def load(path=None):
    """별칭표 파일을 읽는다. 경로를 주지 않으면 backend/name_aliases.json."""
    label = Path(path).name if path else "backend/" + ALIAS_FILE.name
    path = Path(path) if path else ALIAS_FILE
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        raise AliasFileError("별칭표 파일을 찾지 못했습니다 ({}). 저장소의 backend 폴더에 {}이 있어야 합니다.".format(path, ALIAS_FILE.name)) from None
    except UnicodeDecodeError:
        raise AliasFileError("{}: UTF-8 글자 모양이 아닙니다. 메모장에서 「UTF-8」로 저장합니다.".format(label)) from None
    except OSError as error:
        raise AliasFileError("{}: 파일을 읽지 못했습니다 ({}).".format(label, error.strerror or type(error).__name__)) from None
    except json.JSONDecodeError as error:
        raise AliasFileError("{}: JSON 문법이 틀렸습니다 ({}줄 {}번째 글자, {}). 쉼표(,) · 따옴표(\") · 괄호를 확인합니다.".format(
            label, error.lineno, error.colno, error.msg)) from None
    return parse(data, label)
