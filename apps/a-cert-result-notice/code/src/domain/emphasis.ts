// 결과지 문장 속 **강조** 표기. **…** 구간만 강조로 그리고, 짝이 안 맞아도 별표가 화면에 남지 않게 한다
export interface EmphasisPart {
  text: string;
  strong: boolean;
}

/** ** 로 나눠 홀수 번째 조각을 강조로 본다. 닫히지 않은 마지막 조각과 공백뿐인 조각은 일반 글씨로 돌린다 */
export function parseEmphasis(text: string): EmphasisPart[] {
  const pieces = text.split(/\*{2,}/);
  const parts: EmphasisPart[] = [];
  pieces.forEach((piece, i) => {
    if (!piece) return;
    const closed = i < pieces.length - 1;
    const strong = i % 2 === 1 && closed && piece.trim() !== "";
    const last = parts[parts.length - 1];
    if (last && last.strong === strong) last.text += piece;
    else parts.push({ text: piece, strong });
  });
  return parts;
}

/** 강조 표기를 뺀 글. 길이 점검이나 강조를 못 그리는 화면에서 쓴다 */
export function stripEmphasis(text: string): string {
  return parseEmphasis(text).map((p) => p.text).join("");
}
