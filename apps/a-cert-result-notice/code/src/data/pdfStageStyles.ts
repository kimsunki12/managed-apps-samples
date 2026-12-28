// PDF용 숨은 iframe(about:blank)에 앱 스타일을 옮기는 도구와 글꼴 다시 받기.
// iframe이 <link>로 CSS를 다시 받으면 서버가 가끔 빈 MIME · 오류로 답해(Contoso 2026-11-17 일괄 생성 3명 연속 실패)
// 이미 읽힌 document.styleSheets의 규칙 글을 <style>로 옮긴다. 규칙을 읽을 수 없는 시트만 예전처럼 <link>로 받는다.

/** CSSOM에서 쓰는 부분만(시험에서 가짜로 만들 수 있게). cssRules는 다른 출처 시트면 읽을 때 SecurityError를 던진다 */
export interface StageRule {
  readonly type: number;
  readonly cssText: string;
  readonly href?: string;
  readonly media?: { readonly mediaText: string } | null;
  readonly styleSheet?: StageSheet | null;
}
export interface StageSheet {
  readonly href: string | null;
  readonly cssRules: ArrayLike<StageRule> | null;
}
export type StagePart = { kind: "style"; css: string; media: string } | { kind: "link"; href: string; media: string };

const IMPORT_RULE = 3; // CSSRule.IMPORT_RULE
const MAX_IMPORT_DEPTH = 8;

export function sheetRules(sheet: StageSheet): StageRule[] | undefined {
  try {
    const rules = sheet.cssRules;
    return rules ? Array.from(rules) : undefined;
  } catch {
    return undefined;
  }
}

/** 상대 주소면 base로 푼 절대 주소, 그대로 둘 주소(data: · http: · blob: 같은 절대 주소, //host, #조각, 빈 값)면 undefined */
export function absoluteCssUrl(raw: string, base: string): string | undefined {
  const url = raw.trim();
  if (!url || url.startsWith("#") || url.startsWith("//") || url.includes("\\") || /^[a-z][a-z0-9+.-]*:/i.test(url)) return undefined;
  try {
    return new URL(url, base).href;
  } catch {
    return undefined;
  }
}

const CSS_URL = /url\(\s*(?:"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|([^"'()\s]*))\s*\)/gi;
/** CSS 글 안의 url(...)에서 상대 주소만 base 기준 절대 주소로 바꾼다. 따옴표가 없던 것은 큰따옴표로 감싼다 */
export function rewriteCssUrls(css: string, base: string): string {
  return css.replace(CSS_URL, (whole, double?: string, single?: string, bare?: string) => {
    const resolved = absoluteCssUrl(double ?? single ?? bare ?? "", base);
    if (resolved === undefined) return whole;
    const quote = single !== undefined ? "'" : '"';
    return `url(${quote}${resolved.replaceAll(quote, encodeURIComponent(quote))}${quote})`;
  });
}

/**
 * 시트마다 iframe에 넣을 조각(<style> 글 또는 <link> 주소)을 순서대로 만든다.
 * @import는 읽을 수 있으면 그 자리에 규칙을 펼치고, 읽을 수 없으면 그 import만 <link>로 받는다. skip이 참인 규칙은 옮기지 않는다
 */
export function stageStyleParts(sheets: Iterable<StageSheet>, baseURI: string, skip: (rule: StageRule) => boolean = () => false): StagePart[] {
  const parts: StagePart[] = [];
  const appendRules = (rules: StageRule[], base: string, media: string, depth: number) => {
    let buffer: string[] = [];
    const flush = () => {
      if (buffer.length) parts.push({ kind: "style", css: buffer.join("\n"), media });
      buffer = [];
    };
    for (const rule of rules) {
      if (rule.type === IMPORT_RULE) {
        flush();
        const href = rule.href ? absoluteCssUrl(rule.href, base) ?? rule.href : undefined;
        const importMedia = rule.media?.mediaText || media;
        const inner = rule.styleSheet && depth < MAX_IMPORT_DEPTH ? sheetRules(rule.styleSheet) : undefined;
        if (inner) appendRules(inner, rule.styleSheet?.href || href || base, importMedia, depth + 1);
        else if (href) parts.push({ kind: "link", href, media: importMedia });
        continue;
      }
      if (!skip(rule)) buffer.push(rewriteCssUrls(rule.cssText, base));
    }
    flush();
  };
  for (const sheet of sheets) {
    const rules = sheetRules(sheet);
    if (rules) appendRules(rules, sheet.href || baseURI, "", 0);
    else if (sheet.href) parts.push({ kind: "link", href: sheet.href, media: "" });
  }
  return parts;
}

/** 글꼴 다시 받기 전 기다림(ms). 3번(처음 + 2번 더) 받아 본다 */
export const FONT_RETRY_DELAYS_MS: readonly number[] = [2_000, 4_000];

// @font-face 설명자 → FontFace 설명자(FontFaceDescriptors) 이름
const FONT_FACE_DESCRIPTORS: readonly (readonly [string, string])[] = [
  ["font-style", "style"], ["font-weight", "weight"], ["font-stretch", "stretch"], ["unicode-range", "unicodeRange"],
  ["font-feature-settings", "featureSettings"], ["font-display", "display"], ["ascent-override", "ascentOverride"],
  ["descent-override", "descentOverride"], ["line-gap-override", "lineGapOverride"], ["size-adjust", "sizeAdjust"],
];
export interface StageFontFace { family: string; descriptors: Record<string, string> }
/**
 * @font-face 규칙(CSSFontFaceRule.style)에서 글꼴 이름과 설명자를 읽는다. 이것과 이미 받은 글꼴 바이트로 new FontFace(...)를 만든다.
 * 앱 CSP가 font-src 'self'라 iframe에 data: 글꼴 주소를 넣으면 막힌다(Contoso 2026-11-19). 바이트로 만든 FontFace는 주소를 읽지 않아 CSP와 무관하다
 */
export function fontFaceInit(style: { getPropertyValue(name: string): string }): StageFontFace {
  const raw = style.getPropertyValue("font-family").trim();
  const quoted = /^(["'])((?:\\.|(?!\1).)*)\1$/.exec(raw);
  const family = quoted ? quoted[2].replace(/\\(.)/g, "$1") : raw;
  const descriptors: Record<string, string> = {};
  for (const [css, key] of FONT_FACE_DESCRIPTORS) {
    const value = style.getPropertyValue(css).trim();
    if (value) descriptors[key] = value;
  }
  return { family, descriptors };
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal!.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

const retryableStatus = (status: number) => status === 429 || status >= 500;

/**
 * 네트워크 오류 · HTTP 429 · 5xx면 delaysMs만큼 기다렸다가 다시 받는다(delaysMs 길이만큼 더).
 * 그 밖의 4xx는 바로 돌려준다. 끝까지 실패하면 마지막 응답(ok 아님)을 돌려주거나 마지막 오류를 던진다. signal이 끊기면 기다림도 멈춘다
 */
export async function fetchWithRetry(input: string | URL, options: {
  signal?: AbortSignal;
  delaysMs?: readonly number[];
  fetchImpl?: (input: string | URL, init: RequestInit) => Promise<Response>;
} = {}): Promise<Response> {
  const { signal, delaysMs = FONT_RETRY_DELAYS_MS } = options;
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  let failure: { response: Response } | { error: unknown } = { error: new Error("PDF 글꼴을 받지 못했습니다.") };
  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    signal?.throwIfAborted();
    try {
      const response = await fetchImpl(input, { signal });
      if (response.ok || !retryableStatus(response.status)) return response;
      failure = { response };
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      failure = { error };
    }
    if (attempt === delaysMs.length) break;
    if ("response" in failure) await failure.response.body?.cancel().catch(() => {});
    await abortableDelay(delaysMs[attempt], signal);
  }
  if ("response" in failure) return failure.response;
  throw failure.error;
}
