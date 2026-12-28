// 엑셀 · 워드 문서 부품(XML)을 읽는 작은 파서. 이름공간을 풀고, 요소 앞쪽 글자(ElementTree의 .text)만 모은다.

import { runSync, type Steps } from "./steps.ts";

export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlError";
  }
}

export interface XmlElement {
  /** 이름공간 URI (없으면 "") */
  ns: string;
  name: string;
  /** 속성: 이름공간이 있으면 "{uri}이름", 없으면 "이름" */
  attrs: Map<string, string>;
  children: XmlElement[];
  /** 첫 자식 요소 앞의 글자(CDATA 포함). 없으면 "" */
  text: string;
}

const PREDEFINED: Record<string, string> = { lt: "<", gt: ">", amp: "&", apos: "'", quot: '"' };

function decodeEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z_][\w.-]*);/g, (_whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!(code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff))) {
        throw new XmlError(`허용되지 않는 문자 참조 &#${body.slice(1)};`);
      }
      return String.fromCodePoint(code);
    }
    const mapped = PREDEFINED[body];
    if (mapped === undefined) throw new XmlError(`알 수 없는 엔티티 &${body};`);
    return mapped;
  });
}

const NAME_START = /[^\s/>=]/;

function splitQName(qname: string): [string, string] {
  const colon = qname.indexOf(":");
  return colon < 0 ? ["", qname] : [qname.slice(0, colon), qname.slice(colon + 1)];
}

interface RawElement {
  qname: string;
  rawAttrs: [string, string][];
  scope: Map<string, string>;
  element: XmlElement;
}

export function parseXml(input: string): XmlElement {
  return runSync(parseXmlSteps(input));
}

/** parseXml과 같은 결과. 1024개 태그마다 양보 지점(yield)을 둔다 */
export function* parseXmlSteps(input: string): Steps<XmlElement> {
  let source = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  source = source.replace(/\r\n?/g, "\n");
  const length = source.length;
  let pos = 0;
  let ticks = 0;
  let root: XmlElement | null = null;
  const stack: RawElement[] = [];
  const rootScope = new Map<string, string>([["xml", "http://www.w3.org/XML/1998/namespace"]]);

  const addText = (chunk: string): void => {
    const top = stack[stack.length - 1];
    if (!top) return;
    if (top.element.children.length === 0) top.element.text += chunk;
  };

  while (pos < length) {
    if ((++ticks & 1023) === 0) yield;
    const lt = source.indexOf("<", pos);
    if (lt < 0) {
      if (source.slice(pos).trim() !== "") throw new XmlError("문서 끝에 알 수 없는 글자가 있습니다.");
      break;
    }
    if (lt > pos) {
      const chunk = source.slice(pos, lt);
      if (stack.length === 0) {
        if (chunk.trim() !== "") throw new XmlError("루트 요소 밖에 글자가 있습니다.");
      } else addText(decodeEntities(chunk));
    }
    pos = lt;
    if (source.startsWith("<!--", pos)) {
      const end = source.indexOf("-->", pos + 4);
      if (end < 0) throw new XmlError("닫히지 않은 주석입니다.");
      pos = end + 3;
    } else if (source.startsWith("<![CDATA[", pos)) {
      const end = source.indexOf("]]>", pos + 9);
      if (end < 0) throw new XmlError("닫히지 않은 CDATA입니다.");
      addText(source.slice(pos + 9, end));
      pos = end + 3;
    } else if (source.startsWith("<?", pos)) {
      const end = source.indexOf("?>", pos + 2);
      if (end < 0) throw new XmlError("닫히지 않은 처리 명령입니다.");
      pos = end + 2;
    } else if (source.startsWith("<!", pos)) {
      // DOCTYPE: 내부 선언 부분([ ... ])까지 건너뛴다
      let depth = 0;
      let cursor = pos + 2;
      for (; cursor < length; cursor++) {
        const ch = source[cursor];
        if (ch === "[") depth++;
        else if (ch === "]") depth--;
        else if (ch === ">" && depth <= 0) break;
      }
      if (cursor >= length) throw new XmlError("닫히지 않은 선언입니다.");
      pos = cursor + 1;
    } else if (source.startsWith("</", pos)) {
      const end = source.indexOf(">", pos + 2);
      if (end < 0) throw new XmlError("닫히지 않은 끝 태그입니다.");
      const qname = source.slice(pos + 2, end).trim();
      const top = stack.pop();
      if (!top || top.qname !== qname) throw new XmlError(`태그 짝이 맞지 않습니다: </${qname}>`);
      pos = end + 1;
    } else {
      pos = readStartTag();
    }
  }
  if (!root || stack.length > 0) throw new XmlError("XML 문서가 끝나기 전에 닫히지 않은 요소가 있습니다.");
  return root;

  function readStartTag(): number {
    let cursor = pos + 1;
    const nameStart = cursor;
    while (cursor < length && NAME_START.test(source[cursor]!)) cursor++;
    const qname = source.slice(nameStart, cursor);
    if (!qname) throw new XmlError("태그 이름이 없습니다.");
    const rawAttrs: [string, string][] = [];
    let selfClosing = false;
    for (;;) {
      while (cursor < length && /\s/.test(source[cursor]!)) cursor++;
      if (cursor >= length) throw new XmlError("닫히지 않은 시작 태그입니다.");
      const ch = source[cursor]!;
      if (ch === ">") {
        cursor++;
        break;
      }
      if (ch === "/" && source[cursor + 1] === ">") {
        selfClosing = true;
        cursor += 2;
        break;
      }
      const attrStart = cursor;
      while (cursor < length && /[^\s=>/]/.test(source[cursor]!)) cursor++;
      const attrName = source.slice(attrStart, cursor);
      if (!attrName) throw new XmlError("속성 이름이 없습니다.");
      while (cursor < length && /\s/.test(source[cursor]!)) cursor++;
      if (source[cursor] !== "=") throw new XmlError(`속성 값이 없습니다: ${attrName}`);
      cursor++;
      while (cursor < length && /\s/.test(source[cursor]!)) cursor++;
      const quote = source[cursor];
      if (quote !== '"' && quote !== "'") throw new XmlError(`속성 값에 따옴표가 필요합니다: ${attrName}`);
      const close = source.indexOf(quote, cursor + 1);
      if (close < 0) throw new XmlError("닫히지 않은 속성 값입니다.");
      const value = decodeEntities(source.slice(cursor + 1, close).replace(/[\t\n]/g, " "));
      rawAttrs.push([attrName, value]);
      cursor = close + 1;
    }
    const parentScope = stack.length > 0 ? stack[stack.length - 1]!.scope : rootScope;
    let scope = parentScope;
    for (const [name, value] of rawAttrs) {
      if (name === "xmlns" || name.startsWith("xmlns:")) {
        if (scope === parentScope) scope = new Map(parentScope);
        scope.set(name === "xmlns" ? "" : name.slice(6), value);
      }
    }
    const [prefix, local] = splitQName(qname);
    const ns = scope.get(prefix) ?? "";
    if (prefix !== "" && !scope.has(prefix)) throw new XmlError(`선언되지 않은 이름공간 접두사: ${prefix}`);
    const attrs = new Map<string, string>();
    for (const [name, value] of rawAttrs) {
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      const [attrPrefix, attrLocal] = splitQName(name);
      if (attrPrefix === "") attrs.set(attrLocal, value);
      else {
        const uri = scope.get(attrPrefix);
        if (uri === undefined) throw new XmlError(`선언되지 않은 이름공간 접두사: ${attrPrefix}`);
        attrs.set(`{${uri}}${attrLocal}`, value);
      }
    }
    const element: XmlElement = { ns, name: local, attrs, children: [], text: "" };
    const parent = stack[stack.length - 1];
    if (parent) parent.element.children.push(element);
    else if (root) throw new XmlError("루트 요소가 둘 이상입니다.");
    else root = element;
    if (!selfClosing) stack.push({ qname, rawAttrs, scope, element });
    return cursor;
  }
}

/** 이름공간이 맞는 직접 자식 요소들 */
export function childrenOf(element: XmlElement, ns: string, name: string): XmlElement[] {
  return element.children.filter((child) => child.ns === ns && child.name === name);
}

export function firstChild(element: XmlElement, ns: string, name: string): XmlElement | undefined {
  return element.children.find((child) => child.ns === ns && child.name === name);
}
