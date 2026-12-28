// 발송 범위 (분야별 발송 · Wave 2 T2 · 결정 D2): 한 회차의 결과 안내를 「전체 회차」 안내 한 건으로 쓰거나, 기술분야 하나만의 안내 건으로 쓴다
// 안내 코드 · 안내명 · 분야 선택지 · 겹침(한 사람이 한 회차의 두 안내 건에 있는지) 판단만 한다.
// SharePoint · SDK를 부르지 않는 순수 함수라 시험으로 고정한다. 목록 읽기·쓰기는 data/noticeStatusReader.ts · data/noticeLists.ts
//
// 안내 코드 규칙 (같은 표를 docs/Wave2_T_보고.md에도 적는다)
//   전체 회차  CONTOSO-{year}-{round}            현행 그대로
//   분야       CONTOSO-{year}-{round}-{접미사}    접미사는 FIELD_CODE_SUFFIX 표의 값
//   묶음(J112) CONTOSO-{year}-{round}-MULTI-{분야 회차 키 꼬리}-{…}   같은 연·차수 분야 회차 여러 개를 한 안내 건으로. 꼬리는 「2027-1-PM」의 「PM」, 표준 순서로 정렬
// 접미사는 영문 대문자 · 숫자와 밑줄(_)만 쓰고 하이픈(-)은 쓰지 않는다. 그래서 코드는 하이픈으로 나눈 조각이 3개(전체) 또는 4개(분야)이고,
// 한 회차의 모든 안내 코드는 전체 코드로 시작한다. 흐름 · 스크립트는 안내 코드를 통째로 비교하므로(NoticeCode eq '…') 분야 안내 건도 흐름을 바꾸지 않고 한 건으로 돈다.
// 묶음 코드는 「MULTI」 뒤에 하이픈 조각이 2개 이상이라 어느 분야 회차의 안내 코드(isRoundNoticeCode)도 아니다. 분야 회차 쪽 겹침 확인은 그 회차를 담은 묶음(bundleIncludes)을 따로 읽는다.
// 겹침은 같은 분야 회차 안에서만 본다. 두 분야 응시자는 분야 회차마다 결과지 · 메일이 따로라 다른 분야 회차의 안내 건에 같은 사람이 있어도 겹침이 아니다 (J117).
// 새 열은 만들지 않는다. 분야는 안내 코드(접미사)와 안내명(Title)에 담는다. 메일 제목(MailSubject)은 응시자가 받는 문구라 범위와 관계없이 같다.
import { STD_FIELD_ORDER } from "./fields.ts";
import type { OpsRecipient } from "./operationsStatus.ts";

/** all: 전체 회차 안내 · field: 표준 기술분야 하나의 안내 */
export type NoticeScope = { kind: "all" } | { kind: "field"; field: string };
export const ALL_SCOPE: NoticeScope = { kind: "all" };
export const fieldScope = (field: string): NoticeScope => ({ kind: "field", field });

/** 안내 코드를 만드는 데 필요한 회차 정보 (BatchRound의 일부) */
export interface RoundRef { year: number; round: number; id?: string }

/** 표준 기술분야명(fields.ts STD_FIELDS 27개) → 안내 코드 접미사. 표에 없는 이름은 분야 안내로 쓸 수 없고 전체 회차 안내에만 담긴다 */
export const FIELD_CODE_SUFFIX: Readonly<Record<string, string>> = {
  "SW(WEB)": "SW_WEB", "SW(APP)": "SW_APP", "SW(BA)": "SW_BA", PM: "PM",
  "ERP(FI)": "ERP_FI", "ERP(CO)": "ERP_CO", "ERP(MM)": "ERP_MM", "ERP(SD)": "ERP_SD", "ERP(PP)": "ERP_PP",
  "Security(네트워크/클라우드)": "SEC_NETWORK", "Security(보안진단/침투테스트)": "SEC_PENTEST",
  "Security(PC/서버/내부정보)": "SEC_PCSERVER", "Security(개인정보/컴플라이언스)": "SEC_PRIVACY",
  QA: "QA", TA: "TA", AA: "AA",
  "DBA(Oracle)": "DBA_ORACLE", "DBA(MSSQL)": "DBA_MSSQL",
  DA: "DA",
  "AI(언어)": "AI_LANGUAGE", "AI(비전)": "AI_VISION", "AI(MLOps)": "AI_MLOPS",
  DS: "DS", DE: "DE", Infra: "INFRA", Cloud: "CLOUD", "N/W": "NW",
};

/** 접미사의 모양: 대문자 · 숫자 · 밑줄(마디마다 하나), 글자가 하나 이상. 하이픈은 없다 */
export const SUFFIX_PATTERN = /^(?=[A-Z0-9_]*[A-Z])[A-Z0-9]+(?:_[A-Z0-9]+)*$/;

export const suffixOfField = (field: string): string | null => (Object.hasOwn(FIELD_CODE_SUFFIX, field) ? FIELD_CODE_SUFFIX[field] : null);
const FIELD_OF_SUFFIX = new Map(Object.entries(FIELD_CODE_SUFFIX).map(([field, suffix]) => [suffix, field] as const));
export const fieldOfSuffix = (suffix: string): string | null => FIELD_OF_SUFFIX.get(suffix) ?? null;

/** 전체 회차 안내 코드. 한 회차의 모든 안내 코드는 이 값으로 시작한다.
 *  원본 확인 흐름의 분야별 회차(id가 「2027-1-SW_WEB」)는 id를 그대로 써서 분야 회차마다 안내 코드가 갈린다. 같은 연도·차수에 옛 키와 분야 키가 함께 있으면 접두사가 겹치므로 createBatch가 막는다 */
export const baseNoticeCode = (round: RoundRef): string => `CONTOSO-${round.id ?? `${round.year}-${round.round}`}`;

/** 범위의 안내 코드. 분야 접미사가 없는 이름은 요청을 보내기 전에 여기서 멈춘다 */
export function noticeCodeFor(round: RoundRef, scope: NoticeScope = ALL_SCOPE): string {
  const base = baseNoticeCode(round);
  if (scope.kind === "all") return base;
  const suffix = suffixOfField(scope.field);
  if (!suffix) throw new Error(`기술분야 「${scope.field}」는 분야별 안내 코드 접미사가 정해져 있지 않아 분야 안내로 쓸 수 없습니다. 전체 회차 안내에는 담깁니다`);
  return `${base}-${suffix}`;
}

/** 결과안내 행의 안내명(Title). 담당자 알림 메일(검증 요약 · 승인 요청 · 발송 결과)의 제목에 들어가 안내 건을 구분한다 */
export function noticeTitle(round: RoundRef, scope: NoticeScope = ALL_SCOPE): string {
  const head = `${round.year}년 ${round.round}차 기술인증제 결과 안내`;
  return scope.kind === "field" ? `${head} · ${scope.field}` : head;
}

/** 화면 문구용: 「전체 회차 안내」 · 「SW(WEB) 분야 안내」 */
export const scopeName = (scope: NoticeScope): string => (scope.kind === "all" ? "전체 회차 안내" : `${scope.field} 분야 안내`);

/** 안내 코드가 가리키는 범위. field가 null이면 접미사 모양은 맞지만 표에 없는 값 (다른 곳에서 만든 분야 안내일 수 있다) */
export type CodeScope = { kind: "all" } | { kind: "field"; field: string | null; suffix: string };

/** code가 base 회차의 안내 코드면 그 범위, 아니면 null. 「CONTOSO-2026-10」은 「CONTOSO-2026-1」 회차가 아니다 */
export function scopeOfNoticeCode(code: string, base: string): CodeScope | null {
  if (code === base) return { kind: "all" };
  if (!code.startsWith(`${base}-`)) return null;
  const suffix = code.slice(base.length + 1);
  return SUFFIX_PATTERN.test(suffix) ? { kind: "field", field: fieldOfSuffix(suffix), suffix } : null;
}
export const isRoundNoticeCode = (code: string, base: string): boolean => scopeOfNoticeCode(code, base) !== null;

/** 화면용 이름: 「전체 회차」 · 「SW(WEB) 분야」. 같은 연·차수의 다른 분야 회차 코드는 「SW(BA) 분야 회차」, 묶음 코드는 「묶음: PM · QA」. 그 밖의 코드는 그대로 */
export function scopeLabel(code: string, base: string): string {
  if (isBundleCode(code)) return bundleLabel(code);
  const scope = scopeOfNoticeCode(code, base);
  if (!scope) {
    const slug = /^CONTOSO-\d{4}-\d{1,2}-([A-Z0-9_]+)(?:-|$)/.exec(code)?.[1];
    return slug ? `${fieldOfSuffix(slug) ?? slug} 분야 회차` : code;
  }
  return scope.kind === "all" ? "전체 회차" : scope.field ? `${scope.field} 분야` : `분야 ${scope.suffix}`;
}

/** 전체 코드가 맨 앞, 그다음 표준 기술분야 순서, 표에 없는 접미사는 코드순, 묶음 코드는 맨 뒤 */
export function compareNoticeCodes(base: string): (a: string, b: string) => number {
  const rank = (code: string) => {
    if (isBundleCode(code)) return STD_FIELD_ORDER.length + 1;
    const scope = scopeOfNoticeCode(code, base);
    if (scope?.kind === "all") return -1;
    const i = scope?.kind === "field" && scope.field ? STD_FIELD_ORDER.indexOf(scope.field) : -1;
    return i < 0 ? STD_FIELD_ORDER.length : i;
  };
  return (a, b) => rank(a) - rank(b) || a.localeCompare(b);
}

/** 한 회차의 안내 코드 전부. 전체 코드는 결과안내 행이 없어도 넣고(맨 앞), 읽은 행의 코드는 중복 없이 뒤에 붙인다 */
export function roundCodes(base: string, notices: readonly { code?: string }[]): string[] {
  const rest = [...new Set(notices.map((n) => n.code).filter((c): c is string => !!c && c !== base))];
  return [base, ...rest];
}

// ───── 여러 분야 묶음 안내 (J112) ─────
// 기술직군마다 회차가 따로라(id 「2027-1-PM」) 회차마다 안내 건이 하나씩 생긴다. 같은 연·차수의 분야 회차 여러 개를 골라 안내 건 하나로 쓴다.
// 흐름은 안내 코드 하나로만 대상자를 고르므로 바꾸지 않는다. 같은 회차들을 다시 고르면 같은 코드가 나와 같은 안내 건에 다시 쓴다(멱등)

const BUNDLE_MARK = "MULTI";
/** 온라인 회차 키 꼬리. intakeKeys.ONLINE_KEY_SLUG와 같은 값이다 (intakeKeys가 이 파일을 읽어 순환을 피해 따로 둔다. 시험이 같은지 본다) */
export const ONLINE_SLUG = "_ON";
const MEMBER_KEY = /^(\d{4}-\d{1,2})-([A-Z0-9]+(?:_[A-Z0-9]+)*)$/;
const BUNDLE_CODE = /^CONTOSO-(\d{4}-\d{1,2})-MULTI((?:-[A-Z0-9]+(?:_[A-Z0-9]+)*){2,})$/;
/** 묶음 안내 코드의 최대 길이. 대상자 행 키(「안내코드|EmployeeId」, 한 줄 텍스트 255자)에 여유를 둔다. 넘으면 나눠서 묶는다 */
export const BUNDLE_CODE_MAX = 200;
/** 묶음 안내명의 최대 길이. 담당자 알림 메일 제목에 들어간다. 넘으면 「외 N개 분야」로 줄인다 */
export const BUNDLE_TITLE_MAX = 120;

/** 분야 회차 키 꼬리 → 화면 이름 (roundGroups의 회차 이름과 같은 규칙): 「PM」 · 「PM 온라인」 · 표에 없으면 꼬리 그대로 */
export function slugLabel(slug: string): string {
  const field = fieldOfSuffix(slug);
  if (field) return field;
  const offline = slug.endsWith(ONLINE_SLUG) ? fieldOfSuffix(slug.slice(0, -ONLINE_SLUG.length)) : null;
  return offline ? `${offline} 온라인` : slug;
}

/** 분야 회차 키 꼬리 순서 (roundGroups와 같은 규칙): 표준 기술분야 순서, 같은 분야면 오프라인 먼저, 표에 없으면 뒤에 꼬리순 */
function compareSlugs(a: string, b: string): number {
  const parts = (slug: string) => {
    const offline = !fieldOfSuffix(slug) && slug.endsWith(ONLINE_SLUG) ? fieldOfSuffix(slug.slice(0, -ONLINE_SLUG.length)) : null;
    const field = offline ?? fieldOfSuffix(slug);
    const i = field ? STD_FIELD_ORDER.indexOf(field) : -1;
    return { rank: i < 0 ? STD_FIELD_ORDER.length : i, online: offline ? 1 : 0 };
  };
  const pa = parts(a), pb = parts(b);
  return pa.rank - pb.rank || pa.online - pb.online || a.localeCompare(b);
}

/** 분야 회차 키(「2027-1-PM」)를 연·차수(「2027-1」)와 꼬리(「PM」)로 나눈다. 분야 회차 키가 아니면 null */
export function splitMemberKey(key: string): { roundKey: string; slug: string } | null {
  const m = MEMBER_KEY.exec(key);
  return m ? { roundKey: m[1], slug: m[2] } : null;
}

/** 같은 연·차수 분야 회차들(키)의 묶음 안내 코드. 고른 순서와 관계없이 같은 회차들이면 같은 코드다. 묶을 수 없으면 이유를 담아 던진다 (요청을 보내기 전) */
export function bundleNoticeCode(memberKeys: Iterable<string>): string {
  const slugs = new Set<string>();
  let roundKey = "";
  for (const key of memberKeys) {
    const part = splitMemberKey(key);
    if (!part || part.slug === BUNDLE_MARK) throw new Error(`「${key}」는 분야 회차가 아니라 묶음에 넣을 수 없습니다. 같은 연도·차수의 분야 회차(예: 2027-1-PM)만 묶습니다`);
    if (roundKey && part.roundKey !== roundKey) throw new Error(`묶음에는 같은 연도·차수의 분야 회차만 넣습니다 (${roundKey} · ${part.roundKey})`);
    roundKey = part.roundKey;
    slugs.add(part.slug);
  }
  if (slugs.size < 2) throw new Error("묶음 안내는 분야 회차를 2개 이상 골라야 합니다");
  const code = `CONTOSO-${roundKey}-${BUNDLE_MARK}-${[...slugs].sort(compareSlugs).join("-")}`;
  if (code.length > BUNDLE_CODE_MAX) throw new Error(`고른 분야 회차가 많아 묶음 안내 코드가 ${BUNDLE_CODE_MAX}자를 넘습니다(${code.length}자). 두 묶음 이상으로 나눠서 묶으세요`);
  return code;
}

export interface BundleRef { roundKey: string; slugs: string[] }
/** 묶음 안내 코드면 연·차수와 담은 분야 회차 꼬리들, 아니면 null */
export function parseBundleCode(code: string): BundleRef | null {
  const m = BUNDLE_CODE.exec(code);
  return m ? { roundKey: m[1], slugs: m[2].slice(1).split("-") } : null;
}
export const isBundleCode = (code: string): boolean => parseBundleCode(code) !== null;

/** 이 묶음 안내 코드가 이 분야 회차(batchId 「2027-1-PM」)를 담는가 */
export function bundleIncludes(code: string, batchId: string): boolean {
  const bundle = parseBundleCode(code);
  const member = splitMemberKey(batchId);
  return !!bundle && !!member && bundle.roundKey === member.roundKey && bundle.slugs.includes(member.slug);
}

/** 운영 현황용: 묶음 안내의 대상자 행에는 담은 다른 회차 사람도 있다. 묶음 행은 이 회차 사람(ids)의 것만 남긴다 (다른 회차 사람은 그 회차의 운영 현황에서 센다). 묶음이 아닌 안내 건의 행은 그대로 */
export function ownBundleRows<T extends { key: string; noticeCode?: string }>(rows: readonly T[], ids: ReadonlySet<string>): T[] {
  return rows.filter((r) => !r.noticeCode || !isBundleCode(r.noticeCode) || ids.has(r.key));
}

const bundleLabels = (code: string): string[] => parseBundleCode(code)?.slugs.map(slugLabel) ?? [];
/** 화면용 이름: 「묶음: PM · SW(BA) · QA」 */
export const bundleLabel = (code: string): string => `묶음: ${bundleLabels(code).join(" · ")}`;
/** 화면 문구용 (scopeName처럼): 「묶음 안내(PM · SW(BA) · QA)」 */
export const bundleName = (code: string): string => `묶음 안내(${bundleLabels(code).join(" · ")})`;

/** 묶음 결과안내 행의 안내명(Title). 담당자 알림 메일 제목에서 안내 건을 구분하도록 담은 분야를 적고, 길면 「외 N개 분야」로 줄인다.
 *  응시자가 받는 메일 제목(MailSubject)은 범위와 관계없이 같다 */
export function bundleTitle(code: string): string {
  const bundle = parseBundleCode(code);
  if (!bundle) throw new Error(`「${code}」는 묶음 안내 코드가 아닙니다`);
  const [year, round] = bundle.roundKey.split("-");
  const head = `${year}년 ${Number(round)}차 기술인증제 결과 안내 · 묶음: `;
  const labels = bundle.slugs.map(slugLabel);
  let n = labels.length;
  const titleOf = (k: number) => head + labels.slice(0, k).join(" · ") + (k < labels.length ? ` 외 ${labels.length - k}개 분야` : "");
  while (n > 1 && titleOf(n).length > BUNDLE_TITLE_MAX) n--;
  return titleOf(n);
}

// ───── 분야 선택지 ─────

export interface FieldChoice {
  field: string;
  /** 그 분야 응시자 수 */
  count: number;
  /** 안내 코드 접미사. null이면 분야 안내로 쓸 수 없는 이름 (전체 회차 안내에만 담긴다) */
  suffix: string | null;
}

/** 응시자들의 표준 기술분야(사람마다 하나) → 분야 선택지. 표준 순서가 먼저, 표에 없는 이름은 가나다순. 분야 이름이 빈 사람은 센 선택지에 넣지 않는다 */
export function fieldChoices(fields: Iterable<string>): FieldChoice[] {
  const counts = new Map<string, number>();
  for (const raw of fields) { const field = raw.trim(); if (field) counts.set(field, (counts.get(field) ?? 0) + 1); }
  const rank = (field: string) => { const i = STD_FIELD_ORDER.indexOf(field); return i < 0 ? STD_FIELD_ORDER.length : i; };
  return [...counts].sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b, "ko")).map(([field, count]) => ({ field, count, suffix: suffixOfField(field) }));
}

/** 이 범위에 쓸 사람인가. 전체 회차는 모두, 분야는 그 분야 사람만 */
export const inScope = (scope: NoticeScope, field: string): boolean => scope.kind === "all" || scope.field === field.trim();

// ───── 겹침: 한 사람이 같은 회차의 두 안내 건에 있으면 두 번 받는다 ─────
// 대상자 행의 고유 키는 「안내코드|EmployeeId」라 안내 코드가 다르면 SharePoint가 겹침을 막지 못한다. 앱이 쓰기 전에 막는다

export interface Overlap { id: string; noticeCode: string; status: string }

/** 이 안내 건(ownCode)의 대상(targetIds)이 같은 회차의 다른 안내 건에도 행이 있는 경우. 「제외」 행은 보내지 않는 행이라 겹침이 아니다.
 *  상태가 비었거나 낱말이 낯설어도 보낼 수 있는 행으로 보고 겹침으로 센다. 안내 코드를 모르는 행(noticeCode 없음)은 판단하지 않는다 */
export function findOverlaps(targetIds: Iterable<string>, ownCode: string, rows: readonly OpsRecipient[]): Overlap[] {
  const targets = new Set(targetIds);
  const seen = new Set<string>();
  const found: Overlap[] = [];
  for (const r of rows) {
    if (r.noticeCode === undefined || r.noticeCode === ownCode || r.status === "제외" || !targets.has(r.key)) continue;
    const slot = `${r.noticeCode}|${r.key}`;
    if (seen.has(slot)) continue;
    seen.add(slot);
    found.push({ id: r.key, noticeCode: r.noticeCode, status: r.status });
  }
  return found;
}

export interface OverlapCheck {
  overlaps: readonly Overlap[];
  /** 다른 안내 건을 빠짐없이 읽지 못했다 (한 번에 읽는 행 상한 초과). 겹침이 없다고 말할 수 없다 */
  incomplete: boolean;
}

export interface OverlapContext {
  /** 쓰려는 범위의 이름. scopeName(scope) */
  ownLabel: string;
  /** 쓰려는 범위의 대상 인원 */
  people: number;
  /** 다른 안내 건의 코드 → 화면 이름 */
  labelOf: (code: string) => string;
  /** 사람의 식별 키 → 이름 (모르면 undefined) */
  nameOf?: (id: string) => string | undefined;
}

const NAMES_SHOWN = 5;

/** 쓰면 안 되는 이유(화면에 그대로 보인다). 써도 되면 null. 겹침이 있으면 그 이유를, 읽기가 모자라 알 수 없으면 알 수 없다는 이유를 돌려준다 */
export function overlapBlockReason(check: OverlapCheck, ctx: OverlapContext): string | null {
  if (check.overlaps.length) {
    const ids = [...new Set(check.overlaps.map((o) => o.id))];
    const names = ids.map((id) => ctx.nameOf?.(id) ?? id);
    const shown = names.slice(0, NAMES_SHOWN).join(", ") + (names.length > NAMES_SHOWN ? ` 외 ${names.length - NAMES_SHOWN}명` : "");
    const byCode = new Map<string, Map<string, number>>();
    for (const o of check.overlaps) {
      const statuses = byCode.get(o.noticeCode) ?? new Map<string, number>();
      statuses.set(o.status || "상태 없음", (statuses.get(o.status || "상태 없음") ?? 0) + 1);
      byCode.set(o.noticeCode, statuses);
    }
    const where = [...byCode].map(([code, statuses]) => `${ctx.labelOf(code)} 안내 건(${code}): ${[...statuses].map(([status, n]) => `${status} ${n}명`).join(" · ")}`).join(" / ");
    return `${ctx.ownLabel}의 대상 ${ctx.people}명 중 ${ids.length}명(${shown})이 같은 회차의 다른 안내 건에 이미 올라 있어 아무것도 쓰지 않았습니다. 그대로 쓰면 같은 결과를 두 번 받는 사람이 생깁니다. `
      + `겹친 곳 — ${where}. 한 사람은 안내 건 한 곳에만 둡니다. 아직 보내지 않은 행은 SharePoint 대상자 목록에서 SendStatus를 「제외」로 바꾸면 겹침이 풀립니다. `
      + "이미 「발송완료」인 사람은 되돌릴 수 없으니, 그 사람이 들어가는 범위로는 쓸 수 없습니다.";
  }
  if (check.incomplete) {
    return `같은 회차의 다른 안내 건을 한 번에 읽는 상한까지 읽고도 끝나지 않아, ${ctx.ownLabel}의 대상이 다른 안내 건에도 있는지 확인할 수 없습니다. 아무것도 쓰지 않았습니다. SharePoint 대상자 목록에서 직접 확인하세요.`;
  }
  return null;
}
