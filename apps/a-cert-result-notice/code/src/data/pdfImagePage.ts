import { degrees, drawImage, type PDFDocument } from "pdf-lib";

// 결과지 캔버스를 PDF 쪽 하나에 무손실로 싣는다.
// 예전에는 캔버스 → PNG 인코딩 → pdf-lib가 PNG를 다시 풀고(UPNG) → pako로 다시 압축했다. 결과 이미지는 같고 시간만 2~3초 들었다.
// 이제는 캔버스 화소(RGB)를 브라우저 내장 deflate로 한 번만 압축해 FlateDecode 이미지로 넣는다. 화소는 PNG 경로와 똑같다.

/** 캔버스 RGBA 화소에서 알파를 뺀 RGB. 결과지는 흰 바탕(불투명)이라 알파는 모두 255다 */
export function rgbFromRgba(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
  if (rgba.length % 4) throw new Error("RGBA 화소 길이가 4의 배수가 아닙니다.");
  const rgb = new Uint8Array(rgba.length / 4 * 3);
  for (let s = 0, d = 0; s < rgba.length; s += 4, d += 3) {
    rgb[d] = rgba[s]; rgb[d + 1] = rgba[s + 1]; rgb[d + 2] = rgba[s + 2];
  }
  return rgb;
}

/** zlib(deflate) 압축. PDF FlateDecode가 받는 형식이다. 브라우저 내장 CompressionStream을 쓴다 */
export async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface ImagePlacement { pageWidth: number; pageHeight: number; x: number; y: number; scale: number }

/** RGBA 화소(width×height)를 새 쪽에 placement대로 그린다. 쪽 수를 돌려준다 */
export async function addRgbaImagePage(pdf: PDFDocument, rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, place: ImagePlacement) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || rgba.length !== width * height * 4)
    throw new Error("PDF에 넣을 이미지 크기가 화소 수와 맞지 않습니다.");
  const rgb = rgbFromRgba(rgba);
  const dict = { Type: "XObject", Subtype: "Image", Width: width, Height: height, BitsPerComponent: 8, ColorSpace: "DeviceRGB" };
  const stream = typeof CompressionStream === "function"
    ? pdf.context.stream(await zlibDeflate(rgb), { ...dict, Filter: "FlateDecode" })
    : pdf.context.flateStream(rgb, dict);
  const ref = pdf.context.register(stream);
  const page = pdf.addPage([place.pageWidth, place.pageHeight]);
  const name = page.node.newXObject("Image", ref);
  page.pushOperators(...drawImage(name, { x: place.x, y: place.y, width: width * place.scale, height: height * place.scale,
    rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) }));
  return pdf.getPageCount();
}
