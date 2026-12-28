// .xlsx 통합 문서의 모든 시트를 칸 글자와 칸에 걸린 하이퍼링크 주소로 읽는다. 문항 해설지 링크 목록 가져오기용 (결정기록 J71)
// 칸 글자는 xlsxHeaders.ts와 같은 규칙(호환 정규화 · 공백 하나)으로 읽고, 행 번호는 Excel 행 번호와 같게 빈 행을 채운다.
// 칸 글자가 주소가 아니고 하이퍼링크만 걸린 칸(「링크」 글자에 주소를 건 칸)은 links에서 주소를 얻는다
import { unzipSync, strFromU8 } from "fflate";
import { encryptedOfficeProblem } from "../domain/encryptedOffice.ts";
import type { ListSheet } from "../domain/explanationLinkList.ts";
import { cells, column, decode, runs } from "./xlsxHeaders.ts";

/** 한 시트에서 읽는 행 수. 이보다 아래에 글이 있으면 목록이 아닌 파일로 보고 멈춘다 */
export const MAX_LIST_ROWS = 10000;

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : undefined;
};
const tagsOf = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}\\b([^>]*?)\\/?>`, "g"))].map(m => m[1]);

/** rels 파일의 Id → Target */
function relTargets(xml: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const tag of tagsOf(xml ?? "", "Relationship")) {
    const id = attr(tag, "Id");
    const target = attr(tag, "Target");
    if (id && target !== undefined) map.set(id, target);
  }
  return map;
}

/** 칸 주소(E25)의 행 위치(0부터) */
const rowOf = (ref: string) => Number(/\d+$/.exec(ref)?.[0] ?? "0") - 1;

export function readXlsxSheets(bytes: Uint8Array): ListSheet[] {
  const locked = encryptedOfficeProblem(bytes);
  if (locked) throw new Error(locked);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: f => f.name === "xl/workbook.xml" || f.name === "xl/_rels/workbook.xml.rels" ||
      f.name === "xl/sharedStrings.xml" || f.name.startsWith("xl/worksheets/") });
  } catch {
    throw new Error("Excel(.xlsx) 파일로 열리지 않습니다.");
  }
  const text = (path: string) => (files[path] ? strFromU8(files[path]) : undefined);
  const workbook = text("xl/workbook.xml");
  if (!workbook) throw new Error("Excel 통합 문서 정보(xl/workbook.xml)가 없습니다.");
  const sheetTags = tagsOf(workbook, "sheet");
  if (!sheetTags.length) throw new Error("시트가 없습니다.");
  const workbookRels = relTargets(text("xl/_rels/workbook.xml.rels"));
  const sharedXml = text("xl/sharedStrings.xml");
  const shared = sharedXml ? [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => runs(m[1])) : [];
  return sheetTags.map((tag, index) => {
    const name = attr(tag, "name") ?? `시트${index + 1}`;
    const href = workbookRels.get(attr(tag, "r:id") ?? "");
    const path = href ? (href.startsWith("/") ? href.slice(1) : `xl/${href}`) : `xl/worksheets/sheet${index + 1}.xml`;
    const xml = text(path);
    if (!xml) throw new Error(`시트(${name})를 읽지 못했습니다.`);
    const rows: string[][] = [];
    for (const m of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const values = cells(m[2] ?? "", shared);
      const r = Number(attr(m[1], "r") ?? rows.length + 1) - 1;
      if (r >= MAX_LIST_ROWS) {
        if (values.some(Boolean)) throw new Error(`시트(${name})의 ${MAX_LIST_ROWS}행 아래에 글이 있습니다. 해설지 링크 목록만 남겨 다시 올려 주세요.`);
        continue;
      }
      while (rows.length < r) rows.push([]);
      rows[r] = values;
    }
    // 하이퍼링크: <hyperlink ref="E25" r:id="rId1"/> → 시트 rels의 Target. 문서 안 위치로 가는 링크(location)는 주소가 아니라 쓰지 않는다
    const links: (string | undefined)[][] = [];
    const hyperlinks = tagsOf(xml, "hyperlink");
    if (hyperlinks.length) {
      const slash = path.lastIndexOf("/");
      const rels = relTargets(text(`${path.slice(0, slash)}/_rels/${path.slice(slash + 1)}.rels`));
      for (const h of hyperlinks) {
        const target = rels.get(attr(h, "r:id") ?? "");
        const ref = attr(h, "ref");
        if (!target || !ref) continue;
        const [from, to = from] = ref.split(":");
        const [r0, c0] = [rowOf(from), column(from)];
        let [r1, c1] = [rowOf(to), column(to)];
        // 칸 범위에 건 링크는 범위가 터무니없이 크면 첫 칸에만 둔다
        if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_LIST_ROWS) [r1, c1] = [r0, c0];
        for (let r = Math.max(0, r0); r <= Math.min(r1, MAX_LIST_ROWS - 1); r++)
          for (let c = Math.max(0, c0); c <= c1; c++) (links[r] ??= [])[c] = target;
      }
    }
    return { name, rows, links };
  });
}
