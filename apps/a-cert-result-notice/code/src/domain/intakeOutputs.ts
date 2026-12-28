// 변환 결과 파일 가운데 처리 요청(uploadRun)에 올릴 수 있는 것을 가리고, 올리기 전에 한도를 검사한다(순수).
// uploadRun의 규칙과 같다: 비어 있지 않음, .docx / .xlsx만, 이름 중복 없음. 크기는 변환 결과 한도(convert_sources.py MAX_FILE_BYTES, 10,000,000 바이트 미만)를
// 따른다 — 원본 한도(10,000,000 바이트 미만)와 같다. 변환 결과에 그림은 없지만 02_문항별성적은 응시자 수에 비례해 약 1.5만 명이면 5MB를 넘는다 (J97).
// 이 검사를 회차를 만들기 전에 하는 이유: 만든 뒤에 올리지 못하면 빈 회차가 남기 때문이다.
export const OUTPUT_BYTES_LIMIT = 10_000_000;

export interface OutputFile { name: string; bytes: Uint8Array }

export function uploadableOutputs(files: readonly OutputFile[]): { files: OutputFile[]; problems: string[] } {
  const problems: string[] = [];
  const kept = files.filter(file => /\.(docx|xlsx)$/i.test(file.name));
  if (!kept.length) problems.push("처리 요청에 올릴 변환 결과 파일(.docx · .xlsx)이 없습니다.");
  for (const file of kept) {
    if (/[\\/#%:*?"<>|]/.test(file.name)) problems.push(`파일 이름에 쓸 수 없는 글자가 있습니다: ${file.name}`);
    if (file.bytes.byteLength === 0) problems.push(`빈 파일입니다: ${file.name}`);
    if (file.bytes.byteLength >= OUTPUT_BYTES_LIMIT) problems.push(`${file.name}이 ${file.bytes.byteLength.toLocaleString("en-US")}바이트로 한도(파일당 ${OUTPUT_BYTES_LIMIT.toLocaleString("en-US")}바이트 미만)를 넘습니다.`);
  }
  if (new Set(kept.map(file => file.name.toLowerCase())).size !== kept.length) problems.push("변환 결과에 같은 이름의 파일이 둘 이상 있습니다.");
  return { files: kept, problems };
}
