(async()=>{const S="https://contosocdx.sharepoint.com/sites/Contoso_Demo";const H={Accept:'application/json;odata=nometadata'};
const e=await (await fetch(S+"/_api/web/lists/getbytitle('Events')/items(26)?$select=Status,LastError,Modified",{headers:H})).json();
const a=await (await fetch(S+"/_api/web/lists/getbytitle('ActivityLog')/items?$top=6&$orderby=ID desc",{headers:H})).json();
return JSON.stringify({e,a:(a.value||[]).map(x=>({ID:x.ID,Created:x.Created,Actor:x.Actor,Title:x.Title,Msg:(x.Message||x.Detail||x.Details||'').slice(0,200)}))})})()
