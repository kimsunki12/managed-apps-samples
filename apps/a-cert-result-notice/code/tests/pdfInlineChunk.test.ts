import { test } from "node:test";
import assert from "node:assert/strict";
import { countLines, textLayoutOverrides } from "../src/data/pdfInlineStyles.ts";

// J101 CDX 2290-1: 실제 PDF에서 구 덩어리 폭이 px로 고정되어 덩어리 안에서 줄이 바뀌고, 각주 상자 · 02 머리글 글이 잘렸다.
const plain = { overflow: "visible", visibility: "visible", whiteSpace: "normal" };

test("구 덩어리는 적힌 px 폭 · 높이 대신 글자에 맞춰 다시 재고, 한 줄이면 한 줄로 묶는다", () => {
  assert.deepEqual(textLayoutOverrides({ chunk: true, oneLine: true, computed: plain }),
    { width: "auto", "inline-size": "auto", height: "auto", "block-size": "auto", "white-space": "nowrap" });
});

test("칸보다 넓어 여러 줄인 구(J93 L-1 · L-2)는 폭만 다시 재고 줄바꿈은 그대로 둔다", () => {
  assert.deepEqual(textLayoutOverrides({ chunk: true, oneLine: false, computed: plain }),
    { width: "auto", "inline-size": "auto", height: "auto", "block-size": "auto" });
});

test("넘친 글을 자르는 한 줄 상자(01-④ 각주)는 폭을 다시 재고, 보통 한 줄 글은 줄만 묶는다", () => {
  assert.equal(textLayoutOverrides({ chunk: false, oneLine: true, computed: { ...plain, overflow: "hidden" } }).width, "auto");
  assert.deepEqual(textLayoutOverrides({ chunk: false, oneLine: true, computed: plain }), { "white-space": "nowrap" });
  assert.deepEqual(textLayoutOverrides({ chunk: false, oneLine: true, computed: { ...plain, whiteSpace: "pre-line" } }), {});
  assert.deepEqual(textLayoutOverrides({ chunk: false, oneLine: false, computed: { ...plain, overflow: "hidden" } }), {});
});

test("countLines는 위아래로 겹치는 글자 조각을 한 줄로 센다", () => {
  const r = (top: number, bottom: number, width = 10) => ({ top, bottom, width });
  assert.equal(countLines([r(0, 15), r(2, 13), r(0.5, 15.5)]), 1);
  assert.equal(countLines([r(16, 31), r(0, 15)]), 2);
  assert.equal(countLines([r(0, 15), r(16, 31, 0)]), 1);
  assert.equal(countLines([]), 0);
  // 줄 간격(11px)이 글자 높이(13px)보다 좁아 위아래 조각이 겹쳐도 두 줄로 센다(멀티스킬 카드 DS / (Data Analyst)).
  assert.equal(countLines([r(166, 179), r(177, 190)]), 2);
});

test("화면에서 한 줄인 칸 안의 <wbr>은 끄고, 여러 줄인 칸의 <wbr>은 둔다", () => {
  assert.deepEqual(textLayoutOverrides({ chunk: false, wbr: true, oneLine: true, computed: plain }), { display: "none" });
  assert.deepEqual(textLayoutOverrides({ chunk: false, wbr: true, oneLine: false, computed: plain }), {});
});
