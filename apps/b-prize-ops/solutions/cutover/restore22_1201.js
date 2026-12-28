(async()=>{const S="https://contosocdx.sharepoint.com/sites/Contoso_Demo";const H={Accept:'application/json;odata=nometadata','Content-Type':'application/json;odata=nometadata'};
const d=(await (await fetch(S+'/_api/contextinfo',{method:'POST',headers:H})).json()).FormDigestValue;
const fv=[{FieldName:'Status',FieldValue:'배분안검수'},{FieldName:'UntilExhausted',FieldValue:'0'},{FieldName:'GuideImageUrl',FieldValue:''},{FieldName:'RemainingItem',FieldValue:'회수(배급사 회수)'}];
const r=await (await fetch(S+"/_api/web/lists/getbytitle('Events')/items(22)/ValidateUpdateListItem",{method:'POST',headers:{...H,'X-RequestDigest':d},body:JSON.stringify({formValues:fv,bNewDocumentUpdate:false})})).json();
const g=await (await fetch(S+"/_api/web/lists/getbytitle('Events')/items(22)?$select=Status,UntilExhausted,GuideImageUrl,RemainingItem,MaxPerCustomer,MaxPerCustomerDaily",{headers:H})).json();
return JSON.stringify({upd:(r.value||[]).map(x=>[x.FieldName,x.HasException,x.ErrorMessage]),err:r['odata.error'],now:g})})()
