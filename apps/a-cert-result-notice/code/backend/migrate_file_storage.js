async () => {
  const site = "https://contoso.sharepoint.com/sites/Contoso_Demo";
  if (location.origin !== new URL(site).origin || location.pathname !== "/sites/Contoso_Demo") {
    throw new Error("Open the exact approved Contoso demo site. No schema was changed.");
  }
  const headers = { Accept: "application/json;odata=nometadata" };
  async function request(path, options) {
    const response = await fetch(`${site}/_api/${path}`, {
      credentials: "same-origin", headers, ...options,
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}: ${(await response.text()).slice(0, 800)}`);
    return response.status === 204 ? null : response.json();
  }
  const user = await request("web/currentuser?$select=Email");
  if (user.Email?.toLowerCase() !== "admin@contoso.onmicrosoft.com") {
    throw new Error("The approved authoring account is not signed in. No schema was changed.");
  }
  const context = await request("contextinfo", { method: "POST" });
  const write = (path, body, merge = false) => request(path, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json;odata=nometadata",
      "X-RequestDigest": context.FormDigestValue,
      ...(merge ? { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" } : {}) },
    body: JSON.stringify(body),
  });
  const changes = [];
  for (const [name, choices] of [
    ["CONTOSO_Runs", ["CancelRequested", "Cancelled"]],
    ["CONTOSO_Batches", ["Cancelled"]],
  ]) {
    const path = `web/lists/getbytitle('${name}')/fields`;
    const page = await request(`${path}?$select=InternalName,TypeAsString,Choices`);
    if (page["odata.nextLink"] || page["@odata.nextLink"]) throw new Error(`${name}: incomplete schema read`);
    const fields = new Map(page.value.map(field => [field.InternalName, field]));
    const status = fields.get("Status");
    if (status?.TypeAsString !== "Choice" || !Array.isArray(status.Choices)) throw new Error(`${name}: unexpected Status schema`);
    const merged = [...new Set([...status.Choices, ...choices])];
    if (merged.length !== status.Choices.length) {
      await write(`${path}/getbyinternalnameortitle('Status')`, { Choices: merged }, true);
      changes.push(`${name}.Status: appended choices`);
    }
    if (name === "CONTOSO_Runs") {
      for (const field of ["ResultStorageVersion", "WorkflowRunId"]) {
        if (fields.has(field)) {
          if (fields.get(field).TypeAsString !== "Text") throw new Error(`${name}.${field}: unexpected type`);
        } else {
          await write(`${path}/createfieldasxml`, { parameters: {
            SchemaXml: `<Field Name="${field}" StaticName="${field}" DisplayName="${field}" Type="Text" MaxLength="255" />`,
            Options: 8,
          } });
          changes.push(`${name}.${field}: created Text field`);
        }
      }
    }
    const actual = await request(`${path}?$select=InternalName,TypeAsString,Choices`);
    const verified = new Map(actual.value.map(field => [field.InternalName, field]));
    if (!choices.every(choice => verified.get("Status").Choices.includes(choice)) ||
      name === "CONTOSO_Runs" && !["ResultStorageVersion", "WorkflowRunId"].every(field => verified.get(field)?.TypeAsString === "Text")) {
      throw new Error(`${name}: schema read-back differs from the requested additions`);
    }
  }
  return { changes, verified: true, businessRowsModified: false };
}
