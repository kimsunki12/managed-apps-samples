"""Validate actual AI drafts against per-person, per-skill question evidence."""

import argparse
import copy
import json
import math
import re
import sys
from decimal import Decimal
from pathlib import Path


class DiagnosticError(ValueError):
    pass


def check(condition, message):
    if not condition:
        raise DiagnosticError(message)


# 진단 문장 점검(Contoso 진단문장_가이드_최종.xlsx). src/data/reviewPolicy.ts와 같은 규칙·코드이며 항상 함께 고친다.
# 글자 수는 `**`를 뺀 뒤 앞뒤 공백을 자르고 코드포인트로 센다. 문장은 종결 부호 뒤 공백 또는 끝에서 끊는다(4.4는 문장 끝이 아니다).
# 문장당 글자 한도는 강제하지 않는다(docs/진단문장_규칙.md). 위반은 배치를 멈추지 않고 해당 응시자만 검수 대상으로 올린다.
SENTENCE_END = re.compile(r"""[.!?…．！？。]+[)\]"'”’」』]*(?![^ \t\r\n\u00a0\u3000])""")
SPAN = re.compile(r"\*\*([^*]+)\*\*")
DIGIT = re.compile(r"[0-9０-９]")
SKILL_NUMBER = re.compile(r"[%％]|퍼센트|[0-9０-９]+\s*/\s*[0-9０-９]+|[0-9０-９]+(?:\.[0-9０-９]+)?점")
GRADE_LABEL = re.compile(r"무등급|(?:Basic|Advanced|Expert) 등급")
BEYOND_EXPERT = re.compile(r"Tech\s*Master|테크\s*마스터|전문\s*위원|(?:Master|마스터)\s*등급", re.IGNORECASE)
COMPARISON = re.compile(r"상위\s*[0-9０-９]|하위\s*[0-9０-９]|백분위|다른\s*응시자|전체\s*평균|평균보다|평균\s*(?:대비|이상|이하)|(?<!우선)순위|등수|상대\s*평가|상위권(?!한)|하위권(?!한)|https?://")
# 금지어가 다른 낱말의 일부로만 맞는 전문 용어는 뺀다: 자격증명(credential)·자가점검/추가점검·추가산출/부가산출·연산식·상위권한/하위권한.
# TS reviewPolicy.ts와 같은 식이다(docs/진단문장_규칙.md).
INTERPRETATION = re.compile(r"바이브|vibe\s*coding|자격증(?!명)|가점(?!검)|(?<![추부])가산|실무\s*역량[^\n\r\u2028\u2029]{0,8}확인", re.IGNORECASE)
FORBIDDEN_CONTENT = re.compile(r"난이도|교육\s*과정|강좌|\[예비\]|예비\s*문항|(?<!연)산식")
# 직급 Target 문장 점검. 직급 Target 등급(targetGrade·targetAchieved)은 처리가 계산해 candidate에 싣고, 성장 가이드는 그 값과 어긋나게 쓸 수 없다.
# 같은 절(쉼표·종결 부호 앞) 안에서 「Target」을 말하며 달성·미달·눈앞이라고 분명히 쓴 경우만 본다. 멀쩡한 응시자가 검수 대상이 되지 않도록 애매한 표현은 넘긴다.
TARGET_ACHIEVED_CLAIM = re.compile(r"(?:Target|타겟|타깃)[^.!?,，\n]{0,20}?(?:(?:달성|충족)(?:하셨|하였|했|하고\s*계|하여\s*계|되었|되셨|된\s*상태)|넘어서(?:셨|었|고\s*계)|넘으셨)", re.IGNORECASE)
TARGET_MISSED_CLAIM = re.compile(r"(?:Target|타겟|타깃)[^.!?,，\n]{0,20}?(?:미달성|(?:달성|충족)하지\s*(?:못|않))", re.IGNORECASE)
TARGET_NEAR_CLAIM = re.compile(r"(?:Target|타겟|타깃)[^.!?,，\n]{0,25}?(?:눈앞|앞두)", re.IGNORECASE)
# 달성한 응시자: 「눈앞」·「앞두」가 Target 표현(Target 등급 · Target 등급인 ○○ · Target 등급 달성)에 바로 붙은 경우만 어긋남으로 본다.
# 달성하지 못한 응시자용 TARGET_NEAR_CLAIM(25자 안)을 그대로 쓰면 「Target 등급을 이미 달성하셨고 Expert 등급을 눈앞에」 같은 멀쩡한 문장도 걸린다.
TARGET_NEAR_AFTER_ACHIEVED = re.compile(
    r"(?:Target|타겟|타깃)(?:\s{0,3}등급(?:\s{0,3}(?:인|은|이)\s{0,3}(?:무등급|(?:Basic|Advanced|Expert)(?![A-Za-z])(?:\s{0,3}등급)?))?)?"
    r"(?:\s{0,3}달성)?\s{0,3}(?:을|를|은|는|이|가)?\s{0,3}(?:눈앞|앞두)", re.IGNORECASE)
# 「Target 등급인·은·이 ○○」에 적은 등급 이름. 후보의 targetGrade와 다르면 달성 여부와 상관없이 어긋남이다.
TARGET_NAMED_GRADE = re.compile(r"(?:Target|타겟|타깃)\s{0,3}등급\s{0,3}(?:인|은|이)\s{0,3}(무등급|Basic|Advanced|Expert)(?![A-Za-z])", re.IGNORECASE)
GRADE_NAMES = ("무등급", "basic", "advanced", "expert")
FORBIDDEN_WORDS = ("미흡", "부족", "취약", "못함", "실패")
EXPERT_LABEL = "Expert 등급"
SENTENCES = {"growth": (3,), "highlight": (2,), "skill": (2, 3)}
# 스킬 코멘트: 전부 맞히거나 전부 놓쳤으면 2문장, 일부만 맞혔으면 3문장. 결과를 모르면 2~3문장을 모두 허용한다.
OUTCOME_SENTENCES = {"all": (2,), "none": (2,), "some": (3,)}
LENGTHS = {"growth": (220, 300), "highlight": (80, 115), "skill": (110, 180)}
# 문항 결과가 있는 스킬에 「이해 수준을 알 수 없다」고 쓴 코멘트(서술형 부분 점수를 결과가 없는 것처럼 쓴 경우).
UNDETERMINED = re.compile(r"(?:결과만으로|이해\s*(?:수준|정도))[^.!?\n]{0,25}?(?:(?:확정|판단|파악|가늠|단정)하기\s*어렵|알\s*수\s*없|알기\s*어렵)")
# 핵심 요약에 쓸 스킬(highlight_picks). 강점·보완은 결과지 배지와 같은 기준(득점/배점 75%·50% 이상, 없으면 정답률)이다.
STRENGTH_MIN = 75
COMPLEMENT_MIN = 50
HIGHLIGHT_ITEMS = 2
NAME_SPLIT = re.compile(r"[,，、/·]")
# 강점이 아닌 스킬로 채운 잘한 점(fill)에 쓰면 안 되는 강점 표현(Contoso 11/9 요청 2_결과지 6번 3항). TS OVERPRAISE와 같다.
OVERPRAISE = re.compile(r"탄탄|빈틈|뛰어[나난]|훌륭|탁월|능숙|완벽|강점|비교적 안정|안정적인 수준")
# 검수에서 사람이 볼 뿐 모델에게 다시 쓰게 하지 않는 점검 코드. TS REVIEW_ONLY_CODES와 같다.
REVIEW_ONLY_CODES = frozenset({"HIGHLIGHT_NO_EVIDENCE"})


def trim(value):
    start, end = 0, len(value)
    while start < end and value[start] in " \t\r\n\u00a0\u3000":
        start += 1
    while end > start and value[end - 1] in " \t\r\n\u00a0\u3000":
        end -= 1
    return value[start:end]


def text_length(value):
    return len(trim(value.replace("**", "")))


def sentence_count(value):
    body = trim(value.replace("**", ""))
    if not body:
        return 0
    matches = list(SENTENCE_END.finditer(body))
    last = matches[-1].end() if matches else 0
    return len(matches) + (1 if trim(body[last:]) else 0)


def grade_label(grade):
    return grade if grade == "무등급" else f"{grade} 등급"


def markup_ok(value, grade, next_grade):
    """성장 가이드의 `**…**`: 현재 등급·목표 등급을 한 번씩 감싼다. 목표가 Basic·Advanced면 마지막 Expert 등급도 감쌀 수 있다."""
    spans = SPAN.findall(value)
    if "*" in SPAN.sub("", value):
        return False
    if grade is None:
        return 1 <= len(spans) <= 3 and all(GRADE_LABEL.fullmatch(span) for span in spans)
    rest = list(spans)
    for label in [grade_label(grade)] + ([grade_label(next_grade)] if next_grade else []):
        if label not in rest:
            return False
        rest.remove(label)
    if next_grade in ("Basic", "Advanced") and EXPERT_LABEL in rest:
        rest.remove(EXPERT_LABEL)
    return not rest


def skill_outcome(skill):
    """후보 스킬의 문항 결과: all(전부 맞힘) / none(전부 놓침) / some(일부만 맞힘) / None(알 수 없음).

    문항 수가 없거나 0이면 some으로 본다. 득점률이 0인 스킬만 전부 놓친 것으로 친다.
    맞힌 문항이 없어도 득점률이 0보다 크면(서술형 부분 점수) 일부를 맞힌 것(some)이다. 득점률이 없으면 알 수 없다."""
    total = skill.get("totalCount") or 0
    correct = skill.get("correctCount")
    if total > 0 and correct == total:
        return "all"
    if total > 0 and correct == 0:
        rate = skill.get("rate")
        if rate == 0:
            return "none"
        return "some" if is_number(rate) and rate > 0 else None
    return "some"


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def skill_tier(skill):
    """스킬 수준 단계: 0 강점 · 1 보완 · 2 집중 보완. 결과지 배지와 같은 기준(득점·배점이 있으면 정확한 값, 없으면 정답률). TS skillTier와 같다."""
    earned, maximum = skill.get("earned"), skill.get("max")
    if is_number(earned) and is_number(maximum) and maximum > 0:
        scaled, base = Decimal(repr(earned)) * 100, Decimal(repr(maximum))
        return 0 if scaled >= base * STRENGTH_MIN else 1 if scaled >= base * COMPLEMENT_MIN else 2
    rate = skill.get("rate")
    if not is_number(rate):
        return 2
    return 0 if rate >= STRENGTH_MIN else 1 if rate >= COMPLEMENT_MIN else 2


def is_strength(skill):
    """결과지 「강점」 배지와 같은 기준: 득점·배점이 있으면 득점/배점 75% 이상(정확한 값), 없으면 정답률 75 이상."""
    return skill_tier(skill) == 0


def highlight_picks(skills):
    """핵심 요약에 쓸 스킬 번호(0부터) {"strengths": [(번호, fill)], "weaknesses": [(번호, fill)]}. 모든 스킬에 정답률이 없으면 None.

    진단문장 가이드(v13, 10/29 수령본)에 Contoso 11/9 요청(2_결과지 6번)을 더한 규칙이다.
    잘한 점: 늘 2개(스킬이 2개보다 적으면 그 수). 강점 → 보완 → 집중 보완 순으로 채우고, 같은 단계에서는 정답률 높은 순,
    같으면 맞힌 문항 수 많은 순, 그다음 문항 수 많은 순이다. 강점이 아닌 스킬로 채운 항목은 fill이다(맞힌 범위만 근거로 쓰고 강점 표현은 쓰지 않는다).
    보완할 점: 잘한 점에 쓰지 않은 스킬에서 고른다. 보완·집중 보완 스킬을 놓친 점수(배점−득점) 큰 순(같으면 정답률 낮은 순)으로 최대 2개,
    모자라면 남은 강점 스킬을 정답률 낮은 순으로 채운다(fill, 「강점이지만 더 다지면 좋을 영역」). 한 스킬은 한쪽에만 나오고, 끝 동률은 스킬 순서를 따른다."""
    if not skills or not all(is_number(skill.get("rate")) for skill in skills):
        return None

    def lost(index):
        skill = skills[index]
        earned, maximum = skill.get("earned"), skill.get("max")
        return maximum - earned if is_number(earned) and is_number(maximum) else 0

    def count(index, key):
        value = skills[index].get(key)
        return value if is_number(value) else 0

    order = range(len(skills))
    tier = [skill_tier(skill) for skill in skills]
    ranked = sorted(order, key=lambda i: (tier[i], -skills[i]["rate"], -count(i, "correctCount"), -count(i, "totalCount"), i))
    strengths = ranked[:HIGHLIGHT_ITEMS]
    rest = [i for i in order if i not in strengths]
    weak = sorted((i for i in rest if tier[i] > 0), key=lambda i: (-lost(i), skills[i]["rate"], i))
    fill = sorted((i for i in rest if tier[i] == 0), key=lambda i: (skills[i]["rate"], i))
    weaknesses = [(i, False) for i in weak[:HIGHLIGHT_ITEMS]] + [(i, True) for i in fill[:max(0, HIGHLIGHT_ITEMS - len(weak))]]
    return {"strengths": [(i, tier[i] != 0) for i in strengths], "weaknesses": weaknesses}


def name_letters(value):
    return "".join(ch for ch in value.lower() if ch.isalpha())


def name_variants(title):
    """스킬 이름을 글에서 찾을 때 쓰는 모양: 전체 이름, 괄호 앞, 괄호 안을 쉼표 등으로 나눈 조각. 글자(문자)만 남기고 두 글자 이상만 쓴다."""
    variants = [name_letters(title)]
    found = re.search(r"[(（]", title)
    if found and found.start() > 0:
        variants.append(name_letters(title[:found.start()]))
        inner = re.split(r"[)）]", title[found.end():], maxsplit=1)[0]
        variants.extend(name_letters(part) for part in NAME_SPLIT.split(inner))
    unique = []
    for variant in variants:
        if len(variant) >= 2 and variant not in unique:
            unique.append(variant)
    return unique


def skill_names(skills):
    """스킬마다 글에서 찾을 이름 모양. 다른 스킬과 똑같은 모양(예: 숫자만 다른 「영역 1」·「영역 2」)은 구별할 수 없어 뺀다."""
    variants = [name_variants(skill.get("title") or "") for skill in skills]
    shared = {v for i, own in enumerate(variants) for v in own if any(v in other for j, other in enumerate(variants) if j != i)}
    return [[v for v in own if v not in shared] for own in variants]


def first_sentence(value):
    body = trim(value.replace("**", ""))
    found = SENTENCE_END.search(body)
    return body[:found.end()] if found else body


def mentioned_skills(value, skills):
    """핵심 요약 항목의 첫 문장이 가리키는 스킬 번호들(순서대로). 더 긴 다른 스킬 이름 안에 든 짧은 이름(예: 「데이터베이스 설계」 안의 「데이터베이스」)은 세지 않는다."""
    text = name_letters(first_sentence(value))
    spans = []
    for index, names in enumerate(skill_names(skills)):
        for variant in names:
            start = text.find(variant)
            while start >= 0:
                spans.append((start, start + len(variant), index))
                start = text.find(variant, start + 1)
    found = set()
    for start, end, index in spans:
        if not any(other != index and o_start <= start and end <= o_end and o_end - o_start > end - start
                   for o_start, o_end, other in spans):
            found.add(index)
    return sorted(found)


def highlight_skill_flags(key, index, value, skills, picks):
    """핵심 요약 항목이 정해진 스킬을 쓰는지, 강점·보완을 섞지 않는지, 강점이 아닌 스킬을 강점처럼 칭찬하지 않는지 [(코드, 사유)].
    정해진 스킬과 순서는 highlight_picks를 따른다."""
    if not isinstance(value, str):
        return []
    mentioned = mentioned_skills(value, skills)
    flags = []
    expected = picks[key]
    # 글에서 찾을 이름이 없으면(글자가 두 자 미만이거나 다른 스킬과 구별되지 않음) 언급 여부는 보지 않는다
    if index < len(expected) and skill_names(skills)[expected[index][0]] and expected[index][0] not in mentioned:
        flags.append(("HIGHLIGHT_SKILL", f"「{skills[expected[index][0]]['title']}」 영역을 써야 합니다(잘한 점은 정답률 높은 순, 보완할 점은 놓친 점수 큰 순을 따릅니다)."))
    praised = {i for i, _ in picks["strengths"]}
    if key == "strengths":
        wrong = [i for i in mentioned if i not in praised]
        message = "잘한 점으로 정해지지 않은 {}을 잘한 점에 썼습니다."
    else:
        wrong = [i for i in mentioned if i in praised]
        message = "잘한 점에 쓴 {}을 보완할 점에도 썼습니다."
    if wrong:
        flags.append(("HIGHLIGHT_CONFLICT", message.format("·".join(f"「{skills[i]['title']}」" for i in wrong) + " 영역")))
    if key == "strengths" and index < len(expected):
        pick, fill = expected[index]
        title = skills[pick].get("title") or ""
        if fill and OVERPRAISE.search(value.replace(title, "") if title else value):
            flags.append(("HIGHLIGHT_OVERPRAISE", f"강점 기준에 못 미치는 「{title}」 영역에 강점 표현(탄탄 등)을 썼습니다. 맞힌 범위만 근거로 「~은 갖추고 계십니다」처럼 써야 합니다."))
        # 맞힌 문항이 없는 스킬(서술형 부분 점수도 없음)이 잘한 점에 들어간 경우의 문구는 Contoso 인재육성팀과 협의 중이다(11/9 요청 6번 5항). 정해질 때까지 검수에서 사람이 본다
        correct = skills[pick].get("correctCount")
        if correct == 0 and not isinstance(correct, bool) and skill_outcome(skills[pick]) != "some":
            flags.append(("HIGHLIGHT_NO_EVIDENCE", f"맞힌 문항이 없는 「{title}」 영역이 잘한 점에 들어갔습니다. 이 경우의 문구는 인재육성팀과 협의 중이라 검수에서 확인합니다."))
    return flags


def other_target_name(text, target_grade):
    """「Target 등급인·은·이 ○○」에 적힌 등급 이름 가운데 target_grade와 다른 첫 이름, 없으면 None. target_grade가 등급 이름이 아니면 점검하지 않는다."""
    if target_grade.lower() not in GRADE_NAMES:
        return None
    for found in TARGET_NAMED_GRADE.finditer(text):
        if found.group(1).lower() != target_grade.lower():
            return found.group(1)
    return None


def target_flag(value, target_grade, target_achieved, next_grade):
    """성장 가이드가 직급 Target 문장을 candidate의 값과 다르게 쓰면 그 사유, 아니면 None.

    target_achieved가 bool이 아니거나 target_grade가 없으면(옛 결과) 점검하지 않는다.
    달성하지 못한 응시자의 Target이 다음 목표 등급보다 높으면 「눈앞」도 어긋남으로 본다(Target이 바로 다음 등급일 때만 눈앞이다).
    달성한 응시자에게 Target을 「눈앞」·「앞두」라고 쓴 것, 그리고 달성 여부와 상관없이 「Target 등급인 ○○」의 ○○이 target_grade와 다른 것도 어긋남이다."""
    if not isinstance(target_achieved, bool) or not isinstance(target_grade, str) or not target_grade:
        return None
    text = value.replace("**", "")
    other = other_target_name(text, target_grade)
    if target_achieved:
        if TARGET_MISSED_CLAIM.search(text):
            return f"직급 Target 등급({target_grade})을 이미 달성했는데 달성하지 못했다고 썼습니다."
        if other:
            return f"직급 Target 등급({target_grade})과 다른 등급({other})을 Target 등급이라고 썼습니다."
        if TARGET_NEAR_AFTER_ACHIEVED.search(text):
            return f"직급 Target 등급({target_grade})을 이미 달성했는데 「눈앞」이라고 썼습니다."
        return None
    if TARGET_ACHIEVED_CLAIM.search(text):
        return f"직급 Target 등급({target_grade})을 아직 달성하지 못했는데 달성했다고 썼습니다."
    if next_grade != target_grade and TARGET_NEAR_CLAIM.search(text):
        return f"직급 Target 등급({target_grade})이 다음 목표 등급보다 높은데 「눈앞」이라고 썼습니다."
    if other:
        return f"직급 Target 등급({target_grade})과 다른 등급({other})을 Target 등급이라고 썼습니다."
    return None


def field_flags(kind, value, grade=None, next_grade=None, outcome=None, target_grade=None, target_achieved=None):
    """한 문장 항목의 점검 결과 [(코드, 사유)]. kind: growth(성장 가이드) / highlight(핵심 요약 한 줄) / skill(스킬 코멘트).

    grade가 None이면 등급을, outcome(skill_outcome 값)이 None이면 스킬 문장 수(2~3문장 허용)를 후보 정보 없이 느슨하게 본다.
    target_grade·target_achieved는 성장 가이드의 직급 Target 문장 점검에만 쓰며, 없으면 그 점검을 건너뛴다."""
    if not isinstance(value, str) or not trim(value):
        return [("EMPTY", "비어 있는 진단입니다.")]
    flags = []
    counts = SENTENCES[kind]
    if kind == "skill":
        counts = OUTCOME_SENTENCES.get(outcome, counts)
    sentences = sentence_count(value)
    if sentences not in counts:
        wanted = f"{counts[0]}문장" if len(counts) == 1 else f"{counts[0]}~{counts[-1]}문장"
        flags.append(("SENTENCE_COUNT", f"문장 수가 {wanted}이어야 합니다 (현재 {sentences}문장)."))
    low, high = LENGTHS[kind]
    length = text_length(value)
    if not low <= length <= high:
        flags.append(("LENGTH_RANGE", f"글자 수가 {low}~{high}자 범위를 벗어났습니다 (현재 {length}자)."))
    if any(word in value for word in FORBIDDEN_WORDS):
        flags.append(("FORBIDDEN_WORD", "금지 표현(미흡·부족·취약·못함·실패)이 있습니다."))
    number = SKILL_NUMBER if kind == "skill" else DIGIT
    if number.search(value):
        flags.append(("FORBIDDEN_NUMBER", "정답률·분수·점수 숫자는 쓸 수 없습니다." if kind == "skill" else "점수·문항 수 등 숫자는 쓸 수 없습니다."))
    if kind == "growth":
        if not markup_ok(value, grade, next_grade):
            flags.append(("GRADE_MARKUP", "현재 등급과 목표 등급을 `**…**`로 한 번씩 감싸야 하며, 다른 `**` 표기는 쓸 수 없습니다."))
    elif "**" in value or (kind == "skill" and "등급" in value):
        flags.append(("GRADE_MARKUP", "등급 표현과 `**` 강조는 성장 가이드에서만 쓸 수 있습니다."))
    if BEYOND_EXPERT.search(value):
        flags.append(("BEYOND_EXPERT", "Expert 이후(Tech Master·전문위원 등)의 경로는 언급할 수 없습니다."))
    if COMPARISON.search(value):
        flags.append(("COMPARISON", "비교·순위·외부 링크 표현이 있습니다."))
    if INTERPRETATION.search(value):
        flags.append(("INTERPRETATION", "문항 근거 밖의 점수 구성 해석이나 실무 역량 단정이 있습니다."))
    if FORBIDDEN_CONTENT.search(value):
        flags.append(("FORBIDDEN_CONTENT", "난이도·교육과정·예비 문항 등 진단에 쓸 수 없는 내용이 있습니다."))
    if kind == "skill" and outcome in OUTCOME_SENTENCES and UNDETERMINED.search(value):
        flags.append(("UNDETERMINED", "문항 결과(서술형 부분 점수 포함)가 있는데 이해 수준을 알 수 없다고 썼습니다."))
    if kind == "growth":
        mismatch = target_flag(value, target_grade, target_achieved, next_grade)
        if mismatch:
            flags.append(("TARGET_MISMATCH", mismatch))
    return flags


def candidate_context(candidate):
    """후보의 현재 등급(finalGrade, 결과지 03 ①과 같음)·다음 등급(nextGradeName)·스킬별 문항 결과(skill_outcome)."""
    if not isinstance(candidate, dict):
        return None, None, {}
    outcomes = {skill["title"]: skill_outcome(skill) for skill in candidate.get("skills", [])}
    return candidate.get("finalGrade"), candidate.get("nextGradeName"), outcomes


def candidate_target(candidate):
    """후보의 직급 Target 등급(targetGrade)과 달성 여부(targetAchieved). 처리가 계산해 싣는다. 옛 결과에는 없어 (None, None)이다."""
    if not isinstance(candidate, dict):
        return None, None
    return candidate.get("targetGrade"), candidate.get("targetAchieved")


def text_check_results(diagnostic, candidate=None):
    """[{field, label, code, message}]. candidate가 없으면 등급·스킬 결과에 기대는 점검은 느슨하게 본다."""
    grade, next_grade, outcomes = candidate_context(candidate)
    target, achieved = candidate_target(candidate)
    results = []

    def add(field, label, kind, value, **context):
        results.extend({"field": field, "label": label, "code": code, "message": message}
                       for code, message in field_flags(kind, value, **context))

    add("summary", "성장 가이드", "growth", diagnostic["summary"], grade=grade, next_grade=next_grade,
        target_grade=target, target_achieved=achieved)
    skills = candidate.get("skills") if isinstance(candidate, dict) else None
    picks = highlight_picks(skills) if isinstance(skills, list) else None
    for key, label in (("strengths", "잘한 점"), ("weaknesses", "보완할 점")):
        wanted = len(picks[key]) if picks else HIGHLIGHT_ITEMS
        if len(diagnostic[key]) != wanted:
            results.append({"field": key, "label": label, "code": "ITEM_COUNT",
                            "message": f"핵심 요약의 {label}은 {wanted}개여야 합니다 (현재 {len(diagnostic[key])}개)."})
        for index, item in enumerate(diagnostic[key]):
            add(f"{key}[{index}]", f"{label} {index + 1}", "highlight", item)
            if picks:
                results.extend({"field": f"{key}[{index}]", "label": f"{label} {index + 1}", "code": code, "message": message}
                               for code, message in highlight_skill_flags(key, index, item, skills, picks))
    for index, skill in enumerate(diagnostic["skills"]):
        add(f"skills[{index}]", skill["title"], "skill", skill["comment"], outcome=outcomes.get(skill["title"]))
    return results


def text_check_flags(diagnostic, candidate=None):
    return [f"{item['label']}: {item['message']}" for item in text_check_results(diagnostic, candidate)]


def review_targets(normalized, diagnostics):
    """Employee ids that need a human look: data anomalies plus failed diagnosis-text checks."""
    candidates = {c["id"]: c for c in normalized["candidates"]}
    flagged = {d["employeeId"] for d in diagnostics if text_check_results(d, candidates.get(d["employeeId"]))}
    return sorted(c["id"] for c in normalized["candidates"]
                  if c.get("review", {}).get("required") or c["id"] in flagged)


def text_check_summary(normalized, diagnostics, listed=50):
    """문장 점검에 걸린 응시자의 식별 키·항목·사유 코드. 진단 문장 본문은 담지 않는다."""
    candidates = {c["id"]: c for c in normalized["candidates"]}
    targets = []
    for diagnostic in diagnostics:
        results = text_check_results(diagnostic, candidates.get(diagnostic["employeeId"]))
        if results:
            targets.append({"employeeId": diagnostic["employeeId"],
                            "flags": [{key: item[key] for key in ("field", "code", "message")} for item in results]})
    targets.sort(key=lambda target: target["employeeId"])
    return {"count": len(targets), "omitted": max(0, len(targets) - listed), "targets": targets[:listed]}


def validate(normalized, diagnostics):
    check(normalized.get("completedStep") == 3, "실제 점수 계산이 완료된 입력이 필요합니다.")
    check(isinstance(diagnostics, list), "진단 결과는 배열이어야 합니다.")
    candidates = {candidate["id"]: candidate for candidate in normalized["candidates"]}
    check(len(diagnostics) == len(candidates), "응시자와 진단 초안의 건수가 다릅니다.")
    allowed = {}
    for evidence in normalized["diagnosticEvidence"]:
        allowed[(evidence["employeeId"], evidence["skill"])] = {q["questionKey"] for q in evidence["questions"]}
    seen = set()
    result = copy.deepcopy(normalized)
    result_candidates = {candidate["id"]: candidate for candidate in result["candidates"]}
    for diagnostic in diagnostics:
        check(isinstance(diagnostic, dict) and set(diagnostic) == {"employeeId", "summary", "strengths", "weaknesses", "skills"},
              "진단에는 허용된 필드만 있어야 하며 점수·등급 필드는 넣을 수 없습니다.")
        employee_id = diagnostic["employeeId"]
        check(isinstance(employee_id, str) and employee_id in candidates and employee_id not in seen, "진단의 응시자 식별 키(employeeId)가 누락·중복되거나 다른 응시자입니다.")
        seen.add(employee_id)
        check(isinstance(diagnostic["summary"], str), "성장 가이드(summary)는 문자열이어야 합니다.")
        for key in ("strengths", "weaknesses"):
            check(isinstance(diagnostic[key], list) and len(diagnostic[key]) <= 4, f"{key}: 최대 4개 항목이 필요합니다.")
            check(all(isinstance(item, str) for item in diagnostic[key]), f"{key}: 문자열 항목이 필요합니다.")
        source_skills = {skill["title"] for skill in candidates[employee_id]["skills"]}
        check(isinstance(diagnostic["skills"], list) and len(diagnostic["skills"]) == len(source_skills), "스킬 진단 건수가 다릅니다.")
        seen_skills = set()
        for skill in diagnostic["skills"]:
            check(isinstance(skill, dict) and set(skill) == {"title", "comment", "evidenceQuestionKeys"}, "스킬 진단 필드가 잘못되었습니다.")
            title = skill["title"]
            check(isinstance(title, str) and title in source_skills and title not in seen_skills, "중복되거나 다른 직무의 스킬 진단입니다.")
            seen_skills.add(title)
            check(isinstance(skill["comment"], str), "스킬 진단은 문자열이어야 합니다.")
            keys = skill["evidenceQuestionKeys"]
            check(isinstance(keys, list) and all(isinstance(key, str) for key in keys), "문항 근거 키는 문자열 배열이어야 합니다.")
            check(bool(keys) and len(keys) == len(set(keys)) and set(keys) <= allowed[(employee_id, title)], "해당 응시자·스킬에 없는 문항 근거입니다.")
        target = result_candidates[employee_id]
        target["aiSummaryComment"] = diagnostic["summary"].strip()
        target["strengthBullets"], target["weaknessBullets"] = diagnostic["strengths"], diagnostic["weaknesses"]
        comments = {skill["title"]: skill["comment"].strip() for skill in diagnostic["skills"]}
        for skill in target["skills"]:
            skill["aiComment"] = comments[skill["title"]]
        target["aiStatus"] = "초안"
    result["completedStep"] = 4
    result["status"] = "awaiting-human-review"
    result["diagnostics"] = diagnostics
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--normalized", required=True, type=Path)
    parser.add_argument("--diagnostics", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        normalized = json.loads(args.normalized.read_text(encoding="utf-8"))
        diagnostics = json.loads(args.diagnostics.read_text(encoding="utf-8"))
        result = validate(normalized, diagnostics)
    except DiagnosticError as error:
        print(json.dumps({"status": "failed", "code": "INVALID_DIAGNOSIS", "detail": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 1
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"status": result["status"], "completedStep": 4, "runId": result["runId"],
                      "textCheck": text_check_summary(normalized, diagnostics)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
