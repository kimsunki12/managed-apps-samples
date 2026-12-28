// 브라우저 파일 저장 (ⓐ 소유)
import { safeFileName, tableCsv, type CsvCell } from "../../domain/dashboard/csv.ts";

export function saveText(fileName: string, text: string, type = "text/csv;charset=utf-8"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = safeFileName(fileName);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** CSV 저장. text는 csv.ts toCsv · rowsCsv 결과(BOM 포함) */
export const saveCsv = (fileName: string, text: string): void => saveText(fileName.endsWith(".csv") ? fileName : `${fileName}.csv`, text);
/** 표 저장. table[0]이 머리글 */
export const saveTable = (fileName: string, table: readonly (readonly CsvCell[])[]): void => saveCsv(fileName, tableCsv(table));
