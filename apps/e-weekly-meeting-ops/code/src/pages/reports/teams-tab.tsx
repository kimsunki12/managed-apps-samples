import { useMemo, useState } from "react";
import clsx from "clsx";
import { OrgDot, Person, StatusLozenge } from "@/components/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { DIVISIONS, ORG, divOf, type Division, type TeamReport } from "@/lib/mock";
import { AgendaChip, Btn } from "./shared";
import { DEADLINE, isLate } from "./utils";

export type DivFilter = Division | "전체";

interface Props {
  reports: TeamReport[];
  filter: DivFilter;
  onFilter: (f: DivFilter) => void;
  reminded: Set<string>;
  onRemind: (teams: string[]) => void;
}

export function TeamsTab({ reports, filter, onFilter, reminded, onRemind }: Props) {
  const [agendaOnly, setAgendaOnly] = useState(false);
  const rows = useMemo(
    () => reports.filter((r) => (filter === "전체" || ORG[filter].includes(r.team)) && (!agendaOnly || r.toAgenda)),
    [reports, filter, agendaOnly],
  );
  const chips: { value: DivFilter; n: number }[] = [
    { value: "전체", n: reports.length },
    ...DIVISIONS.map((d) => ({ value: d, n: reports.filter((r) => ORG[d].includes(r.team)).length })),
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-ctl border border-line bg-sunken p-0.5" role="tablist" aria-label="본부 필터">
          {chips.map((c) => {
            const on = c.value === filter;
            return (
              <button
                key={c.value}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => onFilter(c.value)}
                className={clsx(
                  "inline-flex h-7 items-center gap-1.5 rounded-[calc(var(--r-ctl)-2px)] px-2.5 text-body font-medium transition-colors",
                  on ? "bg-surface text-fg shadow-raised" : "text-fg-muted hover:text-fg",
                )}
              >
                {c.value}
                <span className="tabular text-caption text-fg-faint">{c.n}</span>
              </button>
            );
          })}
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2 text-body text-fg-subtle">
          <Checkbox checked={agendaOnly} onCheckedChange={(v) => setAgendaOnly(v === true)} />
          회의 안건 요청만
        </label>
        <span className="ml-auto tabular text-caption text-fg-muted">{rows.length}개 팀 · 마감 {DEADLINE}</span>
      </div>

      <section className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1080px] table-fixed border-collapse text-left text-body">
            <colgroup>
              <col className="w-[128px]" />
              <col className="w-[120px]" />
              <col className="w-[84px]" />
              <col />
              <col />
              <col />
              <col className="w-[124px]" />
              <col className="w-[104px]" />
            </colgroup>
            <thead>
              <tr className="h-9 border-b border-line bg-sunken/60">
                {["팀", "본부", "상태", "실적", "이슈·리스크", "다음 주 계획", "작성자", "제출 시각"].map((h) => (
                  <th key={h} scope="col" className="px-3 text-caption font-semibold text-fg-muted">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => <Row key={r.team} r={r} reminded={reminded.has(r.team)} onRemind={() => onRemind([r.team])} />)}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-3 py-10 text-center text-body text-fg-muted">조건에 맞는 팀 보고가 없습니다.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

const cell = "px-3 py-2.5 align-top leading-relaxed break-keep";

function Row({ r, reminded, onRemind }: { r: TeamReport; reminded: boolean; onRemind: () => void }) {
  const missing = r.status === "미제출";
  const late = isLate(r.submitted);
  return (
    <tr className={clsx("h-row border-b border-hairline last:border-b-0 hover:bg-hover", missing && "bg-sunken/40")}>
      <td className={cell}>
        <div className={clsx("font-semibold", missing ? "text-fg-muted" : "text-fg")}>{r.team}</div>
        {r.toAgenda && <AgendaChip className="mt-1" />}
      </td>
      <td className={cell}><OrgDot team={r.team} showDiv /></td>
      <td className={cell}><StatusLozenge status={r.status} /></td>
      {missing ? (
        <td colSpan={3} className={clsx(cell, "text-fg-muted")}>
          <span>미제출 · {divOf(r.team)} 취합에서 제외됨 (마감 {DEADLINE} 경과)</span>
          <span className="mx-2 text-fg-faint">·</span>
          {reminded ? (
            <span className="text-caption text-fg-faint">리마인드 보냄</span>
          ) : (
            <Btn variant="link" onClick={onRemind}>리마인드</Btn>
          )}
        </td>
      ) : (
        <>
          <td className={clsx(cell, "text-fg")}>{r.done}</td>
          <td className={clsx(cell, r.risk ? "text-fg" : "text-fg-faint")}>{r.risk || "—"}</td>
          <td className={clsx(cell, "text-fg-subtle")}>{r.next}</td>
        </>
      )}
      <td className={clsx(cell, missing && "opacity-60")}><Person name={r.author} size={20} /></td>
      <td className={cell}>
        {r.submitted ? (
          <div>
            <div className="tabular text-fg-subtle">{r.submitted}</div>
            {late && <div className="text-caption font-medium text-st-late-fg">마감 후 제출</div>}
          </div>
        ) : (
          <span className="text-fg-faint">—</span>
        )}
      </td>
    </tr>
  );
}
