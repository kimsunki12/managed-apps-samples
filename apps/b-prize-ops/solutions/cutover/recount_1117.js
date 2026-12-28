(async()=>{const S='https://contosocdx.sharepoint.com/sites/Contoso_Demo';const H={headers:{Accept:'application/json;odata=nometadata'}};
const out={};
for(const l of ['Events','EventSites','IntakeMails','ActivityLog']){const j=await (await fetch(S+"/_api/web/lists/getbytitle('"+l+"')/items?$select=Id&$top=500",H)).json();out[l]=j.value?j.value.length+' max'+Math.max(...j.value.map(x=>x.Id)):JSON.stringify(j).slice(0,200);}
const ev=await (await fetch(S+"/_api/web/lists/getbytitle('Events')/items?$select=Id,Title,Status&$top=50",H)).json();
out.events=ev.value?ev.value.map(e=>e.Id+' '+e.Title+' '+e.Status):JSON.stringify(ev).slice(0,300);
const es=await (await fetch(S+"/_api/web/lists/getbytitle('EventSites')/items?$select=EventId&$top=500",H)).json();
const g={};(es.value||[]).forEach(x=>g[x.EventId]=(g[x.EventId]||0)+1);out.sitesByEvent=g;
return JSON.stringify(out);})()
