/*
 * 고객사 단위 VOC 추출. Work IQ 를 실시간으로 부른다.
 *
 * 한 자료가 아니라 **그 고객사의 자료 여러 건을 함께 보고** 뽑는다.
 * 같은 취지의 발언이 여러 자료에 나오면 한 건으로 합치고 sources 에 모두 적는다.
 *
 * 다만 한 번에 다 넣을 수는 없다. 고객사 한 곳(CustomerA)만 해도 자료 20건 · 본문 52KB 다.
 * 그래서 글자 수 기준으로 묶음(batch)을 나눠 부른다. 한 묶음 안에서는 자료들이
 * 서로를 보므로 그 안의 반복은 합쳐진다. 묶음을 넘는 반복은 화면에서 사람이 본다.
 *
 * 호출 1회에 20초쯤 걸리므로 묶음 수가 곧 대기 시간이다.
 */
import { queryWorkIQIsolated } from "@/connectors/mcpClient";
import {
  Q3_JOURNEY,
  Q4_AREA,
  Q5_NATURE,
  Q6_PRIORITY,
  Q7_IMPACT,
  Q9_NEXT,
  type VocRecord,
} from "@/lib/voc-schema";

const list = (xs: readonly string[]) => xs.map((x) => `  - ${x}`).join("\n");

/** 한 묶음에 넣을 본문 글자 수 상한. 넘으면 다음 묶음으로 넘긴다. */
export const BATCH_CHARS = 12000;

export interface SourceDoc {
  docid: string;
  name: string;
  date: string | null;
  text: string;
}

/** raw/ 의 메일은 stuiq.raw.mail.v1 JSON 이다. 헤더 잡음을 빼고 읽을 수 있는 글로 만든다. */
export function normalizeSource(raw: string): string {
  const s = raw.trim();
  if (!s.startsWith("{")) return htmlToText(raw);

  let o: Record<string, unknown>;
  try {
    o = JSON.parse(s) as Record<string, unknown>;
  } catch {
    return htmlToText(raw);
  }
  if (typeof o.body !== "string") return htmlToText(raw);

  const who = (v: unknown): string => {
    if (!Array.isArray(v)) return "";
    return v
      .map((p) => {
        if (typeof p === "string") return p;
        const r = (p ?? {}) as Record<string, unknown>;
        const name = typeof r.name === "string" ? r.name : "";
        const addr = typeof r.address === "string" ? r.address : "";
        return name && addr ? `${name} <${addr}>` : name || addr;
      })
      .filter(Boolean)
      .join(", ");
  };

  const head = [
    `제목: ${typeof o.subject === "string" ? o.subject : ""}`,
    `보낸사람: ${who(o.from)}`,
    `받는사람: ${who(o.to)}`,
    who(o.cc) ? `참조: ${who(o.cc)}` : "",
    `일시: ${typeof o.date === "string" ? o.date : ""}`,
  ]
    .filter(Boolean)
    .join("\n");

  return `${head}\n\n본문:\n${htmlToText(o.body)}`;
}

/**
 * 메일 본문은 bodyContentType 이 "text" 라고 적혀 있어도 실제로는 HTML 인 경우가 있다.
 * 게다가 Outlook 이 한 문장을 <span> 여러 개로 쪼개 놓아서, 태그를 안 벗기면
 * 인용문이 원문에 있는데도 못 찾아 환각으로 오판한다.
 */
export function htmlToText(input: string): string {
  if (!/<[a-z!/][\s\S]*>/i.test(input)) return input;

  let s = input
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "");

  const entities: Record<string, string> = {
    nbsp: " ",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
  };
  // 숫자 실체 참조(&#51004; 등)를 먼저 푼다. Outlook 메일에는 한글 한 글자가
  // 이렇게 박혀 있는 일이 잦다("바탕&#51004;로" = "바탕으로"). 안 풀면 인용문이
  // 원문에 있는데도 못 찾아 환각으로 오판한다.
  s = s.replace(/&#(\d+);/g, (m, n: string) => {
    const code = Number(n);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : m;
  });
  s = s.replace(/&#x([0-9a-f]+);/gi, (m, h: string) => {
    const code = parseInt(h, 16);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : m;
  });
  s = s.replace(/&([a-z]+);/gi, (m, name: string) => entities[name.toLowerCase()] ?? m);

  return s
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 글자 수 기준으로 자료를 묶는다. 한 자료가 상한보다 커도 통째로 한 묶음이 된다. */
export function batchDocs(docs: SourceDoc[], limit = BATCH_CHARS): SourceDoc[][] {
  const out: SourceDoc[][] = [];
  let cur: SourceDoc[] = [];
  let size = 0;
  for (const d of docs) {
    const n = d.text.length;
    if (cur.length && size + n > limit) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(d);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

export function buildPrompt(args: { account: string; docs: SourceDoc[] }): string {
  const blocks = args.docs
    .map((d) => `<자료 이름="${d.name}" 일자="${d.date ?? "미상"}">\n${d.text}\n</자료>`)
    .join("\n\n");

  return `당신은 Microsoft 고객 담당자의 VOC(고객의 소리) 정리를 돕는 분석가입니다.
아래는 **${args.account}** 와 오간 자료 ${args.docs.length}건입니다.
여기서 **고객이 실제로 한 말**만 골라 VOC 레코드로 만드세요.

${blocks}

## 규칙 (반드시 지킬 것)

1. q1_verbatim 은 **자료에 그대로 있는 문장**을 복사합니다. 한 글자도 지어내지 마세요.
   음성인식 오타도 고치지 말고 그대로 두세요. 찾을 수 없으면 null.
2. q1_text 는 q1_verbatim 을 "~라고 했어요" 형태로 다듬은 문장입니다.
   자료에 없는 판단·원인·평가를 덧붙이지 마세요.
3. q1_origin 은 "{자료 이름} · {시각} · {발언자}" 한 줄입니다. 시각을 모르면 생략하세요.
4. sources 에는 **근거가 된 자료 이름**을 모두 적으세요.
5. **같은 취지의 발언이 여러 자료에 반복되면 한 건으로 합치고**, sources 에 그 자료를
   모두 적으세요. 표현만 다르고 말하려는 바가 같으면 같은 건입니다.
   반대로 취지가 다르면 같은 자료 안에서도 각각 별도 레코드로 만드세요.
6. **근거가 없으면 null 로 두세요.** 필수는 Q1 뿐입니다.
   Q3~Q9 는 억지로 고르는 것보다 null 이 낫습니다.
7. 선택지는 아래 목록에서 **이모지를 포함해 글자 그대로** 복사하세요.
   목록에 없는 말을 지어내면 안 됩니다.
8. 다음은 VOC 가 아닙니다 — 제외하세요.
   - Microsoft 직원이나 파트너가 한 말 (고객의 말만 VOC 입니다)
   - 딜 진행 사실 통보, 일정 조율, 회의 초대
   - 내용 없는 파일 전달·확인 회신
9. VOC 가 될 만한 발언이 없으면 빈 배열을 돌려주세요.

## 선택지

Q3 여정 단계 (1개):
${list(Q3_JOURNEY)}

Q4 개선 영역 (여러 개 가능):
${list(Q4_AREA)}

Q5 발언 성격 (1개):
${list(Q5_NATURE)}

Q6 우선순위 (1개):
${list(Q6_PRIORITY)}

Q7 의사결정 영향 (1개):
${list(Q7_IMPACT)}

Q9 다음 액션 (1개):
${list(Q9_NEXT)}

## 출력

설명·머리말 없이 **JSON 배열만** 출력하세요. 코드펜스도 쓰지 마세요.

[
  {
    "q1_verbatim": "자료 그대로 또는 null",
    "q1_text": "~라고 했어요",
    "q1_origin": "자료 이름 · 시각 · 발언자 또는 null",
    "q2_account": "${args.account}",
    "q3_journey_stage": null,
    "q4_improve_area": [],
    "q5_nature": null,
    "q6_priority": null,
    "q7_deal_impact": null,
    "q9_next_action": null,
    "speaker": "발언자 또는 null",
    "sources": ["자료 이름"]
  }
]`;
}

/** 모델이 코드펜스나 설명을 덧붙여도 배열만 건져낸다. */
export function parseVocJson(text: string): VocRecord[] {
  let s = text.trim();

  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();

  if (!s.startsWith("[")) {
    const start = s.indexOf("[");
    const end = s.lastIndexOf("]");
    if (start === -1 || end === -1 || end <= start) {
      throw new Error(`JSON 배열을 찾지 못했습니다. 응답 앞부분: ${text.slice(0, 200)}`);
    }
    s = s.slice(start, end + 1);
  }

  const parsed: unknown = JSON.parse(s);
  if (!Array.isArray(parsed)) throw new Error("응답이 배열이 아닙니다.");

  return parsed.map((raw): VocRecord => {
    const o = (raw ?? {}) as Record<string, unknown>;
    const str = (k: string): string | null => {
      const v = o[k];
      return typeof v === "string" && v.trim() ? v.trim() : null;
    };
    const arr = (k: string): string[] => {
      const v = o[k];
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    };
    const nums = (k: string): number[] => {
      const v = o[k];
      return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
    };
    const areas = arr("q4_improve_area");

    return {
      q1_verbatim: str("q1_verbatim"),
      q1_text: str("q1_text") ?? "",
      q1_origin: str("q1_origin"),
      q2_account: str("q2_account"),
      q3_journey_stage: str("q3_journey_stage"),
      q4_improve_area: areas.length ? areas : null,
      q5_nature: str("q5_nature"),
      q6_priority: str("q6_priority"),
      q7_deal_impact: str("q7_deal_impact"),
      q9_next_action: str("q9_next_action"),
      speaker: str("speaker"),
      sources: arr("sources"),
      merged_from: nums("merged_from"),
    };
  });
}

export interface BatchResult {
  records: VocRecord[];
  /** 그 묶음의 본문을 이어붙인 것. 환각 검사에 쓴다. */
  sourceText: string;
}

/** 자료 묶음 하나를 Work IQ 에 넘긴다. 세션을 따로 쓰므로 동시에 여러 개 부를 수 있다. */
export async function extractBatch(args: {
  account: string;
  docs: SourceDoc[];
}): Promise<BatchResult> {
  const text = await queryWorkIQIsolated(buildPrompt(args));
  if (text.startsWith("Error:")) throw new Error(text);
  return {
    records: parseVocJson(text),
    sourceText: args.docs.map((d) => d.text).join("\n"),
  };
}

/**
 * 뽑아낸 발언 후보들을 **하나의 VOC 로 종합**한다.
 *
 * 담당자는 폼을 한 번 냅니다. 발언 20여 건을 그대로 내밀면 쓸 수가 없다.
 * 그래서 후보를 다시 넘겨 "이 고객사가 결국 무슨 말을 하고 있는가"를 한 건으로 만든다.
 *
 * 종합된 Q1 은 여러 발언을 아우른 문장이라 축자 인용이 아니다.
 * 그래서 q1_verbatim 은 null 로 두고(환각 검사 면제), 대신 근거 발언과 자료를 남긴다.
 */
export async function consolidate(args: {
  account: string;
  records: VocRecord[];
  /** 몇 건으로 묶을지. 1 이면 한 건, 2~3 이면 주제별로 나눈다. */
  limit: number;
}): Promise<VocRecord[]> {
  // 발언이 아주 많으면 한 번에 못 넘긴다. 먼저 중간 종합으로 줄인 뒤 최종 종합한다.
  // (자료 22건이면 발언이 50건 넘게 나오기도 한다)
  const STEP = 25;
  if (args.records.length > STEP) {
    const parts: VocRecord[][] = [];
    for (let i = 0; i < args.records.length; i += STEP) {
      parts.push(args.records.slice(i, i + STEP));
    }
    const done = await Promise.all(
      parts.map((records) =>
        // 중간 단계는 정보를 너무 잃지 않도록 주제별로 몇 건 남긴다.
        consolidateOnce({ account: args.account, records, limit: 3 })
      )
    );
    return consolidateOnce({
      account: args.account,
      records: done.flat(),
      limit: args.limit,
    });
  }
  return consolidateOnce(args);
}

async function consolidateOnce(args: {
  account: string;
  records: VocRecord[];
  limit: number;
}): Promise<VocRecord[]> {
  const lines = args.records
    .map((r, i) => {
      const bits = [
        `${i + 1}. ${r.q1_text}`,
        r.speaker ? `   발언자: ${r.speaker}` : "",
        r.q5_nature ? `   성격: ${r.q5_nature}` : "",
        r.q7_deal_impact ? `   영향: ${r.q7_deal_impact}` : "",
        r.sources.length ? `   근거: ${r.sources.join(" / ")}` : "",
      ].filter(Boolean);
      return bits.join("\n");
    })
    .join("\n");

  const howMany =
    args.limit === 1
      ? "**정확히 1건**으로 종합하세요."
      : `주제가 뚜렷이 다르면 나누되 **최대 ${args.limit}건**까지만 만드세요. 억지로 채우지 말고, 하나로 묶는 게 맞으면 1건만 내세요.`;

  const prompt = `아래는 **${args.account}** 와 오간 자료에서 뽑은 고객 발언 ${args.records.length}건입니다.

${lines}

## 할 일

담당자는 VOC 폼을 **한 번** 제출합니다. 위 발언들을 그대로 낼 수는 없습니다.
이 고객사가 결국 무엇을 말하고 있는지 **종합**해 주세요.

${howMany}

## 규칙

1. q1_text 는 여러 발언을 아우르는 문장입니다. **2~3 문장, 140자 이내**로 쓰세요.
   담당자가 폼에 붙여넣을 글이므로 길면 잘립니다. 핵심만 남기세요.
   위 목록에 없는 내용을 지어내지 마세요. 있는 발언만 엮으세요.
   "~라고 했어요 / ~를 요청했어요" 같은 전달 형태를 쓰세요.
2. q1_verbatim 은 항상 null 입니다 (종합문이라 축자 인용이 아닙니다).
3. Q3·Q5·Q6·Q7·Q9 는 **전체를 대표하는 값 하나**를 고르세요.
   여러 발언이 엇갈리면 더 무거운 쪽(딜 영향이 큰 쪽)을 고르세요.
4. Q4 는 관련된 개선 영역을 고르되 **가장 핵심적인 것 3개까지만** 담으세요.
   전부 고르면 무엇이 중요한지 알 수 없게 됩니다.
5. sources 에는 근거가 된 자료를 **모두** 적으세요.
6. merged_from 에는 위 목록에서 반영한 번호를 적으세요.
7. 선택지는 아래 목록에서 **이모지를 포함해 글자 그대로** 복사하세요.

## 선택지

Q3 여정 단계 (1개):
${list(Q3_JOURNEY)}

Q4 개선 영역 (여러 개 가능):
${list(Q4_AREA)}

Q5 발언 성격 (1개):
${list(Q5_NATURE)}

Q6 우선순위 (1개):
${list(Q6_PRIORITY)}

Q7 의사결정 영향 (1개):
${list(Q7_IMPACT)}

Q9 다음 액션 (1개):
${list(Q9_NEXT)}

## 출력

설명·머리말 없이 **JSON 배열만** 출력하세요. 코드펜스도 쓰지 마세요.

[
  {
    "q1_verbatim": null,
    "q1_text": "종합한 2~4문장",
    "q1_origin": null,
    "q2_account": "${args.account}",
    "q3_journey_stage": null,
    "q4_improve_area": [],
    "q5_nature": null,
    "q6_priority": null,
    "q7_deal_impact": null,
    "q9_next_action": null,
    "speaker": null,
    "sources": ["자료 이름"],
    "merged_from": [1, 2]
  }
]`;

  const text = await queryWorkIQIsolated(prompt);
  if (text.startsWith("Error:")) throw new Error(text);
  const out = parseVocJson(text);
  // 종합문은 축자 인용이 아니므로 환각 검사를 면제한다.
  return out.map((r) => ({ ...r, q1_verbatim: null }));
}
