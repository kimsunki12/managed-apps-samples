import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// J56-b: 흰 카드가 흰 배경에 뜬 느낌을 줄이는 색·대비 규칙. CSS 원문을 읽어 확인한다
const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const styles = read("styles.css");
const ops = read("components/operationsStatus.css");
const dash = read("components/dashboard/dashboard.css");
const mail = read("components/noticeMail.css");

const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a: string, b: string) => {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const rule = (css: string, selector: string) => {
  const esc = selector.replace(/[.\\[\]()]/g, "\\$&");
  const m = css.match(new RegExp(`${esc}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `${selector} 규칙이 있어야 한다`);
  return m![1];
};
const hexOf = (body: string, prop: string) => {
  const m = body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(m, `${prop} 색이 있어야 한다`);
  return m![1];
};
const token = (name: string) => {
  const m = styles.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`));
  assert.ok(m, `--${name}`);
  return m![1];
};

test("상태 칩: 확인됨 초록·할 일 주황·모름 회색·오류 빨강, 글자 대비 4.5 이상", () => {
  const tones = { ok: "#15803d", warn: "#ff9700", none: "#475569", err: "#b91c1c" } as const;
  for (const [tone, bg] of Object.entries(tones)) {
    const body = rule(ops, `.ops-badge.${tone}`);
    assert.equal(hexOf(body, "background").toLowerCase(), bg);
    assert.ok(ratio(hexOf(body, "color"), hexOf(body, "background")) >= 4.5, `${tone} 대비`);
  }
  for (const [sel, bg] of [[".status-pill.ok", "#15803d"], [".status-pill.neutral", "#475569"]]) {
    const body = rule(styles, sel);
    assert.equal(hexOf(body, "background").toLowerCase(), bg);
    assert.ok(ratio(hexOf(body, "color"), hexOf(body, "background")) >= 4.5, sel);
  }
  const chip = rule(styles, ".count-chip");
  assert.ok(ratio(hexOf(chip, "color"), hexOf(chip, "background")) >= 4.5);
});

test("페이지 배경은 흰색이 아닌 옅은 회청색이고 보조 글자는 그 위에서도 4.5 이상", () => {
  const bg = token("bg");
  assert.notEqual(bg.toUpperCase(), "#FFFFFF");
  assert.ok(ratio(bg, "#FFFFFF") > 1.1, "카드와 배경이 구분돼야 한다");
  assert.ok(ratio(token("text-muted"), bg) >= 4.5);
  assert.ok(ratio(token("text-sub"), bg) >= 4.5);
  assert.ok(ratio(token("text"), bg) >= 7);
});

test("카드: 진한 테두리·그림자·위쪽 색 띠 (패널·툴바·메일·운영 현황)", () => {
  const cards: Array<[string, string]> = [
    [styles, ".panel-card"], [styles, ".stage-toolbar"],
    [mail, ".nm-mail"], [mail, ".nm-side"], [ops, ".ops-card"],
  ];
  for (const [css, sel] of cards) {
    const body = rule(css, sel);
    assert.match(body, /border-top:\s*3px solid (var\(--navy-report\)|#16243e)/i, `${sel} 색 띠`);
    assert.match(body, /border:\s*1px solid (var\(--border-strong\)|#cbd5e1)/i, `${sel} 테두리`);
    if (sel !== ".stage-toolbar") assert.match(body, /box-shadow:\s*0 1px 3px rgba\(15,\s*23,\s*42,\s*0?\.12\)/, `${sel} 그림자`);
  }
  assert.match(rule(styles, ".stage-toolbar"), /box-shadow:\s*0 1px 3px rgba\(15,\s*23,\s*42,\s*0\.12\)/);
});

test("결과 대시보드 카드는 3_대시보드 TO-BE 캡처(A46)를 따른다: 옅은 회청 배경 위 흰 둥근 카드 · 옅은 그림자", () => {
  const card = rule(dash, ".dsh-card");
  assert.match(card, /background:\s*#fff\b/);
  assert.match(card, /border-radius:\s*14px/);
  assert.match(card, /box-shadow:\s*0 1px 2px rgba\(20, 30, 60, 0\.06\)/);
  assert.match(rule(dash, ".dsh-root"), /background:\s*linear-gradient\(180deg, #f3f5fc 0%, #eef2fb 100%\)/);
});

test("대시보드·메일 보조 글자색(회색)은 흰 카드 위에서 4.5 이상", () => {
  for (const sel of [".dsh-muted", ".dsh-assumed"]) assert.ok(ratio(hexOf(rule(dash, sel), "color"), "#FFFFFF") >= 4.5, sel);
  assert.ok(ratio(hexOf(rule(dash, ".dsh-table th"), "color"), "#F6F7FB") >= 4.5);
  assert.ok(ratio(hexOf(rule(mail, ".nm-side small"), "color"), "#FFFFFF") >= 4.5);
  assert.ok(ratio(hexOf(rule(ops, ".ops-muted"), "color"), "#E9EEF5") >= 4.5);
});

test("새 색 변수를 만들지 않는다: 기존 토큰만 쓴다", () => {
  const names = [...styles.matchAll(/^\s*(--[a-z0-9-]+):/gm)].map((m) => m[1]);
  const allowed = new Set([
    "--bg", "--surface", "--surface-sub", "--border", "--border-strong", "--text", "--text-sub", "--text-muted",
    "--contoso-red", "--contoso-amber", "--contoso-blue", "--contoso-orange", "--navy-header", "--navy-report",
    "--g-adv", "--g-adv-bg", "--g-basic", "--g-basic-bg", "--g-none", "--g-none-bg", "--g-expert", "--g-expert-bg",
  ]);
  for (const n of names) assert.ok(allowed.has(n), `새 색 변수 ${n}`);
  assert.ok(names.includes("--navy-report") && names.includes("--contoso-orange"));
});
