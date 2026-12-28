// 목록 만들기 스크립트(backend/provision_notice_lists.js) 시험용 가짜 SharePoint.
// 라이브 사이트에 닿지 않는다. 모든 요청을 기록하고, 목록 · 열 · 선택지를 실제처럼 들고 있어 반영 뒤 상태를 스키마와 비교할 수 있다.
// SharePoint의 규칙 일부(제목 · 주소 중복 거부, 고유 값은 인덱스 필요, 쓰기는 다이제스트 필요, 같은 열 이름 거부)를 흉내 낸다.
import assert from "node:assert/strict";

export const ORIGIN = "https://example.com";
export const WEB_PATH = "/sites/hr";
export const SITE = `${ORIGIN}${WEB_PATH}`;
export const USER = "user@example.com";
export const DIGEST = "digest-1";

export const plain = (value) => JSON.parse(JSON.stringify(value));
const sameText = (left, right) => String(left).toLowerCase() === String(right).toLowerCase();
const unescapeXml = (text) => text.replace(/&(lt|gt|amp|quot|apos);/g, (_, name) => ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" })[name]);
const spError = (code, value) => ({ "odata.error": { code, message: { lang: "en-US", value } } });
const TYPES = ["Text", "Note", "Number", "DateTime", "Boolean", "Choice"];
const LIST_RE = /^_api\/web\/lists\/getbytitle\('(.+?)'\)(\/.*|\?.*|)$/;
const FIELD_RE = /^\/fields\/getbyinternalnameortitle\('(\w+)'\)(\?.*|)$/;

export const folderOf = (url) => `${WEB_PATH}/Lists/${url}`;
export const column = (name, type, extra = {}) => ({
  internalName: name, type, required: false, indexed: false, unique: false, description: "", choices: null, ...extra,
});

export function fakeSite({ user = USER, webUrl = SITE, failWhen = () => false } = {}) {
  const lists = [];
  const requests = [];
  const errors = [];
  let counter = 0;
  const reply = (status, body = null) => ({ ok: status < 400, status, json: async () => body, text: async () => (body === null ? "" : JSON.stringify(body)) });
  const byTitle = (title) => lists.find((list) => sameText(list.title, title));
  const makeList = ({ title, folder, template = 100, description = "", fields }) => {
    counter += 1;
    const list = { id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`, title, folder, template, description, fields };
    lists.push(list);
    return list;
  };

  const fetch = async (url, init = {}) => {
    assert.ok(String(url).startsWith(`${SITE}/`), `사이트 밖으로 요청했습니다: ${url}`);
    assert.equal(init.credentials, "same-origin", "자격 증명 옵션은 same-origin이어야 합니다");
    const uri = String(url).slice(SITE.length + 1);
    const headers = plain(init.headers ?? {});
    const method = init.method ?? "GET";
    const kind = method === "POST" && headers["X-HTTP-Method"] === "MERGE" ? "MERGE" : method;
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    const request = { kind, uri, headers, body };
    requests.push(request);
    assert.ok(["GET", "POST", "MERGE"].includes(kind), `쓰기 · 읽기 외의 방식입니다: ${kind}`);
    if (kind === "GET") assert.equal(headers.Accept, "application/json;odata=nometadata", `읽기 요청의 Accept: ${uri}`);
    if (kind === "MERGE") assert.equal(headers["IF-MATCH"], "*", "MERGE에는 IF-MATCH: * 가 필요합니다");

    if (kind === "GET" && uri === "_api/web/currentuser?$select=Email,LoginName") return reply(200, { Email: user, LoginName: "i:0#.f|membership|synthetic" });
    if (kind === "GET" && uri === "_api/web?$select=Url,ServerRelativeUrl") return reply(200, { Url: webUrl, ServerRelativeUrl: WEB_PATH });
    if (kind === "POST" && uri === "_api/contextinfo") return reply(200, { FormDigestValue: DIGEST });
    const byPath = /^_api\/web\/GetList\('(.*)'\)\?\$select=Id,Title$/.exec(uri);
    if (kind === "GET" && byPath) {
      const found = lists.find((list) => sameText(list.folder, decodeURIComponent(byPath[1])));
      return found ? reply(200, { Id: found.id, Title: found.title }) : reply(404, spError("-2147024894, System.IO.FileNotFoundException", "File Not Found."));
    }

    if (kind !== "GET") {
      if (headers["X-RequestDigest"] !== DIGEST) return reply(403, spError("-2130575251, Microsoft.SharePoint.SPException", "The security validation for this page is invalid."));
      const failure = failWhen(request);
      if (failure) return reply(500, spError("-1, System.InvalidOperationException", typeof failure === "string" ? failure : "주입한 실패"));
    }

    if (kind === "POST" && uri === "_api/web/lists") {
      assert.equal(body.BaseTemplate, 100, "일반 목록(100)만 만들어야 합니다");
      assert.ok(body.Title, "제목이 필요합니다");
      const folder = folderOf(body.Title.replace(/\s+/g, ""));
      if (byTitle(body.Title) || lists.some((list) => sameText(list.folder, folder))) {
        return reply(400, spError("-2130575342, Microsoft.SharePoint.SPException", "A list, survey, discussion board, or document library with the specified title already exists in this Web site.  Please choose another title."));
      }
      const created = makeList({ title: body.Title, folder, description: body.Description ?? "", fields: [column("Title", "Text", { required: true })] });
      return reply(201, { Id: created.id, Title: created.title });
    }

    const listMatch = LIST_RE.exec(uri);
    if (!listMatch) return reply(400, spError("-1, System.NotSupportedException", `알 수 없는 요청: ${kind} ${uri}`));
    const title = decodeURIComponent(listMatch[1]).replace(/''/g, "'");
    const rest = listMatch[2];
    const list = byTitle(title);
    if (!list) return reply(404, spError("-1, System.ArgumentException", `List '${title}' does not exist at site with URL '${webUrl}'.`));

    if (kind === "GET" && rest === "?$select=Id,Title,BaseTemplate,RootFolder/ServerRelativeUrl&$expand=RootFolder") {
      return reply(200, { Id: list.id, Title: list.title, BaseTemplate: list.template, RootFolder: { ServerRelativeUrl: list.folder } });
    }
    if (kind === "GET" && rest === "?$select=Id,Title") return reply(200, { Id: list.id, Title: list.title });
    if (kind === "GET" && rest === "/fields?$select=InternalName,TypeAsString,Required,Indexed,EnforceUniqueValues") {
      return reply(200, {
        value: list.fields.map((field) => ({
          InternalName: field.internalName, TypeAsString: field.type, Required: field.required, Indexed: field.indexed, EnforceUniqueValues: field.unique,
        })),
      });
    }
    if (kind === "MERGE" && rest === "") {
      assert.deepEqual(Object.keys(body), ["Title"], "목록은 제목만 바꿉니다");
      const other = byTitle(body.Title);
      if (other && other !== list) return reply(400, spError("-2130575342, Microsoft.SharePoint.SPException", "A list with the specified title already exists."));
      list.title = body.Title;
      return reply(204);
    }
    if (kind === "POST" && rest === "/fields/createfieldasxml") {
      const xml = body.parameters.SchemaXml;
      const open = /^<Field\s+([^>]*)>/.exec(xml);
      assert.ok(open && xml.endsWith("</Field>"), `SchemaXml 형식이 올바르지 않습니다: ${xml}`);
      const attributes = Object.fromEntries([...open[1].matchAll(/([A-Za-z]+)="([^"]*)"/g)].map(([, key, value]) => [key, unescapeXml(value)]));
      assert.ok(TYPES.includes(attributes.Type), `지원하지 않는 형식: ${attributes.Type}`);
      if (list.fields.some((field) => sameText(field.internalName, attributes.Name))) return reply(400, spError("-2130575326, Microsoft.SharePoint.SPException", "A duplicate field name was found."));
      if (attributes.EnforceUniqueValues === "TRUE" && attributes.Indexed !== "TRUE") return reply(400, spError("-1, Microsoft.SharePoint.SPException", "고유 값은 인덱스가 필요합니다."));
      const choices = [...xml.matchAll(/<CHOICE>([^<]*)<\/CHOICE>/g)].map(([, value]) => unescapeXml(value));
      list.fields.push(column(attributes.Name, attributes.Type, {
        required: attributes.Required === "TRUE",
        indexed: attributes.Indexed === "TRUE",
        unique: attributes.EnforceUniqueValues === "TRUE",
        description: attributes.Description ?? "",
        choices: attributes.Type === "Choice" ? choices : null,
        xml, attributes, options: body.parameters.Options,
      }));
      return reply(200, { InternalName: attributes.Name, TypeAsString: attributes.Type });
    }
    const fieldMatch = FIELD_RE.exec(rest);
    if (fieldMatch) {
      const field = list.fields.find((item) => sameText(item.internalName, fieldMatch[1]));
      if (!field) return reply(404, spError("-1, System.ArgumentException", `Column '${fieldMatch[1]}' does not exist.`));
      if (kind === "GET" && fieldMatch[2] === "?$select=InternalName,TypeAsString,Choices") {
        return reply(200, { InternalName: field.internalName, TypeAsString: field.type, Choices: field.choices && !field.hideChoices ? [...field.choices] : undefined });
      }
      if (kind === "MERGE" && body.Choices) {
        assert.equal(headers["Content-Type"], "application/json;odata=verbose", "선택지는 verbose 형식으로 씁니다");
        assert.equal(body.__metadata?.type, "SP.FieldChoice");
        field.choices = [...body.Choices.results];
        return reply(204);
      }
      if (kind === "MERGE") {
        assert.deepEqual(Object.keys(body).filter((key) => !["Indexed", "EnforceUniqueValues", "Required", "Description"].includes(key)), [], "허용한 속성만 바꿉니다");
        if (body.EnforceUniqueValues === true && body.Indexed !== true && !field.indexed) return reply(400, spError("-1, Microsoft.SharePoint.SPException", "고유 값은 인덱스가 필요합니다."));
        if ("Indexed" in body) field.indexed = body.Indexed;
        if ("EnforceUniqueValues" in body) field.unique = body.EnforceUniqueValues;
        if ("Required" in body) field.required = body.Required;
        if ("Description" in body) field.description = body.Description;
        return reply(204);
      }
    }
    return reply(400, spError("-1, System.NotSupportedException", `알 수 없는 요청: ${kind} ${uri}`));
  };

  /** 스키마의 목록 하나를 이미 만들어 둔 상태로 심는다. 옵션으로 일부러 어긋난 상태도 만든다 */
  const seed = (definition, { title = definition.title, folder = folderOf(definition.url), template = 100, skip = [], types = {}, choices = {}, flags = {} } = {}) =>
    makeList({
      title, folder, template, description: definition.role ?? "",
      fields: definition.fields.filter((field) => !skip.includes(field.name)).map((field) => column(field.name, types[field.name] ?? field.type, {
        required: field.required === true,
        unique: field.unique === true,
        indexed: field.unique === true || field.indexed === true,
        description: field.display ?? "",
        choices: field.type === "Choice" ? [...(choices[field.name] ?? field.choices)] : null,
        ...flags[field.name],
      })),
    });

  return {
    fetch,
    lists,
    requests,
    errors,
    seed,
    seedAll: (schema, options = {}) => schema.lists.map((definition) => seed(definition, options)),
    makeList,
    snapshot: () => plain(lists),
    writes: () => requests.filter((request) => request.kind !== "GET" && request.uri !== "_api/contextinfo"),
    console: { error: (...parts) => errors.push(parts.join(" ")) },
  };
}

/** 반영 뒤 가짜 사이트가 스키마와 같은지 확인한다 (제목 · 주소 · 역할 · 열 · 형식 · 필수 · 고유 · 인덱스 · 설명 · 선택지) */
export function assertSiteMatchesSchema(site, schema, { builtinDescriptions = true } = {}) {
  for (const definition of schema.lists) {
    const list = site.lists.find((item) => item.title === definition.title);
    assert.ok(list, `목록이 없습니다: ${definition.title}`);
    assert.equal(list.folder, folderOf(definition.url), `${definition.title} 주소`);
    assert.equal(list.template, 100, `${definition.title} 템플릿`);
    assert.equal(list.description, definition.role ?? "", `${definition.title} 설명`);
    assert.deepEqual(list.fields.map((item) => item.internalName).sort(), definition.fields.map((item) => item.name).sort(), `${definition.title} 열 목록`);
    for (const wanted of definition.fields) {
      const live = list.fields.find((item) => item.internalName === wanted.name);
      const at = `${definition.title} › ${wanted.name}`;
      assert.equal(live.type, wanted.type, `${at} 형식`);
      assert.equal(live.required, wanted.required === true, `${at} 필수`);
      assert.equal(live.unique, wanted.unique === true, `${at} 고유`);
      assert.equal(live.indexed, wanted.unique === true || wanted.indexed === true, `${at} 인덱스`);
      if (builtinDescriptions || wanted.name !== "Title") assert.equal(live.description, wanted.display ?? "", `${at} 설명`);
      assert.deepEqual(live.choices ?? null, wanted.type === "Choice" ? wanted.choices : null, `${at} 선택지`);
    }
  }
}
