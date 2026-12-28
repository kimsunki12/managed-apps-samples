// =====================================================================================
// Fabrikam 현장경품 Prize Ops - 기준정보 업로드 스키마 (07)
// -------------------------------------------------------------------------------------
// 목적
//   앱의 '기준정보' 메뉴(기준정보 업로드 · 특별관 보유 · IMC 고정 수량)에 필요한 SharePoint 리스트와
//   컬럼을 만들고, 결정 7-3(Salon 2곳)과 7-5(원본 엑셀 보관 폴더)를 반영한다.
//   근거: fabrikam_design\부서별_화면_설계안.md 5.1·5.2, fabrikam_master\기준정보_업로드_설계안.md 5.1·6장·12장
//   1) 새 리스트: TheaterFormats(특별관 보유), IMCFixedQty(IMC 고정 수량), MasterUploads(업로드 기록)
//   2) Theaters 새 컬럼: NameAliases(엑셀 극장 이름 별칭, 한 줄에 하나), FabrikamSiteNo(Fabrikam 극장 번호)
//   3) Theaters 에 Salon나주리버파크 · Salon상무센트럴자이 추가(경품운영 X = 경품 운영 안 함, 임시 코드 NEW-번호)
//   4) SalesData 라이브러리에 '원본' 폴더(원본 엑셀 보관) 만들기, DataType 선택값(예매실적·상영스케줄·기타) 확인
//
// 실행 순서
//   01_create_fabrikam_lists.js(이미 실행됨) 다음이면 언제든. 05·06 과 서로 상관없다.
//
// 사이트
//   https://contosocdx.sharepoint.com/sites/Contoso_Demo
//   사이트를 브라우저로 연다 → F12 → Console → 이 파일 내용을 붙여넣기 → Enter
//   (사이트 주소는 지금 페이지에서 자동 인식. 다른 사이트면 확인 창이 뜬다)
//
// 다시 실행해도 안전
//   있는 리스트·컬럼은 건너뛰고, 선택값은 없는 것만 붙이고, 색인은 이미 되어 있으면 건너뛴다.
//   Salon 극장은 같은 이름(‘Fabrikam’·공백 무시) 또는 별칭이 이미 있으면 건너뛴다. '원본' 폴더도 있으면 건너뛴다.
//
// 앱과 맞춰 둔 것 (바꾸면 앱도 같이 바꿔야 함)
//   - 리스트 제목: TheaterFormats, IMCFixedQty, MasterUploads (src\data\master.ts LIST)
//   - IMCFixedQty.Format 에는 특별관 포맷 외에 '전체'(극장 전체 고정 수량)가 더 있다(src\lib\upload\formats.ts QTY_CHOICES)
//   - MasterUploads 에 화면 설계안보다 3칸 더: Source(엑셀·API·앱밖), SourceHash(원본 SHA-256 앞 16자),
//     UploaderName(올린 사람 이름. 앱 커넥터로는 작성자를 바로 못 읽는 경우가 있어 따로 남김)
//   - '원본' 폴더 이름: 앱 설정 originalFolder 기본값 '원본' (src\lib\upload\config.ts)
//
// 다루지 않는 것
//   - DeptMembers 등 부서 분리 스키마: 05_dept_schema.js
//   - AllocationRules 의 기준정보 설정값: 넣지 않아도 앱이 권장값으로 동작한다. 바꾸고 싶을 때만 규칙 키를 더한다
//     MASTER_PLAN_STATUS(기본 03), MASTER_SALES_DAYS(기본 7), MASTER_STALE_DAYS(기본 10),
//     MASTER_SUMMARY_FORMAT_ROWS(기본 아니요), MASTER_SAVE_DAILY(기본 예), MASTER_KEEP_ORIGINAL(기본 예)
// =====================================================================================
(async () => {
  const EXPECTED_SITE = "/sites/Contoso_Demo";
  const ORIGINAL_FOLDER = "원본";
  const NEW_PREFIX = "NEW-";
  // 결정 7-3: 앱 극장 목록에 없는 Salon 2곳을 '경품 운영 안 함'(EventOp X)으로 추가
  const SALONS = [
    { title: "Salon나주리버파크", raw: "Fabrikam Salon나주리버파크", seen: "운영계획(상태 01)" },
    { title: "Salon상무센트럴자이", raw: "Fabrikam Salon상무센트럴자이", seen: "운영계획(상태 03)·실적" },
  ];

  const m = location.pathname.match(/^\/(?:sites|teams)\/[^/]+/);
  const site = (await (await fetch(`${location.origin}${m ? m[0] : ""}/_api/contextinfo`, {
    method: "POST", headers: { Accept: "application/json;odata=nometadata" } })).json()).WebFullUrl;
  console.log("대상 사이트:", site);
  if (!site.toLowerCase().endsWith(EXPECTED_SITE.toLowerCase()) &&
    !confirm(`지금 사이트(${site})가 ${EXPECTED_SITE} 가 아닙니다. 계속할까요?`)) { console.warn("중단했습니다."); return; }
  const H = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
  const digest = (await (await fetch(`${site}/_api/contextinfo`, { method: "POST", headers: H })).json()).FormDigestValue;
  const call = async (url, body, method = "POST", extra = {}) => {
    const r = await fetch(`${site}/_api/${url}`, {
      method, headers: { ...H, "X-RequestDigest": digest, ...extra }, body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok && r.status !== 404) throw new Error(`${r.status} ${url}: ${await r.text()}`);
    return r.status === 204 || r.status === 404 ? { status: r.status } : r.json();
  };
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const q = (s) => s.replace(/'/g, "''");
  const MERGE = { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" };
  const VERBOSE = { "Content-Type": "application/json;odata=verbose", Accept: "application/json;odata=verbose" };
  const L = (list) => `web/lists/getbytitle('${q(list)}')`;
  const fieldUrl = (list, n) => `${L(list)}/fields/getbyinternalnameortitle('${n}')`;
  const mergeField = (list, n, props, type = "SP.Field") =>
    call(fieldUrl(list, n), { __metadata: { type }, ...props }, "POST", { ...MERGE, ...VERBOSE });

  const stat = { listNew: [], listSkip: [], fieldNew: [], fieldSkip: 0, typeWarn: [], choices: [], indexed: [], siteNew: [], siteSkip: [], folder: "" };

  // ---------- 앞 단계 확인 (01 을 먼저 실행했는지) ----------
  for (const t of ["Theaters", "SalesData", "ActivityLog"]) {
    const ex = await call(`${L(t)}?$select=Id`, null, "GET");
    if (!ex.Id) throw new Error(`${t} 리스트가 없습니다. 01_create_fabrikam_lists.js 를 먼저 실행하세요`);
  }

  const ensureList = async (title, label, template = 100) => {
    const ex = await call(`${L(title)}?$select=Id`, null, "GET");
    if (ex.Id) { stat.listSkip.push(title); console.log(`= ${title} (exists)`); return; }
    await call("web/lists", { Title: title, BaseTemplate: template, Description: label });
    stat.listNew.push(title);
    console.log(`+ ${title}`);
  };

  const TYPE = { text: "Text", note: "Note", num: "Number", date: "DateTime", bool: "Boolean", choice: "Choice" };
  const fieldXml = (f) => {
    const a = `Name="${f.n}" StaticName="${f.n}" DisplayName="${f.n}"${f.req ? ' Required="TRUE"' : ""}${f.idx ? ' Indexed="TRUE"' : ""}`;
    switch (f.t) {
      case "text": return `<Field Type="Text" ${a} MaxLength="255"/>`;
      case "note": return `<Field Type="Note" ${a} NumLines="6" RichText="FALSE" UnlimitedLengthInDocumentLibrary="TRUE"/>`;
      case "num": return `<Field Type="Number" ${a} Decimals="${f.dec ?? 0}"/>`;
      case "date": return `<Field Type="DateTime" ${a} Format="DateOnly"/>`;
      case "bool": return `<Field Type="Boolean" ${a}><Default>${f.def ? 1 : 0}</Default></Field>`;
      case "choice": return `<Field Type="Choice" ${a} Format="Dropdown">${f.def ? `<Default>${esc(f.def)}</Default>` : ""}<CHOICES>${f.c.map((c) => `<CHOICE>${esc(c)}</CHOICE>`).join("")}</CHOICES></Field>`;
    }
    throw new Error(`알 수 없는 형식 ${f.t}`);
  };

  // 선택값: 없는 것만 뒤에 붙인다(기존 순서·값은 그대로)
  const ensureChoices = async (list, n, want) => {
    const f = await call(`${fieldUrl(list, n)}?$select=Choices,TypeAsString`, null, "GET");
    if (f.status === 404) { console.warn(`! ${list}.${n} 컬럼이 없어 선택값 추가를 건너뜀`); return; }
    const cur = f.Choices || [];
    const add = want.filter((c) => !cur.includes(c));
    if (!add.length) return;
    await mergeField(list, n, { Choices: { results: cur.concat(add) } },
      f.TypeAsString === "MultiChoice" ? "SP.FieldMultiChoice" : "SP.FieldChoice");
    stat.choices.push(`${list}.${n} +[${add.join(", ")}]`);
    console.log(`  ~ ${list}.${n} 선택값 추가: ${add.join(", ")}`);
  };
  const ensureIndexed = async (list, n) => {
    const f = await call(`${fieldUrl(list, n)}?$select=Indexed`, null, "GET");
    if (f.status === 404 || f.Indexed) return;
    await mergeField(list, n, { Indexed: true });
    stat.indexed.push(`${list}.${n}`);
    console.log(`  ~ ${list}.${n} 색인`);
  };

  const ensureFields = async (list, titleLabel, fields) => {
    const existing = new Map((await call(`${L(list)}/fields?$select=InternalName,TypeAsString`, null, "GET")).value
      .map((x) => [x.InternalName, x.TypeAsString]));
    if (titleLabel) await call(fieldUrl(list, "Title"), { Title: titleLabel }, "POST", MERGE);
    for (const f of fields) {
      if (existing.has(f.n)) {
        stat.fieldSkip++;
        if (existing.get(f.n) !== TYPE[f.t]) {
          stat.typeWarn.push(`${list}.${f.n}: 지금 ${existing.get(f.n)}, 기대 ${TYPE[f.t]}`);
          console.warn(`! ${list}.${f.n} 형식이 다릅니다(지금 ${existing.get(f.n)}, 기대 ${TYPE[f.t]}). 손대지 않음`);
        }
        continue;
      }
      await call(`${L(list)}/fields/createfieldasxml`, { parameters: { SchemaXml: fieldXml(f), Options: 8 | 16 } });
      await call(fieldUrl(list, f.n), { Title: f.l }, "POST", MERGE);
      stat.fieldNew.push(`${list}.${f.n}`);
      console.log(`  + ${list}.${f.n} (${f.l})`);
    }
    // 이미 있던 컬럼도 선택값 누락·색인 누락을 맞춘다
    for (const f of fields) {
      if (existing.has(f.n) && existing.get(f.n) !== TYPE[f.t]) continue;
      if (f.c) await ensureChoices(list, f.n, f.c);
      if (f.idx) await ensureIndexed(list, f.n);
    }
    console.log(`  ${list}: ${fields.length} fields ok`);
  };

  const FORMATS = ["IMAX", "4DX", "ULTRA 4DX", "SCREENX", "기타"];

  // ---------- 1. 새 리스트 ----------
  await ensureList("TheaterFormats", "특별관 보유 (극장 × 포맷, IMC 관리)");
  await ensureList("IMCFixedQty", "IMC 극장별 고정 수량 (극장 × 포맷 또는 전체)");
  await ensureList("MasterUploads", "기준정보 업로드 기록 (업로드 1번 = 1줄, 취소 가능)");

  await ensureFields("TheaterFormats", "극장명", [
    { n: "SiteCode", l: "사이트코드", t: "text", idx: true },
    { n: "Format", l: "포맷", t: "choice", c: FORMATS },
    { n: "ScreenCount", l: "관 수", t: "num" },
    { n: "FormatSeats", l: "좌석 수", t: "num" },
    { n: "IsActive", l: "사용", t: "bool", def: true },
    { n: "FormatNote", l: "메모", t: "note" },
  ]);

  await ensureFields("IMCFixedQty", "극장명", [
    { n: "SiteCode", l: "사이트코드", t: "text", idx: true },
    { n: "Format", l: "포맷", t: "choice", c: [...FORMATS, "전체"] },
    { n: "FixedQty", l: "고정 수량", t: "num" },
    { n: "IsActive", l: "사용", t: "bool", def: true },
    { n: "QtyNote", l: "메모", t: "note" },
    { n: "LastUploadId", l: "마지막 업로드 번호", t: "num" }, // MasterUploads 항목 ID
  ]);

  await ensureFields("MasterUploads", "원본 파일명", [
    { n: "DataKind", l: "종류", t: "choice", c: ["극장기준정보", "특별관보유", "운영계획", "실적", "IMC고정수량", "부서구성원"], idx: true },
    { n: "Department", l: "부서", t: "choice", c: ["공통", "콘텐츠운영", "IMC"] },
    { n: "StoredFile", l: "정리 파일 경로", t: "text" },
    { n: "RowCount", l: "행 수", t: "num" },
    { n: "WarnCount", l: "경고 수", t: "num" },
    { n: "DataStart", l: "데이터 시작일", t: "date" },
    { n: "DataEnd", l: "데이터 종료일", t: "date" },
    { n: "YearWeek", l: "연주차", t: "text" },
    { n: "ColumnMap", l: "열 연결(JSON)", t: "note" },
    { n: "CheckResult", l: "검사 결과(JSON)", t: "note" },
    { n: "UploadStatus", l: "상태", t: "choice", c: ["반영", "경고포함반영", "취소"] },
    { n: "Source", l: "출처", t: "choice", c: ["엑셀", "API", "앱밖"], def: "엑셀" },
    { n: "SourceHash", l: "원본 지문", t: "text" },
    { n: "UploaderName", l: "올린 사람", t: "text" },
  ]);

  // ---------- 2. Theaters 새 컬럼 ----------
  await ensureFields("Theaters", null, [
    { n: "NameAliases", l: "엑셀 이름 별칭", t: "note" }, // 한 줄에 하나, 엑셀 원문 그대로
    { n: "FabrikamSiteNo", l: "Fabrikam 극장 번호", t: "text" }, // API 연결 때 채움. 앞자리 0 유지를 위해 텍스트
  ]);

  // ---------- 3. Salon 2곳 추가 (결정 7-3) ----------
  const norm = (s) => String(s || "").replace(/fabrikam/gi, "").replace(/\s+/g, "").toLowerCase();
  const allItems = async (list, select) => {
    const out = [];
    let url = `${L(list)}/items?$select=${select}&$top=5000`;
    while (url) {
      const r = await call(url, null, "GET");
      out.push(...(r.value || []));
      const next = r["odata.nextLink"];
      url = next ? next.slice(next.indexOf("/_api/") + "/_api/".length) : null;
    }
    return out;
  };
  const theaters = await allItems("Theaters", "Id,Title,SiteCode,NameAliases");
  const used = new Set(theaters.map((t) => String(t.SiteCode || "")));
  const nextCode = () => {
    for (let i = 1; ; i++) {
      const c = `${NEW_PREFIX}${String(i).padStart(3, "0")}`;
      if (!used.has(c)) { used.add(c); return c; }
    }
  };
  for (const s of SALONS) {
    const key = norm(s.title);
    const hit = theaters.find((t) => norm(t.Title) === key ||
      String(t.NameAliases || "").split(/\r?\n/).some((a) => a.trim() && norm(a) === key));
    if (hit) { stat.siteSkip.push(`${s.title}(${hit.SiteCode || "#" + hit.Id})`); console.log(`= ${s.title} (이미 있음: ${hit.Title})`); continue; }
    const code = nextCode();
    await call(`${L("Theaters")}/items`, {
      Title: s.title, SiteCode: code, EventOp: "X",
      TheaterNote: `기준정보 업로드 결정 7-3: 앱 극장 목록에 없던 극장(${s.raw}, ${s.seen}). 경품 운영 안 함. 실제 SiteCode·FabrikamSiteNo 는 확인 후 고칠 것`,
    });
    stat.siteNew.push(`${s.title}(${code})`);
    console.log(`+ Theaters ${s.title} (${code}, 경품운영 X)`);
  }

  // ---------- 4. SalesData '원본' 폴더 · DataType 선택값 ----------
  await ensureChoices("SalesData", "DataType", ["예매실적", "상영스케줄", "기타"]);
  const root = (await call(`${L("SalesData")}/RootFolder?$select=ServerRelativeUrl`, null, "GET")).ServerRelativeUrl;
  const folderPath = `${root}/${ORIGINAL_FOLDER}`;
  const fx = await call(`web/GetFolderByServerRelativePath(decodedurl='${q(folderPath)}')?$select=Exists`, null, "GET");
  if (fx.Exists) { stat.folder = "이미 있음"; console.log(`= ${folderPath} (exists)`); }
  else {
    await call(`web/folders/add('${q(folderPath)}')`);
    stat.folder = "만듦";
    console.log(`+ ${folderPath}`);
  }

  // ---------- 요약 ----------
  console.log("──────── 07_master_schema 요약 ────────");
  console.log(`리스트 생성 ${stat.listNew.length} [${stat.listNew.join(", ")}] / 이미 있음 ${stat.listSkip.length} [${stat.listSkip.join(", ")}]`);
  console.log(`컬럼 생성 ${stat.fieldNew.length} / 이미 있어 건너뜀 ${stat.fieldSkip}`);
  if (stat.fieldNew.length) console.log("  생성:", stat.fieldNew.join(", "));
  if (stat.typeWarn.length) console.warn("  형식 다름(확인 필요):", stat.typeWarn.join(" | "));
  console.log(`선택값 추가 ${stat.choices.length}`, stat.choices.join(" | "));
  console.log(`색인 지정 ${stat.indexed.length}`, stat.indexed.join(", "));
  console.log(`Salon 극장 추가 ${stat.siteNew.length} [${stat.siteNew.join(", ")}] / 이미 있음 ${stat.siteSkip.length} [${stat.siteSkip.join(", ")}]`);
  console.log(`SalesData/${ORIGINAL_FOLDER} 폴더: ${stat.folder}`);
  console.log("%c✅ 07 기준정보 업로드 스키마 완료", "color:green;font-weight:bold");
})().catch((e) => console.error("❌", e));
