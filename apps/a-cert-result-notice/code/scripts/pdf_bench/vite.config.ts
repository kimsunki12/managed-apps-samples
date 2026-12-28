import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// 측정 페이지만 따로 빌드한다(앱 빌드·배포와 무관). 출력 폴더는 run.mjs가 정한다
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "./",
  plugins: [react()],
  logLevel: "warn",
});
