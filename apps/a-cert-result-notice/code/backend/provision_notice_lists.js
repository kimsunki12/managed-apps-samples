async ({ schema, siteUrl, expectedUser, apply = false, appSiteUrl, flowSiteValue } = {}) => {
  // 발송 흐름(HRResultNotice)과 앱이 함께 쓰는 SharePoint 목록 3종(backend/notice_lists_schema.json)을 만든다.
  // 기본은 확인 모드(dry run)라 읽기만 한다. apply: true 로 명시했을 때만 쓰며, 이미 있는 것은 건너뛰므로 여러 번 실행해도 같다.
  // 없는 목록 · 열 · 선택지만 더한다. 이미 있는 목록 · 열은 지우거나 이름 · 형식 · 순서를 바꾸지 않는다(설정이 다르면 warnings로만 알린다).
  // schema: notice_lists_schema.json 내용 · siteUrl: 대상 사이트 · expectedUser: 로그인한 계정
  // appSiteUrl: 앱 src/data/environment.ts의 SITE_URL (반영할 때는 필수) · flowSiteValue: 흐름 환경 변수 cto_HRNoticeSite의 값 (솔루션을 가져오기 전에는 비워 둔다)
  // 사이트 일치 점검(siteCheck)도 읽기만 한다. 어긋나면 확인 모드는 크게 알리고, 반영 모드는 아무것도 쓰지 않고 멈춘다.
  // 사용법과 명령줄 도우미는 docs/라이브_반영_절차.md 와 backend/provision_notice_lists_command.js 를 본다.
  const SCHEMA_VERSION = "contoso-notice-lists-v1";
  const LIST_TEMPLATE = 100;
  const BUILTIN_COLUMN = "Title";
  const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
  const URL_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/;
  const OPTIONS = {
    Text: 'MaxLength="255"',
    Note: 'NumLines="6" RichText="FALSE" AppendOnly="FALSE"',
    Number: 'Decimals="2"',
    DateTime: 'Format="DateTime" StorageTZ="UTC"',
    Boolean: "",
    Choice: 'Format="Dropdown" FillInChoice="FALSE"',
  };
  const stop = (text) => { throw new Error(`${text} 아무것도 바꾸지 않았습니다.`); };
  const alarm = (headline, lines) => {
    if (typeof console !== "undefined") console.error([`⚠ ${headline}`, ...lines.map((line) => `  - ${line}`)].join("\n"));
  };

  if (apply !== true && apply !== false) stop("apply에는 true 또는 false만 쓸 수 있습니다.");
  if (!schema || !siteUrl || !expectedUser) stop("schema, siteUrl, expectedUser가 모두 필요합니다.");
  const appSite = String(appSiteUrl ?? "").trim();
  const flowSite = String(flowSiteValue ?? "").trim();
  if (apply && !appSite) stop("반영하려면 앱의 SITE_URL(appSiteUrl)도 넘겨야 합니다(src/data/environment.ts). 앱과 사이트가 어긋나는 것을 막는 점검입니다.");
  let origin = "";
  try { origin = new URL(siteUrl).origin; } catch { stop("siteUrl이 주소 형식이 아닙니다."); }
  if (location.origin !== origin) stop("승인된 SharePoint 사이트를 연 탭에서 실행하세요.");

  // 스키마 검사: 요청을 보내기 전에 끝낸다
  const invalid = [];
  const bad = (where, text) => invalid.push(`${where}: ${text}`);
  const definitions = Array.isArray(schema.lists) ? schema.lists : [];
  if (schema.version !== SCHEMA_VERSION) bad("스키마", `version이 ${SCHEMA_VERSION}이(가) 아닙니다(${schema.version ?? "없음"}). 이 스크립트와 짝인 notice_lists_schema.json을 쓰세요`);
  if (!definitions.length) bad("스키마", "lists가 없거나 비었습니다");
  const seenTitles = new Set();
  const seenUrls = new Set();
  definitions.forEach((list, index) => {
    const title = typeof list?.title === "string" ? list.title : "";
    const where = `목록 ${index + 1}${title ? ` 「${title}」` : ""}`;
    if (!title || title !== title.trim() || title.length > 255) bad(where, "title(목록 제목)이 없거나 앞뒤 공백이 있거나 255자를 넘습니다");
    else if (/^CONTOSO_/i.test(title)) bad(where, "CONTOSO_ 처리용 자원은 이 스크립트로 바꾸지 않습니다");
    else if (seenTitles.has(title.toLowerCase())) bad(where, "다른 목록과 제목이 같습니다");
    else seenTitles.add(title.toLowerCase());
    const url = typeof list?.url === "string" ? list.url : "";
    if (!URL_NAME_PATTERN.test(url)) bad(where, `url(주소 이름)은 영문으로 시작하고 영문·숫자·밑줄·하이픈만 쓸 수 있습니다: ${url || "(없음)"}`);
    else if (seenUrls.has(url.toLowerCase())) bad(where, `다른 목록과 주소 이름이 같습니다: ${url}`);
    else seenUrls.add(url.toLowerCase());
    if (list?.role !== undefined && typeof list.role !== "string") bad(where, "role은 글이어야 합니다");
    const fields = Array.isArray(list?.fields) ? list.fields : [];
    if (!fields.length) bad(where, "fields(열 목록)가 없거나 비었습니다");
    const names = new Set();
    fields.forEach((field, fieldIndex) => {
      const name = typeof field?.name === "string" ? field.name : "";
      const at = `${where} 열 ${name || fieldIndex + 1}`;
      if (!NAME_PATTERN.test(name)) bad(at, "열 이름은 영문으로 시작하고 영문·숫자·밑줄만 쓸 수 있습니다");
      else if (names.has(name.toLowerCase())) bad(at, "같은 목록에 이름이 같은 열이 있습니다(대소문자 무시)");
      else names.add(name.toLowerCase());
      if (!Object.hasOwn(OPTIONS, field?.type)) bad(at, `지원하지 않는 열 형식입니다: ${field?.type ?? "(없음)"}`);
      if (name === BUILTIN_COLUMN && field?.type !== "Text") bad(at, "Title은 SharePoint 기본 열이라 Text여야 합니다");
      for (const flag of ["required", "unique", "indexed"]) {
        if (field?.[flag] !== undefined && typeof field[flag] !== "boolean") bad(at, `${flag}는 true 또는 false여야 합니다`);
      }
      if ((field?.unique === true || field?.indexed === true) && field?.type === "Note") bad(at, "여러 줄 텍스트(Note) 열에는 인덱스를 걸 수 없습니다");
      if (field?.display !== undefined && typeof field.display !== "string") bad(at, "display는 글이어야 합니다");
      if (field?.type === "Choice") {
        const choices = field.choices;
        if (!Array.isArray(choices) || !choices.length) bad(at, "선택 열인데 choices가 없거나 비었습니다");
        else if (choices.some((choice) => typeof choice !== "string" || !choice.trim())) bad(at, "choices에 비었거나 글이 아닌 선택지가 있습니다");
        else if (new Set(choices).size !== choices.length) bad(at, "choices에 같은 선택지가 두 번 있습니다");
      } else if (field?.choices !== undefined) {
        bad(at, "선택 열이 아닌데 choices가 있습니다");
      }
    });
  });
  if (invalid.length) stop(`스키마에 문제가 있습니다: ${invalid.join(" / ")}.`);

  const site = String(siteUrl).replace(/\/+$/, "");
  const listPath = (title) => `_api/web/lists/getbytitle('${encodeURIComponent(title.replace(/'/g, "''"))}')`;
  const fieldPath = (title, name) => `${listPath(title)}/fields/getbyinternalnameortitle('${name}')`;
  const READ_LIST = "?$select=Id,Title,BaseTemplate,RootFolder/ServerRelativeUrl&$expand=RootFolder";
  const READ_FIELDS = "/fields?$select=InternalName,TypeAsString,Required,Indexed,EnforceUniqueValues";
  const READ_CHOICES = "?$select=InternalName,TypeAsString,Choices";
  const PROBE = "?$select=Id,Title";
  const CURRENT_USER = "_api/web/currentuser?$select=Email,LoginName";
  const WEB = "_api/web?$select=Url,ServerRelativeUrl";
  const getListPath = (folder) => `_api/web/GetList('${folder.split("/").map(encodeURIComponent).join("/")}')${PROBE}`;

  // 이 주소들 밖으로는 요청하지 않는다: 다른 목록이나 CONTOSO_ 자원은 건드릴 수 없다. MERGE는 POST에 X-HTTP-Method를 붙인 쓰기다.
  const allowed = new Set([`GET ${CURRENT_USER}`, `GET ${WEB}`, "POST _api/contextinfo", "POST _api/web/lists"]);
  for (const { title, url, fields } of definitions) {
    allowed.add(`GET ${listPath(title)}${READ_LIST}`);
    allowed.add(`GET ${listPath(title)}${READ_FIELDS}`);
    allowed.add(`GET ${listPath(url)}${PROBE}`);
    allowed.add(`MERGE ${listPath(url)}`);
    allowed.add(`MERGE ${fieldPath(title, BUILTIN_COLUMN)}`);
    allowed.add(`POST ${listPath(title)}/fields/createfieldasxml`);
    for (const field of fields.filter((item) => item.type === "Choice")) {
      allowed.add(`GET ${fieldPath(title, field.name)}${READ_CHOICES}`);
      allowed.add(`MERGE ${fieldPath(title, field.name)}`);
    }
  }
  let digest = "";
  const isMissing = (status, text) => status === 404 || /FileNotFound|File Not Found|does not exist/i.test(text);
  const request = async (kind, uri, { body, headers = {}, missingOk = false } = {}) => {
    if (!allowed.has(`${kind} ${uri}`)) throw new Error(`허용하지 않은 요청 주소입니다: ${kind} ${uri}`);
    const response = await fetch(`${site}/${uri}`, {
      method: kind === "GET" ? "GET" : "POST",
      credentials: "same-origin",
      headers: {
        Accept: "application/json;odata=nometadata",
        ...(body === undefined ? {} : { "Content-Type": "application/json;odata=nometadata" }),
        ...(kind === "GET" || !digest ? {} : { "X-RequestDigest": digest }),
        ...(kind === "MERGE" ? { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const text = await response.text();
      if (missingOk && isMissing(response.status, text)) return null;
      throw new Error(`${uri}: HTTP ${response.status}: ${text.slice(0, 1200)}`);
    }
    return response.status === 204 ? null : response.json();
  };

  const user = await request("GET", CURRENT_USER);
  if (String(user.Email ?? "").toLowerCase() !== String(expectedUser).toLowerCase()) {
    throw new Error(`로그인한 계정이 다릅니다: ${user.Email}. 아무것도 바꾸지 않았습니다.`);
  }

  // 사이트 일치 점검(읽기 전용): 지정한 사이트 · 앱 SITE_URL · 흐름 환경 변수 · 접속한 사이트가 같은 곳인가
  const web = await request("GET", WEB);
  const webPath = String(web.ServerRelativeUrl ?? "").replace(/\/+$/, "");
  const normalize = (value) => {
    try {
      const parsed = new URL(String(value).trim());
      if (parsed.protocol !== "https:") return null;
      return `${parsed.origin}${decodeURIComponent(parsed.pathname).replace(/\/+$/, "").toLowerCase()}`;
    } catch { return null; }
  };
  const here = normalize(site);
  const siteCheck = { ok: true, site: here, compared: [], notCompared: [], problems: [] };
  if (here === null) siteCheck.problems.push(`지정한 사이트 주소를 읽을 수 없습니다(https 주소여야 합니다): ${siteUrl}`);
  const compare = (name, value) => {
    const other = normalize(value);
    const same = here !== null && other !== null && other === here;
    siteCheck.compared.push({ name, value: String(value), same });
    if (other === null) siteCheck.problems.push(`${name}: https 주소로 읽을 수 없습니다: ${value}`);
    else if (!same) siteCheck.problems.push(`${name}이(가) 지정한 사이트와 다릅니다: ${value} ≠ ${site}`);
  };
  if (appSite) compare("앱 SITE_URL(src/data/environment.ts)", appSite);
  else siteCheck.notCompared.push("앱 SITE_URL: appSiteUrl을 주지 않아 비교하지 않았습니다");
  if (flowSite) compare("흐름 환경 변수 cto_HRNoticeSite", flowSite);
  else siteCheck.notCompared.push("흐름 환경 변수 cto_HRNoticeSite: 값을 주지 않아 비교하지 않았습니다(솔루션을 가져온 뒤 flowSiteValue를 넣어 다시 확인하세요)");
  compare("접속한 사이트(web.Url)", web.Url ?? "");
  siteCheck.ok = siteCheck.problems.length === 0;

  const folderOf = (url) => `${webPath}/Lists/${url}`;
  for (const { url } of definitions) allowed.add(`GET ${getListPath(folderOf(url))}`);

  const readList = async ({ title, url, fields }) => {
    const found = await request("GET", `${listPath(title)}${READ_LIST}`, { missingOk: true });
    if (!found) {
      // 만들기 전에 주소 이름이 이미 쓰이는지 본다(이전 실행이 중간에 멈춘 흔적이거나 다른 목록)
      const leftover = await request("GET", `${listPath(url)}${PROBE}`, { missingOk: true });
      const occupant = await request("GET", getListPath(folderOf(url)), { missingOk: true });
      return { exists: false, leftover, occupant };
    }
    const live = await request("GET", `${listPath(title)}${READ_FIELDS}`);
    const columns = new Map(live.value.map((column) => [column.InternalName, column]));
    const choices = new Map();
    for (const field of fields) {
      if (field.type !== "Choice" || columns.get(field.name)?.TypeAsString !== "Choice") continue;
      const detail = await request("GET", `${fieldPath(title, field.name)}${READ_CHOICES}`);
      const list = Array.isArray(detail.Choices) ? detail.Choices : detail.Choices?.results;
      // 기존 선택지를 읽지 못하면 쓰지 않는다(쓰면 기존 선택지가 지워질 수 있다)
      choices.set(field.name, Array.isArray(list) ? list : null);
    }
    return {
      exists: true, id: found.Id, template: found.BaseTemplate, folder: found.RootFolder?.ServerRelativeUrl ?? "", columns, choices,
    };
  };
  const states = new Map();
  for (const definition of definitions) states.set(definition.title, await readList(definition));

  // 기존 선택지는 그대로 두고, 빠진 것만 스키마 순서상 앞의 선택지 바로 다음에 끼운다(앞선 것이 없으면 맨 끝)
  const mergeChoices = (live, wanted) => {
    const merged = [...live];
    let anchor = -1;
    for (const choice of wanted) {
      const at = merged.indexOf(choice);
      if (at < 0) {
        if (anchor < 0) merged.push(choice); else merged.splice(anchor + 1, 0, choice);
        anchor = merged.indexOf(choice);
      } else anchor = at;
    }
    return merged;
  };

  const problems = [];
  const warnings = [];
  const alreadyPresent = { lists: [], columns: [], choices: [] };
  const toAdd = { lists: [], columns: [], choices: [] };
  const work = [];
  for (const definition of definitions) {
    const state = states.get(definition.title);
    const label = (name) => `${definition.title} › ${name}`;
    if (!state.exists) {
      if (state.leftover) {
        problems.push(`${definition.title}: 주소 이름과 같은 제목의 목록 「${definition.url}」이 이미 있습니다(이전 실행이 만들고 제목을 바꾸지 못한 흔적일 수 있습니다). 지우거나 바꾸지 않았습니다. 그 목록의 제목을 「${definition.title}」로 직접 바꾼 뒤 다시 실행하세요`);
      } else if (state.occupant) {
        problems.push(`${definition.title}: 목록 주소 ${folderOf(definition.url)}에 다른 목록(「${state.occupant.Title}」)이 이미 있어 만들 수 없습니다. 지우거나 바꾸지 않았습니다`);
      }
      toAdd.lists.push(definition.title);
      toAdd.columns.push(...definition.fields.map((field) => label(field.name)));
      work.push({ definition, create: true, columns: definition.fields.filter((field) => field.name !== BUILTIN_COLUMN), choiceWork: [] });
      continue;
    }
    alreadyPresent.lists.push(definition.title);
    if (state.template !== LIST_TEMPLATE) problems.push(`${definition.title}: 일반 목록(템플릿 ${LIST_TEMPLATE})이 아닙니다(실제 ${state.template})`);
    if (state.folder.toLowerCase() !== folderOf(definition.url).toLowerCase()) {
      warnings.push(`${definition.title}: 목록 주소가 스키마와 다릅니다(실제 ${state.folder || "(읽지 못함)"}, 스키마 ${folderOf(definition.url)}). 앱의 목록 바로가기가 어긋날 수 있습니다. 바꾸지 않았습니다`);
    }
    const columns = [];
    const choiceWork = [];
    for (const field of definition.fields) {
      const live = state.columns.get(field.name);
      if (!live) {
        if (field.name === BUILTIN_COLUMN) problems.push(`${label(field.name)}: SharePoint 기본 열이 없습니다`);
        else { columns.push(field); toAdd.columns.push(label(field.name)); }
        continue;
      }
      if (live.TypeAsString !== field.type) {
        problems.push(`${label(field.name)}: 같은 이름의 열이 다른 형식(${live.TypeAsString})으로 이미 있습니다(스키마 ${field.type})`);
        continue;
      }
      alreadyPresent.columns.push(label(field.name));
      const wantRequired = field.required === true;
      const wantUnique = field.unique === true;
      if (typeof live.Required === "boolean" && live.Required !== wantRequired) {
        warnings.push(`${label(field.name)}: 필수 설정이 스키마와 다릅니다(실제 ${live.Required}, 스키마 ${wantRequired}). 바꾸지 않았습니다`);
      }
      if (typeof live.EnforceUniqueValues === "boolean" && live.EnforceUniqueValues !== wantUnique) {
        warnings.push(`${label(field.name)}: 고유 값 설정이 스키마와 다릅니다(실제 ${live.EnforceUniqueValues}, 스키마 ${wantUnique}). 바꾸지 않았습니다`);
      }
      if ((wantUnique || field.indexed === true) && live.Indexed === false) {
        warnings.push(`${label(field.name)}: 인덱스가 없습니다(스키마는 인덱스를 요구). 행이 많아지기 전에 목록 설정의 「인덱스가 지정된 열」에서 직접 거세요. 바꾸지 않았습니다`);
      }
      if (field.type !== "Choice") continue;
      const liveChoices = state.choices.get(field.name);
      if (!liveChoices) { problems.push(`${label(field.name)}: 기존 선택지를 읽지 못했습니다`); continue; }
      for (const choice of field.choices) (liveChoices.includes(choice) ? alreadyPresent : toAdd).choices.push(`${label(field.name)}: ${choice}`);
      const after = mergeChoices(liveChoices, field.choices);
      if (after.length !== liveChoices.length) choiceWork.push({ field, after });
    }
    work.push({ definition, create: false, columns, choiceWork });
  }

  const ok = problems.length === 0 && siteCheck.ok;
  const summary = `목록 ${toAdd.lists.length}개 만들기 · 열 ${toAdd.columns.length}개 추가 · 기존 열에 선택지 ${toAdd.choices.length}개 추가`;
  const result = {
    mode: apply ? "apply" : "dry-run",
    ok,
    schemaVersion: schema.version,
    siteUrl: site,
    siteCheck,
    lists: definitions.map((definition) => ({
      title: definition.title, url: definition.url, id: states.get(definition.title).id ?? null, exists: states.get(definition.title).exists,
    })),
    alreadyPresent,
    toAdd,
    summary,
    warnings,
    problems,
    written: [],
  };
  if (!ok) {
    alarm(apply ? "반영하지 않았습니다. 아래를 먼저 해결하세요" : "문제가 있어 이 상태로는 반영할 수 없습니다(확인 모드라 아무것도 바꾸지 않았습니다)", [...siteCheck.problems, ...problems]);
  }
  if (!apply) {
    return { ...result, note: ok ? "확인 모드라 아무것도 바꾸지 않았습니다. 반영하려면 같은 값에 apply: true 를 더해 다시 실행하세요." : "⚠ 문제가 있어 반영할 수 없습니다(siteCheck · problems 참고). 아무것도 바꾸지 않았습니다." };
  }
  if (!ok) throw new Error(`반영하지 않았습니다: ${[...siteCheck.problems, ...problems].join(" / ")}. 아무것도 바꾸지 않았습니다.`);
  if (!toAdd.lists.length && !toAdd.columns.length && !toAdd.choices.length) return { ...result, note: "추가할 것이 없어 아무것도 바꾸지 않았습니다." };

  const escapeXml = (value) => String(value).replace(/[<>&"']/g, (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[char]);
  const columnXml = (field) => {
    const unique = field.unique === true;
    const choices = field.type === "Choice" ? `<CHOICES>${field.choices.map((choice) => `<CHOICE>${escapeXml(choice)}</CHOICE>`).join("")}</CHOICES>` : "";
    const attributes = [
      `Name="${field.name}"`, `StaticName="${field.name}"`, `DisplayName="${field.name}"`, `Type="${field.type}"`, OPTIONS[field.type],
      `Required="${field.required === true ? "TRUE" : "FALSE"}"`,
      ...(unique ? ['EnforceUniqueValues="TRUE"'] : []),
      `Indexed="${unique || field.indexed === true ? "TRUE" : "FALSE"}"`,
      ...(field.display ? [`Description="${escapeXml(field.display)}"`] : []),
    ].filter(Boolean);
    return `<Field ${attributes.join(" ")}>${choices}</Field>`;
  };

  const created = new Set();
  let untitled = null;
  try {
    const context = await request("POST", "_api/contextinfo");
    digest = context.FormDigestValue;
    for (const { definition, create, columns, choiceWork } of work) {
      if (create) {
        await request("POST", "_api/web/lists", { body: { Title: definition.url, Description: definition.role ?? "", BaseTemplate: LIST_TEMPLATE } });
        created.add(definition.title);
        untitled = definition;
        result.written.push(`목록 만들기: ${definition.url}`);
        // 주소는 처음 제목(주소 이름)으로 정해지므로, 만든 직후에 앱이 찾는 제목으로 바꾼다
        await request("MERGE", listPath(definition.url), { body: { Title: definition.title } });
        untitled = null;
        result.written.push(`목록 제목 설정: ${definition.url} → ${definition.title}`);
        const title = definition.fields.find((field) => field.name === BUILTIN_COLUMN);
        if (title) {
          const unique = title.unique === true;
          await request("MERGE", fieldPath(definition.title, BUILTIN_COLUMN), {
            body: {
              ...(unique || title.indexed === true ? { Indexed: true } : {}),
              ...(unique ? { EnforceUniqueValues: true } : {}),
              Required: title.required === true,
              ...(title.display ? { Description: title.display } : {}),
            },
          });
          result.written.push(`기본 열 설정: ${definition.title} › ${BUILTIN_COLUMN}`);
        }
      }
      for (const column of columns) {
        await request("POST", `${listPath(definition.title)}/fields/createfieldasxml`, { body: { parameters: { SchemaXml: columnXml(column), Options: 8 } } });
        result.written.push(`열 추가: ${definition.title} › ${column.name}`);
      }
      for (const { field, after } of choiceWork) {
        await request("MERGE", fieldPath(definition.title, field.name), {
          body: { __metadata: { type: "SP.FieldChoice" }, Choices: { __metadata: { type: "Collection(Edm.String)" }, results: after } },
          headers: { Accept: "application/json;odata=verbose", "Content-Type": "application/json;odata=verbose" },
        });
        result.written.push(`선택지 추가: ${definition.title} › ${field.name}: ${after.filter((choice) => !states.get(definition.title).choices.get(field.name).includes(choice)).join(", ")}`);
      }
    }
  } catch (error) {
    const hint = untitled
      ? ` 목록 「${untitled.url}」을 만들었지만 제목을 바꾸지 못했습니다. 목록 설정에서 제목을 「${untitled.title}」로 직접 바꾼 뒤 다시 실행하세요.`
      : " 같은 스크립트를 다시 실행하면 남은 것만 추가합니다.";
    throw new Error(`${error.message} (이미 반영한 것: ${result.written.join(", ") || "없음"}.${hint})`);
  }

  // 다시 읽어 계획대로인지 확인한다
  const failures = [];
  const verifiedLists = [];
  for (const { definition, create, columns, choiceWork } of work) {
    const after = await readList(definition);
    if (!after.exists) { failures.push(`${definition.title} 목록이 보이지 않습니다`); continue; }
    verifiedLists.push({ title: definition.title, url: definition.url, id: after.id, exists: true });
    if (after.template !== LIST_TEMPLATE) failures.push(`${definition.title}: 일반 목록이 아닙니다`);
    if (create && after.folder.toLowerCase() !== folderOf(definition.url).toLowerCase()) {
      failures.push(`${definition.title}: 목록 주소가 ${after.folder}입니다(스키마 ${folderOf(definition.url)})`);
    }
    for (const field of create ? definition.fields : columns) {
      if (after.columns.get(field.name)?.TypeAsString !== field.type) failures.push(`${definition.title} › ${field.name} 열이 보이지 않습니다`);
    }
    const expectedChoices = create
      ? definition.fields.filter((field) => field.type === "Choice").map((field) => ({ field, after: field.choices }))
      : choiceWork;
    for (const { field, after: wanted } of expectedChoices) {
      if ((after.choices.get(field.name) ?? []).join("\n") !== wanted.join("\n")) failures.push(`${definition.title} › ${field.name} 선택지가 계획과 다릅니다`);
    }
  }
  if (failures.length) throw new Error(`반영 뒤 확인에 실패했습니다: ${failures.join(", ")}. 목록 설정에서 직접 확인하세요.`);
  return {
    ...result,
    lists: verifiedLists,
    note: "반영하고 다시 읽어 확인했습니다.",
    verified: { lists: verifiedLists.map((list) => list.title), created: [...created] },
  };
}
