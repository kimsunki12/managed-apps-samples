// SharePoint 연결(sharepointTransport.ts)을 가짜 SharePoint 위에서 시험한다. 실제 SharePoint · 커넥터에는 접속하지 않는다.
// 가짜는 라이브에서 확인하지 못한 응답 모양(docs/앱_저장_모듈_설계.md 라이브 변경 목록)을 설정으로 바꿔 가며 모두 흉내 낸다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSharePointTransport, type SharePointCalls, type SharePointRequest } from "../src/engine/store/sharepointTransport.ts";
import { createStore } from "../src/engine/store/store.ts";
import { saveFolder } from "../src/engine/store/resume.ts";
import { StoreError, type ResultStore, type SaveItem } from "../src/engine/store/types.ts";
import { sha256Hex } from "../src/engine/store/util.ts";

const SITE = "/sites/Contoso_Demo";
const LIBRARY = "CONTOSO";
const ROOT = `${SITE}/${LIBRARY}`;
const FOLDER = "2099-1-PM/342fbba9-4654-4852-8a6f-851998914bf0";
const key = (path: string) => path.normalize("NFC").toLowerCase();
const text = (value: string) => new TextEncoder().encode(value);
const unquote = (value: string) => value.replaceAll("''", "'");
const FILE_URI = /^_api\/web\/GetFileByServerRelativePath\(decodedurl='((?:[^']|'')*)'\)(.*)$/;
const FOLDER_URI = /^_api\/web\/GetFolderByServerRelativePath\(decodedurl='((?:[^']|'')*)'\)(.*)$/;
const MOVE_TAIL = /^\/moveto\(newurl='((?:[^']|'')*)',flags=(\d)\)$/;

type ReadShape = "bytes" | "arraybuffer" | "base64" | "envelope" | "string";
type MissingStyle = "throw" | "exists-false" | "envelope";

interface Stored { name: string; path: string; bytes: Uint8Array }

class FakeSite {
  files = new Map<string, Stored>();
  folders = new Map<string, string>([[key(ROOT), ROOT]]);
  requests: SharePointRequest[] = [];
  createdFiles: { folderPath: string; name: string; size: number }[] = [];
  createdFolders: string[] = [];
  moves: { from: string; to: string; flags: number }[] = [];
  readShape: ReadShape = "bytes";
  missing: MissingStyle = "throw";
  pathStyle: "full" | "relative" = "full";
  overwriteOnCreate = false;
  sizeDelta = 0;
  pathOverride: string | null = null;
  corruptReads = 0;
  listCount: number | null = null;
  failRequests: { match: RegExp; message: string; times: number } | null = null;

  readonly calls: SharePointCalls = {
    http: request => this.http(request),
    createFolder: async path => this.createFolder(path),
    createFile: async (folderPath, name, body) => this.createFile(folderPath, name, body),
  };

  bytesOf(path: string): Uint8Array | undefined { return this.files.get(key(`${ROOT}/${path}`))?.bytes; }
  paths(): string[] { return [...this.files.values()].map(file => file.path.slice(ROOT.length + 1)); }

  private createFolder(path: string): unknown {
    this.createdFolders.push(path);
    const full = `${ROOT}/${path}`;
    if (!this.folders.has(key(full.slice(0, full.lastIndexOf("/"))))) throw new Error("The parent folder does not exist");
    if (this.folders.has(key(full))) throw new Error("A file or folder with the name already exists.");
    this.folders.set(key(full), full);
    return { Id: "folder" };
  }

  private createFile(folderPath: string, name: string, body: Uint8Array): unknown {
    assert.ok(folderPath.startsWith(`/${LIBRARY}/`), `folderPath는 /${LIBRARY}/로 시작해야 한다: ${folderPath}`);
    assert.ok(body instanceof Uint8Array, "커넥터에는 바이트를 그대로 넘긴다");
    this.createdFiles.push({ folderPath, name, size: body.byteLength });
    const folder = `${SITE}${folderPath}`;
    if (!this.folders.has(key(folder))) throw new Error("404 FolderNotFound");
    const full = `${folder}/${name}`;
    if (this.files.has(key(full)) && !this.overwriteOnCreate) throw new Error("409 The file already exists");
    this.files.set(key(full), { name, path: full, bytes: body.slice() });
    const reported = this.pathOverride ?? (this.pathStyle === "full" ? full : full.slice(SITE.length));
    return { Id: "file", Path: reported, Size: body.byteLength + this.sizeDelta };
  }

  private notFound(path: string, info: boolean): unknown {
    if (info && this.missing === "exists-false") return { Name: path.slice(path.lastIndexOf("/") + 1), Exists: false };
    if (this.missing === "envelope") return { statusCode: 404, body: "" };
    throw new Error(`SharePoint 404: ${path} 없음`);
  }

  private async http(request: SharePointRequest): Promise<unknown> {
    this.requests.push(request);
    if (this.failRequests && this.failRequests.times > 0 && this.failRequests.match.test(request.uri)) {
      this.failRequests.times--;
      throw new Error(this.failRequests.message);
    }
    const file = FILE_URI.exec(request.uri);
    if (file) return this.onFile(request, unquote(file[1]), file[2]);
    const folder = FOLDER_URI.exec(request.uri);
    if (folder) return this.onFolder(unquote(folder[1]), folder[2]);
    throw new Error(`알 수 없는 요청: ${request.method} ${request.uri}`);
  }

  private onFile(request: SharePointRequest, path: string, tail: string): unknown {
    const stored = this.files.get(key(path));
    if (tail === "/$value") {
      assert.equal(request.method, "GET");
      if (!stored) return this.notFound(path, false);
      return this.shaped(stored.bytes);
    }
    if (tail.startsWith("?$select=")) {
      assert.equal(request.method, "GET");
      if (!stored) return this.notFound(path, true);
      return { Name: stored.name, Exists: true, Length: String(stored.bytes.byteLength), TimeLastModified: "2026-11-05T01:02:03Z" };
    }
    const move = MOVE_TAIL.exec(tail);
    if (move) {
      assert.equal(request.method, "POST");
      const to = unquote(move[1]);
      const flags = Number(move[2]);
      if (!stored) return this.notFound(path, false);
      if (!this.folders.has(key(to.slice(0, to.lastIndexOf("/"))))) throw new Error("404 destination folder not found");
      if (this.files.has(key(to)) && flags !== 1) throw new Error("409 The destination file already exists");
      this.moves.push({ from: path, to, flags });
      this.files.delete(key(path));
      this.files.set(key(to), { name: to.slice(to.lastIndexOf("/") + 1), path: to, bytes: stored.bytes });
      return "";
    }
    if (tail === "/recycle()") {
      assert.equal(request.method, "POST");
      assert.equal(request.headers["IF-MATCH"], "*", "지울 때는 IF-MATCH: *");
      if (!stored) return this.notFound(path, false);
      this.files.delete(key(path));
      return { statusCode: 200, body: "" };
    }
    throw new Error(`알 수 없는 파일 요청: ${tail}`);
  }

  private onFolder(path: string, tail: string): unknown {
    const here = this.folders.get(key(path));
    if (tail.startsWith("?$select=")) {
      if (!here) return this.notFound(path, true);
      return { Name: path.slice(path.lastIndexOf("/") + 1), Exists: true, ItemCount: 0 };
    }
    const kind = /^\/(Files|Folders)\?/.exec(tail)?.[1];
    if (!kind) throw new Error(`알 수 없는 폴더 요청: ${tail}`);
    if (!here) return this.notFound(path, false);
    if (this.listCount !== null) return { value: Array.from({ length: this.listCount }, (_, index) => ({ Name: `f${index}`, Length: "1" })) };
    const direct = (full: string) => full.slice(0, full.lastIndexOf("/")) === here;
    if (kind === "Files") {
      return { value: [...this.files.values()].filter(file => direct(file.path)).map(file => ({ Name: file.name, Length: String(file.bytes.byteLength), TimeLastModified: "2026-11-05T01:02:03Z" })) };
    }
    return { value: [...this.folders.values()].filter(full => full !== here && direct(full)).map(full => ({ Name: full.slice(full.lastIndexOf("/") + 1) })) };
  }

  private shaped(stored: Uint8Array): unknown {
    const bytes = stored.slice();
    if (this.corruptReads > 0 && bytes.length > 0) { this.corruptReads--; bytes[0] ^= 0x01; }
    const base64 = () => btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
    switch (this.readShape) {
      case "bytes": return bytes;
      case "arraybuffer": return bytes.buffer;
      case "base64": return { $content: base64() };
      case "envelope": return { statusCode: 200, body: { $content: base64() } };
      case "string": return new TextDecoder().decode(bytes);
    }
  }
}

function make(options: { retries?: number } = {}): { site: FakeSite; store: ResultStore } {
  const site = new FakeSite();
  const store = createStore(createSharePointTransport(site.calls, { root: ROOT }), { retryDelayMs: 0, retries: options.retries ?? 2, concurrency: 4 });
  return { site, store };
}

const allBytes = (length: number) => Uint8Array.from({ length }, (_, index) => (index * 7 + 255) & 0xff);

test("왕복: 모든 바이트 값(비 UTF-8 포함)이 그대로 저장되고 읽히며, 폴더는 위에서부터 만든다", async () => {
  const { site, store } = make();
  const bytes = allBytes(1024);
  const result = await store.putFile(`${FOLDER}/c001.a1.meta.json`, bytes);
  assert.equal(result.sha256, await sha256Hex(bytes));
  assert.equal(result.attempts, 1);
  assert.deepEqual(site.bytesOf(`${FOLDER}/c001.a1.meta.json`), bytes);
  assert.deepEqual(await store.getFile(`${FOLDER}/c001.a1.meta.json`, { sha256: result.sha256, size: 1024 }), bytes);
  assert.deepEqual(site.createdFolders, ["2099-1-PM", FOLDER]);
  assert.deepEqual(site.createdFiles, [{ folderPath: `/${LIBRARY}/${FOLDER}`, name: "c001.a1.meta.json", size: 1024 }]);
  assert.equal(await store.exists(`${FOLDER}/c001.a1.meta.json`), true);
  assert.equal(await store.exists(`${FOLDER}/none.json`), false);
});

for (const shape of ["bytes", "arraybuffer", "base64", "envelope"] as const) {
  test(`읽기 응답 모양 ${shape}: 바이너리도 바이트까지 같다`, async () => {
    const { site, store } = make();
    site.readShape = shape;
    const bytes = allBytes(2048);
    await store.putFile(`${FOLDER}/contoso-rules.json.bin`, bytes);
    assert.deepEqual(await store.getFile(`${FOLDER}/contoso-rules.json.bin`), bytes);
  });
}

test("읽기 응답이 글자(string)일 때: UTF-8 글자는 맞고, 비 UTF-8 바이너리는 sha256 비교가 잡아 흔적 없이 오류로 끝난다", async () => {
  const ok = make();
  ok.site.readShape = "string";
  const json = text(JSON.stringify({ 이름: "홍길동", 점수: 3 }));
  await ok.store.putFile(`${FOLDER}/common.p01.json`, json);
  assert.deepEqual(await ok.store.getFile(`${FOLDER}/common.p01.json`), json);

  const bad = make({ retries: 1 });
  bad.site.readShape = "string";
  const failure = await bad.store.putFile(`${FOLDER}/x.bin`, allBytes(300)).then(() => null, error => error);
  assert.ok(failure instanceof StoreError);
  assert.equal(failure.code, "VERIFY_MISMATCH");
  assert.equal(failure.attempts, 2);
  assert.deepEqual(bad.site.paths(), [], "틀린 내용이 제 이름이나 임시 이름에 남지 않는다");
});

test("createFile 응답의 Path가 /CONTOSO/…처럼 사이트 경로 없이 와도 같은 경로로 인정한다", async () => {
  const { site, store } = make();
  site.pathStyle = "relative";
  const result = await store.putFile(`${FOLDER}/plan.json`, text("{}"));
  assert.equal(result.attempts, 1);
});

test("createFile 응답의 경로나 크기가 다르면 저장 실패로 처리한다(되읽기 전에 잡는다)", async () => {
  const wrongPath = make({ retries: 0 });
  wrongPath.site.pathOverride = `${ROOT}/다른폴더/plan.json`;
  const first = await wrongPath.store.putFile(`${FOLDER}/plan.json`, text("{}")).then(() => null, error => error);
  assert.ok(first instanceof StoreError);
  assert.match(first.message, /예상과 다른 저장 경로/);

  const wrongSize = make({ retries: 0 });
  wrongSize.site.sizeDelta = 1;
  const second = await wrongSize.store.putFile(`${FOLDER}/plan.json`, text("{}")).then(() => null, error => error);
  assert.ok(second instanceof StoreError);
  assert.equal(second.code, "VERIFY_MISMATCH");
  assert.match(second.message, /서버가 알려 준 저장 크기/);
});

for (const style of ["throw", "exists-false", "envelope"] as const) {
  test(`없는 파일 · 폴더 응답 ${style}: stat은 null, getFile은 NOT_FOUND, 없는 폴더 목록은 빈 배열`, async () => {
    const { site, store } = make();
    site.missing = style;
    assert.equal(await store.stat(`${FOLDER}/none.json`), null);
    const failure = await store.getFile(`${FOLDER}/none.json`).then(() => null, error => error);
    assert.ok(failure instanceof StoreError);
    assert.equal(failure.code, "NOT_FOUND");
    assert.deepEqual(await store.list(FOLDER), []);
    assert.equal(await store.remove(`${FOLDER}/none.json`), false);
  });
}

test("404가 아닌 오류는 없는 파일로 오해하지 않고 읽기 실패로 알린다", async () => {
  const { site, store } = make({ retries: 1 });
  await store.putFile(`${FOLDER}/plan.json`, text("{}"));
  site.failRequests = { match: /\$value/, message: "SharePoint HTTP 503 서비스 일시 중단", times: 10 };
  const failure = await store.getFile(`${FOLDER}/plan.json`).then(() => null, error => error);
  assert.ok(failure instanceof StoreError);
  assert.equal(failure.code, "READ_FAILED");
  assert.match(failure.message, /503/);
});

test("읽기가 한 번 깨져도 재시도해 올바른 내용을 돌려준다", async () => {
  const { site, store } = make();
  const bytes = text("정확한 내용");
  const put = await store.putFile(`${FOLDER}/plan.json`, bytes);
  site.corruptReads = 1;
  assert.deepEqual(await store.getFile(`${FOLDER}/plan.json`, { sha256: put.sha256 }), bytes);
});

test("저장 직후 되읽기가 1바이트 다르면 감지해 지우고 다시 쓴다", async () => {
  const { site, store } = make();
  site.corruptReads = 1;
  const bytes = allBytes(500);
  const result = await store.putFile(`${FOLDER}/diag.json`, bytes);
  assert.equal(result.attempts, 2);
  assert.deepEqual(site.bytesOf(`${FOLDER}/diag.json`), bytes);
  assert.equal(site.createdFiles.length, 2);
});

test("같은 이름 덮어쓰기: 임시 이름으로 쓰고 moveto(flags=1)로 확정하며, 임시 파일은 남지 않는다", async () => {
  const { site, store } = make();
  await store.putFile(`${FOLDER}/plan.json`, text("v1"));
  const result = await store.putFile(`${FOLDER}/plan.json`, text("v2-longer"), { overwrite: true });
  assert.equal(result.replaced, true);
  assert.deepEqual(site.bytesOf(`${FOLDER}/plan.json`), text("v2-longer"));
  assert.equal(site.moves.length, 1);
  assert.equal(site.moves[0].flags, 1);
  assert.match(site.moves[0].from, /plan\.json\.tmp-/);
  assert.equal(site.moves[0].to, `${ROOT}/${FOLDER}/plan.json`);
  assert.deepEqual(site.paths(), [`${FOLDER}/plan.json`]);
});

test("덮어쓰기를 허락하지 않으면 EXISTS로 끝나고 옛 파일은 그대로다", async () => {
  const { site, store } = make();
  await store.putFile(`${FOLDER}/plan.json`, text("v1"));
  const failure = await store.putFile(`${FOLDER}/plan.json`, text("v2")).then(() => null, error => error);
  assert.ok(failure instanceof StoreError);
  assert.equal(failure.code, "EXISTS");
  assert.deepEqual(site.bytesOf(`${FOLDER}/plan.json`), text("v1"));
});

test("moveto는 overwrite 여부를 flags로 보낸다(store는 덮어쓰기를 허락하지 않으면 요청 전에 EXISTS로 막는다)", async () => {
  const { site, store } = make();
  await store.putFile(`${FOLDER}/a.json`, text("a"));
  await store.putFile(`${FOLDER}/b.json`, text("b"));
  const blocked = await store.move(`${FOLDER}/a.json`, `${FOLDER}/b.json`).then(() => null, error => error);
  assert.ok(blocked instanceof StoreError);
  assert.equal(blocked.code, "EXISTS");
  assert.equal(site.requests.some(request => request.uri.includes("moveto")), false, "요청 없이 막는다");
  await store.move(`${FOLDER}/a.json`, `${FOLDER}/b.json`, { overwrite: true });
  assert.deepEqual(site.bytesOf(`${FOLDER}/b.json`), text("a"));
  assert.deepEqual(site.moves.map(move => move.flags), [1]);

  // 사이에 누가 같은 이름을 만든 경우: flags=0 요청을 서버가 거절한다
  const transport = createSharePointTransport(site.calls, { root: ROOT });
  await store.putFile(`${FOLDER}/c.json`, text("c"));
  const failure = await transport.move(`${FOLDER}/c.json`, `${FOLDER}/b.json`, false).then(() => null, error => error);
  assert.ok(failure instanceof Error);
  assert.ok(site.requests.some(request => /flags=0\)$/.test(request.uri)));
  assert.deepEqual(site.bytesOf(`${FOLDER}/b.json`), text("a"), "flags=0이면 기존 파일을 덮지 않는다");
});

test("작은따옴표가 든 이름은 요청에서 두 번 쓰고, 한글(NFD로 온 이름 포함)도 같은 파일로 본다", async () => {
  const { site, store } = make();
  const path = `${FOLDER}/O'Brien 보고서.json`;
  await store.putFile(path, text("1"));
  assert.ok(site.requests.some(request => request.uri.includes("O''Brien")), "작은따옴표는 두 번");
  assert.deepEqual(await store.getFile(path), text("1"));
  const decomposed = `${FOLDER}/O'Brien 보고서.json`.normalize("NFD");
  assert.equal(await store.exists(decomposed), true);
});

test("목록: 파일과 폴더를 크기(문자열로 와도 숫자로)와 함께 돌려주고, 5000개 이상이면 잘린 것으로 보고 오류를 낸다", async () => {
  const { site, store } = make();
  await store.putFile(`${FOLDER}/a.json`, text("abc"));
  await store.putFile(`${FOLDER}/sub/b.json`, text("de"));
  const entries = await store.list(FOLDER);
  assert.deepEqual(entries.map(entry => [entry.name, entry.isFolder, entry.size]).sort(), [["a.json", false, 3], ["sub", true, 0]]);

  site.listCount = 5000;
  const failure = await store.list(FOLDER).then(() => null, error => error);
  assert.ok(failure instanceof Error);
  assert.match(failure.message, /5000/);
});

test("폴더를 동시에 만들다 겹쳐 '이미 있음' 오류가 나도 실제로 있으면 넘어가고, 없으면 그 오류를 낸다", async () => {
  const racing = new FakeSite();
  const original = racing.calls.createFolder;
  racing.calls.createFolder = async path => {
    racing.folders.set(key(`${ROOT}/${path}`), `${ROOT}/${path}`);
    return original(path);
  };
  const store = createStore(createSharePointTransport(racing.calls, { root: ROOT }), { retryDelayMs: 0 });
  await store.ensureFolder("a/b");
  assert.ok(racing.folders.has(key(`${ROOT}/a/b`)));

  const broken = new FakeSite();
  broken.calls.createFolder = async () => { throw new Error("네트워크 오류"); };
  const failing = createStore(createSharePointTransport(broken.calls, { root: ROOT }), { retryDelayMs: 0 });
  const failure = await failing.ensureFolder("a").then(() => null, error => error);
  assert.ok(failure instanceof StoreError);
  assert.match(failure.message, /네트워크 오류/);
});

test("saveFolder가 가짜 SharePoint에서도 끝까지 돌고, 다시 부르면 그대로 유지하며, result-index.json이 마지막이다", async () => {
  const { site, store } = make();
  const items: SaveItem[] = [
    { name: "common.p01.json", bytes: text("common") },
    { name: "c001.a1.meta.json", bytes: allBytes(700) },
    { name: "c001.a1.people.p01.json", bytes: text("people") },
    { name: "result-index.json", bytes: text("index") },
  ];
  const report = await saveFolder(store, FOLDER, items);
  assert.equal(report.written.length, 4);
  for (const item of items) assert.deepEqual(site.bytesOf(`${FOLDER}/${item.name}`), item.bytes);
  const dataCreates = site.createdFiles.filter(file => !file.name.startsWith("_resume.json"));
  assert.match(dataCreates[dataCreates.length - 1].name, /^result-index\.json\.tmp-/);
  assert.equal(site.paths().some(path => /\.tmp-/.test(path)), false);

  const again = await saveFolder(store, FOLDER, items);
  assert.equal(again.written.length, 0);
  assert.equal(again.kept.length, 4);
  assert.equal(site.moves.every(move => move.flags === 1), true);
});

test("동시 업로드: 가짜 SharePoint로 간 createFile이 동시에 상한(2)을 넘지 않는다", async () => {
  const site = new FakeSite();
  let active = 0;
  let peak = 0;
  const original = site.calls.createFile;
  site.calls.createFile = async (folderPath, name, body) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    try { return await original(folderPath, name, body); } finally { active--; }
  };
  const store = createStore(createSharePointTransport(site.calls, { root: ROOT }), { retryDelayMs: 0, concurrency: 2 });
  const items = Array.from({ length: 12 }, (_, index) => ({ path: `${FOLDER}/p${index}.json`, bytes: text(String(index)) }));
  const outcome = await store.putMany(items, { concurrency: 8 });
  assert.equal(outcome.ok, true);
  assert.equal(peak, 2);
});

test("라이브러리 루트 경로가 잘못되면 만들 때 바로 오류", () => {
  assert.throws(() => createSharePointTransport(new FakeSite().calls, { root: "CONTOSO" }), /루트 경로/);
});
