// 기준정보 업로드 화면 공통 부품: 검사 목록, 극장 이름 확인, 저장 단계, 미리보기 표
import { useState } from "react";
import type { Theater } from "../types";
import type { Check, Level } from "../lib/upload/checks";
import { LEVEL_LABEL } from "../lib/upload/checks";
import type { SiteMatcher } from "../lib/upload/normalize";
import type { CsvVal } from "../lib/upload/csv";
import { aliasOwner, newSiteName, STEP_TEXT, STEPS, type SaveState, type SiteFix, type StepKey, type TheaterRef } from "../data/master";
import { Pick } from "../ui/Pick";
import "./master.css";

export const fmtN = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString());

/** 데모 모드이거나 SharePoint 극장 목록을 못 읽었을 때 앱 극장 목록으로 대신 */
export const refsFromApp = (ts: Theater[]): TheaterRef[] =>
  ts.map((t, i) => ({ id: t.id ?? -(i + 1), code: t.code, name: t.name, op: t.op, aliases: [], aliasText: "", fabrikamNo: "", seats: t.seats }));
const LEVEL_ORDER: Level[] = ["error", "confirm", "warn"];
const LEVEL_TAG: Record<Level, string> = { error: "t-red", confirm: "t-amb", warn: "t-gray" };

/** 엑셀 열 글자 → 0부터 시작하는 번호 */
export function colIndex(letter: string): number {
  let n = 0;
  for (const ch of letter.trim().toUpperCase()) {
    const c = ch.charCodeAt(0) - 64;
    if (c < 1 || c > 26) return -1;
    n = n * 26 + c;
  }
  return n - 1;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** 검사 결과 (오류 → 확인 필요 → 경고). [모두 보기] 는 펼쳐 보기 + 복사 (앱 CSP 때문에 파일 받기 대신) */
export function CheckList({ checks, hide = [] }: { checks: Check[]; hide?: string[] }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState("");
  const list = checks.filter((c) => !hide.includes(c.code)).sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level));
  if (!list.length) return <p className="desc" style={{ margin: 0 }}>걸린 검사가 없습니다</p>;
  return (
    <div>
      {list.map((c, i) => {
        const k = `${c.code}-${i}`;
        const all = c.items ?? c.examples;
        return (
          <div key={k} className={`mu-check ${c.level}`}>
            <div className="hd">
              <span className={`tag ${LEVEL_TAG[c.level]}`}>{LEVEL_LABEL[c.level]}</span>
              <b>{c.msg}</b>
              {all.length > 0 && <small style={{ color: "var(--mute)" }}>{fmtN(c.count)}건 · {c.code}</small>}
              {all.length > c.examples.length && (
                <a className="lnk" style={{ marginLeft: "auto" }} onClick={() => setOpen((o) => ({ ...o, [k]: !o[k] }))}>{open[k] ? "접기" : `모두 보기 (${all.length})`}</a>
              )}
              {all.length > 0 && (
                <a className="lnk" style={all.length > c.examples.length ? undefined : { marginLeft: "auto" }}
                  onClick={async () => setCopied((await copyText(all.join("\n"))) ? k : `${k}!`)}>
                  {copied === k ? "복사됨" : copied === `${k}!` ? "복사 안 됨" : "복사"}
                </a>
              )}
            </div>
            {open[k] ? <div className="all">{all.join("\n")}</div> : c.examples.length > 0 && <div className="ex">{c.examples.join(" · ")}{all.length > c.examples.length ? " …" : ""}</div>}
            {c.fix && <div className="fix">{c.fix}</div>}
          </div>
        );
      })}
    </div>
  );
}

/** 극장 이름 확인에서 고른 처리가 저장을 막는지 (같은 이름 극장이 이미 있음 등) */
export function fixProblem(raw: string, fix: SiteFix | undefined, theaters: TheaterRef[]): string {
  if (!fix) return "처리 방법을 골라 주세요";
  if (fix.how === "new") {
    const n = newSiteName(raw);
    const dup = theaters.find((t) => t.name === n);
    return dup ? `이미 '${dup.name}'(${dup.code}) 극장이 있습니다. '기존 극장에 연결'을 골라 주세요` : "";
  }
  if (fix.how === "link") {
    if (!fix.id) return "연결할 극장을 골라 주세요";
    if (fix.remember) {
      const own = aliasOwner(theaters, raw, fix.id);
      if (own) return `'${raw}' 는 이미 '${own.name}' 의 이름·별칭입니다`;
    }
  }
  return "";
}

/** 앱 극장 목록과 안 맞는 이름 처리 (기준정보 설계안 5.1). allowNew = 운영계획·실적만 새 극장 추가 가능 */
export function SiteFixTable({ names, match, theaters, fixes, onChange, allowNew, newCodes }: {
  names: string[]; match: SiteMatcher; theaters: TheaterRef[]; fixes: Record<string, SiteFix>;
  onChange: (name: string, fix: SiteFix) => void; allowNew: boolean; newCodes: Record<string, string>;
}) {
  if (!names.length) return <p className="desc" style={{ margin: 0 }}>모든 극장 이름이 앱 극장 목록과 맞습니다</p>;
  const options = theaters.map((t) => ({ value: String(t.id), label: t.name, meta: `${t.code}${t.op ? ` · 경품운영 ${t.op}` : ""}` }));
  return (
    <div className="pv-tbl mu-fix" style={{ flex: "none" }}>
      <table>
        <thead><tr><th>파일의 이름</th><th>처리</th></tr></thead>
        <tbody>
          {names.map((raw) => {
            const f = fixes[raw];
            const near = match(raw).near;
            const bad = f ? fixProblem(raw, f, theaters) : "";
            const linkTo = (id: number, remember = true) => onChange(raw, { how: "link", id, remember });
            return (
              <tr key={raw}>
                <td className="nm" style={{ width: 200 }}>
                  {raw}
                  {near.length > 0 && <span className="near">비슷한 극장: {near.map((t) => t.name).join(", ")}</span>}
                </td>
                <td>
                  {allowNew && (
                    <label className="opt">
                      <input type="radio" checked={f?.how === "new"} onChange={() => onChange(raw, { how: "new" })} />
                      새 극장으로 추가 <small className="mute">이름 '{newSiteName(raw)}' · 코드 {newCodes[raw] ?? "—"} · 경품운영 X (배분 후보 아님)</small>
                    </label>
                  )}
                  <div className="opt">
                    <input type="radio" checked={f?.how === "link"} onChange={() => linkTo(near[0] && "id" in near[0] ? (near[0] as TheaterRef).id : 0)} />
                    기존 극장에 연결
                    {f?.how === "link" && (
                      <>
                        <Pick value={f.id ? String(f.id) : ""} onChange={(v) => linkTo(Number(v), f.remember)} options={options} placeholder="극장 선택" />
                        <label className="opt" style={{ margin: 0 }}>
                          <input type="checkbox" className="ck" checked={f.remember} onChange={(e) => linkTo(f.id, e.target.checked)} />
                          다음부터 이 이름을 별칭으로 기억
                        </label>
                      </>
                    )}
                  </div>
                  <label className="opt">
                    <input type="radio" checked={f?.how === "skip"} onChange={() => onChange(raw, { how: "skip" })} />
                    이번엔 빼기 <small className="mute">이 극장 행은 저장하지 않음</small>
                  </label>
                  {!f && <span className="bad">처리 방법을 골라 주세요</span>}
                  {bad && <span className="bad">{bad}</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** 저장 단계 표시 (6.5). 실패하면 그 단계부터 다시 시도 */
export function SaveSteps({ state, running, skip = [] }: { state: SaveState; running: boolean; skip?: StepKey[] }) {
  const next = STEPS.find((k) => !state.done.includes(k) && !skip.includes(k));
  return (
    <ul className="mu-steps">
      {STEPS.filter((k) => !skip.includes(k)).map((k) => {
        const done = state.done.includes(k);
        const fail = state.failed?.step === k;
        const cur = running && k === next;
        return (
          <li key={k} className={done ? "done" : fail ? "fail" : ""}>
            <i>{done ? "✓" : fail ? "✕" : cur ? "…" : "·"}</i>
            <span>{STEP_TEXT[k]}{fail && <small> — {state.failed!.msg}</small>}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** 정리 결과 앞부분 미리보기 */
export function RowsTable({ head, rows, limit = 30, total }: { head: string[]; rows: CsvVal[][]; limit?: number; total?: number }) {
  return (
    <>
      <div className="pv-tbl" style={{ flex: "none", maxHeight: 420 }}>
        <table>
          <thead><tr>{head.map((h) => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>
            {rows.slice(0, limit).map((r, i) => (
              <tr key={i}>{r.map((v, j) => <td key={j} className={typeof v === "number" ? "r" : ""}>{v == null || v === "" ? <span className="mute">—</span> : String(v)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="desc" style={{ margin: "6px 0 0" }}>{fmtN(total ?? rows.length)}행 중 앞 {fmtN(Math.min(limit, rows.length))}행</p>
    </>
  );
}

export function Bar({ done, total }: { done: number; total: number }) {
  return <div className="mu-bar"><i style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} /></div>;
}
