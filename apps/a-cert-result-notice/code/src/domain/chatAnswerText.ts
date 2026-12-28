// 「AI 질문」 답 글을 패널에 그릴 조각으로 나눈다 (J74 보완). Agent 지침은 바꾸지 않고 패널에서 처리한다
// 그리는 것은 굵게(**글**) · 목록(「- 」 「* 」 「• 」로 시작하는 줄) · 줄바꿈뿐이다. 그 밖의 마크다운 기호(# · ` · ~~ · 표 선 · 링크 괄호 · 남은 * 등)는 지운다
// HTML로 바꾸지 않는다: 결과는 글자 조각이고 패널은 이것을 텍스트 노드로 그린다(dangerouslySetInnerHTML을 쓰지 않는다)
// 숫자 경고(uncitedNumbers)는 answerPlainText(기호를 지운 글)로 본다. 사용자가 보는 글과 같은 글을 검사한다

export interface AnswerSpan { text: string; bold: boolean }
export type AnswerBlock =
  | { kind: "lines"; lines: AnswerSpan[][] }
  | { kind: "list"; items: AnswerSpan[][] };

const BULLET = /^\s*[-*+•]\s+/;
const HEADING = /^\s*#{1,6}\s+/;
const QUOTE = /^\s*>\s?/;
const RULE_LINE = /^\s*(?:[-*_]\s*){3,}$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;

/** 굵게가 아닌 나머지 기호를 지운다. 링크 · 그림은 보이는 글자만 남긴다 */
function cleanInline(text: string): string {
  return text
    .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/~~/g, "")
    .replace(/__/g, "")
    .replace(/(^|[^A-Za-z0-9])_([^_\n]+)_(?![A-Za-z0-9])/g, "$1$2")
    .replace(/\*/g, "");
}

/** 한 줄을 굵게 · 보통 조각으로 나눈다. 짝이 없는 마지막 **는 기호만 지운다 */
function spansOf(line: string): AnswerSpan[] {
  const parts = line.split("**");
  if (parts.length % 2 === 0) parts.splice(-2, 2, parts[parts.length - 2] + parts[parts.length - 1]);
  return parts.map((part, i) => ({ text: cleanInline(part), bold: i % 2 === 1 })).filter((span) => span.text !== "");
}

export function answerBlocks(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let open = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!raw.trim() || RULE_LINE.test(raw)) { open = false; continue; }
    if (TABLE_RULE.test(raw)) continue;
    let line = raw.replace(HEADING, "").replace(QUOTE, "");
    if (TABLE_ROW.test(line)) line = line.trim().slice(1, -1).split("|").map((cell) => cell.trim()).filter(Boolean).join(" · ");
    const bullet = BULLET.exec(line);
    const spans = spansOf((bullet ? line.slice(bullet[0].length) : line).trim());
    if (!spans.length) continue;
    const kind = bullet ? "list" : "lines";
    let current = open ? blocks[blocks.length - 1] : undefined;
    if (!current || current.kind !== kind) {
      current = kind === "list" ? { kind: "list", items: [] } : { kind: "lines", lines: [] };
      blocks.push(current);
      open = true;
    }
    if (current.kind === "list") current.items.push(spans);
    else current.lines.push(spans);
  }
  return blocks;
}

/** 패널이 보여 주는 글자만(기호를 지운 글). 숫자 경고는 이 글로 검사한다 */
export function answerPlainText(text: string): string {
  return answerBlocks(text)
    .flatMap((block) => (block.kind === "list" ? block.items : block.lines))
    .map((line) => line.map((span) => span.text).join(""))
    .join("\n");
}
