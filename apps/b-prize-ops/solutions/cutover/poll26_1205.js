(async()=>{const S="https://contosocdx.sharepoint.com/sites/Contoso_Demo";const H={Accept:'application/json;odata=nometadata'};
const e=await (await fetch(S+"/_api/web/lists/getbytitle('Events')/items(26)",{headers:H})).json();
const k=Object.keys(e).filter(x=>/status|cos|error|modified|chrgr/i.test(x));const o={};k.forEach(x=>o[x]=typeof e[x]==='string'?e[x].slice(0,300):e[x]);
const a=await (await fetch(S+"/_api/web/lists/getbytitle('ActivityLog')/items?$top=4&$orderby=ID desc",{headers:H})).json();
return JSON.stringify({e:o,a:(a.value||[]).map(x=>({ID:x.ID,Created:x.Created,Title:x.Title,Msg:(x.Message||x.Detail||x.Details||'').slice(0,160)}))})})()
