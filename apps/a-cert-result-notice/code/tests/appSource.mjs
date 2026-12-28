// 화면 코드를 읽는 시험이 쓰는 도우미. 예전에 App.tsx 한 파일에 있던 화면이 src/screens/*.tsx로 나뉘었으므로,
// App.tsx와 화면 파일을 이어 붙인 글을 돌려준다(줄바꿈은 \n으로 맞춘다). 순서: App.tsx → screens/ 이름순.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");

export function screenFiles() {
  return ["App.tsx", ...readdirSync(join(src, "screens")).filter(f => /\.tsx?$/.test(f)).sort().map(f => `screens/${f}`)];
}

export function appSource() {
  return screenFiles().map(f => readFileSync(join(src, f), "utf8").replace(/\r\n/g, "\n")).join("\n");
}

/** 화면 파일 하나(예: "UploadScreen") 또는 "App" */
export function screenSource(name) {
  return readFileSync(join(src, name === "App" ? "App.tsx" : `screens/${name}.${name === "contract" ? "ts" : "tsx"}`), "utf8").replace(/\r\n/g, "\n");
}
