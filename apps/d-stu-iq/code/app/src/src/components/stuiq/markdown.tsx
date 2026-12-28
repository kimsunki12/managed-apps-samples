/**
 * 아주 좁은 마크다운 렌더러.
 *
 * `react-markdown` 을 넣지 않은 이유는 두 가지다. 하나는 코드 앱의 보안
 * 정책이 빡빡해 바깥에서 들어오는 것을 늘리고 싶지 않다는 것, 다른 하나는
 * agent 가 쓰는 글의 모양이 정해져 있어 이만큼이면 충분하다는 것이다.
 *
 * 다루는 것 — 제목(#) · 목록(- 1.) · 인용(>) · 코드덩이(```) · 표
 *            · 굵게(**) · 코드(`) · 구분선(---)
 *
 * 링크는 일부러 빼 두었다. agent 가 낸 주소를 그대로 눌리게 하면
 * 엉뚱한 곳으로 갈 수 있다. 주소는 글자 그대로 보여 준다.
 */
import { useMemo, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** `**굵게**` 와 `` `코드` `` 만 처리한다. */
function Inline({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: { t: "text" | "b" | "code"; v: string }[] = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    for (const m of text.matchAll(re)) {
      const i = m.index ?? 0;
      if (i > last) out.push({ t: "text", v: text.slice(last, i) });
      const s = m[0];
      if (s.startsWith("**")) out.push({ t: "b", v: s.slice(2, -2) });
      else out.push({ t: "code", v: s.slice(1, -1) });
      last = i + s.length;
    }
    if (last < text.length) out.push({ t: "text", v: text.slice(last) });
    return out;
  }, [text]);

  return (
    <>
      {parts.map((p, i) =>
        p.t === "b" ? (
          <b key={i} className="font-semibold text-foreground">
            {p.v}
          </b>
        ) : p.t === "code" ? (
          <code
            key={i}
            className="rounded bg-background/70 px-1 py-0.5 font-mono text-[0.86em]"
          >
            {p.v}
          </code>
        ) : (
          <span key={i}>{p.v}</span>
        ),
      )}
    </>
  );
}

/** `| a | b |` 를 표로. 두 번째 줄(`|---|`)은 버린다. */
function Table({ rows }: { rows: string[] }) {
  const cells = rows
    .filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r))
    .map((r) =>
      r
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((c) => c.trim()),
    );
  if (!cells.length) return null;
  const [head, ...body] = cells;
  return (
    <div className="my-2 overflow-x-auto">
      <table className="w-full border-collapse text-[0.92em]">
        <thead>
          <tr>
            {head.map((c, i) => (
              <th
                key={i}
                className="border-b border-border/60 px-2 py-1 text-left font-semibold"
              >
                <Inline text={c} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className="border-b border-border/30 px-2 py-1 align-top">
                  <Inline text={c} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Block =
  | { k: "h"; level: number; v: string }
  | { k: "p"; v: string }
  | { k: "ul"; items: string[] }
  | { k: "ol"; items: string[] }
  | { k: "quote"; v: string }
  | { k: "pre"; v: string }
  | { k: "table"; rows: string[] }
  | { k: "hr" };

function parse(md: string): Block[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;

  const flushRun = <T extends "ul" | "ol">(kind: T, re: RegExp) => {
    const items: string[] = [];
    while (i < lines.length && re.test(lines[i])) {
      items.push(lines[i].replace(re, ""));
      i++;
      // 이어지는 들여쓴 줄은 같은 항목으로 본다
      while (i < lines.length && /^\s{2,}\S/.test(lines[i])) {
        items[items.length - 1] += " " + lines[i].trim();
        i++;
      }
    }
    out.push({ k: kind, items } as Block);
  };

  while (i < lines.length) {
    const ln = lines[i];

    if (!ln.trim()) {
      i++;
      continue;
    }
    if (ln.startsWith("```")) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      out.push({ k: "pre", v: buf.join("\n") });
      continue;
    }
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(ln)) {
      out.push({ k: "hr" });
      i++;
      continue;
    }
    const h = ln.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      out.push({ k: "h", level: h[1].length, v: h[2] });
      i++;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(ln)) {
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      out.push({ k: "table", rows });
      continue;
    }
    if (/^\s*[-*+]\s+/.test(ln)) {
      flushRun("ul", /^\s*[-*+]\s+/);
      continue;
    }
    if (/^\s*\d+[.)]\s+/.test(ln)) {
      flushRun("ol", /^\s*\d+[.)]\s+/);
      continue;
    }
    if (/^\s*>\s?/.test(ln)) {
      const buf: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]))
        buf.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push({ k: "quote", v: buf.join("\n") });
      continue;
    }
    // 그 밖은 문단. 빈 줄이 나올 때까지 이어 붙인다.
    const buf: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6}\s|```|\s*[-*+]\s|\s*\d+[.)]\s|\s*>|\s*\|)/.test(lines[i])
    ) {
      buf.push(lines[i++]);
    }
    if (buf.length) out.push({ k: "p", v: buf.join("\n") });
    else i++;
  }
  return out;
}

const H = ["text-[1.05em]", "text-[1.02em]", "text-[1em]", "text-[1em]"];

export function Markdown({ text, className }: { text: string; className?: string }) {
  const blocks = useMemo(() => parse(text), [text]);

  return (
    <div className={cn("space-y-2.5 leading-[1.75]", className)}>
      {blocks.map((b, i): ReactNode => {
        switch (b.k) {
          case "h":
            return (
              <div
                key={i}
                className={cn(
                  "font-semibold text-foreground",
                  H[Math.min(b.level, H.length) - 1],
                  i > 0 && "pt-1.5",
                )}
              >
                <Inline text={b.v} />
              </div>
            );
          case "ul":
            return (
              <ul key={i} className="ml-1 space-y-1.5">
                {b.items.map((it, j) => (
                  <li key={j} className="flex gap-2">
                    <span className="mt-[0.6em] size-1 shrink-0 rounded-full bg-muted-foreground/60" />
                    <span className="min-w-0 flex-1">
                      <Inline text={it} />
                    </span>
                  </li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={i} className="ml-1 space-y-1.5">
                {b.items.map((it, j) => (
                  <li key={j} className="flex gap-2">
                    <span className="shrink-0 tabular-nums text-muted-foreground">
                      {j + 1}.
                    </span>
                    <span className="min-w-0 flex-1">
                      <Inline text={it} />
                    </span>
                  </li>
                ))}
              </ol>
            );
          case "quote":
            return (
              <blockquote
                key={i}
                className="border-l-2 border-border pl-3 text-muted-foreground"
              >
                <Inline text={b.v} />
              </blockquote>
            );
          case "pre":
            return (
              <pre
                key={i}
                className="overflow-x-auto rounded-lg bg-background/70 p-2.5 font-mono text-[0.84em] leading-snug"
              >
                {b.v}
              </pre>
            );
          case "table":
            return <Table key={i} rows={b.rows} />;
          case "hr":
            return <hr key={i} className="border-border/50" />;
          default:
            return (
              <p key={i} className="whitespace-pre-wrap">
                <Inline text={b.v} />
              </p>
            );
        }
      })}
    </div>
  );
}
