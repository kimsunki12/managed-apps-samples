import { test } from "node:test";
import assert from "node:assert/strict";
import { assertPdfBytes, MAX_PDF_BYTES, pdfPagePlacement, pdfPageSlices, pdfPixelRatio, reportSourceText, PDF_MARGIN_MM, PDF_PAGE_ASPECT, PDF_PAGE_HEIGHT, PDF_TEMPLATE_VERSION, PDF_WIDTH, type PdfBlock,
  GROWTH_PATH_PDF_BASELINE, growthPathPdfChangedFields, growthPathPdfMark } from "../src/data/reportPdfPolicy.ts";
import { DEFAULT_CANDIDATES, INITIAL_BATCHES } from "../src/data/store.ts";
import growthPathsJson from "../src/data/growthPaths.json" with { type: "json" };
import { STD_FIELD_ORDER } from "../src/domain/fields.ts";
import { buildCatalog, growthPathFingerprint } from "../src/domain/growthPathData.ts";

// 출하 카드 데이터를 고친 사본(분야 하나의 카드를 바꾸거나 1장으로 줄인다)
const editedCatalog = (field: string, edit: (cards: Record<string, unknown>[]) => Record<string, unknown>[]) => {
  const raw = structuredClone(growthPathsJson) as { fields: Record<string, { cards: Record<string, unknown>[] }> };
  raw.fields[field] = { cards: edit(raw.fields[field].cards) };
  return buildCatalog(raw);
};

// J115(Contoso 12/3 15:59 「Cloud 기술분야에 Security 대신하여 제안하는 성장경로를 Infra로 수정합니다」)로 Infra 카드로 바꾼 v7.3 Cloud Path B(v19 결과지의 카드)
const V73_CLOUD_PATH_B = {
  path: "B", badge: "참고 기술분야", title: "Security(네트워크/클라우드)", subtitle: "보안 엔지니어",
  description: "네트워크·클라우드 인프라를 방어하고 보안 관제·침해사고 대응을 맡는 분야",
  examples: ["계열사 클라우드 전환 보안 아키텍처 구축", "데이터센터·클라우드 통합 보안 관제"],
  reason: "클라우드 계정·네트워크·권한을 구성해 온 경험은 클라우드 보안에서 방어할 대상을 이해하는 데 도움이 될 수 있습니다.",
};

test("J115: 지금 카드는 Cloud만 v19 기준 지문과 다르다 — Cloud 응시자 PDF만 낡은 것이 되고 다른 26개 분야 PDF는 그대로 최신이다", () => {
  assert.deepEqual(growthPathPdfChangedFields(), ["Cloud"]);
  assert.deepEqual(Object.keys(GROWTH_PATH_PDF_BASELINE), [...STD_FIELD_ORDER]);
  for (const field of STD_FIELD_ORDER) {
    if (field === "Cloud") assert.notEqual(GROWTH_PATH_PDF_BASELINE[field], growthPathFingerprint(field));
    else assert.equal(GROWTH_PATH_PDF_BASELINE[field], growthPathFingerprint(field), field);
  }
  // Path B를 v7.3 카드로 되돌리면 v19 기준과 같다(Cloud는 Path B만 바뀌었고 TA 카드는 그대로다)
  const restored = editedCatalog("Cloud", (cards) => cards.map((card) => (card.path === "B" ? V73_CLOUD_PATH_B : card)));
  assert.deepEqual(growthPathPdfChangedFields(restored), []);
  const batch = INITIAL_BATCHES[0], person = DEFAULT_CANDIDATES["2026-1"][0];
  for (const track of ["PM", "", "표에 없는 분야"]) {
    const text = reportSourceText(batch, { ...person, track }, "run", '"1"');
    assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["batch", "diagnosticVersion", "report", "runId", "version"], track);
    assert.equal(growthPathPdfMark(track), null, track);
  }
  const cloud = { ...person, track: "Cloud" };
  const text = reportSourceText(batch, cloud, "run", '"1"');
  assert.deepEqual(Object.keys(JSON.parse(text)).sort(), ["batch", "diagnosticVersion", "growthPaths", "report", "runId", "version"]);
  assert.equal(JSON.parse(text).growthPaths, growthPathFingerprint("Cloud"));
  assert.equal(JSON.parse(text).version, PDF_TEMPLATE_VERSION);
  // J115 전(Path B가 Security(네트워크/클라우드))에 만든 Cloud PDF의 원본 글과 다르다 = 낡은 것으로 잡힌다
  assert.notEqual(text, reportSourceText(batch, cloud, "run", '"1"', restored));
});

test("J114: 카드를 고친 분야 응시자의 PDF만 낡은 것이 된다(템플릿 버전은 그대로)", () => {
  const batch = INITIAL_BATCHES[0], person = DEFAULT_CANDIDATES["2026-1"][0];
  const pm = { ...person, track: "PM" }, cloud = { ...person, track: "Cloud" }, web = { ...person, track: "SW(WEB)" };
  const source = (who: typeof person, catalog?: ReturnType<typeof buildCatalog>) => reportSourceText(batch, who, "run", '"1"', catalog);
  const oneCard = editedCatalog("PM", (cards) => cards.filter((card) => card.path === "A"));
  const reworded = editedCatalog("PM", (cards) => cards.map((card) => card.path === "B" ? { ...card, reason: `${card.reason} ` + "고친 문장입니다." } : card));
  for (const catalog of [oneCard, reworded]) {
    assert.deepEqual(catalog.errors.size, 0);
    assert.deepEqual(growthPathPdfChangedFields(catalog), ["PM", "Cloud"]);
    assert.notEqual(source(pm, catalog), source(pm));
    assert.equal(JSON.parse(source(pm, catalog)).growthPaths, growthPathFingerprint("PM", catalog));
    assert.equal(JSON.parse(source(pm, catalog)).version, PDF_TEMPLATE_VERSION);
    assert.equal(source(cloud, catalog), source(cloud));
    assert.equal(source(web, catalog), source(web));
  }
  assert.notEqual(source(pm, oneCard), source(pm, reworded));
  // 되돌리면 다시 v19 기준과 같다. 결과지에 그려지지 않는 값(provisional · source)은 지문을 바꾸지 않는다
  assert.equal(source(pm, editedCatalog("PM", (cards) => cards)), source(pm));
  assert.equal(source(pm, buildCatalog({ ...growthPathsJson, source: "다른 파일", fields: { ...growthPathsJson.fields, PM: { provisional: true, ...growthPathsJson.fields.PM } } })), source(pm));
  // 카드가 틀려 03 ②가 숨겨지는 분야도 바뀐 분야다
  const broken = editedCatalog("PM", () => []);
  assert.deepEqual(growthPathPdfChangedFields(broken), ["PM", "Cloud"]);
  assert.notEqual(source(pm, broken), source(pm));
});

test("PDF source identity includes the approved revision and layout but not mail delivery or batch lifecycle", () => {
  const batch = INITIAL_BATCHES[0], person = DEFAULT_CANDIDATES["2026-1"][0];
  const original = reportSourceText(batch, person, "run", '"1"');
  assert.equal(original, reportSourceText({ ...batch, status: "Confirmed", pendingRunId: "failed" },
    { ...person, emailStatus: "발송완료", emailSentAt: "later" }, "run", '"1"'));
  for (const changed of [
    reportSourceText(batch, person, "different-run", '"1"'),
    reportSourceText(batch, person, "run", '"2"'),
    reportSourceText(batch, { ...person, aiSummaryComment: "새 검수 진단" }, "run", '"1"'),
    reportSourceText({ ...batch, examDate: "2031-05-18" }, person, "run", '"1"'),
  ]) assert.notEqual(changed, original);
});
test("PDF source holds only the batch facts printed on the report, not an issue date or objection deadline", () => {
  const batch = INITIAL_BATCHES[0], person = DEFAULT_CANDIDATES["2026-1"][0];
  const text = reportSourceText(batch, person, "run", '"1"');
  assert.deepEqual(Object.keys(JSON.parse(text).batch).sort(), ["examDate", "id", "round", "year"]);
  assert.ok(!/issueDate|objectionDeadline/.test(text));
  assert.equal(reportSourceText({ ...batch, issueDate: "2026.11.01", objectionDeadline: "2026.11.08" } as typeof batch, person, "run", '"1"'), text);
});
test("결과지는 글자 크기를 줄이지 않는다: 한 쪽에 들어가면 한 장, 넘치면 덩어리 경계에서 다음 쪽으로 넘긴다", () => {
  const room = Math.floor(PDF_PAGE_HEIGHT);
  assert.equal(PDF_TEMPLATE_VERSION, "contoso-report-image-v19");
  assert.ok(Math.abs(PDF_PAGE_HEIGHT - PDF_WIDTH * PDF_PAGE_ASPECT) < 1e-9);
  // 들어가면 한 조각
  assert.deepEqual(pdfPageSlices(1400, room, room - 60, []), [{ top: 0, bottom: 1400 }]);
  assert.deepEqual(pdfPageSlices(room, room, room - 60, []), [{ top: 0, bottom: room }]);
  // 큰 덩어리(section)가 다음 쪽에 통째로 들어가면 그 앞에서 나눈다(쪽 높이에서 자르지 않는다)
  const s = (top: number, bottom: number, heading = false): PdfBlock => ({ top, bottom, section: true, heading });
  const k = (top: number, bottom: number, heading = false): PdfBlock => ({ top, bottom, section: false, heading });
  const blocks = [s(0, 400), s(408, 900), s(910, 1300), s(1310, 1800), k(1330, 1400), k(1400, 1500), k(1500, 1600)];
  assert.deepEqual(pdfPageSlices(1816, room, room - 60, blocks), [{ top: 0, bottom: 1310 }, { top: 1310, bottom: 1816 }]);
  // 제목(h2)은 바로 뒤 덩어리와 같은 쪽에 둔다
  const titled = [s(0, 400), s(408, 1290), s(1300, 1330, true), s(1336, 1800)];
  assert.deepEqual(pdfPageSlices(1816, room, room - 60, titled).map(x => x.bottom)[0], 1300);
  // 새 쪽보다 큰 덩어리가 걸치면 그 안의 작은 덩어리(줄·카드·표 행) 경계에서 나누고, 작은 덩어리는 가르지 않는다
  const tall = [s(0, 300), s(310, 3200), k(330, 360, true), ...Array.from({ length: 28 }, (_, i) => k(370 + i * 100, 460 + i * 100))];
  const cut = pdfPageSlices(3216, room, room - 60, tall);
  assert.ok(cut.length >= 3);
  for (const [i, slice] of cut.entries()) {
    assert.ok(slice.bottom - slice.top <= (i ? room - 60 : room), `쪽 ${i + 1}이 넘친다`);
    if (i) assert.equal(slice.top, cut[i - 1].bottom);
    if (i < cut.length - 1) assert.ok(!tall.some(b => !b.section && b.top < slice.bottom && b.bottom > slice.bottom), "작은 덩어리를 갈랐다");
  }
  assert.equal(cut.at(-1)!.bottom, 3216);
  // 어디서도 나눌 수 없을 때만 쪽 높이에서 자른다
  assert.deepEqual(pdfPageSlices(2000, room, room - 60, [s(0, 2000)]).map(x => x.bottom), [room, 2000]);
  assert.throws(() => pdfPageSlices(100_000, room, room - 60, []), /20쪽/);
  for (const height of [0, -1, NaN, Infinity]) assert.throws(() => pdfPageSlices(height, room, room - 60, []), /범위/);
});
test("03 성장경로 가이드 묶음(제목 · ① · ②)이 쪽 경계에 걸리면 통째로 다음 쪽에 넘긴다 (J113, Contoso 12/2 메일 4번)", () => {
  const room = Math.floor(PDF_PAGE_HEIGHT);
  const s = (top: number, bottom: number, heading = false): PdfBlock => ({ top, bottom, section: true, heading });
  const k = (top: number, bottom: number): PdfBlock => ({ top, bottom, section: false, heading: false });
  const whole = (top: number, bottom: number): PdfBlock => ({ top, bottom, section: false, heading: false, whole: true });
  // 01·02가 길어 03 제목 · ①이 첫 쪽 아래에 들어가고 ②가 넘치는 경우: 묶음이 없으면 ② 앞에서 나눈다(옛 동작)
  const growth = [s(0, 900), s(910, 940, true), s(946, 1200), s(1210, 1500), k(1220, 1300), k(1300, 1490)];
  assert.deepEqual(pdfPageSlices(1530, room, room - 60, growth)[0].bottom, 1210);
  // 묶음이 있으면 03 제목 앞에서 나눠 제목 · ① · ②가 한 쪽에 함께 있다
  const kept = pdfPageSlices(1530, room, room - 60, [...growth, whole(910, 1500)]);
  assert.deepEqual(kept.map(x => [x.top, x.bottom]), [[0, 910], [910, 1530]]);
  // 묶음이 다음 쪽보다 크면 묶음이 없는 것과 같다(작은 덩어리 경계에서 나눈다)
  const huge = [s(0, 900), s(910, 940, true), s(946, 1600), s(1610, 2600), k(1620, 1700), k(1700, 2590)];
  assert.deepEqual(pdfPageSlices(2630, room, room - 60, [...huge, whole(910, 2600)]), pdfPageSlices(2630, room, room - 60, huge));
});
test("쪽 배치는 한 쪽 여백 안에 비율을 지켜 담고 가로는 가운데에 둔다", () => {
  const mm = 72 / 25.4, margin = PDF_MARGIN_MM * mm;
  for (const [width, height] of [[PDF_WIDTH, 1300], [PDF_WIDTH, PDF_WIDTH * PDF_PAGE_ASPECT], [1200, 1700], [1400, 3000]]) {
    const place = pdfPagePlacement(width, height);
    assert.ok(Math.abs(place.pageWidth - 210 * mm) < 1e-9 && Math.abs(place.pageHeight - 297 * mm) < 1e-9);
    assert.ok(place.x >= margin - 1e-9 && place.x + width * place.scale <= place.pageWidth - margin + 1e-9);
    assert.ok(place.y >= margin - 1e-9 && place.y + height * place.scale <= place.pageHeight - margin + 1e-9);
    assert.ok(Math.abs(place.x - (place.pageWidth - place.x - width * place.scale)) < 1e-9);
  }
  // 넘치지 않으면 쪽 폭을 다 쓴다
  const full = pdfPagePlacement(PDF_WIDTH, 1300);
  assert.ok(Math.abs(full.scale * PDF_WIDTH - (210 - 2 * PDF_MARGIN_MM) * mm) < 1e-9);
});
test("rasterization keeps at least 2x resolution within explicit memory and browser limits", () => {
  assert.equal(pdfPixelRatio(PDF_WIDTH, 1507), 3);
  for (const [width, height] of [[PDF_WIDTH, 1507], [PDF_WIDTH, 4000], [PDF_WIDTH, 7500], [1400, 2030], [1400, 5000]]) {
    const ratio = pdfPixelRatio(width, height);
    assert.ok(ratio >= 2 && ratio <= 3);
    assert.ok(height * ratio <= 16000 && width * ratio <= 16000);
    assert.ok(height * ratio * width * ratio <= 32_000_001);
  }
  for (const height of [8000, NaN, Infinity]) assert.throws(() => pdfPixelRatio(PDF_WIDTH, height));
});
test("PDF size and signature failures are explicit before upload", () => {
  const valid = new Uint8Array(200);
  valid.set(new TextEncoder().encode("%PDF-1.7"));
  valid.set(new TextEncoder().encode("%%EOF"), 190);
  assert.doesNotThrow(() => assertPdfBytes(valid));
  for (const bytes of [new Uint8Array(99), new Uint8Array(MAX_PDF_BYTES), new Uint8Array(200)])
    assert.throws(() => assertPdfBytes(bytes));
  valid.fill(0, 190);
  assert.throws(() => assertPdfBytes(valid), /서명/);
});
