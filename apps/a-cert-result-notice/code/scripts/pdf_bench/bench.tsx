// 결과지 PDF 그리기(renderReportPdf) 측정 페이지. 앱과 같은 CSS를 한 묶음으로 싣고, 앱에 들어 있는 미리보기 표본(가짜 인물)만 쓴다.
// run.mjs가 이 페이지를 빌드해 헤드리스 Edge로 연다.
import "pretendard/dist/web/variable/pretendardvariable.css";
import "../../src/styles.css";
import "../../src/components/resultReport.css";
import * as pdfjs from "pdfjs-dist";
import { renderReportPdf } from "../../src/data/renderReportPdf";
import { DEFAULT_CANDIDATES, INITIAL_BATCHES, type CandidateRecord } from "../../src/data/store";
import type { PdfSource } from "../../src/data/reportPdfPolicy";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).href;

const batch = INITIAL_BATCHES[0];
// 모의 2026 바이브 대상 행(isVibeTrack)은 J73 이전 처리 모양이라 그대로 두면 옛 결과로 PDF를 만들지 않는다(J83). 지금 처리처럼 바이브 대상 표시를 끈다
const samples = DEFAULT_CANDIDATES[batch.id].map((c) => ({ ...c, isVibeTrack: false }));

function source(index: number): PdfSource {
  const base = structuredClone(samples[index % samples.length]);
  const candidate: CandidateRecord = { ...base, name: `가상인물${String(index + 1).padStart(2, "0")}`,
    email: `fake${index + 1}@example.invalid`, aiStatus: "검수완료" };
  return { batch, candidate, runId: "bench-run", sourceHash: "bench", diagnosticVersion: "bench", reviewedBy: "bench", reviewedAt: "2026-11-06T00:00:00Z" };
}

// 넘침 시험용 가짜 인물. level이 클수록 글이 길고 줄이 많다 (1: 실제로 나올 만한 긴 경우, 2: 매우 긴 경우, 3: 극단)
const FILL = "운영 환경의 장애 원인을 로그와 지표로 좁혀 가는 과정이 체계적이며 재발 방지 대책까지 문서로 남기는 습관이 돋보입니다";
const long = (seed: string, repeat: number) => Array.from({ length: repeat }, (_, i) => i === 0 ? `${seed} ${FILL}` : FILL).join(". ") + ".";
function stressSource(level: number): PdfSource {
  const base = structuredClone(samples[0]);
  const skills = Array.from({ length: 4 + level * 2 }, (_, i) => {
    const model = base.skills[i % base.skills.length];
    return { ...model, code: String.fromCharCode(65 + i), title: `핵심스킬 ${String.fromCharCode(65 + i)} (${"클라우드 네이티브 아키텍처 설계와 운영 자동화 ".repeat(level)}${i + 1})`,
      aiComment: long(`${model.correctQuestions.join(" · ")} 문항을 정확히 이해하고 있습니다.`, 1 + level) };
  });
  const bullets = (head: string) => Array.from({ length: 3 + level * 2 }, (_, i) => `${head} ${i + 1}: ${long("핵심스킬 영역별 득점과 오답 문항을 종합하면", level).slice(0, 60 + level * 40)}`);
  const candidate: CandidateRecord = { ...base, name: "가상긴이름인물테스트용", email: "stress@example.invalid", aiStatus: "검수완료",
    dept: "인프라솔루션담당 · 클라우드운영팀 · 가상 조직 이름이 아주 긴 경우", rank: "Senior Specialist",
    skills, strengthBullets: bullets("잘한 점"), weaknessBullets: bullets("보완할 점"),
    aiSummaryComment: long("가상긴이름인물테스트용 님은 핵심스킬 A의 기본 운영 역량이 안정적입니다.", 2 + level * 2),
    certificates: Array.from({ length: 2 + level * 2 }, (_, i) => ({ name: `AWS Certified Solutions Architect - Professional 가상 자격증 ${i + 1}`, recognized: true, bonusPoints: 5, note: "반영" })),
    recommendedCourse: `[러닝라운지] ${"Cloud 엔지니어를 위한 생성형 AI 운영 자동화 실전 ".repeat(level + 1)}` };
  return { batch, candidate, runId: "bench-run", sourceHash: "bench", diagnosticVersion: "bench", reviewedBy: "bench", reviewedAt: "2026-11-06T00:00:00Z" };
}
async function stress(level: number) {
  const pdf = await renderReportPdf(stressSource(level), () => {});
  return { pages: pdf.pages, bytes: pdf.bytes.length, pdf: base64(pdf.bytes) };
}

function base64(bytes: Uint8Array) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}
function fromBase64(text: string) {
  return Uint8Array.from(atob(text), c => c.charCodeAt(0));
}

/** first번째 가상 인물부터 count명을 차례로 그린다. parallel이면 동시에 부른다(겹쳐 불러도 안전한지 보는 용도) */
async function run(count: number, first = 0, parallel = false) {
  const one = async (i: number) => {
    const stages: { stage: string; ms: number }[] = [];
    if (!parallel) (globalThis as { __contosoPdfTimings?: unknown }).__contosoPdfTimings = stages;
    const t = performance.now();
    const pdf = await renderReportPdf(source(i), () => {});
    return { index: i, ms: performance.now() - t, stages, bytes: pdf.bytes.length, pages: pdf.pages, pdf: base64(pdf.bytes) };
  };
  const started = performance.now();
  const indexes = Array.from({ length: count }, (_, k) => first + k);
  const results = [];
  if (parallel) results.push(...await Promise.all(indexes.map(one)));
  else for (const i of indexes) results.push(await one(i));
  (globalThis as { __contosoPdfTimings?: unknown }).__contosoPdfTimings = undefined;
  return { totalMs: performance.now() - started, results };
}

async function raster(pdfBase64: string, scale: number, pageNumber = 1) {
  const task = pdfjs.getDocument({ data: fromBase64(pdfBase64) });
  const doc = await task.promise;
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(viewport.width); canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
  await task.destroy();
  return canvas;
}
function png(canvas: HTMLCanvasElement) {
  return canvas.toDataURL("image/png").slice("data:image/png;base64,".length);
}

/** 두 PDF를 같은 배율로 그려 화소 차이(채널 0~255)를 잰다. diff는 다른 곳을 빨갛게 칠한 그림 */
async function compare(a: string, b: string, scale: number) {
  const [ca, cb] = [await raster(a, scale), await raster(b, scale)];
  if (ca.width !== cb.width || ca.height !== cb.height) return { sameSize: false, a: [ca.width, ca.height], b: [cb.width, cb.height] };
  const da = ca.getContext("2d")!.getImageData(0, 0, ca.width, ca.height).data;
  const db = cb.getContext("2d")!.getImageData(0, 0, cb.width, cb.height).data;
  let sum = 0, max = 0, over16 = 0, over48 = 0;
  const diff = document.createElement("canvas");
  diff.width = ca.width; diff.height = ca.height;
  const out = diff.getContext("2d")!.createImageData(ca.width, ca.height);
  for (let p = 0; p < da.length; p += 4) {
    const d = Math.max(Math.abs(da[p] - db[p]), Math.abs(da[p + 1] - db[p + 1]), Math.abs(da[p + 2] - db[p + 2]));
    sum += d; if (d > max) max = d; if (d > 16) over16++; if (d > 48) over48++;
    const v = 255 - Math.min(255, d * 4);
    out.data[p] = 255; out.data[p + 1] = v; out.data[p + 2] = v; out.data[p + 3] = 255;
  }
  diff.getContext("2d")!.putImageData(out, 0, 0);
  const pixels = da.length / 4;
  return { sameSize: true, width: ca.width, height: ca.height, meanAbs: sum / pixels, maxAbs: max,
    pctOver16: 100 * over16 / pixels, pctOver48: 100 * over48 / pixels, a: png(ca), b: png(cb), diff: png(diff) };
}

Object.assign(window, { pdfBench: { run, compare, stress,
  raster: async (pdf: string, scale: number, pageNumber = 1) => png(await raster(pdf, scale, pageNumber)) } });
document.getElementById("state")!.textContent = "ready";
