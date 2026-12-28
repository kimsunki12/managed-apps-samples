import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { placeBubbleLabels, textWidth, niceDomain, wrapLabel, layoutRadar, radarLabelLines, labelWidth, boxHitsPolygon, RADAR_LINE, type LabelBox } from "../src/domain/chartLayout.ts";

const bounds: LabelBox = { x0: 0, y0: 0, x1: 500, y1: 300 };

test("떨어진 버블은 모두 위쪽에 이름표를 단다", () => {
  const m = placeBubbleLabels([{ key: "A", cx: 100, cy: 100, r: 10 }, { key: "B", cx: 300, cy: 100, r: 10 }], bounds);
  assert.equal(m.get("A")?.anchor, "middle");
  assert.equal(m.get("B")?.y, 87);
});

test("붙어 있는 버블은 이름표가 서로 겹치지 않는 자리로 간다", () => {
  const pts = [{ key: "QA", cx: 200, cy: 150, r: 8 }, { key: "ERP", cx: 206, cy: 150, r: 14 }, { key: "SW", cx: 215, cy: 152, r: 12 }];
  const m = placeBubbleLabels(pts, bounds);
  const boxes = [...m].map(([k, s]) => {
    const w = textWidth(k);
    const x0 = s.anchor === "middle" ? s.x - w / 2 : s.anchor === "start" ? s.x : s.x - w;
    return { x0, x1: x0 + w, y0: s.y - 9, y1: s.y + 2 };
  });
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i], b = boxes[j];
      assert.ok(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1, "이름표가 겹친다");
    }
});

test("자리가 없으면 이름표를 생략한다", () => {
  const tiny: LabelBox = { x0: 0, y0: 0, x1: 30, y1: 30 };
  const m = placeBubbleLabels([{ key: "Security", cx: 15, cy: 15, r: 10 }], tiny);
  assert.equal(m.size, 0);
});

test("한글은 영문보다 넓게 잡는다", () => {
  assert.equal(textWidth("가 담당"), 36);
  assert.equal(textWidth("QA"), 12);
});

test("산점도 축은 데이터 범위에 맞춘다", () => {
  assert.deepEqual(niceDomain([64.8, 80.2]), { lo: 50, hi: 90, ticks: [50, 60, 70, 80, 90] });
  assert.deepEqual(niceDomain([70, 72]).ticks, [60, 65, 70, 75, 80]);
  assert.equal(niceDomain([2, 100]).lo, 0);
  assert.equal(niceDomain([2, 100]).hi, 100);
});

test("방사형 이름표는 띄어쓰기에서 두 줄로 나눈다", () => {
  assert.deepEqual(wrapLabel("업무 컨설팅 및 사업화 전략 수립"), ["업무 컨설팅 및", "사업화 전략 수립"]);
  assert.deepEqual(wrapLabel("AX 역량"), ["AX 역량"]);
  assert.deepEqual(wrapLabel("데이터 표준화 및 데이터 모델링"), ["데이터 표준화 및", "데이터 모델링"]);
  // 두 줄 중 긴 줄이 가장 짧아지는 자리에서 나눈다 (2_결과지 레이아웃 7번: '방법론·프로세스 / 모델링 분석')
  assert.deepEqual(wrapLabel("방법론 및 프로세스 모델링 분석"), ["방법론 및 프로세스", "모델링 분석"]);
});

test("방사형 이름표: 「 및 」은 「·」로 줄이고 「·」 뒤 · 붙은 괄호 앞에서도 나눈다 (원본 시안 표기)", () => {
  assert.deepEqual(radarLabelLines("방법론 및 프로세스 모델링 분석"), ["방법론·프로세스", "모델링 분석"]);
  assert.deepEqual(radarLabelLines("화면설계 및 프로세스 모델링 설계"), ["화면설계·프로세스", "모델링 설계"]);
  assert.deepEqual(radarLabelLines("데이터 표준화 및 데이터 모델링"), ["데이터 표준화·", "데이터 모델링"]);
  assert.deepEqual(radarLabelLines("웹 기반 개발자(SQL)"), ["웹 기반 개발자", "(SQL)"]);
  assert.deepEqual(radarLabelLines("Datacenter Network(LAN)"), ["Datacenter", "Network(LAN)"]);
  // 괄호 설명은 뺀다 (전체 이름은 옆 카드에 있다)
  assert.deepEqual(radarLabelLines("FI (Financial Accounting, 재무회계)"), ["FI"]);
  assert.deepEqual(radarLabelLines("AX 역량"), ["AX 역량"]);
});

// 모든 분야의 핵심스킬(3~7개)로 배치해 본다: 이름표는 그림 폭 안, 바깥 다각형 · 다른 이름표와 겹치지 않고 두 줄 이하
const definitions = JSON.parse(readFileSync(new URL("../src/data/coreSkillDefinitions.json", import.meta.url), "utf8"));
for (const [field, def] of Object.entries(definitions.standardFields as Record<string, { skills: string[] }>)) {
  test(`방사형 배치(${field}, 축 ${def.skills.length}개): 이름표가 다각형 · 서로와 겹치지 않고 그림 안에 들어간다`, () => {
    const L = layoutRadar(def.skills.map(radarLabelLines), 270);
    const n = def.skills.length;
    const outer = def.skills.map((_, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      return [L.cx + L.r * Math.cos(a), L.cy + L.r * Math.sin(a)] as [number, number];
    });
    assert.ok(L.r >= 270 * 0.2, `반지름이 너무 작다: ${L.r}`);
    L.labels.forEach((l, i) => {
      assert.ok(l.lines.length >= 1 && l.lines.length <= 2, l.lines.join(" / "));
      const w = Math.max(...l.lines.map((s) => labelWidth(s)));
      assert.ok(Math.abs(l.box.x1 - l.box.x0 - w) < 1e-6 && Math.abs(l.box.y1 - l.box.y0 - l.lines.length * RADAR_LINE) < 1e-6);
      assert.ok(l.box.x0 >= 0 && l.box.x1 <= L.width, `가로로 넘침: ${l.lines.join(" / ")}`);
      assert.ok(l.box.y0 >= L.top && l.box.y1 <= L.top + L.height, `세로로 넘침: ${l.lines.join(" / ")}`);
      assert.ok(!boxHitsPolygon(l.box, outer), `다각형과 겹침: ${l.lines.join(" / ")}`);
      L.labels.slice(i + 1).forEach((o) => {
        const apart = l.box.x1 <= o.box.x0 || o.box.x1 <= l.box.x0 || l.box.y1 <= o.box.y0 || o.box.y1 <= l.box.y0;
        assert.ok(apart, `이름표끼리 겹침: ${l.lines.join(" / ")} · ${o.lines.join(" / ")}`);
      });
    });
  });
}

test("방사형 배치: 12시 축 이름표는 꼭짓점 바로 위, 축 순서는 12시에서 시계 방향", () => {
  const L = layoutRadar([["가"], ["나"], ["다"], ["라"]], 270);
  const [top, right, bottom, left] = L.labels.map((l) => l.box);
  assert.ok(top.y1 <= L.cy - L.r && Math.abs((top.x0 + top.x1) / 2 - L.cx) < 2);
  assert.ok(right.x0 >= L.cx + L.r - 1);
  assert.ok(bottom.y0 >= L.cy + L.r);
  assert.ok(left.x1 <= L.cx - L.r + 1);
});
