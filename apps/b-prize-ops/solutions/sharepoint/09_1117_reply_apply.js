// =====================================================================================
// Fabrikam 현장경품 Prize Ops - 11/17 Fabrikam 회신 반영 (09)
// -------------------------------------------------------------------------------------
// 1) Events 새 컬럼: SpecialPrizeMode(특별관 경품 방식 가·나), CorrectionPending(정정 대기), CorrectionNote(정정 내용 JSON)
// 2) AllocationRules.RuleGroup 선택값에 '기준정보' 추가
// 3) AllocationRules: UPLOAD_REMIND_DAY/TIME/TO 추가(없을 때만), FIXED_QTY_MISMATCH 값을 '비례조정'으로
// 다시 실행해도 안전: 있는 컬럼·행은 건너뛰고, 값이 같으면 고치지 않는다.
// =====================================================================================
(async () => {
  const site = "https://contosocdx.sharepoint.com/sites/Contoso_Demo";
  const H = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
  const digest = (await (await fetch(`${site}/_api/contextinfo`, { method: "POST", headers: H })).json()).FormDigestValue;
  const call = async (url, body, method = "POST", extra = {}) => {
    const r = await fetch(`${site}/_api/${url}`, { method, headers: { ...H, "X-RequestDigest": digest, ...extra }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok && r.status !== 404) throw new Error(`${r.status} ${url}: ${(await r.text()).slice(0, 300)}`);
    return r.status === 204 || r.status === 404 ? { status: r.status } : r.json();
  };
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const L = (list) => `web/lists/getbytitle('${list}')`;
  const fieldUrl = (list, n) => `${L(list)}/fields/getbyinternalnameortitle('${n}')`;
  const MERGE = { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" };
  const VERBOSE = { "Content-Type": "application/json;odata=verbose", Accept: "application/json;odata=verbose" };
  const out = { fieldNew: [], fieldSkip: [], choices: [], ruleNew: [], ruleSkip: [], ruleUpd: [] };

  // ---------- 1) Events 컬럼 ----------
  const A = (n) => `Name="${n}" StaticName="${n}" DisplayName="${n}"`;
  const FIELDS = [
    { n: "SpecialPrizeMode", l: "특별관 경품 방식", t: "Choice", xml: `<Field Type="Choice" ${A("SpecialPrizeMode")} Format="Dropdown"><CHOICES><CHOICE>가</CHOICE><CHOICE>나</CHOICE></CHOICES></Field>` },
    { n: "CorrectionPending", l: "정정 대기", t: "Boolean", xml: `<Field Type="Boolean" ${A("CorrectionPending")}><Default>0</Default></Field>` },
    { n: "CorrectionNote", l: "정정 내용", t: "Note", xml: `<Field Type="Note" ${A("CorrectionNote")} NumLines="6" RichText="FALSE" UnlimitedLengthInDocumentLibrary="TRUE"/>` },
  ];
  const have = new Map((await call(`${L("Events")}/fields?$select=InternalName,TypeAsString`, null, "GET")).value.map((x) => [x.InternalName, x.TypeAsString]));
  for (const f of FIELDS) {
    if (have.has(f.n)) { out.fieldSkip.push(`${f.n}(${have.get(f.n)}${have.get(f.n) !== f.t ? " 형식다름" : ""})`); continue; }
    await call(`${L("Events")}/fields/createfieldasxml`, { parameters: { SchemaXml: f.xml, Options: 8 | 16 } });
    await call(fieldUrl("Events", f.n), { Title: f.l }, "POST", MERGE);
    out.fieldNew.push(f.n);
  }

  // ---------- 2) RuleGroup 선택값 ----------
  const rg = await call(`${fieldUrl("AllocationRules", "RuleGroup")}?$select=Choices`, null, "GET");
  const cur = rg.Choices || [];
  if (!cur.includes("기준정보")) {
    await call(fieldUrl("AllocationRules", "RuleGroup"), { __metadata: { type: "SP.FieldChoice" }, Choices: { results: cur.concat("기준정보") } }, "POST", { ...MERGE, ...VERBOSE });
    out.choices.push("RuleGroup +기준정보");
  }

  // ---------- 3) AllocationRules 행 ----------
  const rules = (await call(`${L("AllocationRules")}/items?$select=ID,Title,RuleValue&$top=5000`, null, "GET")).value;
  const byKey = new Map(rules.map((r) => [r.Title, r]));
  const ADD = [
    { Title: "UPLOAD_REMIND_DAY", RuleValue: "금", RuleDesc: "운영계획 업로드 알림 요일 (월~일)", RuleGroup: "기준정보" },
    { Title: "UPLOAD_REMIND_TIME", RuleValue: "15:00", RuleDesc: "운영계획 업로드 알림 시각 (HH:MM)", RuleGroup: "기준정보" },
    { Title: "UPLOAD_REMIND_TO", RuleValue: "담당자F <user02@b-customer.example>", RuleDesc: "운영계획 업로드 알림 받는 사람 (여러 명은 ; 로 구분)", RuleGroup: "기준정보" },
  ];
  for (const r of ADD) {
    if (byKey.has(r.Title)) { out.ruleSkip.push(r.Title); continue; }
    const s = await call(`${L("AllocationRules")}/items`, r);
    out.ruleNew.push(`${r.Title}#${s.ID ?? s.Id}`);
  }
  const fx = byKey.get("FIXED_QTY_MISMATCH");
  if (!fx) {
    const s = await call(`${L("AllocationRules")}/items`, { Title: "FIXED_QTY_MISMATCH", RuleValue: "비례조정", RuleDesc: "고정 수량 합계가 경품 수량과 다를 때 (경고만/비례조정)", RuleGroup: "고정수량" });
    out.ruleNew.push(`FIXED_QTY_MISMATCH#${s.ID ?? s.Id}`);
  } else if (fx.RuleValue !== "비례조정") {
    await call(`${L("AllocationRules")}/items(${fx.ID})`, { RuleValue: "비례조정" }, "POST", MERGE);
    out.ruleUpd.push(`FIXED_QTY_MISMATCH#${fx.ID} ${fx.RuleValue}→비례조정`);
  }

  // ---------- 확인 ----------
  const chk = (await call(`${L("Events")}/fields?$select=InternalName,TypeAsString,Title&$filter=${encodeURIComponent("InternalName eq 'SpecialPrizeMode' or InternalName eq 'CorrectionPending' or InternalName eq 'CorrectionNote'")}`, null, "GET")).value;
  const rr = (await call(`${L("AllocationRules")}/items?$select=ID,Title,RuleValue,RuleGroup&$top=5000`, null, "GET")).value.filter((x) => /^(UPLOAD_REMIND|FIXED_QTY_MISMATCH)/.test(x.Title));
  out.verifyFields = chk;
  out.verifyRules = rr;
  return JSON.stringify(out);
})()
