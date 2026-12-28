(async()=>{const S='https://contosocdx.sharepoint.com/sites/Contoso_Demo';const H={headers:{Accept:'application/json;odata=nometadata'}};
const nw=await (await fetch(S+"/_api/web/lists/getbytitle('ActivityLog')/items?$select=Id,EventId,Title,Created&$filter=Id gt 152",H)).json();
return JSON.stringify(nw.value||nw);})()
