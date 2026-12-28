// 03 성장경로 ② 「유관 기술분야로도 이렇게 넓혀 갈 수 있습니다」 카드. 분야마다 고정 1~2개(Path A/B 중, 같은 Path는 한 번)이며 개인 결과와 무관하다
// 카드가 1개인 분야도 03 ②를 그린다(J114, Contoso 12/2 「하나만 떠 있는 상태에서 레포트가 정상 출력」). 0개 · 3개 이상 · 같은 Path 중복은 오류다
// Path A·B는 순위가 아니고 결과지에 표시하지 않는다(데이터 키일 뿐). 카드 문구집 v7.3(2026-12-01, Contoso 전문가 검토 반영. v7.2는 2026-11-03)
// v7.3부터 주요 업무 예시가 최대 3개다(새 열 「주요 업무 예시 3」. AI(비전)·AI(MLOps) Path A, J111)
// J115(Contoso 12/3): Cloud Path B는 Security(네트워크/클라우드) 대신 Infra다(부제·설명·예시는 Security(PC/서버/내부정보)의 Infra 카드와 같음, 예시·맞닿은 점은 Contoso 확정 12/3 16:15)
// 문구는 src/data/growthPaths.json 에서 읽는다 (Contoso 「성장경로 카드 문구집」 엑셀 「카드 문구」 시트 → backend/build_growth_paths.py, 입력 형식은 docs/성장경로_입력형식.md)
// 미확정: 카드 문구집 v7.2 PDF가 「확인 필요」로 표시한 아래 4장은 v7.2 엑셀 문구를 그대로 쓴다(v7.3에서도 바뀌지 않음). Contoso가 확정 문구를 주면 엑셀로 다시 만든다
//   DA|B(AA, 검토안) · ERP(FI/CO/MM/SD/PP)|B(PM과 SW(BA) 중 확정 필요) · Security(보안진단/침투테스트)|B(QA) · Security(개인정보/컴플라이언스)|B(SW(BA))
// 형식이 틀린 분야는 그 분야만 빼고 사유를 errors에 남긴다. 앱이 죽지 않고, 틀린 카드가 수험자에게 나가지 않게 하려는 것
// 분야 값은 { provisional?: true, cards: [...] }. provisional(임시 문구)은 점검·보고용 표시일 뿐이라 카드·결과지·PDF·검수 화면에는 내보내지 않는다
import growthPathsJson from "../data/growthPaths.json" with { type: "json" };
import { stripEmphasis } from "./emphasis.ts";
import { STD_FIELD_ORDER } from "./fields.ts";

export const PATH_LETTERS = ["A", "B"] as const;
export type PathLetter = (typeof PATH_LETTERS)[number];
export type BadgeTone = "related" | "same";

export interface RelatedPath {
  path: PathLetter;
  badge: string | null;
  badgeTone: BadgeTone;
  /** 묶음 제목은 「SW(BA) · SW(APP)」처럼 「 · 」로 잇는다 */
  title: string;
  subtitle: string | null;
  /** 한 줄이 한 문단. 묶음 카드는 「SW(BA): 설명」처럼 줄마다 표준 분야명으로 시작한다(descriptionLead) */
  description: string[];
  /** 주요 업무 예시 */
  examples: string[];
  /** 지금의 경험과 맞닿은 점 */
  reason: string;
}

/** 주요 업무 예시 개수 상한. v7.3에서 2 → 3 (J111) */
export const MAX_EXAMPLES = 3;
/** 글자 수 상한(강조 표기 제외). 두 카드가 A4 한 쪽 안에서 맞도록 막아 두는 값. v7.3 최장: 배지 15 · 제목 44 · 부제 23 · 설명 146 · 예시 37 · 맞닿은 점 92 */
export const TEXT_LIMITS = { badge: 24, title: 50, subtitle: 30, description: 200, example: 50, reason: 150 } as const;

/** 기술분야 설명 한 줄이 「표준 분야명: 설명」이면 분야명을 따로 돌려준다(결과지는 분야명을 굵게, 쌍점 없이 그린다) */
export function descriptionLead(line: string): { lead: string | null; text: string } {
  const plain = line.match(/^\*\*([^*]+?):?\*\*:?\s*(.*)$/s) ?? line.match(/^([^:]+):\s*(.*)$/s);
  const lead = plain?.[1].trim();
  return lead && STD_FIELD_ORDER.includes(lead) && plain![2].trim() ? { lead, text: plain![2].trim() } : { lead: null, text: line };
}

export interface GrowthPathCatalog {
  /** 검증을 통과한 분야 → 카드 1~2개, Path A, B 순서 */
  fields: Map<string, RelatedPath[]>;
  /** fields 중 문구가 임시인 분야. RelatedPath에는 싣지 않는다(점검·보고용) */
  provisional: Set<string>;
  /** 검증에 실패해 뺀 분야 → 사유 */
  errors: Map<string, string[]>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const length = (s: string) => [...s].length;

/** 한 줄 칸: 강조 표기와 줄바꿈을 걷어 낸다 */
function readLine(entry: Record<string, unknown>, key: string, label: string, max: number, problems: string[], required: boolean): string | null {
  const v = entry[key];
  if (v === undefined || v === null) {
    if (required) problems.push(`${label}: ${key} 없음`);
    return null;
  }
  if (typeof v !== "string") {
    problems.push(`${label}: ${key}는 문자열이어야 합니다`);
    return null;
  }
  const t = stripEmphasis(v).replace(/\s*\n\s*/g, " ").trim();
  if (!t) {
    if (required) problems.push(`${label}: ${key} 없음`);
    return null;
  }
  if (length(t) > max) problems.push(`${label}: ${key} ${length(t)}자 (최대 ${max}자)`);
  return t;
}

function readPath(entry: unknown, index: number, problems: string[]): RelatedPath | null {
  if (!isRecord(entry)) {
    problems.push(`${index + 1}번째 경로: 객체가 아닙니다`);
    return null;
  }
  const own: string[] = [];
  const letter = typeof entry.path === "string" ? entry.path.trim() : "";
  const label = letter ? `Path ${letter}` : `${index + 1}번째 경로`;
  if (!(PATH_LETTERS as readonly string[]).includes(letter)) own.push(`${label}: path는 ${PATH_LETTERS.join(", ")} 중 하나여야 합니다`);

  const badgeTone = entry.badgeTone === undefined || entry.badgeTone === null ? "related" : entry.badgeTone;
  if (badgeTone !== "related" && badgeTone !== "same") own.push(`${label}: badgeTone은 related 또는 same이어야 합니다`);

  const title = readLine(entry, "title", label, TEXT_LIMITS.title, own, true);
  const reason = readLine(entry, "reason", label, TEXT_LIMITS.reason, own, true);

  let description: string[] = [];
  if (typeof entry.description === "string") {
    description = entry.description.split("\n").map((line) => line.trim()).filter(Boolean);
    const visible = description.reduce((sum, line) => sum + length(stripEmphasis(line)), 0);
    if (visible > TEXT_LIMITS.description) own.push(`${label}: description ${visible}자 (최대 ${TEXT_LIMITS.description}자)`);
  }
  if (!description.length) own.push(`${label}: description 없음`);

  const examples = (Array.isArray(entry.examples) ? entry.examples : [])
    .map((e) => (typeof e === "string" ? stripEmphasis(e).replace(/\s*\n\s*/g, " ").trim() : ""))
    .filter(Boolean);
  if (!examples.length || examples.length > MAX_EXAMPLES) own.push(`${label}: 주요 업무 예시는 1~${MAX_EXAMPLES}개여야 합니다 (현재 ${examples.length}개)`);
  for (const e of examples) if (length(e) > TEXT_LIMITS.example) own.push(`${label}: 주요 업무 예시 ${length(e)}자 (최대 ${TEXT_LIMITS.example}자): ${e.slice(0, 12)}…`);

  const badge = readLine(entry, "badge", label, TEXT_LIMITS.badge, own, false);
  const subtitle = readLine(entry, "subtitle", label, TEXT_LIMITS.subtitle, own, false);
  // v6의 유형 칩(chip)·제목 보조(titleNote)는 v7에서 없어졌다. 남아 있으면 옛 형식이므로 다시 만들게 한다
  for (const key of ["chip", "titleNote"]) if (entry[key] !== undefined) own.push(`${label}: ${key}는 v7 카드에 쓰지 않습니다`);

  problems.push(...own);
  if (own.length || title === null || reason === null) return null;
  return { path: letter as PathLetter, badge, badgeTone: badgeTone as BadgeTone, title, subtitle, description, examples, reason };
}

/** 카드 1~2개(J114). Path A만 · B만인 분야도 받는다. 같은 Path가 두 번이면 오류다 */
function readCards(entries: unknown, problems: string[]): RelatedPath[] {
  const count = Array.isArray(entries) ? entries.length : 0;
  if (!Array.isArray(entries) || count < 1 || count > PATH_LETTERS.length) {
    problems.push(`경로는 1~${PATH_LETTERS.length}개(Path ${PATH_LETTERS.join("/")} 중 하나씩)여야 합니다 (현재 ${count}개)`);
    return [];
  }
  const paths = entries.map((entry, i) => readPath(entry, i, problems));
  const letters = entries.map((e) => (isRecord(e) && typeof e.path === "string" ? e.path.trim() : ""));
  for (const letter of PATH_LETTERS) if (letters.filter((l) => l === letter).length > 1) problems.push(`Path ${letter}가 두 번 이상 있습니다`);
  if (problems.length) return [];
  return PATH_LETTERS.flatMap((letter) => paths.filter((p): p is RelatedPath => p?.path === letter));
}

/** 분야 값 { provisional?: true, cards: [...] }. 확정 문구면 provisional 키가 없다 */
function readField(entry: unknown, problems: string[]): { paths: RelatedPath[]; provisional: boolean } {
  if (!isRecord(entry)) {
    problems.push("분야 값은 { cards: [Path A/B] } 객체여야 합니다");
    return { paths: [], provisional: false };
  }
  for (const key of Object.keys(entry)) if (key !== "cards" && key !== "provisional") problems.push(`알 수 없는 키 「${key}」 (cards, provisional만 씁니다)`);
  if (entry.provisional !== undefined && entry.provisional !== true) problems.push("provisional은 true일 때만 적습니다 (확정 문구면 키를 지웁니다)");
  const paths = readCards(entry.cards, problems);
  return { paths, provisional: entry.provisional === true };
}

/** growthPaths.json 모양의 값을 검증해 분야별 카드로 바꾼다. 틀린 분야는 errors로 보낸다 */
export function buildCatalog(raw: unknown): GrowthPathCatalog {
  const catalog: GrowthPathCatalog = { fields: new Map(), provisional: new Set(), errors: new Map() };
  const table = isRecord(raw) && isRecord(raw.fields) ? raw.fields : null;
  if (!table) {
    catalog.errors.set("(파일)", ["fields 객체가 없습니다"]);
    return catalog;
  }
  for (const [field, entry] of Object.entries(table)) {
    if (!STD_FIELD_ORDER.includes(field)) {
      catalog.errors.set(field, ["표준 기술분야명이 아닙니다"]);
      continue;
    }
    const problems: string[] = [];
    const { paths, provisional } = readField(entry, problems);
    if (problems.length) catalog.errors.set(field, problems);
    else {
      catalog.fields.set(field, paths);
      if (provisional) catalog.provisional.add(field);
    }
  }
  return catalog;
}

export const GROWTH_PATHS: GrowthPathCatalog = buildCatalog(growthPathsJson);

/** 03② 카드(1~2개). 데이터가 없거나 틀린 분야는 null (수험자 결과지에서 섹션을 숨긴다) */
export function relatedPathsFor(stdField: string, catalog: GrowthPathCatalog = GROWTH_PATHS): RelatedPath[] | null {
  return catalog.fields.get(stdField) ?? null;
}

const fingerprints = new WeakMap<GrowthPathCatalog, Map<string, string>>();
/** 한 분야의 03② 카드 지문(FNV-1a 64비트, 16자리 16진수). 결과지에 그려지는 값(relatedPathsFor)만 넣으므로 provisional 표시 · source 글은 지문을 바꾸지 않는다.
 *  카드가 없는 분야(데이터 없음 · 오류)도 지문이 있다. 결과지 PDF 원본 지문(reportSourceText)이 카드가 바뀐 분야만 알아보는 데 쓴다(J114) */
export function growthPathFingerprint(stdField: string, catalog: GrowthPathCatalog = GROWTH_PATHS): string {
  let cache = fingerprints.get(catalog);
  if (!cache) fingerprints.set(catalog, (cache = new Map()));
  const known = cache.get(stdField);
  if (known) return known;
  const cards = relatedPathsFor(stdField, catalog);
  const text = JSON.stringify(cards && cards.map((p) => [p.path, p.badge, p.badgeTone, p.title, p.subtitle, p.description, p.examples, p.reason]));
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  const mark = hash.toString(16).padStart(16, "0");
  cache.set(stdField, mark);
  return mark;
}

/** 03② 데이터가 없는 분야(중복 제거, 입력 순서). 검수 화면·처리 로그의 「성장경로 데이터 없음: 분야명」 경고에 쓴다 */
export function missingGrowthPaths(fields: readonly string[], catalog: GrowthPathCatalog = GROWTH_PATHS): string[] {
  return [...new Set(fields)].filter((f) => !catalog.fields.has(f));
}

/** 분야 하나의 경고 문구. 데이터가 있으면 null */
export function growthPathWarning(stdField: string, catalog: GrowthPathCatalog = GROWTH_PATHS): string | null {
  if (catalog.fields.has(stdField)) return null;
  const problems = catalog.errors.get(stdField);
  return problems ? `성장경로 데이터 오류: ${stdField} — ${problems[0]}` : `성장경로 데이터 없음: ${stdField}`;
}

/** 데이터 파일에서 뺀 분야와 사유 (분야: 사유) */
export function catalogErrors(catalog: GrowthPathCatalog = GROWTH_PATHS): string[] {
  return [...catalog.errors].flatMap(([field, problems]) => problems.map((p) => `${field}: ${p}`));
}

/** 문구가 임시인 분야(표준 순서). 점검·보고용이며 결과지·PDF·검수 화면에는 쓰지 않는다 */
export function provisionalGrowthPathFields(catalog: GrowthPathCatalog = GROWTH_PATHS): string[] {
  return STD_FIELD_ORDER.filter((field) => catalog.provisional.has(field));
}
