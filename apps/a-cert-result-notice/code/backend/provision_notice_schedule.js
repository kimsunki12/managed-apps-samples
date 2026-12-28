async ({ schema, siteUrl, expectedUser, apply = false } = {}) => {
  // 결과안내 목록에 7-6 예약 발송용 열 2개(ScheduledAt, ApprovedSnapshot)와 NoticeStatus 선택지 「예약됨」만 더한다.
  // 기본은 확인 모드(dry run)라 읽기만 한다. apply: true 로 명시했을 때만 쓰며, 이미 있으면 건너뛰므로 여러 번 실행해도 같다.
  // schema에는 backend/notice_lists_schema.json 내용을, siteUrl·expectedUser에는 대상 사이트 주소와 로그인한 계정을 넣는다.
  if (apply !== true && apply !== false) throw new Error("apply에는 true 또는 false만 쓸 수 있습니다. 아무것도 바꾸지 않았습니다.");
  if (!schema || !siteUrl || !expectedUser) throw new Error("schema, siteUrl, expectedUser가 모두 필요합니다. 아무것도 바꾸지 않았습니다.");
  if (location.origin !== new URL(siteUrl).origin) {
    throw new Error("승인된 SharePoint 사이트를 연 탭에서 실행하세요. 아무것도 바꾸지 않았습니다.");
  }
  const COLUMNS = ["ScheduledAt", "ApprovedSnapshot"];
  const CHOICE = { field: "NoticeStatus", add: "예약됨", after: "승인요청" };
  const targets = (schema.lists ?? []).filter((list) => COLUMNS.every((name) => (list.fields ?? []).some((field) => field.name === name)));
  if (targets.length !== 1) {
    throw new Error(`스키마에서 ${COLUMNS.join("·")} 열을 가진 목록이 ${targets.length}개입니다(1개여야 함). 최신 notice_lists_schema.json을 쓰세요. 아무것도 바꾸지 않았습니다.`);
  }
  const definition = targets[0];
  if (/^CONTOSO_/i.test(definition.title)) throw new Error("CONTOSO_ 처리용 자원은 이 스크립트로 바꾸지 않습니다. 아무것도 바꾸지 않았습니다.");
  const status = definition.fields.find((field) => field.name === CHOICE.field);
  if (status?.type !== "Choice" || !status.choices.includes(CHOICE.add)) {
    throw new Error(`스키마의 ${CHOICE.field} 선택지에 ${CHOICE.add}이(가) 없습니다. 최신 notice_lists_schema.json을 쓰세요. 아무것도 바꾸지 않았습니다.`);
  }
  const columns = COLUMNS.map((name) => definition.fields.find((field) => field.name === name));
  const options = {
    Note: 'NumLines="6" RichText="FALSE" AppendOnly="FALSE"',
    DateTime: 'Format="DateTime" StorageTZ="UTC"',
  };
  for (const column of columns) {
    if (!(column.type in options)) throw new Error(`${column.name}: 지원하지 않는 열 형식(${column.type})입니다. 아무것도 바꾸지 않았습니다.`);
  }
  const xml = (field) => `<Field Name="${field.name}" StaticName="${field.name}" DisplayName="${field.name}" Type="${field.type}" ${options[field.type]} Indexed="FALSE"></Field>`;

  // 이 주소들 밖으로는 요청하지 않는다: 다른 목록이나 CONTOSO_ 자원은 건드릴 수 없다.
  const site = siteUrl.replace(/\/$/, "");
  const listPath = `_api/web/lists/getbytitle('${encodeURIComponent(definition.title.replace(/'/g, "''"))}')`;
  const statusPath = `${listPath}/fields/getbyinternalnameortitle('${CHOICE.field}')`;
  const allowed = new Set([
    "_api/web/currentuser?$select=Email,LoginName",
    "_api/contextinfo",
    `${listPath}?$select=Id,Title,BaseTemplate`,
    `${listPath}/fields?$select=InternalName,TypeAsString`,
    `${listPath}/fields/createfieldasxml`,
    statusPath,
    `${statusPath}?$select=InternalName,TypeAsString,Choices`,
  ]);
  const request = async (uri, { method = "GET", headers = {}, body } = {}) => {
    if (!allowed.has(uri)) throw new Error(`허용하지 않은 요청 주소입니다: ${uri}`);
    const response = await fetch(`${site}/${uri}`, {
      method,
      credentials: "same-origin",
      headers: { Accept: "application/json;odata=nometadata", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${uri}: HTTP ${response.status}: ${(await response.text()).slice(0, 1200)}`);
    return response.status === 204 ? null : response.json();
  };

  const user = await request("_api/web/currentuser?$select=Email,LoginName");
  if (String(user.Email ?? "").toLowerCase() !== expectedUser.toLowerCase()) {
    throw new Error(`로그인한 계정이 다릅니다: ${user.Email}. 아무것도 바꾸지 않았습니다.`);
  }
  const list = await request(`${listPath}?$select=Id,Title,BaseTemplate`);
  const readState = async () => {
    const fields = await request(`${listPath}/fields?$select=InternalName,TypeAsString`);
    const types = new Map(fields.value.map((field) => [field.InternalName, field.TypeAsString]));
    if (types.get(CHOICE.field) !== "Choice") throw new Error(`${CHOICE.field}: 선택 열이 아니거나 없습니다. 아무것도 바꾸지 않았습니다.`);
    const live = await request(`${statusPath}?$select=InternalName,TypeAsString,Choices`);
    const choices = Array.isArray(live.Choices) ? live.Choices : live.Choices?.results;
    // 기존 선택지를 읽지 못하면 쓰지 않는다(쓰면 기존 선택지가 지워질 수 있다)
    if (!Array.isArray(choices)) throw new Error(`${CHOICE.field}: 기존 선택지를 읽지 못했습니다. 아무것도 바꾸지 않았습니다.`);
    return { types, choices };
  };

  const before = await readState();
  const missing = [];
  for (const column of columns) {
    const type = before.types.get(column.name);
    if (type === undefined) missing.push(column);
    else if (type !== column.type) throw new Error(`${column.name}: 같은 이름의 열이 다른 형식(${type})으로 이미 있습니다. 아무것도 바꾸지 않았습니다.`);
  }
  // 기존 선택지는 그대로 두고 「승인요청」 바로 다음에 한 개만 끼운다(없으면 맨 끝)
  const hasChoice = before.choices.includes(CHOICE.add);
  const at = before.choices.indexOf(CHOICE.after);
  const choicesAfter = hasChoice ? before.choices
    : at < 0 ? [...before.choices, CHOICE.add]
      : [...before.choices.slice(0, at + 1), CHOICE.add, ...before.choices.slice(at + 1)];
  const result = {
    mode: apply ? "apply" : "dry-run",
    schemaVersion: schema.version,
    siteUrl: site,
    list: { title: list.Title, id: list.Id },
    alreadyPresent: { columns: columns.filter((column) => !missing.includes(column)).map((column) => column.name), choices: hasChoice ? [CHOICE.add] : [] },
    toAdd: { columns: missing.map((column) => column.name), choices: hasChoice ? [] : [CHOICE.add] },
    choicesAfter,
    written: [],
  };
  if (!apply) return { ...result, note: "확인 모드라 아무것도 바꾸지 않았습니다. 반영하려면 apply: true 로 다시 실행하세요." };
  if (!result.toAdd.columns.length && !result.toAdd.choices.length) return { ...result, note: "추가할 것이 없어 아무것도 바꾸지 않았습니다." };

  try {
    const context = await request("_api/contextinfo", { method: "POST" });
    const write = (uri, body, headers = {}) => request(uri, {
      method: "POST",
      headers: { "Content-Type": "application/json;odata=nometadata", "X-RequestDigest": context.FormDigestValue, ...headers },
      body,
    });
    for (const column of missing) {
      await write(`${listPath}/fields/createfieldasxml`, { parameters: { SchemaXml: xml(column), Options: 8 } });
      result.written.push(`열 추가: ${column.name}`);
    }
    if (!hasChoice) {
      await write(statusPath, {
        __metadata: { type: "SP.FieldChoice" },
        Choices: { __metadata: { type: "Collection(Edm.String)" }, results: choicesAfter },
      }, {
        Accept: "application/json;odata=verbose",
        "Content-Type": "application/json;odata=verbose",
        "X-HTTP-Method": "MERGE",
        "IF-MATCH": "*",
      });
      result.written.push(`선택지 추가: ${CHOICE.field}에 ${CHOICE.add}`);
    }
  } catch (error) {
    throw new Error(`${error.message} (이미 반영한 것: ${result.written.join(", ") || "없음"}. 같은 스크립트를 다시 실행하면 남은 것만 추가합니다)`);
  }

  const after = await readState();
  const problems = [
    ...missing.filter((column) => after.types.get(column.name) !== column.type).map((column) => `${column.name} 열이 보이지 않습니다`),
    ...(after.choices.join("\n") === choicesAfter.join("\n") ? [] : [`${CHOICE.field} 선택지가 계획과 다릅니다`]),
  ];
  if (problems.length) throw new Error(`반영 뒤 확인에 실패했습니다: ${problems.join(", ")}. 목록 설정에서 직접 확인하세요.`);
  return { ...result, note: "반영하고 다시 읽어 확인했습니다.", verified: { columns: COLUMNS, choices: after.choices } };
}
