"""normalized.json에서 규칙(docs/진단문장_규칙.md · validate_diagnostics.py)을 지키는 가상 진단 문장을 만든다.

실제 운영에서는 Agent(LLM)가 쓰는 diagnostics.json을 대신하는 것이다. 문장 품질을 시험하는 도구가 아니라, 규모 시험에서
validate_diagnostics · verify_artifacts가 N명의 진단을 처리하는 시간과 메모리를 재기 위한 입력이다.
문장은 결정적 템플릿이고, 만든 문장은 validate_diagnostics의 점검 함수로 스스로 확인한다(템플릿이 규칙에서 벗어나면 오류).
empty_ids에 든 응시자는 성장 가이드를 비워 일부러 문장 점검에 걸리게 한다(검수 대상 수를 정확히 맞추는 데 쓴다).
"""

import common

common.use_paths()

import validate_diagnostics as vd  # noqa: E402

STRENGTH_TEXTS = (
    "{title} 영역이 가장 탄탄합니다. 제시된 문항에서 핵심 개념을 정확히 짚어 내셔서 새로운 업무 상황에서도 팀의 판단을 돕는 든든한 기준이 되어 줄 것으로 보입니다.",
    "{title} 영역도 탄탄합니다. 쉬운 개념부터 응용까지 고르게 이해하신 점이 팀의 다양한 업무 상황을 안정적으로 풀어 가는 든든하고 좋은 바탕이 될 것으로 보입니다.",
)
WEAKNESS_TEXTS = (
    "{title} 영역이 가장 먼저 보완할 영역입니다. 해설을 바탕으로 개념을 한 번 더 정리해 보시면 실제 업무에서 적용하는 과정이 한층 수월해질 것으로 기대됩니다.",
    "{title} 영역도 함께 보완할 영역입니다. 놓치신 부분을 차분히 짚어 보시면 실제 업무에서 판단의 근거가 더 선명해져 자신감 있게 일하실 수 있을 것으로 기대됩니다.",
)
# 보완할 점이 모자라 강점 스킬로 채울 때(highlight_picks의 fill): 강점이지만 한 단계 더 다지면 좋을 영역으로 쓴다
FILL_TEXT = "{title} 영역은 이미 강점이지만 한 단계 더 다져 볼 만한 영역입니다. 응용 문항의 해설을 함께 정리해 보시면 실제 업무에서 활용하는 폭이 한층 넓어질 것으로 기대됩니다."
# 강점이 아닌 스킬로 잘한 점을 채울 때(highlight_picks의 strengths fill): 맞힌 범위만 근거로 쓰고 강점 표현은 쓰지 않는다(Contoso 11/9 요청 2_결과지 6번)
STRENGTH_FILL_TEXTS = (
    "{title} 영역에서는 기본 개념은 갖추고 계십니다. 맞히신 문항에서 확인된 이해를 응용 판단까지 넓혀 가시면 업무에서 활용하는 폭이 한층 넓어질 것으로 기대됩니다.",
    "{title} 영역의 기본은 이해하고 계십니다. 이번에 확인된 개념을 실제 업무 사례와 차근차근 연결해 가시면 판단의 근거가 더 선명해질 것으로 기대됩니다.",
)
ALL_CORRECT_COMMENT = (
    "{title} 영역은 제시된 문항의 핵심 개념을 빠짐없이 정확하게 짚어 내셔서 기본기가 안정적으로 확인됩니다. "
    "지금의 접근 방식을 실제 업무에서도 꾸준히 이어 가시면 이 영역의 완성도가 한층 높아지고 동료에게도 든든한 기준이 될 것으로 기대됩니다.")
ALL_MISSED_COMMENT = (
    "{title} 영역을 다루는 문항은 이번에 새로 다져 갈 부분으로 보입니다. "
    "기본 개념과 용어부터 해설과 함께 차례로 정리해 보시면 이 영역을 든든하게 다져 가는 쉬운 첫걸음이 되고 다음 학습에 임하는 자신감도 한층 커질 것으로 기대됩니다.")
SOME_COMMENT = (
    "{title} 영역은 기본 개념을 이해하고 문제의 핵심을 파악하신 점이 확인됩니다. "
    "다만 일부 문항에서는 개념을 실제 상황에 적용하는 판단을 놓치신 것으로 보입니다. 해설에서 확인한 원리를 업무 사례와 연결해 한 번 더 정리해 보시기를 권합니다.")
SKILL_COMMENTS = {"all": ALL_CORRECT_COMMENT, "none": ALL_MISSED_COMMENT, "some": SOME_COMMENT, None: SOME_COMMENT}
EVIDENCE_KEYS_PER_SKILL = 2


class TemplateDrift(RuntimeError):
    """만든 문장이 문장 점검 규칙에서 벗어났다. 템플릿을 고쳐야 한다."""


def growth_guide(candidate, weak):
    grade, next_grade = candidate["finalGrade"], candidate["nextGradeName"]
    names = ", ".join(skill["title"] for skill in weak)
    first = (f"이번 시험으로 확인된 현재 위치는 **{vd.grade_label(grade)}**이며, "
             "그동안 기본 개념을 꾸준히 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다.")
    if next_grade:
        second = (f"{names} 영역을 해설 내용 중심으로 먼저 하나씩 차근차근 보완해 가신다면 "
                  f"다음 목표인 **{vd.grade_label(next_grade)}**에 한결 가까워지실 것으로 보입니다.")
        outlook = "Expert 등급에 오르시면" if next_grade == "Expert" else "이후 Expert 등급까지 성장하시면"
        third = f"{outlook} 구성원과 함께 지식을 나누며 전문가로서 팀의 기술 방향을 이끄는 중요한 역할을 맡으실 수 있을 것으로 기대됩니다."
    else:
        second = f"{names} 영역을 해설 내용 중심으로 하나씩 함께 다져 가신다면 전문가로서의 시야와 활용 범위가 한층 더 넓어지실 것으로 보입니다."
        third = "앞으로도 구성원과 함께 지식을 나누며 전문가로서 팀의 기술 방향을 이끄는 역할을 이어 가시면 후배 구성원의 성장에도 큰 힘이 되어 주실 것으로 기대됩니다."
    return f"{first} {second} {third}"


def highlights(skills):
    """핵심 요약 문장: 스킬과 순서는 validate_diagnostics.highlight_picks를 따른다(정답률이 없으면 옛 방식: 높은 순 2개·낮은 순 2개)."""
    picks = vd.highlight_picks(skills)
    if picks is None:
        ranked = sorted(skills, key=lambda skill: skill["rate"], reverse=True)
        return ([text.format(title=skill["title"]) for text, skill in zip(STRENGTH_TEXTS, ranked)],
                [text.format(title=skill["title"]) for text, skill in zip(WEAKNESS_TEXTS, ranked[::-1])], ranked[::-1][:2])
    strengths = [(STRENGTH_FILL_TEXTS if fill else STRENGTH_TEXTS)[n].format(title=skills[i]["title"]) for n, (i, fill) in enumerate(picks["strengths"])]
    weaknesses = [(FILL_TEXT if fill else WEAKNESS_TEXTS[n]).format(title=skills[i]["title"]) for n, (i, fill) in enumerate(picks["weaknesses"])]
    weak = [skills[i] for i, _ in picks["weaknesses"]] or sorted(skills, key=lambda skill: skill["rate"])[:1]
    return strengths, weaknesses, weak


def draft_for(candidate, evidence, empty=False):
    strengths, weaknesses, weak = highlights(candidate["skills"])
    return {
        "employeeId": candidate["id"], "summary": "" if empty else growth_guide(candidate, weak),
        "strengths": strengths,
        "weaknesses": weaknesses,
        "skills": [{
            "title": skill["title"], "comment": SKILL_COMMENTS[vd.skill_outcome(skill)].format(title=skill["title"]),
            "evidenceQuestionKeys": [q["questionKey"] for q in evidence[(candidate["id"], skill["title"])]["questions"][:EVIDENCE_KEYS_PER_SKILL]],
        } for skill in candidate["skills"]],
    }


def flagged_ids(normalized, diagnostics, ignore=()):
    """문장 점검(validate_diagnostics.text_check_results)에 걸린 응시자 id. ignore에 든 코드만 걸린 사람은 세지 않는다."""
    candidates = {candidate["id"]: candidate for candidate in normalized["candidates"]}
    return sorted(d["employeeId"] for d in diagnostics
                  if any(item["code"] not in ignore for item in vd.text_check_results(d, candidates[d["employeeId"]])))


def build(normalized, empty_ids=()):
    """모든 응시자의 가상 진단을 만든다. 템플릿이 규칙에서 벗어나면 TemplateDrift를 낸다.
    검수에서 사람이 볼 코드(vd.REVIEW_ONLY_CODES, 예: 맞힌 문항이 없는 스킬로 채운 잘한 점)는 자료 때문이라 템플릿 탓으로 보지 않는다."""
    empty_ids = set(empty_ids)
    evidence = {(item["employeeId"], item["skill"]): item for item in normalized["diagnosticEvidence"]}
    diagnostics = [draft_for(candidate, evidence, candidate["id"] in empty_ids) for candidate in normalized["candidates"]]
    unexpected = [employee_id for employee_id in flagged_ids(normalized, diagnostics, vd.REVIEW_ONLY_CODES) if employee_id not in empty_ids]
    if unexpected:
        candidates = {candidate["id"]: candidate for candidate in normalized["candidates"]}
        diagnostic = next(d for d in diagnostics if d["employeeId"] == unexpected[0])
        flags = [f"{item['field']}:{item['code']}" for item in vd.text_check_results(diagnostic, candidates[unexpected[0]])]
        raise TemplateDrift(f"가상 진단 {len(unexpected)}건이 문장 점검에 걸렸습니다 (첫 건: {', '.join(flags)}).")
    return diagnostics
