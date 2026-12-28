// 「처리 시작」 한 번의 입력(StartRequest)을 만든다: 화면이 읽어 둔 원천 파일(이름 · 경로 · 크기 · sha256 · 바이트)과 고정한 운영 규칙 글을 받아
// 기존 queueRawRun과 같은 조건으로 검사한다(원천 폴더 아래 · .docx/.xlsx · 10,000,000바이트 미만 · 크기 일치 · sha256 64자리).
// 규칙 글은 화면이 `rulesFileText(pinned.rules)`로 만들어 넘긴다(고정 규칙 읽기는 sharepoint.ts의 loadRulesHistory).
import type { StartRequest } from "./runner.ts";
import type { SourceInput } from "./ports.ts";

export const START_MAX_SOURCE_BYTES = 10_000_000;

export class StartRequestError extends Error {
  constructor(message: string) { super(message); this.name = "StartRequestError"; }
}

export function toStartRequest(batchKey: string, rulesText: string, sources: readonly SourceInput[], sourcePrefix: string): StartRequest {
  if (!batchKey) throw new StartRequestError("회차 키가 없습니다. 처리 요청을 만들지 않았습니다.");
  if (!rulesText.trim()) throw new StartRequestError("고정된 운영 규칙을 찾지 못했습니다. 처리 요청을 만들지 않았습니다.");
  const prefix = sourcePrefix.endsWith("/") ? sourcePrefix : `${sourcePrefix}/`;
  const bad = sources.find(item => !item.path.startsWith(prefix) || !/\.(docx|xlsx)$/i.test(item.name) || item.size <= 0 || item.size >= START_MAX_SOURCE_BYTES
    || item.bytes.byteLength !== item.size || !/^[0-9a-f]{64}$/.test(item.sha256));
  if (!sources.length || bad) {
    throw new StartRequestError(`원천 폴더의 원본(.docx / .xlsx)과 크기 · SHA256이 모두 필요합니다${bad ? ` (${bad.name})` : ""}. 처리 요청을 만들지 않았습니다.`);
  }
  return { batchKey, rulesBytes: new TextEncoder().encode(rulesText), sources: [...sources] };
}
