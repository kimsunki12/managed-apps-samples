// 해설지 PDF 이름 47개 (Contoso 11/9 요청서 시트3 · 실제 SharePoint 해설지_2026 폴더와 같은 이름). 링크 목록 가져오기와 해설지 폴더 자동 링크 시험이 함께 쓴다
/** 요청서 시트3의 47줄: [분야, 세트/차수, 파일명] (주소는 가상) */
export const PDF_ROWS: [string, string, string][] = (() => {
  const rows: [string, string, string][] = [];
  const add = (code: string, set: string, file?: string) => rows.push([code, set, file ?? `CONTOSO_${code}_${set}_V3.0.pdf`]);
  add("AA", "Set01");
  for (const c of ["AI(MLOps)", "AI(비전)", "AI(언어)"]) add(c, "Set01");
  add("BA", "Set01"); add("BA", "Set02");
  add("CLOUD", "Set02");
  add("DA", "Set01");
  for (const c of ["DBA(Oracle)", "DBA(SQL Server)", "DE"]) { add(c, "Set01"); add(c, "Set02"); }
  add("DS", "Set01");
  for (const c of ["ERP(CO)", "ERP(FI)", "ERP(MM)", "ERP(PP)", "ERP(SD)"]) {
    add(c, "Set01", c === "ERP(FI)" ? undefined : `최종CONTOSO_${c}_Set01_V3.0.pdf`);
    add(c, "Set02");
  }
  for (const c of ["INFRA", "NW", "PM"]) { add(c, "Set01"); add(c, "Set02"); }
  add("QA", "Set02");
  add("SEC(PC서버내부정보)", "Set01"); add("SEC(PC서버내부정보)", "Set02");
  add("SEC(개인정보컴플라이언스)", "Set01");
  for (const c of ["SEC(네트워크클라우드)", "SEC(보안진단침투테스트)"]) { add(c, "Set01"); add(c, "Set02"); }
  add("SWE(APP)", "Set01");
  add("SWE(WEB)", "2차수", "CONTOSO_SWE(WEB)_2차수_V3.1.pdf");
  add("SWE(WEB)", "Set01"); add("SWE(WEB)", "Set03");
  add("SWE(WEB)", "Set04", "CONTOSO_SWE(WEB)_Set04_V3.1_최종.pdf"); add("SWE(WEB)", "Set05");
  add("TA", "Set01", "CONTOSO_TA_Set01_V3.0_최종.pdf"); add("TA", "Set02");
  return rows;
})();

/** 분야 칸(파일명 코드) → 앱 표준 기술분야 */
export const EXPECTED_FIELD: Record<string, string> = {
  AA: "AA", "AI(MLOps)": "AI(MLOps)", "AI(비전)": "AI(비전)", "AI(언어)": "AI(언어)", BA: "SW(BA)", CLOUD: "Cloud", DA: "DA",
  "DBA(Oracle)": "DBA(Oracle)", "DBA(SQL Server)": "DBA(MSSQL)", DE: "DE", DS: "DS",
  "ERP(CO)": "ERP(CO)", "ERP(FI)": "ERP(FI)", "ERP(MM)": "ERP(MM)", "ERP(PP)": "ERP(PP)", "ERP(SD)": "ERP(SD)",
  INFRA: "Infra", NW: "N/W", PM: "PM", QA: "QA",
  "SEC(PC서버내부정보)": "Security(PC/서버/내부정보)", "SEC(개인정보컴플라이언스)": "Security(개인정보/컴플라이언스)",
  "SEC(네트워크클라우드)": "Security(네트워크/클라우드)", "SEC(보안진단침투테스트)": "Security(보안진단/침투테스트)",
  "SWE(APP)": "SW(APP)", "SWE(WEB)": "SW(WEB)", TA: "TA",
};
