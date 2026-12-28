(async () => {
  const site = "https://contosocdx.sharepoint.com/sites/Contoso_Demo";
  const H = { Accept: "application/json;odata=nometadata" };
  const get = async (u) => (await fetch(`${site}/_api/${u}`, { headers: H })).json();
  const f = await get("web/lists/getbytitle('Events')/fields?$select=InternalName,TypeAsString,Title&$filter=" +
    encodeURIComponent("InternalName eq 'SpecialPrizeMode' or InternalName eq 'CorrectionPending' or InternalName eq 'CorrectionNote'"));
  const rg = await get("web/lists/getbytitle('AllocationRules')/fields/getbyinternalnameortitle('RuleGroup')?$select=Choices");
  const r = await get("web/lists/getbytitle('AllocationRules')/items?$select=ID,Title,RuleValue,RuleGroup&$top=5000");
  return JSON.stringify({ fields: f.value || f, choices: rg.Choices, n: (r.value || []).length,
    rules: (r.value || []).filter((x) => /^(UPLOAD_REMIND|FIXED_QTY_MISMATCH)/.test(x.Title)) });
})()
