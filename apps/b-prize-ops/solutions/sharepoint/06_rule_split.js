// =====================================================================================
// Fabrikam 현장경품 Prize Ops - 배분 규칙 부서별 나누기 (06)
// -------------------------------------------------------------------------------------
// 목적
//   AllocationRules 를 부서(콘텐츠운영 / IMC)별 두 벌로 나눈다. 근거: fabrikam_design\부서별_화면_설계안.md 5.4
//   1) Department 가 빈 기존 규칙 → 콘텐츠운영 (콘텐츠운영 계산 결과는 지금과 같음)
//   2) 콘텐츠운영 규칙마다 같은 Title 의 IMC 규칙이 없으면 IMC 사본을 만든다(사용자 컬럼 모두 복사)
//   3) 새 규칙 추가(Department + Title 로 없을 때만): 콘텐츠운영 7개, IMC 9개
//   4) 값을 다 채운 뒤 AllocationRules.Department 를 필수 + 색인으로 바꾼다
//   설계 예상: 콘텐츠운영 36개(29+7), IMC 38개(29+9). 실제 개수는 끝에 출력한다.
//
// 실행 순서
//   05_dept_schema.js → 06_rule_split.js(이 파일)
//   05 가 Department 컬럼과 RuleGroup "고정수량" 선택값을 만든다. 05 를 안 했으면 멈춘다.
//
// 사이트
//   https://contosocdx.sharepoint.com/sites/Contoso_Demo
//   사이트를 브라우저로 연다 → F12 → Console → 이 파일 내용을 붙여넣기 → Enter
//
// 다시 실행해도 안전
//   규칙 키는 Department + Title. 이미 있는 조합은 만들지 않고, 기존 규칙 값은 덮어쓰지 않는다.
//   주의: 콘텐츠운영에만 있고 IMC에 없는 규칙은 다시 실행할 때마다 IMC로 복사된다.
//   (NEW_RULES 에 있는 부서 전용 규칙은 복사 대상에서 뺀다. 나중에 콘텐츠운영 전용 규칙을
//    따로 만들었다면 이 스크립트를 다시 돌리기 전에 COPY_EXCLUDE 에 넣는다.)
//
// 다루지 않는 것
//   Theaters(B 세션 담당), 다른 리스트, 기존 규칙의 값·설명·구분.
//
// 함께 바꿔야 하는 것 (설계안 5.4-6)
//   이 스크립트를 돌리면 같은 Title 의 규칙이 부서마다 하나씩 생긴다. 앱, 에이전트 스킬(fabrikam-allocation),
//   Teams 봇이 규칙을 읽을 때 반드시 Department 조건을 붙여야 한다(부서 버전 배포와 함께 실행).
// =====================================================================================
(async () => {
  const EXPECTED_SITE = "/sites/Contoso_Demo";
  const COPY_EXCLUDE = []; // 콘텐츠운영 전용이라 IMC로 복사하지 않을 기존 규칙 Title

  // 새 규칙. RuleDesc 끝의 "(a/b/c)" 는 앱 규칙 화면(Rules.tsx optionsOf)이 드롭다운 선택지로 쓴다.
  // 선택지가 없는 규칙은 끝 괄호에 "/" 를 넣지 않는다(SALES_EXCLUDE_TAGS).
  const NEW_RULES = [
    { Title: "ALLOC_MODE", RuleGroup: "고정수량", RuleDesc: "배분 방식 (규칙계산/고정수량)",
      v: { 콘텐츠운영: "규칙계산", IMC: "고정수량" } },
    { Title: "CANDIDATE_SOURCE", RuleGroup: "사이트선정", RuleDesc: "후보 극장을 고르는 자료 (실적/운영계획/운영계획+실적)",
      v: { 콘텐츠운영: "실적", IMC: "실적" } },
    { Title: "PLAN_SITE_FLAG", RuleGroup: "사이트선정", RuleDesc: "운영계획에서 볼 Y/N 칸 (본사/사이트)",
      v: { 콘텐츠운영: "사이트", IMC: "사이트" } },
    // 설계안에 선택지가 없어 "없음"을 둠. 기준정보 업로드 설계안 8.4 의 "좌석수x운영계획비중" 추가 제안은 결정 대기
    { Title: "RANK_FALLBACK", RuleGroup: "사이트선정", RuleDesc: "실적 없는 신작의 순위 기준 (운영계획비중/없음)",
      v: { 콘텐츠운영: "운영계획비중" } },
    { Title: "SALES_FORMAT_SCOPE", RuleGroup: "사이트선정", RuleDesc: "실적에서 쓸 포맷 행 (전체/건포맷)",
      v: { 콘텐츠운영: "전체", IMC: "건포맷" } },
    { Title: "SALES_EXCLUDE_TAGS", RuleGroup: "사이트선정", RuleDesc: "실적에서 뺄 상품명 앞 표시 (쉼표로 구분. 예: 시사회,대관,GV,무대인사)",
      v: { 콘텐츠운영: "", IMC: "" } },
    // 기본값 "따로" = 설계안의 "4DX에 ULTRA 4DX 포함 안 함"
    { Title: "FORMAT_GROUPS", RuleGroup: "사이트선정", RuleDesc: "ULTRA 4DX를 4DX와 같은 포맷으로 볼지 (따로/합침)",
      v: { IMC: "따로" } },
    { Title: "FIXED_QTY_MISMATCH", RuleGroup: "고정수량", RuleDesc: "고정 수량 합계가 경품 수량과 다를 때 (경고만/비례조정)",
      v: { IMC: "경고만" } },
    { Title: "FIXED_QTY_MISSING", RuleGroup: "고정수량", RuleDesc: "보유 극장인데 고정 수량이 없을 때 (제외/최소수량)",
      v: { IMC: "제외" } },
    { Title: "PREAGREED_FIRST", RuleGroup: "수량배분", RuleDesc: "사전 합의 수량을 먼저 고정 (Y/N)",
      v: { 콘텐츠운영: "Y", IMC: "Y" } },
  ];
  const EXPECTED = { 콘텐츠운영: 36, IMC: 38 };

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
  const MERGE = { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" };
  const VERBOSE = { "Content-Type": "application/json;odata=verbose", Accept: "application/json;odata=verbose" };
  const RL = "web/lists/getbytitle('AllocationRules')";
  const fieldUrl = (n) => `${RL}/fields/getbyinternalnameortitle('${n}')`;
  const mergeField = (n, props, type = "SP.Field") =>
    call(fieldUrl(n), { __metadata: { type }, ...props }, "POST", { ...MERGE, ...VERBOSE });

  // ---------- 0. 05 실행 여부 확인 ----------
  const lst = await call(`${RL}?$select=Id`, null, "GET");
  if (!lst.Id) { console.error("❌ AllocationRules 리스트가 없습니다. 01_create_fabrikam_lists.js 를 먼저 실행하세요"); return; }
  const fields = (await call(`${RL}/fields?$select=InternalName,TypeAsString,Hidden,ReadOnlyField,FromBaseType`, null, "GET")).value;
  const dept = fields.find((f) => f.InternalName === "Department");
  const deptChoices = dept ? (await call(`${fieldUrl("Department")}?$select=Choices`, null, "GET")).Choices || [] : [];
  if (!dept || !["콘텐츠운영", "IMC"].every((d) => deptChoices.includes(d))) {
    console.error("❌ AllocationRules.Department 컬럼(콘텐츠운영, IMC)이 없습니다. 05_dept_schema.js를 먼저 실행하세요");
    return;
  }

  // RuleGroup 선택값은 05 가 붙인다. 빠져 있으면 여기서도 없는 것만 붙인다.
  const groups = (await call(`${fieldUrl("RuleGroup")}?$select=Choices`, null, "GET")).Choices || [];
  const addGroups = [...new Set(NEW_RULES.map((r) => r.RuleGroup))].filter((g) => !groups.includes(g));
  if (addGroups.length) {
    await mergeField("RuleGroup", { Choices: { results: groups.concat(addGroups) } }, "SP.FieldChoice");
    console.warn(`! RuleGroup 선택값이 없어 추가함: ${addGroups.join(", ")} (05 실행 확인)`);
  }

  // 복사할 컬럼: Title + 사용자가 만든 컬럼 전부(숨김·읽기 전용·기본 컬럼·Department 제외)
  const SIMPLE = new Set(["Text", "Note", "Choice", "Number", "Integer", "Currency", "Boolean", "DateTime"]);
  const custom = fields.filter((f) => !f.Hidden && !f.ReadOnlyField && !f.FromBaseType && f.InternalName !== "Department");
  const skipped = custom.filter((f) => !SIMPLE.has(f.TypeAsString));
  if (skipped.length) console.warn("! 복사하지 않는 컬럼(형식 미지원):", skipped.map((f) => `${f.InternalName}(${f.TypeAsString})`).join(", "));
  const copyCols = ["Title", ...custom.filter((f) => SIMPLE.has(f.TypeAsString)).map((f) => f.InternalName)];
  console.log("복사 컬럼:", copyCols.join(", "));

  const allItems = async (select) => {
    const out = [];
    let url = `${RL}/items?$select=${select}&$top=5000`;
    while (url) {
      const r = await call(url, null, "GET");
      out.push(...(r.value || []));
      const next = r["odata.nextLink"];
      url = next ? next.slice(next.indexOf("/_api/") + "/_api/".length) : null;
    }
    return out;
  };
  const items = await allItems(["Id", "Department", ...copyCols].join(","));
  console.log(`기존 규칙 ${items.length}개`);

  const stat = { filled: 0, copied: [], copySkip: 0, added: [], addSkip: 0 };
  const K = (d, t) => `${d}\u0001${t}`;

  // ---------- 1. 빈 Department → 콘텐츠운영 ----------
  for (const r of items) {
    if (r.Department) continue;
    await call(`${RL}/items(${r.Id})`, { Department: "콘텐츠운영" }, "POST", MERGE);
    r.Department = "콘텐츠운영";
    stat.filled++;
  }
  console.log(`부서 채움(콘텐츠운영) ${stat.filled}개`);

  const have = new Map();
  for (const r of items) have.set(K(r.Department, r.Title), (have.get(K(r.Department, r.Title)) || 0) + 1);

  // ---------- 2. 콘텐츠운영 → IMC 사본 ----------
  const noCopy = new Set([...NEW_RULES.map((r) => r.Title), ...COPY_EXCLUDE]);
  const done = new Set();
  for (const r of items) {
    if (r.Department !== "콘텐츠운영" || noCopy.has(r.Title) || done.has(r.Title)) continue;
    done.add(r.Title);
    if (have.has(K("IMC", r.Title))) { stat.copySkip++; continue; }
    const body = { Department: "IMC" };
    for (const c of copyCols) if (r[c] !== null && r[c] !== undefined) body[c] = r[c];
    await call(`${RL}/items`, body);
    have.set(K("IMC", r.Title), 1);
    stat.copied.push(r.Title);
  }
  console.log(`IMC 사본 생성 ${stat.copied.length}개 / 이미 있음 ${stat.copySkip}개`);

  // ---------- 3. 새 규칙 ----------
  for (const nr of NEW_RULES) {
    for (const [d, val] of Object.entries(nr.v)) {
      if (have.has(K(d, nr.Title))) { stat.addSkip++; continue; }
      await call(`${RL}/items`, { Title: nr.Title, RuleValue: val, RuleDesc: nr.RuleDesc, RuleGroup: nr.RuleGroup, Department: d });
      have.set(K(d, nr.Title), 1);
      stat.added.push(`${d}:${nr.Title}`);
    }
  }
  console.log(`새 규칙 추가 ${stat.added.length}개 / 이미 있음 ${stat.addSkip}개`);

  // ---------- 4. Department 필수 + 색인 ----------
  const after = await allItems("Id,Title,Department");
  const empty = after.filter((r) => !r.Department).length;
  const f = await call(`${fieldUrl("Department")}?$select=Required,Indexed`, null, "GET");
  const flags = [];
  if (!f.Indexed) { await mergeField("Department", { Indexed: true }); flags.push("Indexed"); }
  if (empty) console.warn(`! 부서가 빈 규칙 ${empty}개가 남아 필수 지정을 건너뜀. 다시 실행하세요`);
  else if (!f.Required) { await mergeField("Department", { Required: true }); flags.push("Required"); }

  // ---------- 요약 ----------
  const count = {}, dup = new Map();
  for (const r of after) {
    count[r.Department || "(빈 값)"] = (count[r.Department || "(빈 값)"] || 0) + 1;
    dup.set(K(r.Department, r.Title), (dup.get(K(r.Department, r.Title)) || 0) + 1);
  }
  const dups = [...dup].filter(([, n]) => n > 1).map(([k, n]) => `${k.replace("\u0001", ":")} x${n}`);
  console.log("──────── 06_rule_split 요약 ────────");
  console.log(`부서 채움 ${stat.filled} / IMC 사본 ${stat.copied.length} / 새 규칙 ${stat.added.length} / 건너뜀(이미 있음) ${stat.copySkip + stat.addSkip}`);
  if (stat.copied.length) console.log("  IMC 사본:", stat.copied.join(", "));
  if (stat.added.length) console.log("  새 규칙:", stat.added.join(", "));
  console.log(`Department 컬럼: ${flags.length ? flags.join(", ") + " 지정" : "변경 없음"} (지금 Required=${f.Required || flags.includes("Required")}, Indexed=${f.Indexed || flags.includes("Indexed")})`);
  for (const [d, n] of Object.entries(count)) console.log(`  ${d}: ${n}개${EXPECTED[d] ? ` (설계 예상 ${EXPECTED[d]})` : ""}`);
  if (dups.length) console.warn("! 같은 부서+규칙키가 2개 이상(지우지 않음, 직접 정리 필요):", dups.join(", "));
  console.warn("앱·에이전트 스킬·Teams 봇이 규칙을 읽을 때 Department 조건을 붙여야 합니다");
  console.log("%c✅ 06 규칙 나누기 완료", "color:green;font-weight:bold");
})().catch((e) => console.error("❌", e));
