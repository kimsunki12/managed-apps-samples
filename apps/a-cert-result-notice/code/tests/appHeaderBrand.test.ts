import { appSource } from "./appSource.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const read = (...p: string[]) => readFileSync(join(src, ...p), "utf8");
const app = appSource();
const styles = read("styles.css");
const symbolFile = join(src, "assets", "brand", "Contoso_Symbol.png");

type Pixels = { width: number; height: number; data: Uint8Array };

/** 8비트 RGBA PNG(비인터레이스)를 의존성 없이 풀어 픽셀 배열로 돌려준다. 아이콘 검사에만 쓴다 */
function decodePng(file: Buffer): Pixels {
  assert.deepEqual([...file.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let width = 0;
  let height = 0;
  const parts: Buffer[] = [];
  for (let pos = 8; pos < file.length; ) {
    const length = file.readUInt32BE(pos);
    const type = file.toString("latin1", pos + 4, pos + 8);
    const body = file.subarray(pos + 8, pos + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      assert.equal(body[8], 8, "비트 깊이 8");
      assert.equal(body[9], 6, "색 종류 RGBA(투명도 있음)");
      assert.equal(body[12], 0, "비인터레이스");
    } else if (type === "IDAT") {
      parts.push(body);
    }
    pos += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * 4;
  const data = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? data[y * stride + x - 4] : 0;
      const up = y > 0 ? data[(y - 1) * stride + x] : 0;
      const upLeft = x >= 4 && y > 0 ? data[(y - 1) * stride + x - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      data[y * stride + x] = (line[x] + predictor) & 0xff;
    }
  }
  return { width, height, data };
}

test("머리글 좌상단은 신호등 점 대신 Contoso 심볼 PNG를 코드에 인라인해 쓴다", () => {
  assert.match(app, /import contosoSymbol from "\.\/assets\/brand\/Contoso_Symbol\.png\?inline";/);
  const mark = app.match(/<div className="contoso-mark"[^>]*>(.*?)<\/div>/);
  assert.ok(mark, ".contoso-mark 블록이 있어야 한다");
  assert.equal(mark[1], '<img src={contosoSymbol} alt="" />');
  assert.ok(app.includes('<div className="brand-sub">Contoso · 인재육성팀</div>'));
  assert.ok(app.includes('<div className="brand-title">기술인증제 운영</div>'));
});

test("머리글 점 스타일은 없애고, 구 카드와 함께 신호등 점(.contoso-dots)도 화면 · 스타일에서 모두 사라졌다", () => {
  assert.doesNotMatch(styles, /\.contoso-mark\s+\.dot/);
  assert.match(styles, /\.contoso-mark img\s*\{[^}]*height:\s*32px;/);
  assert.doesNotMatch(styles, /\.contoso-dots/);
  for (const file of ["App.tsx", "components/ResultReport.tsx", "components/NoticeMailPreview.tsx"]) {
    assert.ok(!read(...file.split("/")).includes("contoso-dots"), file);
  }
  assert.ok(!appSource().includes("contoso-dots"), "탭 화면(src/screens/)");
});

test("Contoso 심볼 PNG: 색 있는 막대 세 개만 있고(흰 글자 조각 없음) 투명 배경에 꼭 맞게 잘려 있다", () => {
  const { width, height, data } = decodePng(readFileSync(symbolFile));
  const opaqueColors = new Map<string, number>();
  let nearWhite = 0;
  const edge = { top: false, bottom: false, left: false, right: false };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a === 0) continue;
      if (Math.min(r, g, b) >= 240) nearWhite++;
      if (a === 255) opaqueColors.set(`${r},${g},${b}`, (opaqueColors.get(`${r},${g},${b}`) ?? 0) + 1);
      if (y === 0) edge.top = true;
      if (y === height - 1) edge.bottom = true;
      if (x === 0) edge.left = true;
      if (x === width - 1) edge.right = true;
    }
  }
  assert.equal(nearWhite, 0, "흰색에 가까운 픽셀(워드마크·Contoso 글자 조각)이 남아 있다");
  for (const brand of ["0,120,212", "0,163,145", "96,174,232"]) {
    assert.ok((opaqueColors.get(brand) ?? 0) > 1000, `브랜드 색 ${brand}`);
  }
  assert.deepEqual(edge, { top: true, bottom: true, left: true, right: true }, "네 변 모두 그림에 닿는다(여백 없이 자름)");
  assert.ok(width / height > 0.7 && width / height < 1, "막대 세 개를 세로로 쌓아 세로가 더 길다");
  assert.ok(Math.min(width, height) >= 64, "머리글(32px)에서 2배 화면에도 선명한 크기");
});
