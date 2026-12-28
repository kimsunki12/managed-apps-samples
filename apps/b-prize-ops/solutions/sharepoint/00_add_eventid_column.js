// Contoso_Demo 사이트 페이지에서 F12 → Console 에 붙여 넣고 실행.
// EventSites / EventMovies / ActivityLog 에 숫자 컬럼 EventId(인덱스) 추가. 이미 있으면 건너뜀.
(async () => {
  const web = _spPageContextInfo.webAbsoluteUrl;
  const digest = (await (await fetch(`${web}/_api/contextinfo`, { method: "POST", headers: { Accept: "application/json;odata=nometadata" } })).json()).FormDigestValue;
  const h = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata", "X-RequestDigest": digest };
  const xml = '<Field Type="Number" Name="EventId" StaticName="EventId" DisplayName="EventId" Indexed="TRUE" Decimals="0"/>';
  for (const list of ["EventSites", "EventMovies", "ActivityLog"]) {
    const base = `${web}/_api/web/lists/getbytitle('${list}')/fields`;
    const ex = await fetch(`${base}/getbyinternalnameortitle('EventId')`, { headers: h });
    if (ex.ok) { console.log(list, "이미 있음"); continue; }
    const r = await fetch(`${base}/createfieldasxml`, { method: "POST", headers: h, body: JSON.stringify({ parameters: { SchemaXml: xml, Options: 8 | 16 } }) });
    if (!r.ok) { console.error(list, r.status, await r.text()); continue; }
    await fetch(`${base}/getbyinternalnameortitle('EventId')`, { method: "POST", headers: { ...h, "X-HTTP-Method": "MERGE", "IF-MATCH": "*" }, body: JSON.stringify({ Title: "이벤트ID" }) });
    console.log(list, "추가 완료");
  }
})();
