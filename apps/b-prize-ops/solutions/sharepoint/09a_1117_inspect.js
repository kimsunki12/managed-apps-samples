// 1117 회신 반영 전 점검: Events 칼럼 3개 유무, AllocationRules 관련 행, RuleGroup 칼럼 형식
(async () => {
  const site = "https://contosocdx.sharepoint.com/sites/Contoso_Demo";
  const H = { Accept: "application/json;odata=nometadata" };
  const get = async (u) => (await fetch(`${site}/_api/${u}`, { headers: H })).json();
  const out = {};
  const ev = await get("web/lists/getbytitle('Events')/fields?$select=InternalName,TypeAsString&$filter=" +
    encodeURIComponent("InternalName eq 'SpecialPrizeMode' or InternalName eq 'CorrectionPending' or InternalName eq 'CorrectionNote'"));
  out.eventsCols = ev.value || ev;
  const rg = await get("web/lists/getbytitle('AllocationRules')/fields?$select=InternalName,TypeAsString,Choices,FillInChoice&$filter=" +
    encodeURIComponent("InternalName eq 'RuleGroup' or InternalName eq 'RuleValue' or InternalName eq 'RuleDesc'"));
  out.ruleFields = rg.value || rg;
  const all = [];
  let u = `${site}/_api/web/lists/getbytitle('AllocationRules')/items?$select=ID,Title,RuleValue,RuleGroup,RuleDesc&$top=5000`;
  while (u) { const r = await (await fetch(u, { headers: H })).json(); all.push(...(r.value || [])); u = r["odata.nextLink"] || null; }
  out.ruleCount = all.length;
  out.rules = all.filter((x) => /^(FIXED_QTY|UPLOAD_REMIND|PRIZE_NO|PLAN_STATUS|SIMILAR_)/.test(x.Title || ""));
  out.groups = [...new Set(all.map((x) => JSON.stringify(x.RuleGroup)))];
  return JSON.stringify(out);
})()
