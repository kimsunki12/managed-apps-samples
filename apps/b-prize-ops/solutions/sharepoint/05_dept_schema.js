// =====================================================================================
// Fabrikam 현장경품 Prize Ops - 부서 분리 스키마 (05)
// -------------------------------------------------------------------------------------
// 목적
//   부서(콘텐츠운영 / IMC) 분리에 필요한 SharePoint 리스트와 컬럼을 만들고 기존 데이터를 옮긴다.
//   근거: fabrikam_design\부서별_화면_설계안.md 2.3, 5.1, 5.2, 5.5
//   1) 새 리스트: DeptMembers(부서 구성원 명단), DeptAccessLog(접속 확인·등록 요청)
//   2) 기존 리스트 컬럼 추가: Events, EventSites, AllocationRules, ActivityLog, IntakeMails
//   3) 선택값 추가(없을 때만): Events.Status "해당없음", EventSites.Origin "사전합의"·"고정수량",
//      AllocationRules.RuleGroup "고정수량"
//   4) 색인: Events.Department, AllocationRules.Department, DeptMembers.MemberEmail·MemberObjectId 등
//   5) 데이터 옮기기(5.5): Events·IntakeMails 의 빈 Department → 콘텐츠운영,
//      Events.EventKey 앞에 "콘텐츠운영|" 붙이기. 끝난 뒤 Events.Department 를 필수로 바꿈
//
// 실행 순서
//   05_dept_schema.js(이 파일) → 06_rule_split.js
//   - AllocationRules.Department 는 여기서 컬럼만 만들고(필수 아님) 값은 비워 둔다.
//     값 채우기, IMC 규칙 복사, 필수 지정은 06 이 한다.
//
// 사이트
//   https://contosocdx.sharepoint.com/sites/Contoso_Demo
//   사이트를 브라우저로 연다 → F12 → Console → 이 파일 내용을 붙여넣기 → Enter
//   (사이트 주소는 지금 페이지에서 자동 인식. 다른 사이트면 확인 창이 뜬다)
//
// 다시 실행해도 안전
//   있는 리스트·컬럼은 건너뛰고, 선택값은 없는 것만 붙이고, 색인·필수는 이미 되어 있으면 건너뛴다.
//   데이터 옮기기는 Department 가 비어 있는 항목만 고친다(이미 옮긴 항목은 건너뜀).
//
// 다루지 않는 것
//   - Theaters 컬럼(NameAliases, FabrikamSiteNo): B 세션 담당이라 손대지 않는다.
//   - TheaterFormats, IMCFixedQty, MasterUploads 새 리스트: 이 스크립트 범위 밖.
//   - ActivityLog 기존 행: Department 를 비워 둔다(앱이 "부서 분리 전"으로 표시).
//   - AllocationRules 데이터: 06 담당.
//
// 주의
//   - Events.Department 를 필수로 바꾸므로, 메일 접수 워크플로·에이전트가 Events 를 만들 때
//     Department(콘텐츠운영 / IMC / 미지정)를 함께 넣도록 바꿔야 한다(설계안 6.1).
//     당장 필수로 두기 어렵다면 아래 EVENTS_DEPT_REQUIRED 를 false 로 바꾸고 실행한다.
//   - DeptAccessLog: 앱이 로그인 때 이 리스트에 항목 1건을 만들고 그 항목의 Author.Email 로
//     로그인 사용자의 이메일을 알아낸다(설계안 2.2). 그래서 앱을 쓰는 모든 사람(명단에 아직 없는
//     사람 포함)이 이 리스트에 "참가(Contribute)" 이상 권한이 있어야 한다. 사이트 권한을 그대로
//     상속하면 사이트 구성원은 이미 편집 권한이 있다. 권한 상속을 끊는다면 이 점을 지킨다.
// =====================================================================================
(async () => {
  const EXPECTED_SITE = "/sites/Contoso_Demo";
  const EVENTS_DEPT_REQUIRED = true;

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
  const MERGE = { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" };
  const VERBOSE = { "Content-Type": "application/json;odata=verbose", Accept: "application/json;odata=verbose" };
  const L = (list) => `web/lists/getbytitle('${list}')`;
  const fieldUrl = (list, n) => `${L(list)}/fields/getbyinternalnameortitle('${n}')`;
  const mergeField = (list, n, props, type = "SP.Field") =>
    call(fieldUrl(list, n), { __metadata: { type }, ...props }, "POST", { ...MERGE, ...VERBOSE });

  const stat = {
    listNew: [], listSkip: [], fieldNew: [], fieldSkip: 0, typeWarn: [], choices: [], indexed: [], required: [],
    evMigrated: 0, evKeyPrefixed: 0, evSkip: 0, mailMigrated: 0, mailSkip: 0,
  };

  // ---------- 앞 단계 확인 (01 을 먼저 실행했는지) ----------
  for (const t of ["Events", "EventSites", "AllocationRules", "ActivityLog", "IntakeMails"]) {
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

  const TYPE = { text: "Text", note: "Note", bool: "Boolean", choice: "Choice", multi: "MultiChoice", users: "UserMulti" };
  const fieldXml = (f) => {
    const a = `Name="${f.n}" StaticName="${f.n}" DisplayName="${f.n}"${f.req ? ' Required="TRUE"' : ""}${f.idx ? ' Indexed="TRUE"' : ""}`;
    const choices = () => `<CHOICES>${f.c.map((c) => `<CHOICE>${esc(c)}</CHOICE>`).join("")}</CHOICES>`;
    switch (f.t) {
      case "text": return `<Field Type="Text" ${a} MaxLength="255"/>`;
      case "note": return `<Field Type="Note" ${a} NumLines="6" RichText="FALSE" UnlimitedLengthInDocumentLibrary="TRUE"/>`;
      case "bool": return `<Field Type="Boolean" ${a}><Default>${f.def ? 1 : 0}</Default></Field>`;
      case "choice": return `<Field Type="Choice" ${a} Format="Dropdown">${f.def ? `<Default>${esc(f.def)}</Default>` : ""}${choices()}</Field>`;
      case "multi": return `<Field Type="MultiChoice" ${a} FillInChoice="FALSE">${choices()}</Field>`;
      case "users": return `<Field Type="UserMulti" ${a} UserSelectionMode="PeopleOnly" Mult="TRUE"/>`;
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
  const ensureFlag = async (list, n, prop, bucket) => {
    const f = await call(`${fieldUrl(list, n)}?$select=${prop}`, null, "GET");
    if (f.status === 404 || f[prop]) return;
    await mergeField(list, n, { [prop]: true });
    bucket.push(`${list}.${n}`);
    console.log(`  ~ ${list}.${n} ${prop} = true`);
  };
  const ensureIndexed = (list, n) => ensureFlag(list, n, "Indexed", stat.indexed);
  const ensureRequired = (list, n) => ensureFlag(list, n, "Required", stat.required);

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

  const DEPTS = ["콘텐츠운영", "IMC"];
  const FORMATS = ["IMAX", "4DX", "ULTRA 4DX", "SCREENX", "기타"];

  // ---------- 1. 새 리스트 ----------
  await ensureList("DeptMembers", "부서 구성원 명단 (로그인 사용자 → 부서 판별, 공용메일함 → 메일 부서 배정)");
  // 앱이 로그인 때 여기에 1건을 만들고 Author.Email 로 이메일을 읽는다 → 모든 사용자에게 참가(Contribute) 권한 필요
  await ensureList("DeptAccessLog", "접속 확인과 부서 등록 요청 (작성자 = 로그인 계정)");

  // MemberEmail 은 소문자로 저장한다(앱이 대소문자 무시로 맞추지만 저장 규칙을 하나로 둔다)
  await ensureFields("DeptMembers", "이름", [
    { n: "MemberEmail", l: "회사 이메일", t: "text", idx: true, req: true },
    { n: "MemberObjectId", l: "계정 연결 ID", t: "text", idx: true }, // 첫 로그인 때 앱이 자동 기록
    { n: "Departments", l: "부서", t: "multi", c: DEPTS, req: true },
    { n: "DefaultDepartment", l: "기본 부서", t: "choice", c: DEPTS },
    { n: "FabrikamEmpId", l: "Fabrikam 사번", t: "text" }, // COS evntChrgrID. 앞자리 0 유지를 위해 텍스트
    { n: "MemberType", l: "구분", t: "choice", c: ["구성원", "공용메일함"], def: "구성원" },
    { n: "IsActive", l: "사용", t: "bool", def: true },
    { n: "Source", l: "등록 경로", t: "choice", c: ["수동", "Entra동기화"], def: "수동" },
    { n: "MemberNote", l: "메모", t: "note" },
  ]);

  await ensureFields("DeptAccessLog", "이름", [
    { n: "AccessObjectId", l: "계정 연결 ID", t: "text" },
    { n: "EntryType", l: "구분", t: "choice", c: ["접속확인", "등록요청"] },
    { n: "RequestDept", l: "요청 부서", t: "choice", c: ["콘텐츠운영", "IMC", "모름"] },
    { n: "RequestNote", l: "요청 메모", t: "note" },
    { n: "RequestStatus", l: "처리 상태", t: "choice", c: ["대기", "등록완료", "반려"], def: "대기" },
  ]);

  // ---------- 2. 기존 리스트 컬럼 (Theaters 는 B 세션 담당이라 제외) ----------
  // Events.Department: 필수는 아래 데이터 옮기기가 끝난 뒤에 켠다(기존 행이 비어 있으므로)
  await ensureFields("Events", null, [
    { n: "Department", l: "부서", t: "choice", c: ["콘텐츠운영", "IMC", "미지정"], idx: true },
    { n: "Assignees", l: "함께 담당", t: "users" },
    { n: "SpecialFormat", l: "특별관 포맷", t: "choice", c: FORMATS },
    { n: "IntakeSource", l: "접수 경로", t: "choice", c: ["메일", "수동등록"], def: "메일" },
    { n: "CloseReason", l: "해당없음 사유", t: "note" },
    { n: "CosChrgrEmpId", l: "COS 담당자 사번", t: "text" },
  ]);
  await ensureChoices("Events", "Status", ["해당없음"]);

  await ensureFields("EventSites", null, [
    { n: "Locked", l: "고정", t: "bool", def: false }, // 사전 합의로 고정한 행. 다시 계산해도 유지
  ]);
  await ensureChoices("EventSites", "Origin", ["사전합의", "고정수량"]);

  // AllocationRules.Department: 여기서는 컬럼만(필수 아님). 값 채우기와 필수 지정은 06_rule_split.js
  await ensureFields("AllocationRules", null, [
    { n: "Department", l: "부서", t: "choice", c: DEPTS, idx: true },
  ]);
  await ensureChoices("AllocationRules", "RuleGroup", ["고정수량"]);

  await ensureFields("ActivityLog", null, [
    { n: "Department", l: "부서", t: "choice", c: ["콘텐츠운영", "IMC", "공통"], idx: true },
    { n: "ActorEmail", l: "수행자 이메일", t: "text" },
    { n: "OnBehalf", l: "대신 처리", t: "bool", def: false },
  ]);

  await ensureFields("IntakeMails", null, [
    { n: "Department", l: "부서", t: "choice", c: ["콘텐츠운영", "IMC", "미지정"], idx: true },
  ]);

  // ---------- 3. 기존 데이터 옮기기 (설계안 5.5) ----------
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
  const updItem = (list, id, body) => call(`${L(list)}/items(${id})`, body, "POST", MERGE);

  // Events: 빈 Department → 콘텐츠운영. EventKey 는 앞에 "콘텐츠운영|"만 붙이고 나머지는 다시 정규화하지 않는다.
  // 앞으로의 키 형식: 부서|norm(MovieTitle)|StartDate(yyyy-MM-dd)|norm(PrizeName)
  const KEY_PREFIXES = ["콘텐츠운영|", "IMC|", "미지정|"];
  for (const e of await allItems("Events", "Id,Department,EventKey")) {
    if (e.Department) { stat.evSkip++; continue; }
    const body = { Department: "콘텐츠운영" };
    const k = e.EventKey || "";
    if (k && !KEY_PREFIXES.some((p) => k.startsWith(p))) {
      if (("콘텐츠운영|" + k).length > 255) console.warn(`! Events #${e.Id} EventKey 가 255자를 넘어 키는 그대로 둠: ${k}`);
      else { body.EventKey = "콘텐츠운영|" + k; stat.evKeyPrefixed++; }
    }
    await updItem("Events", e.Id, body);
    stat.evMigrated++;
  }
  console.log(`Events 옮김 ${stat.evMigrated}건 (키 변경 ${stat.evKeyPrefixed}건), 이미 부서 있음 ${stat.evSkip}건`);

  for (const x of await allItems("IntakeMails", "Id,Department")) {
    if (x.Department) { stat.mailSkip++; continue; }
    await updItem("IntakeMails", x.Id, { Department: "콘텐츠운영" });
    stat.mailMigrated++;
  }
  console.log(`IntakeMails 옮김 ${stat.mailMigrated}건, 이미 부서 있음 ${stat.mailSkip}건`);
  // ActivityLog 기존 행은 Department 를 비워 둔다(앱: 건의 부서로 보여 주거나 "부서 분리 전")

  // ---------- 4. 필수 지정 (데이터 옮긴 뒤) ----------
  if (EVENTS_DEPT_REQUIRED) {
    const empty = (await allItems("Events", "Id,Department")).filter((e) => !e.Department).length;
    if (empty) console.warn(`! Events 에 부서가 빈 항목 ${empty}건이 남아 필수 지정을 건너뜀. 다시 실행하세요`);
    else await ensureRequired("Events", "Department");
  } else console.warn("! EVENTS_DEPT_REQUIRED = false → Events.Department 필수 지정 안 함");
  // AllocationRules.Department 필수·색인 확인은 06_rule_split.js 가 값 채운 뒤에 한다

  // ---------- 요약 ----------
  console.log("──────── 05_dept_schema 요약 ────────");
  console.log(`리스트 생성 ${stat.listNew.length} [${stat.listNew.join(", ")}] / 이미 있음 ${stat.listSkip.length} [${stat.listSkip.join(", ")}]`);
  console.log(`컬럼 생성 ${stat.fieldNew.length} / 이미 있어 건너뜀 ${stat.fieldSkip}`);
  if (stat.fieldNew.length) console.log("  생성:", stat.fieldNew.join(", "));
  if (stat.typeWarn.length) console.warn("  형식 다름(확인 필요):", stat.typeWarn.join(" | "));
  console.log(`선택값 추가 ${stat.choices.length}`, stat.choices.join(" | "));
  console.log(`색인 지정 ${stat.indexed.length}`, stat.indexed.join(", "));
  console.log(`필수 지정 ${stat.required.length}`, stat.required.join(", "));
  console.log(`데이터 옮김: Events ${stat.evMigrated}건(키 ${stat.evKeyPrefixed}건), IntakeMails ${stat.mailMigrated}건 / 건너뜀: Events ${stat.evSkip}, IntakeMails ${stat.mailSkip}`);
  console.log("다음: 06_rule_split.js 를 실행해 AllocationRules 를 부서별로 나누세요");
  console.log("%c✅ 05 부서 스키마 완료", "color:green;font-weight:bold");
})().catch((e) => console.error("❌", e));
