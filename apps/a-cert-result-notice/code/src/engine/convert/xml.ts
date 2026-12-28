// 작은 비검증 XML 파서 (순수 JS; 브라우저·Node 공용, DOMParser 미사용).
// 네임스페이스는 ElementTree처럼 "{uri}local" 이름으로 풀어 준다. xmlns 선언은 attrib에서 뺀다.
// text/tail 규칙도 ElementTree와 같다: text = 첫 자식 앞 글자, tail = 닫는 태그 뒤 글자.
// 구현은 하나(parseXmlJob): 태그 수천 개마다 양보 자리를 두고, parseXml은 그것을 끝까지 돌린 결과다.
import { runSync } from "./yielding.ts";
import type { Job } from "./yielding.ts";

export interface XmlNode {
  tag: string;
  attrib: Record<string, string>;
  text: string | null;
  tail: string | null;
  children: XmlNode[];
}

export class XmlSyntaxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlSyntaxError";
  }
}

const XML_NS = "http://www.w3.org/XML/1998/namespace";
const BAD_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;
const ENTITY_RE = /&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z_][\w.\-]*);|&/g;
const NAME_RE = /[^\s/>]+/y;
const ATTR_NAME_RE = /[^\s=/>]+/y;

function isWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x0a || code === 0x09 || code === 0x0d;
}

function decodeEntities(text: string): string {
  if (text.indexOf("&") < 0) return text;
  return text.replace(ENTITY_RE, (_match, name: string | undefined) => {
    if (name === undefined) throw new XmlSyntaxError("not well-formed (invalid token)");
    switch (name) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
    }
    if (name.charCodeAt(0) === 0x23) {
      const code = name.charCodeAt(1) === 0x78 ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      const valid =
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0d ||
        (code >= 0x20 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code <= 0x10ffff);
      if (!valid) throw new XmlSyntaxError("reference to invalid character number");
      return String.fromCodePoint(code);
    }
    throw new XmlSyntaxError(`undefined entity &${name};`);
  });
}

interface Frame {
  node: XmlNode;
  rawName: string;
  scope: Map<string, string>;
}

function splitName(raw: string): [string, string] {
  const colon = raw.indexOf(":");
  return colon < 0 ? ["", raw] : [raw.slice(0, colon), raw.slice(colon + 1)];
}

const TAGS_PER_SLICE = 1000;
// 문자열 전처리(줄바꿈 통일 · 금지 문자 검사)를 이 길이씩 나눠서 한다
const CHARS_PER_SLICE = 1 << 18;

// expat처럼 줄바꿈을 \n 으로 통일하고(\r\n · \r → \n) 금지 문자를 찾는다. 큰 입력은 조각마다 양보한다.
function* normalizeLarge(input: string): Generator<string, string, undefined> {
  let src = input;
  if (src.indexOf("\r") >= 0) {
    const parts: string[] = [];
    for (let pos = 0; pos < src.length; ) {
      let end = Math.min(pos + CHARS_PER_SLICE, src.length);
      // \r\n 이 조각 경계에서 갈라지면 \n 이 하나 더 생긴다
      if (end < src.length && src.charCodeAt(end - 1) === 0x0d && src.charCodeAt(end) === 0x0a) end++;
      const piece = src.slice(pos, end);
      parts.push(piece.indexOf("\r") >= 0 ? piece.replace(/\r\n?/g, "\n") : piece);
      pos = end;
      yield "xml:newlines";
    }
    src = parts.join("");
    yield "xml:newlines";
  }
  for (let pos = 0; pos < src.length; pos += CHARS_PER_SLICE) {
    if (BAD_CHAR_RE.test(src.slice(pos, pos + CHARS_PER_SLICE))) throw new XmlSyntaxError("not well-formed (invalid token)");
    yield "xml:check";
  }
  return src;
}

export function parseXml(input: string): XmlNode {
  return runSync(parseXmlJob(input));
}

export function* parseXmlJob(input: string): Job<XmlNode> {
  let src = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (src.length > CHARS_PER_SLICE) {
    src = yield* normalizeLarge(src);
  } else {
    // expat처럼 줄바꿈을 \n 으로 통일한다
    if (src.indexOf("\r") >= 0) src = src.replace(/\r\n?/g, "\n");
    if (BAD_CHAR_RE.test(src)) throw new XmlSyntaxError("not well-formed (invalid token)");
  }

  const n = src.length;
  const stack: Frame[] = [];
  let root: XmlNode | null = null;
  let scope = new Map<string, string>([["xml", XML_NS]]);
  let pos = 0;
  let ticks = 0;

  const addText = (text: string): void => {
    if (text === "") return;
    if (stack.length === 0) {
      if (text.trim() !== "") throw new XmlSyntaxError("junk outside the document element");
      return;
    }
    const top = stack[stack.length - 1].node;
    if (top.children.length === 0) {
      top.text = top.text === null ? text : top.text + text;
    } else {
      const last = top.children[top.children.length - 1];
      last.tail = last.tail === null ? text : last.tail + text;
    }
  };

  while (pos < n) {
    if (++ticks >= TAGS_PER_SLICE) {
      ticks = 0;
      yield "xml:parse";
    }
    const lt = src.indexOf("<", pos);
    if (lt < 0) {
      addText(decodeEntities(src.slice(pos)));
      pos = n;
      break;
    }
    if (lt > pos) addText(decodeEntities(src.slice(pos, lt)));
    const next = src.charCodeAt(lt + 1);

    if (next === 0x21 /* ! */) {
      if (src.startsWith("<!--", lt)) {
        const end = src.indexOf("-->", lt + 4);
        if (end < 0) throw new XmlSyntaxError("unclosed comment");
        pos = end + 3;
      } else if (src.startsWith("<![CDATA[", lt)) {
        const end = src.indexOf("]]>", lt + 9);
        if (end < 0) throw new XmlSyntaxError("unclosed CDATA section");
        if (stack.length === 0) throw new XmlSyntaxError("junk outside the document element");
        addText(src.slice(lt + 9, end));
        pos = end + 3;
      } else if (src.startsWith("<!DOCTYPE", lt)) {
        let i = lt + 9;
        while (i < n && src.charCodeAt(i) !== 0x3e) {
          if (src.charCodeAt(i) === 0x5b /* [ */) {
            const close = src.indexOf("]", i);
            if (close < 0) throw new XmlSyntaxError("unclosed DOCTYPE");
            i = close;
          }
          i++;
        }
        pos = i + 1;
      } else {
        throw new XmlSyntaxError("not well-formed (invalid token)");
      }
      continue;
    }

    if (next === 0x3f /* ? */) {
      const end = src.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlSyntaxError("unclosed processing instruction");
      pos = end + 2;
      continue;
    }

    if (next === 0x2f /* / */) {
      const close = src.indexOf(">", lt + 2);
      if (close < 0) throw new XmlSyntaxError("unclosed token");
      const name = src.slice(lt + 2, close).trim();
      const top = stack[stack.length - 1];
      if (!top || top.rawName !== name) throw new XmlSyntaxError("mismatched tag");
      stack.pop();
      scope = stack.length ? stack[stack.length - 1].scope : new Map([["xml", XML_NS]]);
      pos = close + 1;
      continue;
    }

    // 시작 태그
    NAME_RE.lastIndex = lt + 1;
    const nameMatch = NAME_RE.exec(src);
    if (!nameMatch) throw new XmlSyntaxError("not well-formed (invalid token)");
    const rawName = nameMatch[0];
    let i = lt + 1 + rawName.length;
    const rawAttrs: Array<[string, string]> = [];
    let selfClose = false;
    for (;;) {
      let j = i;
      while (j < n && isWhitespace(src.charCodeAt(j))) j++;
      const ch = src.charCodeAt(j);
      if (ch === 0x3e /* > */) {
        i = j + 1;
        break;
      }
      if (ch === 0x2f /* / */) {
        if (src.charCodeAt(j + 1) !== 0x3e) throw new XmlSyntaxError("not well-formed (invalid token)");
        selfClose = true;
        i = j + 2;
        break;
      }
      if (j === i || j >= n) throw new XmlSyntaxError("not well-formed (invalid token)");
      ATTR_NAME_RE.lastIndex = j;
      const attrName = ATTR_NAME_RE.exec(src);
      if (!attrName) throw new XmlSyntaxError("not well-formed (invalid token)");
      j += attrName[0].length;
      while (j < n && isWhitespace(src.charCodeAt(j))) j++;
      if (src.charCodeAt(j) !== 0x3d /* = */) throw new XmlSyntaxError("not well-formed (invalid token)");
      j++;
      while (j < n && isWhitespace(src.charCodeAt(j))) j++;
      const quote = src.charCodeAt(j);
      if (quote !== 0x22 && quote !== 0x27) throw new XmlSyntaxError("not well-formed (invalid token)");
      const end = src.indexOf(quote === 0x22 ? '"' : "'", j + 1);
      if (end < 0) throw new XmlSyntaxError("unclosed token");
      let value = src.slice(j + 1, end);
      if (value.indexOf("<") >= 0) throw new XmlSyntaxError("not well-formed (invalid token)");
      // 속성 값 정규화: 글자 그대로의 탭·줄바꿈은 공백이 된다 (문자 참조는 그대로 풀린다)
      value = decodeEntities(value.replace(/[\t\n]/g, " "));
      rawAttrs.push([attrName[0], value]);
      i = end + 1;
    }

    if (stack.length === 0 && root !== null) throw new XmlSyntaxError("junk after document element");

    // 이 요소가 새로 선언한 네임스페이스
    let elemScope = scope;
    for (const [name, value] of rawAttrs) {
      if (name === "xmlns" || name.startsWith("xmlns:")) {
        if (elemScope === scope) elemScope = new Map(scope);
        elemScope.set(name === "xmlns" ? "" : name.slice(6), value);
      }
    }

    const [prefix, local] = splitName(rawName);
    let tag = local;
    if (prefix === "") {
      const uri = elemScope.get("");
      if (uri) tag = `{${uri}}${local}`;
    } else {
      const uri = elemScope.get(prefix);
      if (uri === undefined) throw new XmlSyntaxError(`unbound prefix: ${prefix}`);
      tag = `{${uri}}${local}`;
    }

    const attrib: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [name, value] of rawAttrs) {
      if (name === "xmlns" || name.startsWith("xmlns:")) continue;
      const [aprefix, alocal] = splitName(name);
      if (aprefix === "") {
        attrib[alocal] = value;
      } else {
        const uri = elemScope.get(aprefix);
        if (uri === undefined) throw new XmlSyntaxError(`unbound prefix: ${aprefix}`);
        attrib[`{${uri}}${alocal}`] = value;
      }
    }

    const node: XmlNode = { tag, attrib, text: null, tail: null, children: [] };
    if (stack.length > 0) stack[stack.length - 1].node.children.push(node);
    else root = node;
    if (!selfClose) {
      stack.push({ node, rawName, scope: elemScope });
      scope = elemScope;
    }
    pos = i;
  }

  if (stack.length > 0) throw new XmlSyntaxError("no element found: unclosed element");
  if (root === null) throw new XmlSyntaxError("no element found");
  return root;
}

// 바이트 → 문자열 (BOM과 XML 선언의 encoding을 본다)
// 어느 디코더로 어디서부터 읽을지: 첫 바이트(BOM)와 XML 선언을 본다
function pickDecoder(bytes: Uint8Array): { decoder: TextDecoder; start: number } {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { decoder: new TextDecoder("utf-16le"), start: 2 };
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { decoder: new TextDecoder("utf-16be"), start: 2 };
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const declared = /^\s*<\?xml[^>]*?encoding\s*=\s*["']([^"']+)["']/.exec(head);
  if (declared) {
    const label = declared[1].toLowerCase();
    if (label !== "utf-8" && label !== "utf8") {
      try {
        return { decoder: new TextDecoder(label), start: 0 };
      } catch {
        // 알 수 없는 인코딩 이름은 UTF-8로 읽는다
      }
    }
  }
  return { decoder: new TextDecoder("utf-8"), start: 0 };
}

export function decodeXmlBytes(bytes: Uint8Array): string {
  const { decoder, start } = pickDecoder(bytes);
  return decoder.decode(start === 0 ? bytes : bytes.subarray(start));
}

// 큰 입력은 조각으로 나눠 디코딩한다(stream 모드는 조각 경계에 걸친 글자를 이어 주므로 한 번에 푼 것과 같다)
const DECODE_SLICE_BYTES = 1 << 19;

export function* decodeXmlBytesJob(bytes: Uint8Array): Generator<string, string, undefined> {
  const { decoder, start } = pickDecoder(bytes);
  const data = start === 0 ? bytes : bytes.subarray(start);
  if (data.length <= 2 * DECODE_SLICE_BYTES) return decoder.decode(data);
  let text = "";
  for (let pos = 0; pos < data.length; pos += DECODE_SLICE_BYTES) {
    const end = Math.min(pos + DECODE_SLICE_BYTES, data.length);
    text += decoder.decode(data.subarray(pos, end), { stream: end < data.length });
    yield "xml:decode";
  }
  return text;
}

export function parseXmlBytes(bytes: Uint8Array): XmlNode {
  return parseXml(decodeXmlBytes(bytes));
}

export function* parseXmlBytesJob(bytes: Uint8Array): Job<XmlNode> {
  return yield* parseXmlJob(yield* decodeXmlBytesJob(bytes));
}

export function nsTag(uri: string, local: string): string {
  return `{${uri}}${local}`;
}

// "{uri}local" → "local"
export function localName(tag: string): string {
  const close = tag.indexOf("}");
  return close < 0 ? tag : tag.slice(close + 1);
}

export function childrenWithTag(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((child) => child.tag === tag);
}

export function firstChild(node: XmlNode, tag: string): XmlNode | null {
  for (const child of node.children) if (child.tag === tag) return child;
  return null;
}

// ElementTree의 findtext: 자식이 없으면 null, 있는데 글자가 없으면 ""
export function findText(node: XmlNode, tag: string): string | null {
  const child = firstChild(node, tag);
  return child === null ? null : (child.text ?? "");
}
