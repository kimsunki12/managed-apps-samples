(async()=>{const S='https://contosocdx.sharepoint.com/sites/Contoso_Demo';
const d=(await (await fetch(S+'/_api/contextinfo',{method:'POST',headers:{Accept:'application/json;odata=nometadata'}})).json()).FormDigestValue;
const plan={ActivityLog:[86,87,88,89,90,91,92,93,94,95,96,97,98,99,111,112,113,118,119,122,123,124,125,126,127,128,129,130,135,136,139,140,141,142,143,144,145,146,147,148,149,150,151,152],
EventSites:[32,36,42,44,45,46,50,55,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79],
Events:[12,13,14,15,16,17,18,19,20,21],IntakeMails:[47,48,49,50,51,52]};
const ok={},bad=[];
for(const [l,ids] of Object.entries(plan)){ok[l]=0;for(const id of ids){
 const r=await fetch(`${S}/_api/web/lists/getbytitle('${l}')/items(${id})/recycle()`,{method:'POST',headers:{Accept:'application/json;odata=nometadata','X-RequestDigest':d}});
 if(r.status==200)ok[l]++;else bad.push(l+'#'+id+':'+r.status);}}
const cnt={};for(const l of ['Events','EventSites','IntakeMails','ActivityLog']){const j=await (await fetch(`${S}/_api/web/lists/getbytitle('${l}')?$select=ItemCount`,{headers:{Accept:'application/json;odata=nometadata'}})).json();cnt[l]=j.ItemCount;}
const ev=await (await fetch(`${S}/_api/web/lists/getbytitle('Events')/items?$select=Id,Title&$top=50`,{headers:{Accept:'application/json;odata=nometadata'}})).json();
return JSON.stringify({ok,bad,cnt,events:ev.value.map(e=>e.Id+' '+e.Title)});})()
