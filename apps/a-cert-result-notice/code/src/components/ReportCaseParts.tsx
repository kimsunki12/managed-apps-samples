// 결과지 01-③ · 01-④의 Case별 조각 (Contoso 11/9 시트 1-3). ResultReport.tsx는 자리만 잡고, Case에 따라 달라지는 모양은 여기서 그린다.
// 화면과 PDF(html-to-image 캡처)가 같은 마크업을 쓴다. PDF는 svg가 둘 이상이면 실패하므로 점선 원 · 배지 · 빗금은 모두 CSS로 그린다
import { Fragment, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import type { CompetencyLevel } from "../domain/certRules";
import { competencyColumnOf, type CompetencyMarks, type RuleNote, type TrendPoint } from "../domain/reportCaseView";
import { fieldBreakGroups, phraseChunks, sentenceUnits } from "../domain/reportLayout";
import { fitTrendField, fitTrendGrades } from "./trendFieldFit";
import { fitTrendFlag, fitTrendFlags } from "./trendFlagFit";

/** 회색 사선 빗금 막 (역량평가 미대상자, Case C). 부모가 기준 상자(position)여야 하고 overflow:hidden으로 모서리를 자른다 */
export const HatchVeil = () => <span className="rr-comp-veil" aria-hidden="true" />;

/** 01-③ 카드 위 태그: 금색 「{연도}년 역량평가 반영」 · 남색 「멀티스킬 +1」 · 회색 「멀티스킬 미취득 · 불인정」. 미대상자는 반영 태그에 빗금을 덮는다 */
export function TrendTag({ t, hatched }: { t: TrendPoint; hatched: boolean }) {
  if (!t.tag) return null;
  const veiled = hatched && t.tone === "reflected";
  return <TrendFlag text={t.tag} className={`rr-trend-flag${t.tone && t.tone !== "reflected" ? ` ${t.tone}` : ""}${veiled ? " hatched" : ""}`} veiled={veiled} />;
}

/** 알약이 자기 카드보다 넓으면 trendFlagFit이 여백 · 글자를 줄여 카드 안에 넣는다(J102). 글꼴을 읽은 뒤 · 카드 폭이 바뀌면 다시 잰다 */
function TrendFlag({ text, className, veiled }: { text: string; className: string; veiled: boolean }) {
  const ref = useRef<HTMLElement>(null);
  useCardFit(ref, (flag) => { if (!fitTrendRow(flag)) fitTrendFlag(flag); }, [text, className]);
  return <em ref={ref} className={className}>{text}{veiled && <HatchVeil />}</em>;
}

/** 한 추이 줄을 PDF(renderReportPdf)와 같은 순서로 맞춘다: 알약(카드를 넓히거나 줄을 바꿀 수 있다) → 분야명(J103) → 등급(J103 보완) */
function fitTrendRow(el: HTMLElement): boolean {
  const trend = el.closest<HTMLElement>(".rr-trend");
  if (!trend) return false;
  fitTrendFlags(trend);
  fitTrendField(trend);
  fitTrendGrades(trend);
  return true;
}

/** 01-③ 카드 안 글을 맞추는 함수를 처음 · 글꼴을 읽은 뒤 · 카드 폭이 바뀔 때 부른다 (J102 알약 · J103 분야명) */
function useCardFit(ref: RefObject<HTMLElement | null>, run: (el: HTMLElement) => void, deps: readonly unknown[]) {
  useLayoutEffect(() => {
    const el = ref.current;
    const col = el?.closest<HTMLElement>(".rr-trend-col");
    if (!el) return;
    const fit = () => { run(el); };
    fit();
    let live = true;
    const fonts = el.ownerDocument.fonts;
    void fonts?.ready.then(() => { if (live) fit(); });
    fonts?.addEventListener("loadingdone", fit);
    let width = col?.getBoundingClientRect().width;
    let frame = 0;
    const resize = col && typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const next = col.getBoundingClientRect().width;
      if (next === width) return;
      width = next;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    }) : undefined;
    if (col) resize?.observe(col);
    return () => {
      live = false;
      fonts?.removeEventListener("loadingdone", fit);
      resize?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, deps);
}

/** 긴 기술분야명을 칸 폭 안에서 줄바꿈한다 (Contoso 11/16 L-1 · L-2). 괄호 앞 덩어리(.rr-fb)가 먼저 줄을 바꾸고,
 *  덩어리가 칸보다 넓을 때 그 안에서 「/」 뒤로도 나눈다. 칸에 다 들어가는 짧은 이름은 지금처럼 한 줄이다 */
export function FieldBreak({ text }: { text: string }) {
  return (
    <>
      {fieldBreakGroups(text).map((pieces, g) => (
        <Fragment key={g}>
          {g > 0 && <wbr />}
          <span className="rr-fb">{pieces.map((piece, i) => <Fragment key={i}>{i > 0 && <wbr />}<span>{piece}</span></Fragment>)}</span>
        </Fragment>
      ))}
    </>
  );
}

function trendFieldBody(label: string, ghost: boolean, ref?: RefObject<HTMLElement | null>) {
  const parts = label.split(" · ");
  return (
    <i ref={ref} className={`rr-trend-field${parts.length > 1 ? " pair" : ""}${ghost ? " ghost" : ""}`} aria-hidden={ghost || undefined}>
      {parts.map((part, i) => <span key={i}><FieldBreak text={part} />{i < parts.length - 1 ? "\u00a0·" : ""}</span>)}
    </i>
  );
}

/** 01-③ 카드의 분야 줄. 「주 기술분야 · DS」처럼 둘로 나뉜 이름은 「·」 뒤에서 줄을 바꾸고, 긴 분야명은 괄호 앞, 그래도 넓으면 괄호 안 「/」 뒤에서 바꾼다(L-2).
 *  가장 긴 조각도 카드보다 넓으면 trendFieldFit이 그 줄의 카드 글자를 함께 줄인다(J103).
 *  옆 카드의 이름이 다르면 그 이름을 보이지 않게 겹쳐 두어(ghost) 두 카드의 분야 줄 높이가 같아지고, 등급 · 점수 · 막대 높이가 맞는다 */
export function TrendField({ label, labels = [] }: { label: string | null; labels?: readonly (string | null)[] }) {
  const ref = useRef<HTMLElement>(null);
  const others = [...new Set(labels.filter((other): other is string => !!other && other !== label))];
  useCardFit(ref, (field) => { fitTrendRow(field); }, [label, others.join("\n")]);
  if (!label) return null;
  if (!others.length) return trendFieldBody(label, false, ref);
  return <div ref={ref as RefObject<HTMLDivElement | null>} className="rr-trend-fields">{trendFieldBody(label, false)}{others.map((other) => <Fragment key={other}>{trendFieldBody(other, true)}</Fragment>)}</div>;
}

/** 01-④ 표 칸의 class. head = 척도 머리칸, off = 회색 줄, tech = 기술전문성 줄. 반영 칸은 금색, B1-1의 기본 칸은 연회색 */
export function compCellClass(marks: CompetencyMarks, level: CompetencyLevel, row: "head" | "off" | "tech"): string {
  const column = competencyColumnOf(marks, level);
  if (column === "final") return row === "off" ? "col" : "hit";
  return column === "base" ? "base" : "";
}

/** 기술전문성 줄 칸 내용: 반영 칸 ●(멀티스킬 가점이면 남색 「+1」 배지), B1-1 기본 칸은 점선 원과 → */
export function CompetencyMark({ marks, level }: { marks: CompetencyMarks; level: CompetencyLevel }) {
  const column = competencyColumnOf(marks, level);
  if (column === "final") return <>●{marks.plus && <em className="rr-comp-plus">+1</em>}</>;
  if (column === "base") return <><i className="rr-comp-ghost" aria-hidden="true" />→</>;
  return null;
}

/** 문장이 아닌 한 줄 글을 구(phrase) 단위로 그린다 (Contoso 고객 담당자 2026-11-20, J100). 덩어리(.rr-phrase)가 남은 자리에 안 들어가면 통째로
 *  다음 줄로 가고, 덩어리가 칸보다 넓을 때만 그 안에서 분야명 앞 · 빈칸 · 분야명 괄호 앞(L-2) 자리에서 나눈다. 글자는 원문 그대로다 */
export function PhraseText({ text, keep, fields }: { text: string; keep?: readonly string[]; fields?: readonly string[] }) {
  return (
    <>
      {phraseChunks(text, { keep, fields }).map((pieces, c) => (
        <Fragment key={c}>
          {c > 0 && " "}
          <span className="rr-phrase">
            {pieces.map((piece, i) => {
              if (piece.field) return <Fragment key={i}>{i > 0 && <wbr />}<span className="rr-phrase"><FieldBreak text={piece.text} /></span></Fragment>;
              const [, lead, core, trail] = /^(\s*)(.*?)(\s*)$/.exec(piece.text)!;
              return <Fragment key={i}>{lead}<span className="rr-nowrap">{core}</span>{trail}</Fragment>;
            })}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** 글 조각. strong이면 그 class의 굵은 글씨로 그린다 (성장 가이드 「**…**」 · 안내 상자 강조) */
export interface TextRun { text: string; strong?: string }

/** 빈칸 · 괄호가 없는 낱말(한글 · 영문 · 숫자와 마침표 · 쉼표 등)은 keep-all만으로 끊기지 않아 그대로 둔다 */
const PLAIN_WORD = /^[\p{L}\p{N}.,!?%:;'"’”]+$/u;

function runSlices(runs: readonly TextRun[], start: number, end: number): TextRun[] {
  const out: TextRun[] = [];
  let at = 0;
  for (const run of runs) {
    const from = Math.max(start, at), to = Math.min(end, at + run.text.length);
    if (from < to) out.push({ text: run.text.slice(from - at, to - at), strong: run.strong });
    at += run.text.length;
  }
  return out;
}

const runNodes = (parts: readonly TextRun[]) =>
  parts.map((p, i) => (p.strong !== undefined ? <strong key={i} className={p.strong || undefined}>{p.text}</strong> : <Fragment key={i}>{p.text}</Fragment>));

/** 낱말 하나: 그대로(PLAIN_WORD) · 통째로(.rr-nowrap) · 칸보다 넓을 때만 「(」 앞 · 「/」 뒤에서 나누는 FieldBreak(J93 L-1 · L-2) */
function wordNode(parts: TextRun[], key: number) {
  const text = parts.map((p) => p.text).join("");
  if (parts.length === 1 && PLAIN_WORD.test(text)) return <Fragment key={key}>{runNodes(parts)}</Fragment>;
  if (parts.length === 1 && /.[(/]|\/./.test(text)) {
    const field = <FieldBreak text={text} />;
    return parts[0].strong !== undefined ? <strong key={key} className={parts[0].strong || undefined}>{field}</strong> : <Fragment key={key}>{field}</Fragment>;
  }
  return <span key={key} className="rr-nowrap">{runNodes(parts)}</span>;
}

/**
 * 문장을 낱말 · 구 단위로 그린다 (Contoso 고객 담당자 2026-11-20 17:52, J101). 줄은 단위 사이 빈칸에서만 바뀐다.
 * 낱말은 두 줄로 잘리지 않고, 구(sentenceUnits)는 .rr-phrase 덩어리로 남은 자리에 안 들어가면 통째로 다음 줄로 간다.
 * 덩어리가 칸보다 넓을 때만 그 안의 빈칸 · 「(」 앞 · 「/」 뒤에서 나눈다. 글자는 원문 그대로다
 */
export function SentenceText({ text, runs, fields }: { text?: string; runs?: readonly TextRun[]; fields?: readonly string[] }) {
  const all = runs ?? [{ text: text ?? "" }];
  const full = all.map((r) => r.text).join("");
  const units = sentenceUnits(full, fields);
  const nodes: ReactNode[] = [];
  let at = 0;
  units.forEach(([s, e], u) => {
    if (s > at) nodes.push(<Fragment key={`g${u}`}>{runNodes(runSlices(all, at, s))}</Fragment>);
    const words = [...full.slice(s, e).matchAll(/\S+/g)].map((m) => [s + m.index!, s + m.index! + m[0].length] as const);
    const inner: ReactNode[] = [];
    words.forEach(([a, b], w) => {
      if (w > 0) inner.push(<Fragment key={`s${w}`}>{runNodes(runSlices(all, words[w - 1][1], a))}</Fragment>);
      inner.push(wordNode(runSlices(all, a, b), w));
    });
    const single = words.length === 1 && !/.[(/]|\/./.test(full.slice(s, e));
    nodes.push(single ? <Fragment key={u}>{inner}</Fragment> : <span key={u} className="rr-phrase">{inner}</span>);
    at = e;
  });
  if (at < full.length) nodes.push(<Fragment key="tail">{runNodes(runSlices(all, at, full.length))}</Fragment>);
  return <>{nodes}</>;
}

/** 우측 패널 아래 상자: 남색(멀티스킬 가점) · 회색(가점 없음 · 불인정). 문장이 아닌 줄은 구 단위로 줄을 바꾸고(J100),
 *  문장 줄과 강조가 붙은 줄은 낱말 · 구 단위로 줄을 바꾼다(J101). fields = 줄에 나오는 분야명 */
export function RuleNoteBox({ note, fields = [] }: { note: RuleNote; fields?: readonly string[] }) {
  return (
    <p className={`rr-comp-note ${note.tone}`}>
      {note.lines.map((line, i) => (
        <span key={i}>
          {line.emph
            ? <SentenceText runs={[{ text: line.text }, { text: line.emph, strong: "" }]} fields={fields} />
            : /\.$/.test(line.text.trim()) ? <SentenceText text={line.text} fields={fields} /> : <PhraseText text={line.text} fields={fields} />}
        </span>
      ))}
    </p>
  );
}

/** 01-③ · 01-④ 아래 각주. 미대상자는 빗금을 덮는다. 비대상 사유 문구(mark 「※」, Contoso 11/17)는 읽혀야 하므로 빗금을 덮지 않는다 */
export function CompFootnote({ text, hatched, mark = "*", fields }: { text: string; hatched: boolean; mark?: "*" | "※"; fields?: readonly string[] }) {
  const veiled = hatched && mark === "*";
  return <p className={`rr-comp-principle${veiled ? " hatched" : ""}`}>{mark} <SentenceText text={text} fields={fields} />{veiled && <HatchVeil />}</p>;
}
