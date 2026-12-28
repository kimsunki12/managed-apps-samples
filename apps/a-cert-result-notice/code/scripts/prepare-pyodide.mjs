// 「처리 시작」의 브라우저 변환 실행 환경(Pyodide)을 public/pyodide/ 에 내려받아 놓는다(J45). 배포(빌드) 전에 한 번 실행한다.
//   node scripts/prepare-pyodide.mjs
// 앱 의존성(package.json · package-lock.json)은 바꾸지 않는다: npm pack 으로 임시 폴더에 받아 필요한 파일만 복사하고, 기본 꾸러미 3개는 공식 배포 주소에서, 순수 파이썬 휠은 pip download 로 받는다.
// public/pyodide/ 는 .gitignore 에 있어 저장소에는 들어가지 않는다(약 16MB).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const VERSION = "314.0.7";
const target = join(import.meta.dirname, "..", "public", "pyodide");
const tmp = mkdtempSync(join(tmpdir(), "pyodide-"));
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });

try {
  run("npm", ["pack", `pyodide@${VERSION}`, "--silent"], tmp);
  const archive = readdirSync(tmp).find(name => name.endsWith(".tgz"));
  run("tar", ["-xzf", archive], tmp);
  const pkg = join(tmp, "package");
  mkdirSync(join(target, "wheels"), { recursive: true });
  const runtime = readdirSync(pkg).filter(name => /^(pyodide\.mjs|pyodide\.asm\.mjs|pyodide\.asm\.wasm|python_stdlib\.zip|pyodide-lock\.json)$/.test(name));
  for (const name of runtime) cpSync(join(pkg, name), join(target, name));
  // 기본 꾸러미(lxml · micropip · typing-extensions)는 npm 꾸러미에 없어 같은 버전의 공식 배포 주소에서 받는다
  const lock = JSON.parse(readFileSync(join(target, "pyodide-lock.json"), "utf8"));
  for (const id of ["lxml", "micropip", "typing-extensions"]) {
    const fileName = lock.packages[id].file_name;
    const response = await fetch(`https://cdn.jsdelivr.net/pyodide/v${VERSION}/full/${fileName}`);
    if (!response.ok) throw new Error(`${fileName}을 받지 못했습니다(HTTP ${response.status}).`);
    writeFileSync(join(target, fileName), Buffer.from(await response.arrayBuffer()));
    runtime.push(fileName);
  }
  run("python", ["-m", "pip", "download", "--no-deps", "--only-binary=:all:", "-d", join(target, "wheels"), "openpyxl==3.1.5", "python-docx==1.2.0", "et-xmlfile==2.0.0"], tmp);
  const wheels = readdirSync(join(target, "wheels"));
  console.log(`Pyodide ${VERSION}: 실행 파일 ${runtime.length}개, 휠 ${wheels.length}개 → ${target}`);
  if (!existsSync(join(target, "pyodide.mjs")) || wheels.length < 3) throw new Error("필요한 파일이 모두 내려받아지지 않았습니다.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
