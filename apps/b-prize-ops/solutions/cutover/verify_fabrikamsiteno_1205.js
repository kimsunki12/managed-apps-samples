(async()=>{const S="https://contosocdx.sharepoint.com/sites/Contoso_Demo";const H={Accept:'application/json;odata=nometadata'};
const j=await (await fetch(S+"/_api/web/lists/getbytitle('Theaters')/items?$select=ID,Title,SiteCode,FabrikamSiteNo&$top=500",{headers:H})).json();
const v=j.value;const filled=v.filter(x=>x.FabrikamSiteNo);const pick=t=>v.find(x=>x.Title===t);
return JSON.stringify({total:v.length,filled:filled.length,blank:v.filter(x=>!x.FabrikamSiteNo).map(x=>x.Title),spot:["용산아이파크몰","구로","강남"].map(t=>[t,pick(t)?.FabrikamSiteNo]),pCodes:filled.filter(x=>/^P/.test(x.FabrikamSiteNo)).map(x=>[x.Title,x.FabrikamSiteNo]),types:[...new Set(filled.map(x=>typeof x.FabrikamSiteNo))]})})()
