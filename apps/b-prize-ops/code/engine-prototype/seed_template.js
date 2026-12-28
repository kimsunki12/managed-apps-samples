// Fabrikam 기준정보 적재 스크립트 (재실행 안전: SiteCode/규칙키 기준 upsert, 기존 규칙값은 덮어쓰지 않음)
// 사용법: 대상 SharePoint 사이트에서 F12 → Console → 붙여넣기 (사이트 주소는 현재 페이지에서 자동 인식)
(async () => {
  const ROWS = __ROWS__;
  const TEAMS = __TEAMS__;
  const SALES = __SALES__;
  const RULES = __RULES__;
  const NEW_STATUS = { value: "배분중", after: "정보입력대기" };
  const m = location.pathname.match(/^\/(?:sites|teams)\/[^/]+/);
  const guess = location.origin + (m ? m[0] : "");
  const ci = await (await fetch(`${guess}/_api/contextinfo`, {
    method: "POST", headers: { Accept: "application/json;odata=nometadata" } })).json();
  const site = ci.WebFullUrl, webRel = new URL(site).pathname.replace(/\/$/, "");
  console.log("대상 사이트:", site);
  const H = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
  const digest = (await (await fetch(`${site}/_api/contextinfo`, { method: "POST", headers: H })).json()).FormDigestValue;
  const call = async (url, body, method = "POST", extra = {}, raw = false) => {
    const r = await fetch(`${site}/_api/${url}`, {
      method, headers: { ...H, "X-RequestDigest": digest, ...extra },
      body: raw ? body : body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) throw new Error(`${r.status} ${url}: ${await r.text()}`);
    return r.status === 204 ? {} : r.json();
  };
  const MERGE = { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" };
  const L = "web/lists/getbytitle('Theaters')";

  const existing = new Set((await call(`${L}/fields?$select=InternalName`, null, "GET")).value.map((x) => x.InternalName));
  const add = async (n, label, xml) => {
    if (existing.has(n)) return;
    const a = `Name="${n}" StaticName="${n}" DisplayName="${n}"`;
    await call(`${L}/fields/createfieldasxml`, { parameters: { SchemaXml: xml.replace("ATTR", a), Options: 24 } });
    await call(`${L}/fields/getbyinternalnameortitle('${n}')`, { Title: label }, "POST", MERGE);
  };
  await add("MinQty", "최소수량", `<Field Type="Number" ATTR Decimals="0"/>`);
  await add("MinQtyExclusive", "최소수량(단독)", `<Field Type="Number" ATTR Decimals="0"/>`);
  await add("MaxQtyExclusive", "최대수량(단독)", `<Field Type="Number" ATTR Decimals="0"/>`);
  await add("Capa", "규모", `<Field Type="Text" ATTR/>`);
  await add("EventOp", "경품운영", `<Field Type="Choice" ATTR><CHOICES><CHOICE>O</CHOICE><CHOICE>△</CHOICE><CHOICE>X</CHOICE></CHOICES></Field>`);
  await add("TheaterNote", "특이사항", `<Field Type="Note" ATTR NumLines="3" RichText="FALSE"/>`);
  await call(`${L}/fields/getbyinternalnameortitle('MaxQuantity')`, { Title: "최대수량" }, "POST", MERGE);
  await call(`${L}/fields/getbyinternalnameortitle('SalesTeam')`,
    { __metadata: { type: "SP.FieldChoice" }, Choices: { results: TEAMS } }, "POST",
    { ...MERGE, "Content-Type": "application/json;odata=verbose", Accept: "application/json;odata=verbose" });

  const SF = "web/lists/getbytitle('Events')/fields/getbyinternalnameortitle('Status')";
  const choices = (await call(`${SF}?$select=Choices`, null, "GET")).Choices;
  if (!choices.includes(NEW_STATUS.value)) {
    const i = choices.indexOf(NEW_STATUS.after);
    choices.splice(i < 0 ? choices.length : i + 1, 0, NEW_STATUS.value);
    await call(SF, { __metadata: { type: "SP.FieldChoice" }, Choices: { results: choices } }, "POST",
      { ...MERGE, "Content-Type": "application/json;odata=verbose", Accept: "application/json;odata=verbose" });
    console.log("Events 상태값 추가:", NEW_STATUS.value);
  }

  const RL = "web/lists/getbytitle('AllocationRules')";
  const GF = `${RL}/fields/getbyinternalnameortitle('RuleGroup')`;
  const groups = (await call(`${GF}?$select=Choices`, null, "GET")).Choices;
  const newGroups = [...new Set(RULES.map((r) => r.RuleGroup))].filter((g) => g && !groups.includes(g));
  if (newGroups.length) {
    await call(GF, { __metadata: { type: "SP.FieldChoice" }, Choices: { results: groups.concat(newGroups) } }, "POST",
      { ...MERGE, "Content-Type": "application/json;odata=verbose", Accept: "application/json;odata=verbose" });
    console.log("규칙 구분 추가:", newGroups.join(", "));
  }
  const haveRules = new Set((await call(`${RL}/items?$select=Title&$top=500`, null, "GET")).value.map((x) => x.Title));
  let added = 0;
  for (const r of RULES) {
    if (haveRules.has(r.Title)) continue;
    await call(`${RL}/items`, r);
    added++;
  }
  console.log("규칙 추가:", added, "/ 기존 유지:", haveRules.size);

  const cur = {};
  (await call(`${L}/items?$select=Id,SiteCode&$top=1000`, null, "GET")).value.forEach((x) => (cur[x.SiteCode] = x.Id));
  let n = 0;
  for (const r of ROWS) {
    const body = Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== ""));
    if (cur[r.SiteCode]) await call(`${L}/items(${cur[r.SiteCode]})`, body, "POST", MERGE);
    else await call(`${L}/items`, body);
    if (++n % 30 === 0) console.log("theaters", n);
  }
  console.log("Theaters upserted:", n);

  const f = await call(
    `web/GetFolderByServerRelativeUrl('${webRel}/SalesData')/Files/add(url='ticketsales_sample.csv',overwrite=true)?$expand=ListItemAllFields`,
    new Blob(["\ufeff" + SALES], { type: "text/csv" }), "POST", { "Content-Type": "text/csv" }, true);
  await call(`web/lists/getbytitle('SalesData')/items(${f.ListItemAllFields.Id})`, { DataType: "예매실적", YearWeek: "SAMPLE" }, "POST", MERGE);
  console.log("%c✅ 기준정보 적재 완료", "color:green;font-weight:bold");
})().catch((e) => console.error("❌", e));
