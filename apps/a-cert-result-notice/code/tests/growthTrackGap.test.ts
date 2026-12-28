// J100-A(Contoso 11/19): 03 ① 무등급 상자 글자 밑 여백 · 「전문가 성장 Track」 글자와 화살표 선 간격
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const css = readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), "..", "src"), "components", "resultReport.css"), "utf8");
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body], order) => ({
  selectors: sel!.split(",").map((s) => s.trim().replace(/\s+/g, " ")),
  decls: Object.fromEntries(body!.split(";").map((d) => d.split(":").map((x) => x.trim())).filter(([k, v]) => k && v)) as Record<string, string>,
  order,
}));
const specificity = (s: string) => (s.match(/\.[\w-]+/g)?.length ?? 0) * 100 + (s.match(/(^|[\s>])[a-z][\w-]*/gi)?.length ?? 0);

/** 주어진 선택자들에 걸리는 규칙을 명시도 → 소스 순서로 겹쳐 쓴 결과 */
function cascade(selectors: string[]): Record<string, string> {
  const hits = rules.flatMap((r) => r.selectors.filter((s) => selectors.includes(s)).map((s) => ({ ...r, spec: specificity(s) })));
  hits.sort((a, b) => a.spec - b.spec || a.order - b.order);
  const out: Record<string, string> = {};
  for (const h of hits) for (const [k, v] of Object.entries(h.decls)) {
    if (k === "padding") {
      const [t, r = t, b = t] = v.split(/\s+/);
      Object.assign(out, { "padding-top": t, "padding-right": r, "padding-bottom": b });
    } else if (k === "margin") {
      const [t, r = t, b = t] = v.split(/\s+/);
      Object.assign(out, { "margin-top": t, "margin-right": r, "margin-bottom": b });
    } else if (k === "border") out["border-width"] = v.split(/\s+/)[0]!;
    else out[k] = v;
  }
  return out;
}
const px = (v: string | undefined) => (v === undefined ? 0 : parseFloat(v));
const lineBox = (sel: string) => { const d = cascade([sel]); return px(d["font-size"]) * parseFloat(d["line-height"]!); };

/** 상자 안 두 줄(등급 이름 b · 점수 범위 small)의 줄 상자 아래 끝에서 상자 안쪽 아래 끝(테두리 안)까지 남는 px */
function rangeClearance(grade: string, current: boolean) {
  const d = cascade(["div", ".rr-stairs li > div", `.rr-stairs .${grade} > div`, ...(current ? [".rr-stairs .current > div"] : [])]);
  const height = px(d.height), border = px(d["border-width"]), padTop = px(d["padding-top"]), padBottom = px(d["padding-bottom"]);
  const content = lineBox(".rr-stairs b") + px(d.gap) + lineBox(".rr-stairs small");
  const room = height - 2 * border - padTop - padBottom;
  const top = border + padTop + (d["justify-content"] === "center" ? (room - content) / 2 : 0);
  return { height, clearance: height - border - (top + content) };
}

test("J100-A: 무등급 상자는 높이 36px 그대로, 구간 글자 줄(J109부터 「0점~」)이 상자(현재 등급이면 노란 테두리) 안쪽 아래 끝에서 2px 넘게 떨어진다", () => {
  for (const current of [false, true]) {
    const { height, clearance } = rangeClearance("g0", current);
    assert.equal(height, 36);
    // 고치기 전에는 위 여백 7px(현재 등급은 테두리 2px + 5px)부터 쌓여 -1.75px(현재 등급 -3.75px)로 넘쳤다
    assert.ok(clearance >= 2, `current=${current}: ${clearance}`);
  }
  for (const [grade, height] of [["g1", 52], ["g2", 70], ["g3", 90]] as const) {
    for (const current of [false, true]) {
      const r = rangeClearance(grade, current);
      assert.equal(r.height, height);
      assert.ok(r.clearance >= 10, `${grade} current=${current}: ${r.clearance}`);
    }
  }
});

test("J100-A: 「전문가 성장 Track」 글자는 제자리(위 4px)이고, 글자 줄 상자와 화살표 선 사이를 3px 띄운다", () => {
  const label = cascade([".rr-track-label"]), line = cascade([".rr-track-line"]);
  assert.equal(px(label["margin-top"]), 4);
  // 고치기 전에는 글자 줄 상자 아래 끝이 곧 선 위 끝이었다(Contoso 캡처에서 글자 밑 ~ 선 약 1.5px)
  assert.equal(px(label["margin-bottom"]) + px(line["margin-top"]), 3);
  assert.equal(px(line.height), 3);
});
