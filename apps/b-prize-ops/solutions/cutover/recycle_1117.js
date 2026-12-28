(async()=>{const S='https://contosocdx.sharepoint.com/sites/Contoso_Demo';
const d=(await (await fetch(S+'/_api/contextinfo',{method:'POST',headers:{Accept:'application/json;odata=nometadata'}})).json()).FormDigestValue;
const plan={IntakeMails:[40,41,42,43,44,45,46],Events:[8,9,10,11],ActivityLog:[76,77,78,79,80,81,82,83,84,85]};
const out=[];
for(const [l,ids] of Object.entries(plan)){for(const id of ids){
 const r=await fetch(`${S}/_api/web/lists/getbytitle('${l}')/items(${id})/recycle()`,{method:'POST',headers:{Accept:'application/json;odata=nometadata','X-RequestDigest':d}});
 out.push(l+'#'+id+':'+r.status);}}
return out.join(' ');})()
