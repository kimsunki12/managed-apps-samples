import { useState } from "react";
import clsx from "clsx";
import { toast } from "sonner";
import { ArrowUpRight, BellRing, Check, CheckCircle2, ChevronRight, Pencil } from "lucide-react";
import { AiBlock, OrgDot, PersonAvatar, StatusBattery, StatusLozenge } from "@/components/kit";
import { Progress } from "@/components/ui/progress";
import { AI_ROLLUP, DIVISIONS, ORG, type Division, type TeamReport } from "@/lib/mock";
import { AgendaChip, Btn, RichText } from "./shared";
import { DEADLINE, STATUS_ORDER, isLate, worstOf } from "./utils";

interface Props {
  reports: TeamReport[];
  reminded: Set<string>;
  onRemind: (teams: string[]) => void;
  onOpenSource: (d: Division) => void;
}

export function RollupTab({ reports, reminded, onRemind, onOpenSource }: Props) {
  const total = reports.length;
  const submitted = reports.filter((r) => r.status !== "미제출");
  const missing = reports.filter((r) => r.status === "미제출");
  const agenda = reports.filter((r) => r.toAgenda);
  const counts = STATUS_ORDER.map((s) => ({ status: s, n: reports.filter((r) => r.status === s).length }));
  const pct = Math.round((submitted.length / total) * 100);
  const pendingRemind = missing.filter((r) => !reminded.has(r.team));

  return (
    <div className="flex flex-col gap-sect">
      {/* 요약 스트립 */}
      <section className="grid divide-y divide-hairline rounded-card border border-line bg-surface shadow-card md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,1fr)_auto] md:divide-x md:divide-y-0">
        <div className="p-card">
          <div className="text-caption font-medium text-fg-muted">제출 현황</div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="tabular text-metric fw-head tracking-tight text-fg">{submitted.length}</span>
            <span className="tabular text-body text-fg-muted">/ {total} 제출</span>
          </div>
          <Progress value={pct} className="mt-2.5 h-1.5 bg-sunken" aria-label="제출률" />
          <div className="mt-1.5 text-caption text-fg-muted">
            <span className="tabular">제출률 {pct}%</span> · 마감 <span className="tabular">{DEADLINE}</span>
          </div>
        </div>

        <div className="p-card">
          <div className="text-caption font-medium text-fg-muted">상태 분포</div>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
            {counts.map((c) => (
              <span key={c.status} className="inline-flex items-center gap-1.5">
                <StatusLozenge status={c.status} />
                <span className="tabular text-strong fw-head text-fg">{c.n}</span>
              </span>
            ))}
          </div>
          <StatusBattery parts={counts} height={6} className="mt-3.5" />
        </div>

        <div className="p-card">
          <div className="text-caption font-medium text-fg-muted">경영회의 안건 요청</div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="tabular text-metric fw-head tracking-tight text-fg">{agenda.length}</span>
            <span className="text-body text-fg-muted">건</span>
          </div>
          <div className="mt-2.5 truncate text-caption text-fg-muted">{agenda.map((r) => r.team).join(" · ") || "요청 없음"}</div>
        </div>

        <div className="flex flex-col justify-center gap-2 p-card">
          <Btn
            variant="secondary"
            icon={<BellRing className="size-4" />}
            disabled={pendingRemind.length === 0}
            onClick={() => onRemind(pendingRemind.map((r) => r.team))}
          >
            미제출 팀 리마인드
          </Btn>
          <span className="text-center text-caption text-fg-muted">
            {missing.length === 0 ? "전 팀 제출 완료"
              : pendingRemind.length === 0 ? "리마인드 발송됨"
              : `${pendingRemind.map((r) => r.team).join(", ")} · Teams 발송`}
          </span>
        </div>
      </section>

      {DIVISIONS.map((d) => (
        <DivisionCard
          key={d}
          division={d}
          reports={reports.filter((r) => ORG[d].includes(r.team))}
          reminded={reminded}
          onRemind={onRemind}
          onOpenSource={() => onOpenSource(d)}
        />
      ))}
    </div>
  );
}

function DivisionCard({ division, reports, reminded, onRemind, onOpenSource }: {
  division: Division; reports: TeamReport[]; reminded: Set<string>;
  onRemind: (teams: string[]) => void; onOpenSource: () => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const submitted = reports.filter((r) => r.status !== "미제출").length;
  const agendaN = reports.filter((r) => r.toAgenda).length;

  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-card pt-card pb-3">
        <h2 className="text-title fw-head [&>span]:text-fg"><OrgDot team={ORG[division][0]} showDiv /></h2>
        <StatusLozenge status={worstOf(reports)} />
        <span className="tabular text-caption text-fg-muted">팀 {reports.length}개 · 제출 {submitted}/{reports.length}</span>
        <div className="ml-auto flex items-center gap-2">
          {agendaN > 0 && <AgendaChip label={`안건 ${agendaN}`} />}
          <Btn variant="ghost" size="sm" onClick={onOpenSource}>
            팀 보고 보기 <ArrowUpRight className="size-4" />
          </Btn>
        </div>
      </header>

      <div className="px-card">
        <RollupSummary division={division} n={submitted} onOpenSource={onOpenSource} />
      </div>

      <div className="mt-card overflow-x-auto border-t border-hairline">
        <div className="min-w-[760px]">
          <div className="grid h-8 grid-cols-[16px_112px_72px_minmax(0,1fr)_88px_120px_92px] items-center gap-3 bg-sunken/60 px-card text-caption font-semibold text-fg-muted">
            <span />
            <span>팀</span>
            <span>상태</span>
            <span>실적 · 이슈</span>
            <span />
            <span>작성자</span>
            <span className="text-right">제출</span>
          </div>
          {reports.map((r) => (
            <TeamRow
              key={r.team}
              r={r}
              expanded={open === r.team}
              onToggle={() => setOpen(open === r.team ? null : r.team)}
              reminded={reminded.has(r.team)}
              onRemind={() => onRemind([r.team])}
            />
          ))}
        </div>
      </div>
    </section>
  );
}

function RollupSummary({ division, n, onOpenSource }: { division: Division; n: number; onOpenSource: () => void }) {
  const [lines, setLines] = useState(AI_ROLLUP[division]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const actions = editing ? (
    <div className="flex items-center gap-1">
      <Btn variant="ghost" size="sm" onClick={() => setEditing(false)}>취소</Btn>
      <Btn variant="ghost" size="sm" icon={<Check className="size-4" />} onClick={() => {
        setLines(draft.split("\n").map((l) => l.replace(/^[-·•]\s*/, "").trim()).filter(Boolean));
        setEditing(false);
        setConfirmed(false);
        toast.success(`${division} 취합 요약을 수정했습니다`);
      }}>저장</Btn>
    </div>
  ) : (
    <div className="flex items-center gap-1">
      {confirmed && (
        <span className="mr-1 inline-flex items-center gap-1 text-caption font-semibold text-st-done-fg">
          <CheckCircle2 className="size-4" /> 확정됨
        </span>
      )}
      <Btn variant="ghost" size="sm" icon={<Pencil className="size-4" />} onClick={() => { setDraft(lines.join("\n")); setEditing(true); }}>수정</Btn>
      {!confirmed && (
        <Btn variant="ghost" size="sm" icon={<Check className="size-4" />} onClick={() => {
          setConfirmed(true);
          toast.success(`${division} 취합본 확정`, { description: "경영회의 사전 자료에 반영됩니다." });
        }}>확정</Btn>
      )}
    </div>
  );

  return (
    <AiBlock
      title="AI 취합 요약"
      actions={actions}
      source={
        <span className="tabular">
          팀 보고 {n}건 기반 · 12-05 18:10 생성{confirmed && " · 본부장 확정"} ·{" "}
          <button type="button" onClick={onOpenSource} className="font-medium text-brand hover:underline">원문 보기</button>
        </span>
      }
    >
      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={Math.max(3, draft.split("\n").length)}
          aria-label="AI 취합 요약 편집"
          className="block w-full resize-y rounded-ctl border border-ai-line bg-surface px-3 py-2 text-body leading-relaxed text-fg outline-none field-sizing-content focus:border-brand focus:ring-2 focus:ring-brand/20"
        />
      ) : (
        <ul className="space-y-1.5">
          {lines.map((l, i) => (
            <li key={i} className="flex gap-2.5">
              <span className="mt-[0.7em] size-1 shrink-0 rounded-full bg-ai-strong" />
              <span className="leading-relaxed"><RichText text={l} /></span>
            </li>
          ))}
        </ul>
      )}
    </AiBlock>
  );
}

function TeamRow({ r, expanded, onToggle, reminded, onRemind }: {
  r: TeamReport; expanded: boolean; onToggle: () => void; reminded: boolean; onRemind: () => void;
}) {
  const missing = r.status === "미제출";
  return (
    <div className="border-t border-hairline">
      <div
        role="button"
        tabIndex={missing ? -1 : 0}
        aria-expanded={missing ? undefined : expanded}
        onClick={missing ? undefined : onToggle}
        onKeyDown={(e) => { if (!missing && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggle(); } }}
        className={clsx(
          "grid h-row grid-cols-[16px_112px_72px_minmax(0,1fr)_88px_120px_92px] items-center gap-3 px-card text-body outline-none",
          missing ? "cursor-default" : "cursor-pointer hover:bg-hover focus-visible:bg-hover",
          expanded && "bg-selected/40",
        )}
      >
        <ChevronRight className={clsx("size-4 text-fg-faint transition-transform", expanded && "rotate-90", missing && "invisible")} />
        <span className={clsx("truncate font-medium", missing ? "text-fg-muted" : "text-fg")}>{r.team}</span>
        <span><StatusLozenge status={r.status} /></span>
        {missing ? (
          <span className="flex min-w-0 items-center gap-2 text-fg-muted">
            <span className="truncate">보고 미제출 · 마감 {DEADLINE} 경과</span>
            {reminded ? (
              <span className="shrink-0 text-caption text-fg-faint">리마인드 보냄</span>
            ) : (
              <Btn variant="link" size="sm" onClick={(e) => { e.stopPropagation(); onRemind(); }}>리마인드</Btn>
            )}
          </span>
        ) : (
          <span className="min-w-0 truncate" title={`${r.done}${r.risk ? ` / 이슈: ${r.risk}` : ""}`}>
            <span className="text-fg">{r.done}</span>
            {r.risk && (
              <>
                <span className="mx-1.5 text-fg-faint">·</span>
                <span className="text-fg-muted">이슈 {r.risk}</span>
              </>
            )}
          </span>
        )}
        <span className="flex justify-end">{r.toAgenda && <AgendaChip />}</span>
        <span className={clsx("flex min-w-0 items-center gap-2", missing && "opacity-60")}>
          <PersonAvatar name={r.author} size={20} />
          <span className="truncate text-fg-subtle">{r.author}</span>
        </span>
        <span className="text-right">
          {r.submitted ? (
            <span className={clsx("tabular text-caption", isLate(r.submitted) ? "text-st-late-fg" : "text-fg-muted")} title={isLate(r.submitted) ? "마감 후 제출" : undefined}>
              {r.submitted}
            </span>
          ) : (
            <span className="text-caption text-fg-faint">—</span>
          )}
        </span>
      </div>
      {expanded && !missing && (
        <div className="grid gap-sect bg-sunken/50 py-3 pr-card pl-[calc(var(--pad-card)+28px)] md:grid-cols-3">
          <Detail label="이번 주 실적" text={r.done} />
          <Detail label="이슈·리스크" text={r.risk} />
          <Detail label="다음 주 계획" text={r.next} />
        </div>
      )}
    </div>
  );
}

function Detail({ label, text }: { label: string; text: string }) {
  return (
    <div className="min-w-0">
      <div className="text-caption font-semibold text-fg-muted">{label}</div>
      <p className={clsx("mt-1 text-body leading-relaxed break-keep", text ? "text-fg" : "text-fg-faint")}>{text || "없음"}</p>
    </div>
  );
}
