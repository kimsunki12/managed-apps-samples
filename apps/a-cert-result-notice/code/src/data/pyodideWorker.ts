// 브라우저 안 파이썬(Pyodide)으로 변환기(backend/convert_real_inputs.py)와 확인표(backend/intake_plan.py)를 돌리는 작업자.
// 화면이 멈추지 않도록 따로 돌리며, 원본 파일은 이 작업자의 메모리 안 가상 폴더에만 놓는다(밖으로 보내지 않는다).
// Pyodide 실행 파일과 휠은 앱과 같은 곳(base)에 실려 있어야 한다. 실려 있지 않으면 browserConverter가 시작하기 전에 알린다.
interface PyodideFS { mkdirTree(path: string): void; writeFile(path: string, data: Uint8Array | string): void; readFile(path: string): Uint8Array }
interface PyodideApi {
  FS: PyodideFS;
  loadPackage(names: string[]): Promise<unknown>;
  runPythonAsync(code: string): Promise<unknown>;
  globals: { set(name: string, value: unknown): void };
}
interface Scope { postMessage(message: unknown, transfer?: Transferable[]): void; onmessage: ((event: MessageEvent<ConvertMessage>) => void) | null }
const scope = self as unknown as Scope;

export interface ConvertMessage {
  base: string;
  wheels: string[];
  /** 가상 경로 → 파이썬 소스 글자 */
  sources: Record<string, string>;
  files: { name: string; bytes: Uint8Array }[];
}
export interface ConvertReply { type: "progress" | "done" | "error"; message?: string; plan?: unknown; outputs?: { key: string; files: { name: string; bytes: Uint8Array }[] }[] }

const send = (reply: ConvertReply, transfer: Transferable[] = []) => scope.postMessage(reply, transfer);
/** 변환기의 [원인] 줄(J92, 화면이 읽는 JSON)은 올리기 화면의 거절 글에 그대로 보이면 읽기 어려워 뺀다 */
const withoutCauseLines = (log: string): string => log.split(/\r?\n/).filter(line => !line.startsWith("[원인]")).join("\n");

let ready: Promise<PyodideApi> | null = null;
function boot(message: ConvertMessage): Promise<PyodideApi> {
  ready ??= (async () => {
    send({ type: "progress", message: "변환 실행 환경을 불러오는 중입니다(처음 한 번)." });
    const { loadPyodide } = await import(/* @vite-ignore */ `${message.base}pyodide.mjs`) as { loadPyodide(options: { indexURL: string }): Promise<PyodideApi> };
    const py = await loadPyodide({ indexURL: message.base });
    await py.loadPackage(["micropip", "lxml", "typing-extensions"]);
    py.FS.mkdirTree("/wheels");
    for (const name of message.wheels) {
      const response = await fetch(`${message.base}wheels/${name}`);
      if (!response.ok) throw new Error(`변환 실행 환경의 ${name}을 받지 못했습니다(HTTP ${response.status}).`);
      py.FS.writeFile(`/wheels/${name}`, new Uint8Array(await response.arrayBuffer()));
    }
    await py.runPythonAsync(`
import glob, micropip
await micropip.install(["emfs:" + p for p in sorted(glob.glob("/wheels/*.whl"))])
import openpyxl, docx
`);
    return py;
  })();
  ready.catch(() => { ready = null; });
  return ready;
}

const GLUE = `
import contextlib, io, json, os, shutil, sys
sys.path.insert(0, "/app/backend")
import convert_real_inputs as converter
import intake_plan

for folder in ("/out", "/plan.json"):
    if os.path.isdir(folder): shutil.rmtree(folder)
    elif os.path.exists(folder): os.remove(folder)

def run(main, argv):
    log = io.StringIO()
    with contextlib.redirect_stdout(log), contextlib.redirect_stderr(log):
        try: code = main(argv)
        except SystemExit as stop: code = stop.code
    return (0 if code in (None, 0) else 1), log.getvalue()

code, log = run(converter.main, ["--input-dir", "/in/all", "--output", "/out", "--keyed-batches"])
result = {"convertCode": code, "convertLog": log[-1500:]}
if code == 0:
    code, log = run(intake_plan.main, ["--input-dir", "/in/all", "--output", "/plan.json"])
    result.update({"planCode": code, "planLog": log[-1500:]})
    if code == 0:
        with open("/plan.json", encoding="utf-8") as handle: plan = json.load(handle)
        with open("/out/변환요약.json", encoding="utf-8") as handle: summary = json.load(handle)
        outputs = []
        for sitting in summary["sittings"]:
            row = next((item for item in plan["sittings"] if item["field"] == sitting["field"] and item["round"] == sitting["round"] and bool(item["online"]) == bool(sitting["online"])), None)
            if row: outputs.append({"key": row["key"], "folder": sitting["slug"], "names": sorted(os.listdir("/out/" + sitting["slug"]))})
        result["outputs"] = outputs
        result["plan"] = plan
json.dumps(result, ensure_ascii=False)
`;

scope.onmessage = async event => {
  const message = event.data;
  try {
    const py = await boot(message);
    for (const [path, text] of Object.entries(message.sources)) {
      py.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
      py.FS.writeFile(path, text);
    }
    py.FS.mkdirTree("/in");
    await py.runPythonAsync(`import shutil, os\nshutil.rmtree("/in/all", ignore_errors=True)\nos.makedirs("/in/all")`);
    for (const file of message.files) py.FS.writeFile(`/in/all/${file.name}`, file.bytes);
    send({ type: "progress", message: "변환기를 실행하는 중입니다." });
    const raw = await py.runPythonAsync(GLUE) as string;
    const result = JSON.parse(raw) as { convertCode: number; convertLog: string; planCode?: number; planLog?: string; plan?: unknown; outputs?: { key: string; folder: string; names: string[] }[] };
    if (result.convertCode !== 0) throw new Error(`변환기가 실패했습니다. ${withoutCauseLines(result.convertLog).trim()}`);
    if (result.planCode !== 0) throw new Error(`확인표를 만들지 못했습니다. ${(result.planLog ?? "").trim()}`);
    const outputs = (result.outputs ?? []).map(item => ({
      key: item.key,
      files: item.names.map(name => ({ name, bytes: py.FS.readFile(`/out/${item.folder}/${name}`) })),
    }));
    send({ type: "done", plan: result.plan, outputs }, outputs.flatMap(item => item.files.map(file => file.bytes.buffer as ArrayBuffer)));
  } catch (error) {
    send({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};
