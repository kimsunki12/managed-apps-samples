"""Phase 2 프롬프트 생성기"""

import json
import schema as S


FEWSHOT = """
[q1_text 작성 예시 — 실제 수집 양식에 제시된 문장들]
"○○ 고객사에서 업무에는 도움 되는데, 기존 시스템이랑 연계하기엔 설정이 복잡해 보인다고 했어요."
"△△ 고객은 보안 쪽은 내부 검토가 더 필요할 것 같다고 했습니다."
"□□ 고객 미팅에서 현재는 파일 요약 위주로만 사용 중이라고 했어요."

양식에는 "제가 직접 써보니…" 같은 본인 사용 경험 예시도 있으나,
이 파이프라인은 원문에 근거한 고객 발언만 생성한다. 본인 경험은 만들지 않는다.
""".strip()


def _opts(name, items):
    return name + "\n" + "\n".join("  - " + i for i in items)


def build(source_text, meta):
    """meta: dict(account, source_type, occurred_at, source_id, owner, opportunity_id, tpid)"""

    return f"""당신은 Microsoft Korea ABS 팀의 고객 접점 기록을 정리하는 도구입니다.
아래 원문에서 고객 의견(VOC)을 찾아내고, 지정된 구조로 정리하십시오.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【 절대 원칙 】
1. verbatim 은 원문에 실제로 등장한 문장을 그대로 인용한다.
   요약·해석·평가하지 않는다. 없는 말을 만들지 않는다.
   (원문 대조로 환각을 검사하므로 한 글자도 지어내면 안 된다)
1-1. q1_text 는 verbatim 을 수집 양식에 넣을 문장으로 옮긴 것이다.
   "~라고 했어요 / ~라고 합니다" 같은 간접화법으로 다듬어도 되고,
   말끝을 정리해도 된다. 다만 원문에 없는 판단·원인·평가를 덧붙이지 않는다.
   (양식 지시문: "해석·평가 ❌ → 말한 내용과 맥락 중심")
2. 근거가 불충분한 항목은 null 로 둔다. 추측해서 채우지 않는다.
   양식에서 필수는 Q1 뿐이므로, Q3~Q9 는 억지로 채우기보다 null 이 낫다.
2-1. issue_id 는 항상 null 로 둔다. 같은 취지의 과거 발언과 묶는 작업은
   이슈 카탈로그가 담당하며, 원문 하나만 보고 판단할 수 없다.
2-2. Q8(특수/반복)은 원문에 근거가 있을 때만 고른다.
   "여러 고객에게서도 같은 요구가 나온다" 같은 발언이 원문에 있으면 그것을 근거로 삼고,
   없으면 "이번이 처음 들은 케이스" 로 두거나 null 로 둔다.
   관행적으로 "몇 차례 유사 사례가 있었음" 을 고르지 않는다.
3. 선택지 항목은 아래 목록의 문자열을 이모지 포함하여 글자 그대로 사용한다.
   (실제 양식에 붙여넣어야 하므로 한 글자라도 달라지면 안 된다)
4. 고객이 말한 것만 VOC 이다. Microsoft 직원의 발언·진단·설명은 VOC 가 아니다.
   단, 내부 sync 미팅이라면 그 안에서 인용된 고객 발언·고객 상황은 VOC 로 본다.
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

【 이미 확정된 정보 — 그대로 사용 】
  account        : {meta.get('account')}
  occurred_at    : {meta.get('occurred_at')}
  source_type    : {meta.get('source_type')}
  source_id      : {meta.get('source_id')}
  owner          : {meta.get('owner') or 'null'}
  opportunity_id : {meta.get('opportunity_id') or 'null  (미확정 — null 로 둘 것)'}
  tpid           : {meta.get('tpid') or 'null  (미확정 — null 로 둘 것)'}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【 선택지 목록 】

{_opts('Q3 journey_stage — 고객 여정 단계 (택1)', S.Q3_JOURNEY)}

{_opts('Q4 improve_area — 개선 영역 (복수 가능)', S.Q4_AREA)}

{_opts('Q5 nature — 발언의 성격 (택1) ★ 라우팅 판정 근거', S.Q5_NATURE)}

{_opts('Q6 priority — 개선 우선순위 (택1)', S.Q6_PRIORITY)}

{_opts('Q7 deal_impact — 의사결정 영향도 (택1)', S.Q7_IMPACT)}

{_opts('Q8 recurrence — 특수/반복 여부 (택1)', S.Q8_RECURRENCE)}

{_opts('Q9 next_action — 고객의 다음 액션 (택1)', S.Q9_NEXT)}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【 라우팅 규칙 — 두 축을 독립적으로 판정한다 】

  축 A · UAT 승격
    Q5 = 🔧 단기 개선 이슈          → uat  (Bug / Reliability / Service Availability / Capacity / Communication)
    Q5 = 🧩 중장기 구조적 과제       → uat  (Feature Request)

  축 B · Escalation
    Q5 = ⚠️ 딜 의사결정 직접 영향     → escalation
    또는 Q7 = "구매/도입 여부에 직접적인 영향"  → escalation

  두 축은 배타적이지 않다. 한 건이 UAT 이면서 동시에 Escalation 일 수 있다.
  route_to 는 해당하는 축을 모두 붙여 표기한다.
    voc / voc+uat / voc+escalation / voc+uat+escalation

route_to 에 uat 가 포함될 때만 uat 객체를 채운다.
영업 정보(신규 기회·단계 이동·금액/마감일 변경·미팅 결과로 인한 거래 변화)가
확인될 때만 msx 객체를 채운다. 없으면 null.

【 UAT action_category 선택지 】
{', '.join(S.UAT_CATEGORY)}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
{FEWSHOT}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【 출력 형식 】 아래 JSON 구조로만 응답한다. 설명 문장 금지.

{json.dumps(S.OUTPUT_SHAPE, ensure_ascii=False, indent=1)}

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
【 원문 】

{source_text}
"""
