// 「처리 시작」의 변환 실행기(브라우저 안 파이썬). 변환기는 저장소의 backend · 스킬 스크립트 파이썬 파일을 그대로 쓴다(TS로 다시 쓰지 않는다 — 두 벌이 어긋날 위험이 없다).
// 파이썬 소스는 변환 단추를 누를 때만 내려받는다(가져오기 분리). Pyodide 실행 파일(약 15MB)과 휠 3개는 앱 배포물의 pyodide/ 폴더에 있어야 한다(docs/원본_직접_업로드_설계.md 14절).
import type { ConversionInput } from "../domain/intakeConvert";
import type { ConvertedResult, LoadedFile, ProcessingConverter } from "../domain/intakeStart";
import type { ConvertMessage, ConvertReply } from "./pyodideWorker";

/** 앱 배포물 안 Pyodide 위치. 빌드 설정의 기본 경로 뒤에 붙는다 */
export const PYODIDE_DIR = "pyodide/";
/** PYODIDE_DIR/wheels/ 에 놓는 순수 파이썬 휠(Pyodide 기본 꾸러미에 없는 것) */
export const PYODIDE_WHEELS = ["et_xmlfile-2.0.0-py3-none-any.whl", "openpyxl-3.1.5-py2.py3-none-any.whl", "python_docx-1.2.0-py3-none-any.whl"];

/** 가용성 확인이 실패했을 때 보이는 안내. 원인은 실행 파일이 없어서가 아니라 이 환경이 브라우저 변환을 막기 때문이다(J57) */
export const BROWSER_CONVERT_BLOCKED = "이 환경에서는 브라우저 변환이 막혀 있어 자동 변환을 쓸 수 없습니다. 변환된 원본을 직접 올리는 방법(「관리」 탭의 「변환된 원본 직접 올리기」)을 사용하세요.";

const sourceModules = {
  ...import.meta.glob(["../../backend/{convert_real_inputs,intake_plan,name_aliases,standard_names,generate_mock_inputs,link_rule}.py", "../../backend/name_aliases.json"], { query: "?raw", import: "default" }),
  ...import.meta.glob("../../agents/certification-operations/behaviors/contoso-processing/scripts/*.py", { query: "?raw", import: "default" }),
} as Record<string, () => Promise<string>>;

async function loadSources(): Promise<Record<string, string>> {
  const sources: Record<string, string> = {};
  for (const [key, load] of Object.entries(sourceModules)) sources[`/app/${key.replace(/^(\.\.\/)+/, "")}`] = await load();
  return sources;
}

function pyodideBase(): string {
  return new URL(`${import.meta.env.BASE_URL}${PYODIDE_DIR}`, window.location.href).href;
}

export function createBrowserConverter(): ProcessingConverter {
  let checked: Promise<string | null> | null = null;
  async function probe(): Promise<string | null> {
    const missing = BROWSER_CONVERT_BLOCKED;
    try {
      const response = await fetch(`${pyodideBase()}pyodide.mjs`, { method: "HEAD", cache: "no-store" });
      const type = response.headers.get("content-type") ?? "";
      return response.ok && !/text\/html/i.test(type) ? null : missing;
    } catch { return missing; }
  }
  return {
    id: "browser-pyodide",
    label: "브라우저 변환(Pyodide)",
    unavailable: () => (checked ??= probe().then(reason => { if (reason) checked = null; return reason; })),
    async convert(_input: ConversionInput, files: readonly LoadedFile[], progress): Promise<ConvertedResult> {
      const sources = await loadSources();
      const worker = new Worker(new URL("./pyodideWorker.ts", import.meta.url), { type: "module" });
      try {
        return await new Promise<ConvertedResult>((resolve, reject) => {
          worker.onerror = event => reject(new Error(event.message || "변환 작업자를 시작하지 못했습니다."));
          worker.onmessage = (event: MessageEvent<ConvertReply>) => {
            const reply = event.data;
            if (reply.type === "progress") progress(reply.message ?? "");
            else if (reply.type === "error") reject(new Error(reply.message));
            else resolve({ plan: reply.plan, outputs: reply.outputs ?? [] });
          };
          const message: ConvertMessage = { base: pyodideBase(), wheels: PYODIDE_WHEELS, sources, files: files.map(file => ({ name: file.ref.name, bytes: file.bytes })) };
          worker.postMessage(message);
        });
      } finally { worker.terminate(); }
    },
  };
}
