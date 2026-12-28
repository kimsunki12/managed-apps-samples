async (schema) => {
  if (location.origin !== new URL(schema.siteUrl).origin) {
    throw new Error("Open the approved CDX SharePoint site before provisioning.");
  }
  const site = schema.siteUrl.replace(/\/$/, "");
  const read = async (uri) => fetch(`${site}/${uri}`, {
    credentials: "same-origin",
    headers: { Accept: "application/json;odata=nometadata" },
  });
  const expectJson = async (response, action) => {
    if (!response.ok) {
      throw new Error(`${action}: HTTP ${response.status}: ${(await response.text()).slice(0, 1200)}`);
    }
    return response.status === 204 ? null : response.json();
  };
  const user = await expectJson(await read("_api/web/currentuser?$select=Email,LoginName"), "Verify CDX identity");
  if (user.Email.toLowerCase() !== schema.expectedUser.toLowerCase()) {
    throw new Error(`Wrong signed-in account: ${user.Email}. No resources were changed.`);
  }
  const context = await expectJson(await fetch(`${site}/_api/contextinfo`, {
    method: "POST", credentials: "same-origin",
    headers: { Accept: "application/json;odata=nometadata" },
  }), "Get request digest");
  const digest = context.FormDigestValue;
  const write = async (uri, body, update = false) => expectJson(await fetch(`${site}/${uri}`, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      Accept: "application/json;odata=nometadata",
      "Content-Type": "application/json;odata=nometadata",
      "X-RequestDigest": digest,
      ...(update ? { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" } : {}),
    },
    body: JSON.stringify(body),
  }), uri);
  const escapeXml = (value) => String(value).replace(/[<>&"']/g, (char) => ({
    "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;",
  })[char]);
  const xml = (field) => {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(field.name)) throw new Error(`Invalid field name: ${field.name}`);
    const options = {
      Text: 'MaxLength="255"',
      Note: 'NumLines="6" RichText="FALSE" AppendOnly="FALSE"',
      Number: `Decimals="${field.decimals ?? 2}"`,
      DateTime: 'Format="DateTime" StorageTZ="UTC"',
      Boolean: "",
      Choice: 'Format="Dropdown" FillInChoice="FALSE"',
    };
    if (!(field.type in options)) throw new Error(`Unsupported field type: ${field.type}`);
    const choices = field.type === "Choice"
      ? `<CHOICES>${field.choices.map((choice) => `<CHOICE>${escapeXml(choice)}</CHOICE>`).join("")}</CHOICES>` : "";
    return `<Field Name="${field.name}" StaticName="${field.name}" DisplayName="${field.name}" Type="${field.type}" ${options[field.type]} Indexed="${field.indexed ? "TRUE" : "FALSE"}">${choices}</Field>`;
  };
  const resources = [];
  for (const definition of [schema.library, ...schema.lists]) {
    if (!/^CONTOSO_[A-Za-z]+$/.test(definition.title)) throw new Error("Only CONTOSO-owned resources may be provisioned.");
    const path = `_api/web/lists/getbytitle('${definition.title}')`;
    const response = await read(`${path}?$select=Id,Title,BaseTemplate,EnableVersioning,RootFolder/ServerRelativeUrl&$expand=RootFolder`);
    let list;
    if (response.status === 404) {
      await write("_api/web/lists", {
        Title: definition.title, Description: definition.description, BaseTemplate: definition.template,
      });
      list = await expectJson(await read(`${path}?$select=Id,Title,BaseTemplate,EnableVersioning,RootFolder/ServerRelativeUrl&$expand=RootFolder`), "Read created resource");
    } else {
      list = await expectJson(response, "Read existing resource");
    }
    if (list.BaseTemplate !== definition.template) throw new Error(`${definition.title}: existing template mismatch.`);
    if (!list.EnableVersioning) await write(path, { EnableVersioning: true }, true);
    const fields = await expectJson(await read(`${path}/fields?$select=InternalName,TypeAsString,Indexed,EnforceUniqueValues`), "Read resource fields");
    const existing = new Map(fields.value.map((field) => [field.InternalName, field]));
    if (definition.template === 100 && !existing.get("Title")?.EnforceUniqueValues) {
      await write(`${path}/fields/getbyinternalnameortitle('Title')`, { Indexed: true, EnforceUniqueValues: true, Required: true }, true);
    }
    for (const field of definition.fields) {
      const current = existing.get(field.name);
      if (current) {
        if (current.TypeAsString !== field.type) throw new Error(`${definition.title}.${field.name}: existing column type mismatch.`);
        if (field.indexed && !current.Indexed) {
          await write(`${path}/fields/getbyinternalnameortitle('${field.name}')`, { Indexed: true }, true);
        }
      } else {
        await write(`${path}/fields/createfieldasxml`, { parameters: { SchemaXml: xml(field), Options: 8 } });
      }
    }
    resources.push({ title: list.Title, id: list.Id, rootFolder: list.RootFolder.ServerRelativeUrl });
  }
  return { version: schema.version, siteUrl: site, resources };
}
