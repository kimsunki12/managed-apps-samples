(async()=>{const S="https://contosocdx.sharepoint.com/sites/Contoso_Demo";const H={Accept:'application/json;odata=nometadata','Content-Type':'application/json;odata=nometadata'};
const d=(await (await fetch(S+'/_api/contextinfo',{method:'POST',headers:H})).json()).FormDigestValue;
const fv=[{FieldName:'Status',FieldValue:'COS등록대기'},{FieldName:'LastError',FieldValue:''}];
const r=await (await fetch(S+"/_api/web/lists/getbytitle('Events')/items(26)/ValidateUpdateListItem",{method:'POST',headers:{...H,'X-RequestDigest':d},body:JSON.stringify({formValues:fv,bNewDocumentUpdate:false})})).json();
const g=await (await fetch(S+"/_api/web/lists/getbytitle('Events')/items(26)?$select=Status,LastError,Modified",{headers:H})).json();
return JSON.stringify({upd:(r.value||[]).map(x=>[x.FieldName,x.HasException,x.ErrorMessage]),err:r['odata.error'],now:g})})()
