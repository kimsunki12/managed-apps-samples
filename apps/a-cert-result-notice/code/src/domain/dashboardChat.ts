// 결과 대시보드 「AI 질문」(PoC) 의 도메인 부분 (결정기록 J40 · J74)
// 1) buildChatFacts: 새 대시보드(DashboardShell)가 이미 계산하는 집계만 허용 필드로 옮긴 「근거 JSON」을 만든다. 1인 1행(MemberRow) 원본은 밖으로 나가지 않는다
//    (행에는 이름 · 이메일 · 사번이 있으므로 칸 이름과 숫자만 옮기고, 소규모 칸은 한 사람이 드러나므로 합치거나 가린다)
//    숫자는 화면과 같은 함수(domain/dashboard/aggregate.ts statOf · inLevel · fieldOf)와 같은 행(요약 줄의 범위)에서 센다(J74)
// 2) buildChatPrompt: 실제 LLM에 보낼 글. 근거 JSON과 규칙, 질문만 들어간다
// 3) ChatResponder: 답을 만드는 쪽의 인터페이스. 실제 응답기는 data/chatAgent.ts(Agent 바로 부르기, J53)이고 못 부르면 data/chatQueue.ts(SharePoint 큐)다.
//    규칙 기반 고정 응답기(ruleBasedResponder)는 오프라인 시험의 가짜 응답기로 남겨 둔다
// 4) askChat: 범위 · 질문 거르기 → 응답기 호출 → 답 속 숫자가 근거 JSON에 있는지 검사(없으면 경고). 검사는 마크다운 기호를 지운 글로 한다(chatAnswerText.ts)
import { answerPlainText } from "./chatAnswerText.ts";
import { METRIC_DEFINITIONS, fieldOf, fieldOrder, inLevel, scopeLabel, statOf } from "./dashboard/aggregate.ts";
import { FIELD_LEVEL_LABEL, GRADES_DESC, RANK_TIERS, RANK_TIER_LABEL, type DashFilter, type FieldLevel, type Grade, type MemberRow } from "./dashboard/contract.ts";
import { dashboardGradeFloor } from "./dashboard/dashboardThresholds.ts";
import { UNASSIGNED_ORG } from "./dashboard/orgMapping.ts";
import { pctText, rateTenth } from "./dashboardModel.ts";
import { UNDECIDED_FIELD } from "./fields.ts";

/** 이 인원 미만인 칸은 따로 보이지 않고 합친다 (한 사람의 점수 · 등급이 드러나지 않게) */
export const MIN_CELL = 5;
export const OTHERS_LABEL = "기타(소규모 합산)";
/** v2: 새 대시보드(MemberRow) 기준. 예전 대시보드(dashboardModel DashRow) 기준 v1과 섞이지 않게 이름을 바꿨다 */
export const CHAT_FACTS_SCHEMA = "dashboard-facts-v2";

/** 등급 칸: 응시자의 최종 등급 4가지 + 미응시 */
export type FactGrade = Grade | "미응시";
export const FACT_GRADES: readonly FactGrade[] = [...GRADES_DESC, "미응시"];

export interface FactGroup {
  name: string;
  targets: number;
  attended: number;
  acquired: number;
  attendRate: number | null;
  acquireRate: number | null;
  acquireRateOfAttended: number | null;
  /** 직급 Target 등급 이상인 응시자 수와 Target 달성률(÷ 응시) */
  targetMet: number;
  targetRate: number | null;
  grades: Record<FactGrade, number>;
  /** 응시자가 MIN_CELL명 미만이면 null (최저 · 최고점이 곧 개인 점수가 되므로) */
  minScore: number | null;
  maxScore: number | null;
  /** 합산 칸일 때 합친 칸 수 */
  merged?: number;
}

export interface ChatFacts {
  schema: typeof CHAT_FACTS_SCHEMA;
  source: string;
  fieldLevel: FieldLevel;
  minCell: number;
  gradeCutoffs: Record<string, number>;
  total: FactGroup;
  byField: FactGroup[];
  byRank: FactGroup[];
  byOrg: FactGroup[];
  notes: string[];
}

/** 집계 범위. 대시보드 요약 줄과 같은 연도 · 층위 · 기술분야 · 조직이다 */
export interface ChatScope {
  year: number;
  level: FieldLevel;
  /** 기술분야 필터. 전체면 null */
  field: string | null;
  /** 요약 줄의 조직 이름(「전사」 · 「담당」 · 「담당 · 팀」) */
  org: string;
  /** byOrg 묶음: 전사면 담당별, 담당 · 팀을 고르면 팀별 */
  orgUnit: "division" | "team";
}

/** 대시보드 필터로 집계 범위를 정한다. ignoreOrg는 담당 · 팀 필터를 숨긴 화면(③ 조직별 현황)이라 전사로 본다 */
export function chatScopeOf(filter: DashFilter, ignoreOrg = false): ChatScope {
  const whole = ignoreOrg || (filter.division === null && filter.team === null);
  return { year: filter.year, level: filter.level, field: filter.field, org: whole ? "전사" : scopeLabel(filter), orgUnit: whole ? "division" : "team" };
}

/** 「2026년 · 조직 전사 · 기술분야 전체 16개 분야」(요약 줄 앞부분과 같은 글) */
export const chatScopeLabel = (scope: ChatScope): string =>
  `${scope.year}년 · 조직 ${scope.org} · 기술분야 ${scope.field ?? `전체 ${FIELD_LEVEL_LABEL[scope.level]}`}`;

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
/** 이메일처럼 보이는 글자가 칸 이름 · 데이터 이름에 섞여 있어도 밖으로 나가지 않게 가린다 */
const safeName = (s: string): string => (EMAIL.test(s) ? "(가림)" : s);

function factOf(rows: readonly MemberRow[], name: string, merged?: number): FactGroup {
  const stat = statOf(rows);
  const rate = (v: number | null) => (v === null ? null : rateTenth(v));
  const scores = rows.flatMap((r) => (r.status === "응시" && r.finalScore !== null ? [r.finalScore] : []));
  const showRange = stat.attended >= MIN_CELL && scores.length > 0;
  return {
    name: safeName(name),
    targets: stat.target,
    attended: stat.attended,
    acquired: stat.acquired,
    attendRate: rate(stat.attendRate),
    acquireRate: rate(stat.acquireRate),
    acquireRateOfAttended: rate(stat.acquireRateOfAttended),
    targetMet: stat.targetMet,
    targetRate: rate(stat.targetRate),
    grades: { ...stat.grades, 미응시: stat.notAttended },
    minScore: showRange ? Math.min(...scores) : null,
    maxScore: showRange ? Math.max(...scores) : null,
    ...(merged ? { merged } : {}),
  };
}

function groupedFacts(rows: readonly MemberRow[], keyOf: (r: MemberRow) => string, order: readonly string[], lastKey?: string): FactGroup[] {
  const map = new Map<string, MemberRow[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  const rank = (k: string) => (k === lastKey ? Number.MAX_SAFE_INTEGER : order.indexOf(k) < 0 ? Number.MAX_SAFE_INTEGER - 1 : order.indexOf(k));
  const all = [...map].map(([key, list]) => ({ key, list }))
    .sort((a, b) => rank(a.key) - rank(b.key) || b.list.length - a.list.length || a.key.localeCompare(b.key));
  const visible = all.filter((g) => g.list.length >= MIN_CELL);
  const hidden = all.filter((g) => g.list.length < MIN_CELL);
  const hiddenCount = () => hidden.reduce((n, g) => n + g.list.length, 0);
  // 합산 칸도 작으면 가장 작은 보이는 칸을 더 넣는다. 그렇지 않으면 전체에서 빼서 작은 칸을 거꾸로 알 수 있다
  while (hidden.length && hiddenCount() < MIN_CELL && visible.length) {
    const smallest = visible.reduce((a, b) => (b.list.length < a.list.length ? b : a));
    visible.splice(visible.indexOf(smallest), 1);
    hidden.push(smallest);
  }
  const out = visible.map((g) => factOf(g.list, g.key));
  if (hidden.length && hiddenCount() >= MIN_CELL) {
    out.push(factOf(hidden.flatMap((g) => g.list), OTHERS_LABEL, hidden.length));
  }
  return out;
}

/** rows는 화면 요약 줄이 세는 행(DashboardShell의 rows: 연도 · 필터를 건 1인 1행)을 그대로 받는다 */
export function buildChatFacts(rows: readonly MemberRow[], scope: ChatScope): ChatFacts {
  const level = scope.level;
  // 화면이 이미 걸러 넘기지만 직접 부를 때도 27개 표준명 층위 밖 행(I7)이 섞이지 않게 같은 규칙으로 한 번 더 거른다
  const inScope = rows.filter((r) => inLevel(r, level));
  const floor = dashboardGradeFloor();
  const orgOf = (r: MemberRow) => (scope.orgUnit === "team" ? r.team : r.division) || UNASSIGNED_ORG;
  const orgWord = scope.orgUnit === "team" ? "팀" : "담당";
  const m = METRIC_DEFINITIONS;
  return {
    schema: CHAT_FACTS_SCHEMA,
    source: safeName(chatScopeLabel(scope)),
    fieldLevel: level,
    minCell: MIN_CELL,
    gradeCutoffs: { Basic: floor.Basic, Advanced: floor.Advanced, Expert: floor.Expert },
    total: factOf(inScope, "전체"),
    byField: groupedFacts(inScope, (r) => fieldOf(r, level) || UNDECIDED_FIELD, fieldOrder(level), UNDECIDED_FIELD),
    byRank: groupedFacts(inScope, (r) => RANK_TIER_LABEL[r.rankTier], RANK_TIERS.map((t) => RANK_TIER_LABEL[t])),
    byOrg: groupedFacts(inScope, orgOf, [], UNASSIGNED_ORG),
    notes: [
      `범위: ${safeName(chatScopeLabel(scope))}. 화면 요약 줄과 같은 범위의 이 연도 결과만 들어 있고 다른 연도 · 직전 연도 집계는 없다`,
      `byField는 ${FIELD_LEVEL_LABEL[level]}별, byRank는 직급별, byOrg는 ${orgWord}별 집계다`,
      ...[m.target, m.attended, m.acquired, m.attendRate, m.acquireRate, m.acquireRateOfAttended, m.targetRate, m.finalResult].map((d) => d.definition),
      "비율(attendRate · acquireRate · acquireRateOfAttended · targetRate)은 % 값이며 화면처럼 소수 첫째 자리에서 반올림한 값이다(사사오입)",
      "grades의 Expert · Advanced · Basic · 무등급은 응시자의 최종 등급별 인원, 미응시는 응시하지 않은 대상 인원이다",
      `${MIN_CELL}명 미만 칸은 「${OTHERS_LABEL}」으로 합쳤고 응시자 ${MIN_CELL}명 미만 칸은 최저 · 최고점을 비웠다`,
    ],
  };
}

// ── 프롬프트 (실제 LLM을 붙일 때 그대로 쓴다) ──

export const CHAT_SYSTEM_RULES = [
  "당신은 기술인증제 결과 대시보드의 집계 해설 도우미입니다.",
  "아래 「집계 JSON」에 있는 값만 근거로 한국어로 짧게 답하세요.",
  "숫자는 JSON에 적힌 값을 그대로 인용하고 직접 계산하거나 반올림하지 마세요.",
  "JSON에 없는 내용(추이, 원인, 예측, 핵심스킬, 문항 등)은 「이 화면 집계로는 알 수 없음」이라고 답하세요.",
  "개인(이름, 이메일, 개인 점수)에 대한 질문은 거절하세요. 이 채팅에는 개인 정보가 전달되지 않습니다.",
].join("\n");

export function buildChatPrompt(facts: ChatFacts, question: string): string {
  return `${CHAT_SYSTEM_RULES}\n\n집계 JSON:\n${JSON.stringify(facts)}\n\n질문: ${question.trim()}`;
}

// ── 질문 거르기 ──

// 「이름」은 따로 본다(asksForPersonName). 분야 · 조직 · 모델의 이름을 묻는 집계 질문까지 거절하지 않으려고
const PERSONAL = /성명|이메일|메일\s*주소|사번|연락처|전화|누구|누가|개인별|개인\s*(?:정보|점수|성적|조회)|명단|(?:가장|제일).{0,8}(?:사람|응시자)|[가-힣]{2,4}\s*(?:님|씨)(?![가-힣])/;

/** 「이름」 바로 앞이 사람이 아닌 것(분야 · 조직 · 모델 …)이면 집계 질문이다 (「모델 이름」 · 「취득률이 높은 분야 이름」) */
const NAME_OF_THING = /(?:분야|표준명|조직|팀|담당|본부|부서|직급|등급|회차|과정|시험|자격증?|스킬|문항|모델|에이전트|Agent|AI|챗봇|파일|화면|대시보드|항목|칸|지표|필터|곳)\s*(?:의\s*)?$/i;
/** 사람을 가리키는 말 뒤의 「이름」은 개인 조회다 (「응시자 이름」 · 「합격한 사람들의 이름」) */
const PERSON_BEFORE_NAME = /(?:사람|(?:응시|취득|대상|합격|신청|담당|수험|참가)자|직원|구성원|팀원|사원|개인|인원|(?<![가-힣])분|(?:\d|몇)\s*명)\s*(?:들\s*)?(?:별\s*)?(?:의\s*)?$/;
/** 앞말이 없어도 「이름」 뒤에 목록 · 알려 줘 · 점수가 오면 개인 조회다 (「이름 목록 보여줘」 · 「이름별 점수」) */
const NAME_LOOKUP_AFTER = /^\s*(?:을|를|만|들|별로?|이랑|하고|과|와|및|[,·])?\s*(?:목록|리스트|명단|전부|모두|나열|뽑|적어|알려|보여|점수|성적|등급|결과|이메일|사번)/;

function asksForPersonName(question: string): boolean {
  for (const m of question.matchAll(/이름/g)) {
    const before = question.slice(0, m.index);
    if (NAME_OF_THING.test(before)) continue;
    if (PERSON_BEFORE_NAME.test(before) || NAME_LOOKUP_AFTER.test(question.slice(m.index + 2))) return true;
  }
  return false;
}

/** 이름처럼 보이는 세 글자(성씨로 시작) 바로 뒤에 점수 · 성적 · 등급 · 합격 · 결과 · 취득 · 응시가 오면 개인 조회로 본다 (「김철수 점수」). 집계 용어와 칸 이름은 뺀다.
 *  이 거르기는 첫 방어선이고, 응답기(Agent) 지침도 개인 조회를 거절한다 */
const SURNAMES = "김이박최정강조윤장임한오서신권황안송류전홍고문양손배백허유남심노하곽성차주우구민나진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕금옥육인맹제모탁국어은편용예봉";
const NAME_THEN_RESULT = /(?<![가-힣])([가-힣]{3})\s*(?:의|이|가|은|는|도)?\s*(?:점수|성적|등급|합격|결과|취득|응시)/g;
const AGGREGATE_WORD = /^(?:신청자|응시자|취득자|대상자|합격자|참석자|미응시|조직별|분야별|직급별|등급별|회차별|기술분야|이번회차|지난회차|신청여부|응시율|취득율|취득률|합격율|합격률|신청율|인원수)$/;
/** 성씨 글자로 시작하는 흔한 집계 낱말 + 조사 한 글자도 이름이 아니다 (「인원과 응시율」 · 「전체의 결과」 · 「조직은 응시」).
 *  「이름과 · 이름별」은 asksForPersonName이 앞뒤 말로 따로 판단한다. 끝 글자를 조사로만 받아 「이상민 점수」 같은 실제 이름은 그대로 걸린다 */
const WORD_WITH_PARTICLE = /^(?:인원|이름|전체|전사|전년|이번|이전|이상|이하|지난|기술|기준|기타|기간|성적|성과|하위|최고|최저|최대|최소|최근|연도|연간|표준|문항|모델|모든|남은|구성|구간|구분|신청|선택|현재|현황|변화|소속|정답|정도|조직|조건|진행|채점|유형|우리|예상|예시|제출|원점|배점|추이|여부|차이|주요|공통|반영|금년|국내|어느)(?:과|와|은|는|이|가|의|도|을|를|에|로|만|별|율|률)$/;

function looksLikePersonQuery(question: string, known: ReadonlySet<string>): boolean {
  for (const m of question.matchAll(NAME_THEN_RESULT)) {
    const token = m[1];
    if (SURNAMES.includes(token[0]) && !AGGREGATE_WORD.test(token) && !WORD_WITH_PARTICLE.test(token) && !known.has(token)) return true;
  }
  return asksForPersonName(question);
}

export const REFUSAL = "개인 이름 · 이메일 · 개인 점수는 이 채팅에 전달되지 않아 답할 수 없습니다. 분야 · 직급 · 조직 단위 집계로 물어봐 주세요.";

/** 개인 조회 · 이메일이 든 질문은 응시자 정보를 묻는 것이므로 응답기에 보내지 않고 거절한다. knownNames는 집계에 있는 칸 이름(분야 · 직급 · 조직) */
export function screenQuestion(question: string, knownNames: Iterable<string> = []): { ok: true } | { ok: false; reply: string } {
  return EMAIL.test(question) || PERSONAL.test(question) || looksLikePersonQuery(question, new Set(knownNames)) ? { ok: false, reply: REFUSAL } : { ok: true };
}

// ── 숫자 검사 ──

const NUMBER = /(?<![\w.])\d+(?:\.\d+)?/g;
const numbersIn = (text: string): string[] => text.match(NUMBER) ?? [];

/** 답 속 숫자 가운데 근거 JSON(출처 이름 · 기준점 포함)에 없는 것. 같은 값이면 1.0과 1은 같은 숫자로 본다 */
export function uncitedNumbers(answer: string, facts: ChatFacts): string[] {
  const allowed = new Set(numbersIn(JSON.stringify(facts)).map(Number));
  return [...new Set(numbersIn(answer).filter((t) => !allowed.has(Number(t))))];
}

// ── 응답기 ──

export interface ChatRequest {
  question: string;
  facts: ChatFacts;
  /** 실제 LLM에 보낼 글. 규칙 기반 응답기는 쓰지 않는다 */
  prompt: string;
}
export interface ChatReply {
  kind: "answer" | "unknown";
  text: string;
}
export interface ChatResponder {
  id: string;
  /** 화면에 표시 (예: 「PoC · 고정 응답」) */
  label: string;
  answer(request: ChatRequest): Promise<ChatReply>;
}
export interface ChatAnswer {
  kind: "answer" | "unknown" | "refused" | "error" | "timeout";
  text: string;
  warnings: string[];
}

/** 응답기가 정해진 시간 안에 답을 받지 못했을 때 던진다 */
export class ChatTimeoutError extends Error {
  waitedMs: number;
  constructor(waitedMs: number) {
    super(`답변 대기 시간 초과 (${Math.round(waitedMs / 1000)}초)`);
    this.name = "ChatTimeoutError";
    this.waitedMs = waitedMs;
  }
}

/** 앱이 만든 집계 JSON이 맞는 모양인지 다시 본다. 응답기(큐)가 밖으로 내보내기 직전에 부른다 */
export function assertChatFacts(facts: ChatFacts): void {
  if (facts.schema !== CHAT_FACTS_SCHEMA) throw new Error("집계 JSON 형식이 아니라서 보내지 않습니다.");
}

/** 바로 부르기와 큐가 모두 안 되는 등 답을 못 받았을 때 보이는 한 줄. 원문 오류(영어 · 커넥터 글)는 화면에 보이지 않는다 */
export const UNAVAILABLE_TEXT = "지금은 답변할 수 없습니다. 잠시 뒤 다시 시도해 주세요.";
/** 범위 전체가 MIN_CELL명 미만이면 합칠 칸이 없어 한 사람의 결과가 드러날 수 있으므로 보내지 않는다 */
export const SMALL_SCOPE_TEXT = `대상이 ${MIN_CELL}명 미만인 범위는 한 사람의 결과가 드러날 수 있어 질문을 보내지 않습니다. 조직 · 기술분야 필터를 넓혀 주세요.`;
export const isSmallScope = (facts: ChatFacts): boolean => facts.total.targets < facts.minCell;

export async function askChat(responder: ChatResponder, question: string, facts: ChatFacts): Promise<ChatAnswer> {
  if (isSmallScope(facts)) return { kind: "refused", text: SMALL_SCOPE_TEXT, warnings: [] };
  const known = [facts.byField, facts.byRank, facts.byOrg].flatMap((list) => list.map((g) => g.name));
  const screened = screenQuestion(question, known);
  if (!screened.ok) return { kind: "refused", text: screened.reply, warnings: [] };
  try {
    const reply = await responder.answer({ question, facts, prompt: buildChatPrompt(facts, question) });
    // 숫자 검사는 패널이 보여 주는 글(마크다운 기호를 지운 글)로 한다
    const extra = reply.kind === "answer" ? uncitedNumbers(answerPlainText(reply.text), facts) : [];
    return {
      kind: reply.kind, text: reply.text,
      warnings: extra.length ? [`집계에 없는 숫자가 답에 있습니다: ${extra.join(", ")} — 화면 집계와 대조해 확인하세요.`] : [],
    };
  } catch (error) {
    // 원인은 브라우저 개발자 도구에만 남긴다(라이브 시험에서 바로 부르기 · 큐 중 어디서 막혔는지 보려고). 화면에는 쉬운 한 줄만 보인다
    if (typeof window !== "undefined") console.warn("[AI 질문] 답을 받지 못함", error);
    if (error instanceof ChatTimeoutError) {
      return { kind: "timeout", text: `답변이 ${Math.round(error.waitedMs / 1000)}초 안에 오지 않았습니다. 잠시 뒤 다시 시도해 주세요.`, warnings: [] };
    }
    return { kind: "error", text: UNAVAILABLE_TEXT, warnings: [] };
  }
}

/** Agent 답이 「알 수 없음」 응답인지. 지침이 이 문구를 그대로 쓰게 한다 */
export const UNKNOWN_PHRASE = "이 화면 집계로는 알 수 없음";

export const EXAMPLE_QUESTIONS = [
  "이번 회차 요약해줘",
  "전체인원 대비 취득률이 높은 분야와 낮은 분야는?",
  "응시율이 낮은 조직은 어디야?",
  "등급 분포 알려줘",
];

// ── 규칙 기반 고정 응답기 (PoC) ──

const UNKNOWN_TOPIC = /추이|작년|전년|지난|이전|예측|전망|원인|이유|왜|스킬|문항|정답률|보유율|합격\s*선/;
const HIGH = /높|많|좋|최고|best/;
const LOW = /낮|적은|적게|나쁜|최저|부족|worst/;

const unknown = (facts: ChatFacts): ChatReply => ({
  kind: "unknown",
  text: `이 화면 집계로는 알 수 없습니다. 답할 수 있는 것은 전체 · 분야별 · 직급별 · 조직별의 대상 · 응시 · 취득 인원과 비율, 등급 분포, 점수 범위입니다 (${facts.minCell}명 미만 칸은 「${OTHERS_LABEL}」).`,
});

function describe(g: FactGroup): string {
  const range = g.minScore !== null && g.maxScore !== null ? `, 점수 ${g.minScore}~${g.maxScore}점` : "";
  return `${g.name}: 대상 ${g.targets}명, 응시 ${g.attended}명(응시율 ${pctText(g.attendRate)}), 취득 ${g.acquired}명(전체인원 대비 취득률 ${pctText(g.acquireRate)}, 응시자 대비 ${pctText(g.acquireRateOfAttended)})${range}`;
}

const gradeLine = (g: FactGroup) => FACT_GRADES.map((n) => `${n} ${g.grades[n]}명`).join(" · ");

function extremes(list: FactGroup[], metric: (g: FactGroup) => number | null, want: "max" | "min"): FactGroup[] {
  const scored = list.filter((g) => g.name !== OTHERS_LABEL && g.name !== UNDECIDED_FIELD && metric(g) !== null);
  if (scored.length < 2) return [];
  const best = (want === "max" ? Math.max : Math.min)(...scored.map((g) => metric(g) as number));
  return scored.filter((g) => metric(g) === best);
}

function rankingAnswer(q: string, facts: ChatFacts): ChatReply {
  const dim = /조직|담당/.test(q) ? { name: "조직", list: facts.byOrg } : /직급|리더/.test(q) ? { name: "직급", list: facts.byRank } : { name: "분야", list: facts.byField };
  const byAttend = /응시율/.test(q) && !/취득|합격/.test(q);
  const ofAttended = /응시\s*(?:인원|자)\s*대비/.test(q);
  const metric = byAttend ? (g: FactGroup) => g.attendRate : ofAttended ? (g: FactGroup) => g.acquireRateOfAttended : (g: FactGroup) => g.acquireRate;
  const label = byAttend ? "응시율" : ofAttended ? "응시자 대비 취득률" : "전체인원 대비 취득률";
  const hi = HIGH.test(q);
  const lo = LOW.test(q);
  const parts: string[] = [];
  for (const [want, word] of [["max", "높은"], ["min", "낮은"]] as const) {
    if ((want === "max" && lo && !hi) || (want === "min" && hi && !lo)) continue;
    const found = extremes(dim.list, metric, want);
    if (found.length) parts.push(`${label}이 가장 ${word} ${dim.name}\n${found.map((g) => `- ${describe(g)}`).join("\n")}`);
  }
  if (!parts.length) return { kind: "answer", text: `비교할 ${dim.name} 칸이 부족합니다 (${facts.minCell}명 미만 칸은 합산되어 비교에서 뺍니다).` };
  return { kind: "answer", text: parts.join("\n") };
}

function summaryAnswer(facts: ChatFacts): ChatReply {
  const t = facts.total;
  const lines = [
    `대상 ${t.targets}명 중 응시 ${t.attended}명(응시율 ${pctText(t.attendRate)}), 취득 ${t.acquired}명(전체인원 대비 취득률 ${pctText(t.acquireRate)}, 응시자 대비 ${pctText(t.acquireRateOfAttended)})입니다.`,
    `등급 분포: ${gradeLine(t)}`,
  ];
  const [topAcq] = extremes(facts.byField, (g) => g.acquireRate, "max");
  const [lowAcq] = extremes(facts.byField, (g) => g.acquireRate, "min");
  const [lowAttend] = extremes(facts.byOrg, (g) => g.attendRate, "min");
  if (topAcq) lines.push(`전체인원 대비 취득률이 가장 높은 분야: ${topAcq.name}(${pctText(topAcq.acquireRate)})`);
  if (lowAcq) lines.push(`전체인원 대비 취득률이 가장 낮은 분야: ${lowAcq.name}(${pctText(lowAcq.acquireRate)})`);
  if (lowAttend) lines.push(`응시율이 가장 낮은 조직: ${lowAttend.name}(${pctText(lowAttend.attendRate)})`);
  return { kind: "answer", text: lines.join("\n") };
}

export function answerByRules(question: string, facts: ChatFacts): ChatReply {
  const q = question.trim().toLowerCase();
  if (!q || UNKNOWN_TOPIC.test(q)) return unknown(facts);
  const named = [...facts.byField, ...facts.byRank, ...facts.byOrg]
    .filter((g) => g.name !== OTHERS_LABEL && q.includes(g.name.toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (named) return { kind: "answer", text: describe(named) };
  if (/등급|분포/.test(q)) return { kind: "answer", text: `전체 등급 분포: ${gradeLine(facts.total)}` };
  if (/(응시율|취득[율률]|합격률|취득|합격)/.test(q) && (HIGH.test(q) || LOW.test(q) || /순위|어디|어느|분야별|조직별|직급별/.test(q))) return rankingAnswer(q, facts);
  if (/요약|전체|이번\s*회차|현황|개요|응시율|취득[율률]|합격률/.test(q)) return summaryAnswer(facts);
  return unknown(facts);
}

export const ruleBasedResponder: ChatResponder = {
  id: "rules-poc",
  label: "PoC · 고정 응답",
  answer: ({ question, facts }) => Promise.resolve(answerByRules(question, facts)),
};
