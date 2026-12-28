/** 처리 실패의 원인 파일 (결정기록 J92).
 *  변환기(TS crRun.ts · Python convert_real_inputs.py)는 [실패] 줄 바로 뒤에 `[원인] {"track","kind","topic","files"}` 줄을 적는다.
 *  여기서는 그 줄을 서버 기록(RunError · 검증 로그)에서 꺼내고, 화면에 보일 원인 종류 · 원인 파일 · 고칠 곳과 SharePoint 「열기」 주소를 만든다.
 *  처리기록 요약에서 뺄 내부 줄([가정] · [안내] · [요약] · [원인])도 여기서 지운다. 원본 기록은 「자세히 보기」에 그대로 둔다. */
import type { FaultKind, FaultRole, FaultTopic } from "../engine/convert/errors.ts";
import { fileUrlOf } from "./explanationFolder.ts";

export interface CauseFile { role: FaultRole | null; name: string | null }
export interface FailureCause { track: string; kind: FaultKind; topic: FaultTopic; files: CauseFile[] }
/** 저장된 원본 파일(Run.manifest의 한 줄) */
export interface StoredFile { fileName: string; serverRelativePath: string }

export const NO_CAUSE_FILE = "원인 파일을 특정하지 못했습니다";

export const CAUSE_KIND_LABEL: Readonly<Record<FaultKind, string>> = { single: "파일 하나의 문제", cross: "파일 간 맞춤 문제" };
const KIND_NOTE: Readonly<Record<FaultKind, string>> = {
  single: "이 파일만 고치면 됩니다.",
  cross: "아래 파일들이 서로 맞지 않습니다. 어느 쪽이 맞는지 확인해 틀린 쪽을 고치세요.",
};

export const ROLE_LABEL: Readonly<Record<FaultRole, string>> = {
  quiz: "Monito 문항별 점수(quiz)",
  results: "Monito 최종 점수(results)",
  links: "Monito 결과 링크(links)",
  word: "문항 Word",
  hr: "인사기본사항(인사 파일)",
  mapping: "문항별 핵심스킬 매핑표",
  criteria: "기술인증제 및 기준 정보 통합파일",
  core: "핵심스킬 정의",
  alias: "별칭표(name_aliases.json)",
};

// 원인 주제 → 고칠 곳 한 줄. 파일 이름은 바로 위 목록에 있으므로 「이 파일」 · 「위 파일들」로 가리킨다
const FIX: Readonly<Record<FaultTopic, string>> = {
  open: "이 파일의 암호 · 문서보안(DRM) · 보안 레이블을 풀고 엑셀은 .xlsx, Word는 .docx로 다시 저장해 올리세요.",
  shape: "이 파일의 시트 이름 · 열 이름이 정해진 양식과 같은지 확인해 고친 뒤 다시 올리세요.",
  value: "이 파일에서 위 사유에 적힌 값을 고친 뒤 다시 올리세요.",
  missing: "빠진 파일을 올리세요. 이미 올렸다면 파일 이름이 이름 규칙에 맞는지 확인하세요.",
  duplicate: "같은 종류의 파일이 여러 개라 어느 것을 쓸지 정하지 못했습니다. 이번에 쓸 파일 하나만 남기고 다시 올리세요.",
  roster: "Monito 결과의 응시 완료자가 인사 파일에 있는지(올린 인사 파일이 최신인지), 인사 파일의 신청 분야 · 신청여부가 맞는지 확인하세요. 인사 파일이 최신이 아니면 최신 파일로 바꿔 올리세요.",
  set: "Monito 결과의 문항 제목과 맞는 문항 Word(Set)인지 확인하고, 이번 회차에 쓴 Set의 Word만 남겨 다시 올리세요.",
  questions: "Monito 결과의 「[점수] - 문항 제목」 열과 문항 Word의 문항 제목이 같은지 확인해 틀린 쪽을 고치세요.",
  mapping: "문항 Word의 문항(Set)이 매핑표에 모두 있는지 확인하고, 빠진 문항을 매핑표에 넣으세요.",
  skills: "매핑표에 적힌 핵심스킬 이름이 핵심스킬 정의 파일에 있는지 확인해 틀린 쪽을 고치세요.",
  name: "결과 파일 이름의 회차 · 분야가 고른 회차 · 분야와 같은지 확인하세요. 다르면 파일 이름을 고치거나 맞는 회차 · 분야를 골라 다시 올리세요.",
};

const KINDS = new Set<string>(Object.keys(CAUSE_KIND_LABEL));
const ROLES = new Set<string>(Object.keys(ROLE_LABEL));
const TOPICS = new Set<string>(Object.keys(FIX));

const CAUSE_TAG = "[원인]";
const ANY_TAG = /\[(실패|원인|가정|안내|경고|완료|요약)\]/g;
/** 사용자에게 뜻이 없는 변환기 내부 줄. [원인]은 화면이 따로 풀어 보여 주므로 요약 글에서는 뺀다 */
const INTERNAL = new Set(["가정", "안내", "요약"]);

/** text[start]가 '{'일 때 짝이 맞는 '}' 다음 위치. 문자열 안의 괄호는 세지 않는다. 짝이 없으면(저장 길이에서 잘림) -1 */
function jsonEnd(text: string, start: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === "\\") i++;
      else if (ch === "\"") quoted = false;
      continue;
    }
    if (ch === "\"") quoted = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i + 1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

function toCause(value: unknown): FailureCause | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  if (typeof item.track !== "string" || !KINDS.has(item.kind as string) || !TOPICS.has(item.topic as string) || !Array.isArray(item.files)) return null;
  const files: CauseFile[] = [];
  for (const file of item.files as unknown[]) {
    if (!file || typeof file !== "object") return null;
    const { role, name } = file as Record<string, unknown>;
    const known = typeof role === "string" && ROLES.has(role) ? role as FaultRole : null;
    const named = typeof name === "string" && name.trim() ? name : null;
    if (known === null && named === null) continue;
    if (!files.some(other => other.role === known && other.name === named)) files.push({ role: known, name: named });
  }
  return { track: item.track, kind: item.kind as FaultKind, topic: item.topic as FaultTopic, files };
}

interface CauseSpan { start: number; end: number; cause: FailureCause | null }

/** 글 안의 [원인] 줄 위치와 읽은 값. JSON이 잘렸거나 모양이 다르면 cause = null(그 줄은 버린다) */
function causeSpans(text: string): CauseSpan[] {
  const spans: CauseSpan[] = [];
  let at = text.indexOf(CAUSE_TAG);
  while (at >= 0) {
    let open = at + CAUSE_TAG.length;
    while (open < text.length && /\s/.test(text[open])) open++;
    const end = text[open] === "{" ? jsonEnd(text, open) : -1;
    let cause: FailureCause | null = null;
    if (end > 0) {
      try { cause = toCause(JSON.parse(text.slice(open, end))); } catch { cause = null; }
    }
    // 읽지 못한 줄은 다음 기록 표시까지(없으면 끝까지)를 [원인] 줄로 본다
    let stop = end;
    if (stop < 0) {
      ANY_TAG.lastIndex = at + CAUSE_TAG.length;
      stop = ANY_TAG.exec(text)?.index ?? text.length;
    }
    spans.push({ start: at, end: stop, cause });
    at = text.indexOf(CAUSE_TAG, stop);
  }
  return spans;
}

/** RunError · 검증 로그 Detail에서 [원인] 줄을 모두 읽는다. 같은 원인이 여러 곳에 있으면 한 번만, 처음 나온 순서대로 */
export function parseCauses(texts: readonly (string | null | undefined)[]): FailureCause[] {
  const out: FailureCause[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const { cause } of causeSpans(text)) {
      if (!cause) continue;
      const key = JSON.stringify(cause);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cause);
    }
  }
  return out;
}

/** 처리기록 요약에 보일 글: [가정] · [안내] · [요약] 줄과 [원인] 줄을 뺀다. [실패] · [경고] · [완료]와 앞 문장은 그대로 둔다.
 *  서버 기록은 줄바꿈이 빈칸으로 바뀌어 있을 수 있어 줄 단위가 아니라 기록 표시([…]) 위치로 자른다 */
export function stripInternalLogText(text: string): string {
  if (!text) return text;
  const causes = causeSpans(text);
  let out = "";
  let at = 0;
  ANY_TAG.lastIndex = 0;
  for (let match = ANY_TAG.exec(text); match; match = ANY_TAG.exec(text)) {
    if (match.index < at) { ANY_TAG.lastIndex = at; continue; }
    const tag = match[1];
    if (tag === "원인") {
      const span = causes.find(item => item.start === match!.index);
      const end = span ? span.end : text.length;
      out += text.slice(at, match.index);
      at = end;
      ANY_TAG.lastIndex = end;
    } else if (INTERNAL.has(tag)) {
      out += text.slice(at, match.index);
      ANY_TAG.lastIndex = match.index + match[0].length;
      const next = ANY_TAG.exec(text);
      at = next ? next.index : text.length;
      ANY_TAG.lastIndex = at;
    }
  }
  out += text.slice(at);
  if (out === text) return text;
  return out.split("\n").map(line => line.replace(/[ \t]{2,}/g, " ").trimEnd()).filter(line => line.trim()).join("\n").trim();
}

/** 서버 상대 경로(/sites/…) → SharePoint 열기 주소. 경로 조각마다 주소 인코딩(한글 · 공백 · # · % · 대괄호)하고 Office 웹으로 열리게 ?web=1을 붙인다.
 *  사이트 기준 경로가 아니면(빈 값 · 상대 경로 · // · . · ..) 주소를 만들지 않는다 */
export function sourceUrl(origin: string, serverRelativePath: string): string | null {
  if (!origin || !serverRelativePath || !serverRelativePath.startsWith("/") || serverRelativePath.startsWith("//")) return null;
  const parts = serverRelativePath.split("/").slice(1);
  if (parts.some(part => part === "" || part === "." || part === "..")) return null;
  return fileUrlOf(origin, serverRelativePath);
}

/** 사이트 주소의 origin (예: https://contoso.sharepoint.com). 읽지 못하면 "" (링크를 만들지 않는다) */
export function originOf(siteUrl: string): string {
  try { return new URL(siteUrl).origin; } catch { return ""; }
}

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** 변환기가 적은 파일 이름 → 저장된 원본(Run.manifest)의 열기 주소. 공통 파일이 다른 폴더에 있어도 manifest의 실제 경로로 간다. 없으면 null */
export function storedFileUrl(name: string, stored: readonly StoredFile[], origin: string): string | null {
  const key = nameKey(name);
  const hit = stored.find(file => nameKey(file.fileName) === key) ?? stored.find(file => nameKey(baseName(file.serverRelativePath)) === key);
  return hit ? sourceUrl(origin, hit.serverRelativePath) : null;
}

export interface CauseFileView { role: string; name: string | null; url: string | null }
export interface CauseView { key: string; track: string; kind: FaultKind; kindLabel: string; kindNote: string; files: CauseFileView[]; fix: string }

/** 화면에 그릴 원인 목록 */
export function causeViews(causes: readonly FailureCause[], stored: readonly StoredFile[], origin: string): CauseView[] {
  return causes.map((cause, index) => ({
    key: `${index}|${cause.track}|${cause.kind}|${cause.topic}`,
    track: cause.track,
    kind: cause.kind,
    kindLabel: CAUSE_KIND_LABEL[cause.kind],
    kindNote: KIND_NOTE[cause.kind],
    files: cause.files.map(file => ({
      role: file.role ? ROLE_LABEL[file.role] : "파일",
      name: file.name,
      url: file.name ? storedFileUrl(file.name, stored, origin) : null,
    })),
    fix: FIX[cause.topic],
  }));
}

/** 원인 종류 · 주제별 고칠 곳 (시험 · 결정기록 기준표용) */
export const causeFix = (cause: Pick<FailureCause, "topic">): string => FIX[cause.topic];
