import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFRawStream } from "pdf-lib";
import { addRgbaImagePage, rgbFromRgba, zlibDeflate } from "../src/data/pdfImagePage.ts";
import { inlineCssText } from "../src/data/pdfInlineStyles.ts";
import { pdfPagePlacement } from "../src/data/reportPdfPolicy.ts";
import { fetchWithRetry, fontFaceInit, rewriteCssUrls, stageStyleParts, type StageRule, type StageSheet } from "../src/data/pdfStageStyles.ts";

const rgbaOf = (width: number, height: number) => {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([i * 7 % 256, i * 13 % 256, i * 29 % 256, 255], i * 4);
  return rgba;
};

test("rgbFromRgba drops only the alpha channel", () => {
  assert.deepEqual([...rgbFromRgba(new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]))], [1, 2, 3, 4, 5, 6]);
  assert.throws(() => rgbFromRgba(new Uint8Array(5)), /4의 배수/);
});

test("zlibDeflate output is a zlib stream that PDF FlateDecode can read", async () => {
  const data = new Uint8Array(10_000).map((_, i) => i % 97);
  assert.deepEqual(new Uint8Array(inflateSync(await zlibDeflate(data))), data);
});

test("addRgbaImagePage stores the canvas pixels losslessly as a Flate RGB image on one placed page", async () => {
  const width = 31, height = 44, rgba = rgbaOf(width, height), place = pdfPagePlacement(width, height);
  const pdf = await PDFDocument.create();
  assert.equal(await addRgbaImagePage(pdf, rgba, width, height, place), 1);
  const saved = await PDFDocument.load(await pdf.save());
  const [page] = saved.getPages();
  assert.deepEqual(page.getSize(), { width: place.pageWidth, height: place.pageHeight });
  const images = saved.context.enumerateIndirectObjects().map(([, object]) => object)
    .filter((object): object is PDFRawStream => object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"));
  assert.equal(images.length, 1);
  const dict = images[0].dict;
  assert.equal((dict.get(PDFName.of("Width")) as PDFNumber).asNumber(), width);
  assert.equal((dict.get(PDFName.of("Height")) as PDFNumber).asNumber(), height);
  assert.equal((dict.get(PDFName.of("BitsPerComponent")) as PDFNumber).asNumber(), 8);
  assert.equal(dict.get(PDFName.of("ColorSpace")), PDFName.of("DeviceRGB"));
  assert.equal(dict.get(PDFName.of("Filter")), PDFName.of("FlateDecode"));
  assert.equal(dict.get(PDFName.of("SMask")), undefined);
  assert.deepEqual(new Uint8Array(inflateSync(images[0].contents)), rgbFromRgba(rgba));
  const contents = page.node.Contents();
  const streams = (contents instanceof PDFArray ? contents.asArray().map(ref => saved.context.lookup(ref)) : [contents]) as PDFRawStream[];
  const content = streams.map(stream => new TextDecoder().decode(stream.dict.get(PDFName.of("Filter")) ? inflateSync(stream.contents) : stream.contents)).join("\n");
  assert.match(content, / Do\b/);
  assert.ok(content.includes(`${place.x} ${place.y} cm`) || content.includes(`1 0 0 1 ${place.x} ${place.y} cm`), content);
});

test("addRgbaImagePage rejects pixel buffers that do not match the image size", async () => {
  const pdf = await PDFDocument.create();
  await assert.rejects(addRgbaImagePage(pdf, rgbaOf(4, 4), 4, 5, pdfPagePlacement(4, 5)), /크기/);
  await assert.rejects(addRgbaImagePage(pdf, rgbaOf(4, 4), 0, 4, pdfPagePlacement(4, 4)), /크기/);
  assert.equal(pdf.getPageCount(), 0);
});

test("inlineCssText writes every non-empty computed property once, in order", () => {
  const values: Record<string, string> = { color: "rgb(0, 0, 0)", "font-family": '"Brand Sans", sans-serif', "--empty": "", content: '";"' };
  const names = Object.keys(values);
  const computed = { length: names.length, item: (i: number) => names[i], getPropertyValue: (name: string) => values[name] };
  assert.equal(inlineCssText(computed), 'color: rgb(0, 0, 0); font-family: "Brand Sans", sans-serif; content: ";";');
});

test("browser PDF renderer reuses its work and embeds pixels without a PNG round trip", () => {
  const source = readFileSync(new URL("../src/data/renderReportPdf.tsx", import.meta.url), "utf8");
  assert.match(source, /addRgbaImagePage\(/);
  assert.match(source, /copyComputedStyles\(/);
  assert.match(source, /fontCssCache/);
  assert.match(source, /idleStage/);
  assert.doesNotMatch(source, /embedPng|image\/png|toBlob/);
});

// Contoso 2026-11-17: iframe가 <link>로 CSS를 다시 받다 빈 MIME 응답을 받아 일괄 생성이 3명 연속 실패했다
const APP = "https://apps.example/app/";
const CSS_HREF = "https://apps.example/app/assets/index-abc.css";
const rule = (cssText: string, type = 1): StageRule => ({ type, cssText });
const sheet = (href: string | null, rules: StageRule[] | (() => never)): StageSheet =>
  ({ href, get cssRules() { return typeof rules === "function" ? rules() : rules; } });

test("rewriteCssUrls resolves only relative url() against the sheet address", () => {
  assert.equal(rewriteCssUrls('src: url("./font.woff2") format("woff2")', CSS_HREF),
    'src: url("https://apps.example/app/assets/font.woff2") format("woff2")');
  assert.equal(rewriteCssUrls("background: url('../img/a b.png')", CSS_HREF), "background: url('https://apps.example/app/img/a%20b.png')");
  assert.equal(rewriteCssUrls("background: url( /assets/logo.svg )", CSS_HREF), 'background: url("https://apps.example/assets/logo.svg")');
  for (const kept of ['url("data:font/woff2;base64,AAAA")', "url(data:image/png;base64,AA==)", 'url("https://cdn.example/x.png")',
    "url(http://x.example/y.png)", 'url("blob:https://apps.example/123")', "url(//cdn.example/z.png)", 'url("#clip")'])
    assert.equal(rewriteCssUrls(`a { b: ${kept} }`, CSS_HREF), `a { b: ${kept} }`);
});

test("stageStyleParts copies readable rules as text and falls back to <link> only for unreadable sheets", () => {
  const blocked = sheet("https://other.example/x.css", () => { throw new Error("SecurityError"); });
  const font = rule('@font-face { font-family: "Brand Sans"; src: url("Contoso.woff2"); }', 5);
  const parts = stageStyleParts([
    sheet(CSS_HREF, [rule('.a { background: url(bg.png); }'), font]),
    blocked,
    sheet(null, [rule('.b { background: url("inline.png"); }')]),
  ], APP, r => r === font);
  assert.deepEqual(parts, [
    { kind: "style", css: '.a { background: url("https://apps.example/app/assets/bg.png"); }', media: "" },
    { kind: "link", href: "https://other.example/x.css", media: "" },
    { kind: "style", css: '.b { background: url("https://apps.example/app/inline.png"); }', media: "" },
  ]);
});

test("stageStyleParts inlines readable @import sheets in place and links unreadable ones", () => {
  const imported = sheet("https://apps.example/app/assets/sub/part.css", [rule(".i { background: url(i.png); }")]);
  const parts = stageStyleParts([sheet(CSS_HREF, [
    { type: 3, cssText: '@import url("sub/part.css");', href: "sub/part.css", media: { mediaText: "print" }, styleSheet: imported },
    { type: 3, cssText: '@import url("far.css");', href: "far.css", media: { mediaText: "" }, styleSheet: null },
    rule(".z { color: red; }"),
  ])], APP);
  assert.deepEqual(parts, [
    { kind: "style", css: '.i { background: url("https://apps.example/app/assets/sub/i.png"); }', media: "print" },
    { kind: "link", href: "https://apps.example/app/assets/far.css", media: "" },
    { kind: "style", css: ".z { color: red; }", media: "" },
  ]);
});

test("fetchWithRetry retries network errors, 429 and 5xx but not other 4xx, and stops on abort", async () => {
  const fake = (answers: (number | Error)[]) => {
    const calls: number[] = [];
    const fetchImpl = async () => {
      const next = answers[calls.length] ?? 200;
      calls.push(calls.length);
      if (next instanceof Error) throw next;
      return new Response("font", { status: next });
    };
    return { calls, fetchImpl };
  };
  const delaysMs = [1, 1];
  let f = fake([429, 200]);
  assert.equal((await fetchWithRetry("/f.woff2", { delaysMs, fetchImpl: f.fetchImpl })).status, 200);
  assert.equal(f.calls.length, 2);
  f = fake([new TypeError("Failed to fetch"), 503, 200]);
  assert.equal((await fetchWithRetry("/f.woff2", { delaysMs, fetchImpl: f.fetchImpl })).status, 200);
  assert.equal(f.calls.length, 3);
  f = fake([500, 502, 503, 200]);
  assert.equal((await fetchWithRetry("/f.woff2", { delaysMs, fetchImpl: f.fetchImpl })).status, 503);
  assert.equal(f.calls.length, 3);
  f = fake([new TypeError("a"), new TypeError("b"), new TypeError("c")]);
  await assert.rejects(fetchWithRetry("/f.woff2", { delaysMs, fetchImpl: f.fetchImpl }), /c/);
  assert.equal(f.calls.length, 3);
  f = fake([404, 200]);
  assert.equal((await fetchWithRetry("/f.woff2", { delaysMs, fetchImpl: f.fetchImpl })).status, 404);
  assert.equal(f.calls.length, 1);
  // 2초 기다리는 중에 끊기면 다시 받지 않고 끊긴 이유로 끝난다
  const controller = new AbortController();
  f = fake([429, 200]);
  setTimeout(() => controller.abort(new Error("PDF 생성 제한 시간(90초)을 초과했습니다.")), 20);
  const started = performance.now();
  await assert.rejects(fetchWithRetry("/f.woff2", { signal: controller.signal, delaysMs: [2_000, 4_000], fetchImpl: f.fetchImpl }), /90초/);
  assert.equal(f.calls.length, 1);
  assert.ok(performance.now() - started < 1_000);
});

test("PDF stage copies stylesheet rules and adds the font as FontFace bytes, never a data: @font-face (CSP font-src 'self')", () => {
  const source = readFileSync(new URL("../src/data/renderReportPdf.tsx", import.meta.url), "utf8");
  assert.match(source, /stageStyleParts\(document\.styleSheets, document\.baseURI, isReportFontRule\)/);
  assert.match(source, /fetchWithRetry\(url, \{ signal \}\)/);
  assert.doesNotMatch(source, /link\.href = sheet\.href/);
  // J96: iframe 문서에 글꼴 <style>을 넣지 않고 받은 바이트로 FontFace를 만들어 output.fonts에 넣는다
  assert.match(source, /await applyStageFonts\(ready, fonts, controller\.signal\)/);
  assert.match(source, /new Face\(font\.family, font\.data, font\.descriptors\)/);
  assert.match(source, /output\.fonts\.add\(face\)/);
  assert.doesNotMatch(source, /data-pdf-fonts/);
  assert.doesNotMatch(source, /createElement\("style"\)[\s\S]{0,200}(fontCss|fonts\.css)/);
  // base64 @font-face는 캡처 라이브러리의 SVG 그림(img-src data: 허용)에만 쓴다
  assert.match(source, /fontEmbedCSS: fonts\.css/);
});

test("fontFaceInit reads the family and FontFace descriptors from a @font-face rule", () => {
  const style = (values: Record<string, string>) => ({ getPropertyValue: (name: string) => values[name] ?? "" });
  assert.deepEqual(fontFaceInit(style({ "font-family": "\"Brand Sans\"", "font-weight": "400 700", "font-style": "normal",
    "font-display": "swap", "unicode-range": "U+AC00-D7A3" })),
  { family: "Brand Sans", descriptors: { style: "normal", weight: "400 700", unicodeRange: "U+AC00-D7A3", display: "swap" } });
  assert.deepEqual(fontFaceInit(style({ "font-family": " 'Contoso \\'A\\'' " })), { family: "Contoso 'A'", descriptors: {} });
  assert.deepEqual(fontFaceInit(style({ "font-family": "Pretendard" })), { family: "Pretendard", descriptors: {} });
});
