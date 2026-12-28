import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const filename = fileURLToPath(new URL("../src/data/sharepoint.ts", import.meta.url));
const source = ts.createSourceFile(filename, readFileSync(filename, "utf8"), ts.ScriptTarget.Latest, true);
const names = new Set(["object", "array", "text", "number", "strings", "parseCandidate"]);
const declarations = source.statements.filter(
  statement => ts.isFunctionDeclaration(statement) && names.has(statement.name?.text),
);
assert.equal(declarations.length, names.size, "The actual frontend parser/helpers must all be inspected.");
const { outputText } = ts.transpileModule(declarations.map(node => node.getText(source)).join("\n"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const context = { exports: {}, URL };
const policyFile = fileURLToPath(new URL("../src/data/reviewPolicy.ts", import.meta.url));
const policy = ts.transpileModule(readFileSync(policyFile, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
// reviewPolicy.ts가 가져오는 상대 경로 .ts 모듈(certRules 등)도 같은 방식으로 변환해 넘긴다
const loaded = new Map();
function requireFrom(parent) {
  return specifier => {
    assert.ok(specifier.startsWith("."), `reviewPolicy may only import relative modules: ${specifier}`);
    const file = fileURLToPath(new URL(specifier, pathToFileURL(parent)));
    if (!loaded.has(file)) {
      const exports = {};
      loaded.set(file, exports);
      const code = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
      vm.runInNewContext(code, { exports, require: requireFrom(file) }, { filename: file });
    }
    return loaded.get(file);
  };
}
const policyExports = {};
vm.runInNewContext(policy, { exports: policyExports, require: requireFrom(policyFile) }, { filename: policyFile });
context.parseReview = policyExports.parseReview;
vm.runInNewContext(outputText, context, { filename });
const normalized = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.ok(Array.isArray(normalized.candidates) && normalized.candidates.length > 0);
for (const candidate of normalized.candidates) context.exports.parseCandidate(candidate);
console.log(JSON.stringify({ code: "ACTUAL_FRONTEND_CANDIDATES_VERIFIED", candidates: normalized.candidates.length }));
