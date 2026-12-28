import { renderToStaticMarkup } from "react-dom/server";
import { toCanvas } from "html-to-image";
import { PDFDocument } from "pdf-lib";
import { ResultReport } from "../components/ResultReport";
import { fitTargetBasis } from "../components/targetBasisFit";
import { fitCertNames } from "../components/certNameFit";
import { fitTrendFields, fitTrendGrades } from "../components/trendFieldFit";
import { fitTrendFlags } from "../components/trendFlagFit";
import { buildReportModel } from "../domain/reportModel";
import { reportInputFromCandidate } from "../domain/fromCandidate";
import { STALE_VIBE_PDF_BLOCK, staleVibeScore } from "../domain/vibeFields";
import { ensureJudgingSettings } from "./useJudgingSettings";
import { assertPdfBytes, pdfPagePlacement, pdfPageSlices, pdfPixelRatio, PDF_PAGE_HEIGHT, PDF_WIDTH, type PdfBlock, type PdfSource } from "./reportPdfPolicy";
import { addRgbaImagePage } from "./pdfImagePage";
import { copyComputedStyles } from "./pdfInlineStyles";
import { fetchWithRetry, fontFaceInit, sheetRules, stageStyleParts, type StageFontFace, type StageRule } from "./pdfStageStyles";

function bounded<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    operation.then(value => {
      signal.removeEventListener("abort", abort);
      resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

// 성적표 글꼴(woff2)은 앱 스타일이 같으면 늘 같다. 사람마다 다시 받지 않고 한 번 받은 바이트와 base64 CSS를 쓴다.
// 받는 중인 글꼴은 기다리는 PDF 작업이 모두 끊겼을 때만 멈춘다(한 작업이 끝나 끊겨도 다른 작업은 계속 받는다)
//  - faces: iframe에 넣을 FontFace 재료(이름 · 설명자 · 바이트). 앱 CSP가 font-src 'self'라 iframe 문서에는 data: 글꼴 주소를 넣지 않는다(J96)
//  - css: 캡처 라이브러리(fontEmbedCSS)용 base64 @font-face. SVG 그림(<img>) 안에서만 읽힌다
interface StageFontSource extends StageFontFace { data: ArrayBuffer }
interface ReportFonts { css: string; faces: StageFontSource[] }
interface FontJob { fonts: Promise<ReportFonts>; stop: AbortController; waiting: number; settled: boolean }
interface FontRule { css: string; base: string; face: StageFontFace }
const fontCssCache = new Map<string, FontJob>();
const isReportFontRule = (rule: StageRule) => rule.type === CSSRule.FONT_FACE_RULE && rule.cssText.includes("Brand Sans");
async function loadReportFonts(rules: FontRule[], signal: AbortSignal): Promise<ReportFonts> {
  const fonts: string[] = [];
  const faces: StageFontSource[] = [];
  for (const rule of rules) {
    let css = rule.css;
    const urls = [...css.matchAll(/url\(["']?([^"')]+)["']?\)/g)];
    if (!urls.length) throw new Error("성적표 글꼴 파일을 찾을 수 없습니다.");
    for (const match of urls) {
      const url = new URL(match[1], rule.base);
      if (url.origin !== location.origin) throw new Error("외부 글꼴은 PDF 생성에 사용하지 않습니다.");
      // 네트워크 오류 · 429 · 5xx는 2초 · 4초 쉬고 두 번 더 받는다. 90초 제한(signal)이 끊기면 기다림도 멈춘다
      const response = await fetchWithRetry(url, { signal });
      if (!response.ok) throw new Error(`PDF 글꼴 조회 HTTP ${response.status}`);
      const data = await response.arrayBuffer();
      if (match === urls[0]) faces.push({ ...rule.face, data });
      const bytes = new Uint8Array(data);
      let binary = "";
      for (let offset = 0; offset < bytes.length; offset += 32768)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      css = css.replace(match[0], `url("data:font/woff2;base64,${btoa(binary)}")`);
    }
    fonts.push(css);
  }
  return { css: fonts.join("\n"), faces };
}
function reportFonts(document: Document, signal: AbortSignal) {
  const rules: FontRule[] = [];
  for (const sheet of document.styleSheets) {
    for (const rule of sheetRules(sheet) ?? []) {
      if (!isReportFontRule(rule)) continue;
      rules.push({ css: rule.cssText, base: sheet.href || document.baseURI, face: fontFaceInit((rule as CSSFontFaceRule).style) });
    }
  }
  if (!rules.length) return Promise.reject(new Error("원본 성적표의 한글 글꼴을 PDF에 포함할 수 없습니다."));
  const key = JSON.stringify(rules);
  let job = fontCssCache.get(key);
  if (!job) {
    const stop = new AbortController();
    const created: FontJob = { fonts: loadReportFonts(rules, stop.signal), stop, waiting: 0, settled: false };
    created.fonts.then(() => { created.settled = true; }, () => {
      created.settled = true;
      if (fontCssCache.get(key) === created) fontCssCache.delete(key);
    });
    fontCssCache.set(key, job = created);
  }
  if (job.settled) return bounded(job.fonts, signal);
  const waited = job;
  signal.throwIfAborted();
  waited.waiting++;
  return bounded(waited.fonts, signal).finally(() => {
    if (--waited.waiting === 0 && !waited.settled) waited.stop.abort(signal.reason);
  });
}
// 앱 시트의 Brand Sans @font-face는 iframe에 옮기지 않는다(iframe이 글꼴 파일을 다시 받지 않게).
// 이미 받은 바이트로 만든 FontFace를 iframe 글꼴 목록에 넣는다. data: 주소 @font-face는 CSP font-src 'self'에 막혀 넣지 않는다(J96)
async function applyStageFonts(stage: Stage, fonts: ReportFonts, signal: AbortSignal) {
  if (stage.fonts?.source === fonts) return;
  const { output } = stage;
  for (const face of stage.fonts?.faces ?? []) output.fonts.delete(face);
  stage.fonts = undefined;
  const Face = (output.defaultView as (Window & typeof globalThis) | null)?.FontFace ?? FontFace;
  const faces = fonts.faces.map(font => new Face(font.family, font.data, font.descriptors));
  for (const face of faces) output.fonts.add(face);
  await bounded(Promise.all(faces.map(face => face.loaded)), signal).catch(error => {
    for (const face of faces) output.fonts.delete(face);
    throw signal.aborted ? error : new Error("PDF의 한글 글꼴 파일을 읽지 못했습니다.");
  });
  stage.fonts = { source: fonts, faces };
}

// 숨은 iframe(스타일시트와 글꼴을 이미 읽은 것)은 다음 사람에게 다시 쓴다. 동시에 부르면 비어 있는 것이 없을 때 새로 만든다
interface Stage { frame: HTMLIFrameElement; output: Document; sheets: string; fonts?: { source: ReportFonts; faces: FontFace[] } }
const IDLE_FRAME_MS = 60_000;
let idleStage: Stage | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
function sheetSignature(source: Document) {
  return [...source.styleSheets].map(sheet => sheet.href ?? `style:${sheet.cssRules.length}`).join("\n");
}
function dropIdleStage() {
  clearTimeout(idleTimer);
  idleStage?.frame.remove();
  idleStage = undefined;
}
async function openStage(signal: AbortSignal): Promise<Stage> {
  const sheets = sheetSignature(document);
  const reuse = idleStage;
  clearTimeout(idleTimer);
  idleStage = undefined;
  if (reuse && reuse.sheets === sheets && reuse.frame.isConnected && reuse.frame.contentDocument === reuse.output) return reuse;
  reuse?.frame.remove();
  const frame = document.createElement("iframe");
  frame.title = "PDF 생성용 비대화형 성적표";
  frame.setAttribute("aria-hidden", "true");
  frame.setAttribute("sandbox", "allow-same-origin");
  Object.assign(frame.style, { position: "fixed", left: "-20000px", top: "0", width: "1600px", height: "10000px",
    opacity: "0", pointerEvents: "none", border: "0" });
  document.body.append(frame);
  try {
    const output = frame.contentDocument;
    if (!output) throw new Error("PDF 렌더링 문서를 열 수 없습니다.");
    const base = output.createElement("base");
    base.href = document.baseURI;
    output.head.append(base);
    // 앱이 이미 읽은 규칙을 <style>로 옮긴다(상대 url()은 시트 주소 기준 절대 주소로). 규칙을 읽을 수 없는 시트만 <link>로 다시 받는다
    const loads: Promise<void>[] = [];
    for (const part of stageStyleParts(document.styleSheets, document.baseURI, isReportFontRule)) {
      if (part.kind === "style") {
        const style = output.createElement("style");
        if (part.media) style.media = part.media;
        style.textContent = part.css;
        output.head.append(style);
        continue;
      }
      loads.push(new Promise<void>((resolve, reject) => {
        const link = output.createElement("link");
        link.rel = "stylesheet"; link.href = part.href;
        if (part.media) link.media = part.media;
        link.onload = () => resolve();
        link.onerror = () => reject(new Error("PDF 성적표 스타일시트를 불러오지 못했습니다."));
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        output.head.append(link);
      }));
    }
    await Promise.all(loads);
    return { frame, output, sheets };
  } catch (error) {
    frame.remove();
    throw error;
  }
}
function closeStage(stage: Stage, reusable: boolean) {
  if (!reusable || idleStage || !stage.frame.isConnected) { stage.frame.remove(); return; }
  stage.output.body.innerHTML = "";
  stage.output.body.removeAttribute("style");
  idleStage = stage;
  idleTimer = setTimeout(dropIdleStage, IDLE_FRAME_MS);
}

// 쪽을 나눌 때 가르지 않을 작은 덩어리(제목·문단·목록 줄·표 행·카드). 결과지 바로 아래 자식은 큰 덩어리(section)다
// 01-② 자격증 표는 「+5」 병합 칸이 여러 행에 걸치므로 표 전체를 한 덩어리로 둔다(J98)
const KEEP_SELECTOR = [".rr-box > h3", "h4", "h5", "li", "tr", "p", ".rr-cards", ".rr-bar", ".rr-formula", ".rr-cert-head", ".rr-cert table",
  ".rr-trend", ".rr-comp", ".rr-comp-rule", ".rr-skill", ".rr-skill-left", ".rr-grow-row", ".rr-track-label", ".rr-track-line",
  ".rr-rel", ".rr-note", ".rr-foot", ".rr-tag"].join(",");
function reportBlocks(report: HTMLElement): PdfBlock[] {
  const top = report.getBoundingClientRect().top;
  const block = (el: Element, section: boolean): PdfBlock => {
    const r = el.getBoundingClientRect();
    return { top: r.top - top, bottom: r.bottom - top, section, heading: /^H[1-6]$/.test(el.tagName) };
  };
  // data-pdf-group이 같은 큰 덩어리들(03 성장경로 가이드의 제목 · ① · ②)은 한 묶음이다. 한 쪽에 들어가면 가르지 않는다(J113, Contoso 12/2 메일 4번)
  const groups = new Map<string, PdfBlock[]>();
  for (const el of report.querySelectorAll("[data-pdf-group]")) {
    const name = el.getAttribute("data-pdf-group")!;
    groups.set(name, [...groups.get(name) ?? [], block(el, false)]);
  }
  const wholes = [...groups.values()].map((list): PdfBlock => ({
    top: Math.min(...list.map(b => b.top)), bottom: Math.max(...list.map(b => b.bottom)), section: false, heading: false, whole: true,
  }));
  return [...[...report.children].map(el => block(el, true)), ...[...report.querySelectorAll(KEEP_SELECTOR)].map(el => block(el, false)), ...wholes]
    .filter(b => b.bottom > b.top);
}

/** 둘째 쪽부터 위에 붙이는 머리줄(이름·응시차수·쪽). 결과지 밖 요소라 스타일을 모두 인라인으로 둔다 */
function continuationHeader(output: Document, source: PdfSource) {
  const m = buildReportModel(reportInputFromCandidate(source.candidate, source.batch));
  const wrap = output.createElement("div");
  Object.assign(wrap.style, { width: `${PDF_WIDTH}px`, boxSizing: "border-box", padding: "12px 24px 10px", background: "#fff",
    fontFamily: '"Brand Sans", "Malgun Gothic", sans-serif', fontWeight: "600", lineHeight: "1.5", wordBreak: "keep-all" });
  const bar = output.createElement("div");
  Object.assign(bar.style, { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "16px", padding: "8px 19px",
    background: "linear-gradient(90deg,#123a8e,#1e55bb)", color: "#fff", borderBottom: "3px solid #f3aa10", borderRadius: "8px" });
  const title = output.createElement("div");
  Object.assign(title.style, { fontSize: "15px", flex: "0 0 auto" });
  title.textContent = `${m.year} 기술인증제 결과 보고서 (계속)`;
  const who = output.createElement("div");
  Object.assign(who.style, { fontSize: "13px", textAlign: "right", minWidth: "0" });
  const person = output.createElement("span");
  person.textContent = `${m.name} 님 · 응시차수 ${m.roundLabel} · `;
  const page = output.createElement("span");
  page.style.whiteSpace = "nowrap";
  page.textContent = "00 / 00";
  who.append(person, page);
  bar.append(title, who);
  wrap.append(bar);
  output.body.append(wrap);
  const height = Math.ceil(wrap.getBoundingClientRect().height);
  return {
    height,
    capture(label: string, options: Parameters<typeof toCanvas>[1]) {
      page.textContent = label;
      return toCanvas(wrap, { ...options, height });
    },
  };
}
function stackCanvases(head: HTMLCanvasElement, body: HTMLCanvasElement) {
  const canvas = document.createElement("canvas");
  canvas.width = body.width;
  canvas.height = head.height + body.height;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(head, 0, 0);
  context.drawImage(body, 0, head.height);
  head.width = 0; head.height = 0;
  return canvas;
}

/** 측정 도구(scripts/pdf_bench)가 globalThis.__contosoPdfTimings 배열을 두었을 때만 단계별 시간(ms)을 쌓는다 */
function stageClock() {
  const sink = (globalThis as { __contosoPdfTimings?: { stage: string; ms: number }[] }).__contosoPdfTimings;
  let last = performance.now();
  return (stage: string) => {
    if (!Array.isArray(sink)) return;
    const now = performance.now();
    sink.push({ stage, ms: now - last });
    last = now;
  };
}
export async function renderReportPdf(source: PdfSource, progress: (message: string) => void) {
  if (source.candidate.aiStatus !== "검수완료") throw new Error("검수 확정 전에는 PDF를 생성할 수 없습니다.");
  // 2026년인데 바이브 가중 점수가 저장된 옛 처리 결과는 다시 처리하기 전까지 PDF로 내보내지 않는다 (J83. 준비 단계 pdfSourceFrom도 같은 이유로 막는다)
  if (staleVibeScore(source.candidate.isVibeTrack, source.batch.year)) throw new Error(STALE_VIBE_PDF_BLOCK);
  // Case 판정(반영 등급 · 음영)에 쓰는 판정 예외 설정을 먼저 읽는다. 읽지 못하면 예외 없이 판정하고 검수 경고로 남는다
  await ensureJudgingSettings();
  const stage = stageClock();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("PDF 생성 제한 시간(90초)을 초과했습니다.")), 90_000);
  let opened: Stage | undefined;
  let finished = false;
  const staging = openStage(controller.signal).then(ready => (opened = ready));
  try {
    progress("기존 성적표 양식과 한글 글꼴 준비 중");
    const [fonts, ready] = await Promise.all([reportFonts(document, controller.signal), staging]);
    const { output } = ready;
    await applyStageFonts(ready, fonts, controller.signal);
    stage("prepare");
    Object.assign(output.body.style, { margin: "0", padding: "0", width: `${PDF_WIDTH}px`, background: "#fff" });
    // 10-23 최종 배치. 화면의 결과지도 같은 ResultReport 한 가지다(구 A4ReportCard는 제거됨)
    output.body.innerHTML = renderToStaticMarkup(<ResultReport m={buildReportModel(reportInputFromCandidate(source.candidate, source.batch))} />);
    stage("markup");
    const report = output.querySelector<HTMLElement>(".rr-sheet");
    if (!report) throw new Error("PDF 성적표 요소가 없습니다.");
    report.querySelectorAll(".no-print").forEach(node => node.remove());
    report.style.boxShadow = "none";
    report.style.width = `${PDF_WIDTH}px`;
    report.style.maxWidth = `${PDF_WIDTH}px`;
    report.getBoundingClientRect();
    const faces = await bounded(output.fonts.load('14px "Brand Sans"', "한글ABC0123"), controller.signal);
    report.getBoundingClientRect();
    controller.signal.throwIfAborted();
    if (!faces.length || !output.fonts.check('14px "Brand Sans"', "한글ABC0123"))
      throw new Error("PDF의 한글 글꼴 로드가 끝나지 않았습니다.");
    stage("fontLoad");
    // 01-① Target 카드 아래 줄: PDF 폭 · 글꼴로 재서 한 줄에 들어가면 「A · B」, 아니면 두 구 사이에서 두 줄(J100-B). 쪽 나눔보다 먼저 높이를 정한다
    fitTargetBasis(report);
    // 01-② 자격증 이름: 칸보다 넓은 낱말은 글자를 줄여 맞춘다(J101). 화면의 CertTable과 같은 함수다
    fitCertNames(report);
    // 01-③ 카드 위 알약: 카드보다 넓으면 여백 · 글자를 줄여 카드 안에 넣는다(J102). 화면의 TrendTag와 같은 함수다. 7px로도 안 들어가면 카드를 넓히거나(1 · 2장) 줄을 바꾸므로(3장 이상) 분야명보다 먼저 맞춘다(J103)
    fitTrendFlags(report);
    // 01-③ 분야명: 가장 긴 조각도 카드보다 넓으면 그 줄의 글자를 줄인다(J103). 화면의 TrendField와 같은 함수다
    fitTrendFields(report);
    // 01-③ 등급: 카드가 3장 이상이라 등급이 카드보다 넓으면 그 줄의 등급 글자를 줄인다(J103 보완). 화면과 같은 순서(알약 → 분야명 → 등급)다
    fitTrendGrades(report);
    // A4 한 쪽에 들어가면 예전(v13)과 똑같이 한 장으로 찍는다. 넘치면 글자 크기를 그대로 두고 덩어리 경계에서 다음 쪽으로 넘긴다
    const bounds = report.getBoundingClientRect();
    if (Math.abs(bounds.width - PDF_WIDTH) > .5 || report.querySelectorAll("svg").length > 1)
      throw new Error("성적표 너비 또는 차트가 올바르게 렌더링되지 않았습니다.");
    const fullHeight = Math.ceil(bounds.height);
    const continued = bounds.height > PDF_PAGE_HEIGHT ? continuationHeader(output, source) : undefined;
    const room = Math.floor(PDF_PAGE_HEIGHT);
    const slices = continued
      ? pdfPageSlices(fullHeight, room, room - continued.height, reportBlocks(report))
      : [{ top: 0, bottom: fullHeight }];
    const ratio = pdfPixelRatio(PDF_WIDTH, continued ? PDF_PAGE_HEIGHT : bounds.height);
    stage("fitWidth");
    // Preserve exact typography instead of the capture library's font-size reduction.
    copyComputedStyles(report);
    stage("inlineStyles");
    const pdf = await PDFDocument.create();
    pdf.setTitle(`${source.batch.year} 기술인증제 결과 보고서`);
    pdf.setCreator("Contoso Managed App");
    const capture = { pixelRatio: ratio, backgroundColor: "#fff", fontEmbedCSS: fonts.css, includeStyleProperties: [] as string[],
      fetchRequestInit: { signal: controller.signal }, skipAutoScale: true, width: PDF_WIDTH };
    for (const [index, slice] of slices.entries()) {
      progress(`고해상도 성적표 이미지 생성 중 · ${index + 1}페이지`);
      const height = Math.ceil(slice.bottom - slice.top);
      const canvas = await bounded(toCanvas(report, slices.length === 1 ? { ...capture, height }
        : { ...capture, height, style: { height: `${fullHeight}px`, transform: `translateY(${-slice.top}px)` } }), controller.signal);
      controller.signal.throwIfAborted();
      if (Math.abs(canvas.width - PDF_WIDTH * ratio) > 2 || Math.abs(canvas.height - height * ratio) > 2)
        throw new Error("고해상도 이미지 크기가 예상과 달라 PDF를 저장하지 않았습니다.");
      const page = index === 0 || !continued ? canvas
        : stackCanvases(await bounded(continued.capture(`${index + 1} / ${slices.length}`, capture), controller.signal), canvas);
      stage("toCanvas");
      progress(`PDF 페이지 구성 중 · ${index + 1}/${slices.length}`);
      const { width, height: pixelsHigh } = page;
      const pixels = page.getContext("2d")!.getImageData(0, 0, width, pixelsHigh).data;
      canvas.width = 0; canvas.height = 0; page.width = 0; page.height = 0;
      await bounded(addRgbaImagePage(pdf, pixels, width, pixelsHigh, pdfPagePlacement(width, pixelsHigh)), controller.signal);
      stage("embed");
    }
    const bytes = await pdf.save();
    assertPdfBytes(bytes);
    stage("save");
    finished = true;
    return { bytes, pages: pdf.getPageCount() };
  } finally {
    clearTimeout(timer);
    controller.abort();
    if (opened) closeStage(opened, finished);
    // 글꼴 준비가 먼저 실패하면 iframe 준비가 뒤늦게 끝날 수 있다. 그때도 남기지 않는다
    else staging.then(late => closeStage(late, false), () => {});
  }
}
