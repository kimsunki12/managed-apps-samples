(async()=>{const S="https://contosocdx.sharepoint.com/sites/Contoso_Demo";const H={Accept:'application/json;odata=nometadata','Content-Type':'application/json;odata=nometadata'};
const d=(await (await fetch(S+'/_api/contextinfo',{method:'POST',headers:H})).json()).FormDigestValue;const W={...H,'X-RequestDigest':d};
const L=n=>S+"/_api/web/lists/getbytitle('"+n+"')/items";
const mv=(await (await fetch(L('EventMovies')+"?$filter=EventId eq 26&$select=ID",{headers:H})).json()).value;
const out={existingMovies:mv.length};
const e=await fetch(L('Events')+"(26)",{method:'POST',headers:{...W,'IF-MATCH':'*','X-HTTP-Method':'MERGE'},body:JSON.stringify({Status:'배분안검수',LastError:'',StartDate:'2026-12-10T08:00:00Z',EndDate:'2026-12-16T08:00:00Z',YearWeek:'2026-W50',PrizeNo:'2025040000298'})});
out.event=e.status;
if(mv.length===0){out.movies=[];for(const [t,c] of [['[MS 테스트] 영화 1','20040389'],['[MS 테스트] 영화 2','20039823']]){const r=await fetch(L('EventMovies'),{method:'POST',headers:W,body:JSON.stringify({Title:t,EventId:26,MovieCode:c,Excluded:false})});out.movies.push(r.status);}}
const sites=(await (await fetch(L('EventSites')+"?$filter=EventId eq 26&$select=Title,SiteCode,FinalQty&$top=100",{headers:H})).json()).value;
const th=(await (await fetch(L('Theaters')+"?$select=SiteCode,FabrikamSiteNo,Title&$top=500",{headers:H})).json()).value;
out.sites=sites.map(s=>{const t=th.find(x=>String(x.SiteCode)===String(s.SiteCode));return [s.Title,s.SiteCode,t?t.FabrikamSiteNo:null,s.FinalQty]});
out.missing=out.sites.filter(x=>!x[2]).length;
out.now=await (await fetch(L('Events')+"(26)?$select=Status,LastError,StartDate,EndDate,YearWeek,PrizeNo,Quantity",{headers:H})).json();
return JSON.stringify(out)})()
