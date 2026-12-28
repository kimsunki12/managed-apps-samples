import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import {
  AlertTriangle, ArrowRight, Check, CheckCheck, CheckCircle2, ChevronDown, Pencil, Quote, RotateCcw, X,
} from "lucide-react";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AiBadge, IssueKey, Person, PersonAvatar, StatusLozenge, Tag } from "@/components/kit";
import { PEOPLE, daysLeft, mmdd, type Candidate } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { cn } from "@/lib/utils";
import { Btn, IconBtn } from "./ui";
import { useCandidateDrafts, type CandidatePatch } from "./state";

const GRID = "grid grid-cols-[minmax(0,1fr)_132px_76px_104px_196px] gap-x-4";
const LOW = 0.7;

/* ---------- 담당자 선택 ---------- */
function OwnerPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex h-7 w-full items-center gap-1.5 rounded-ctl border border-line bg-surface px-1.5 text-left text-body text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-brand"
        >
          <PersonAvatar name={value} size={18} />
          <span className="min-w-0 flex-1 truncate">{value}</span>
          <ChevronDown className="size-4 shrink-0 text-fg-faint" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56 rounded-ctl border-line shadow-overlay">
        <DropdownMenuLabel className="text-caption font-medium text-fg-muted">담당자 지정</DropdownMenuLabel>
        {PEOPLE.map((p) => (
          <DropdownMenuItem key={p.name} onSelect={() => onChange(p.name)} className="gap-2 text-body">
            <PersonAvatar name={p.name} size={20} />
            <span className="text-fg">{p.name}</span>
            <span className="ml-auto text-caption text-fg-muted">{p.team}</span>
            {p.name === value && <Check className="size-4 text-brand" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ---------- 신뢰도 ---------- */
function Confidence({ v, dim }: { v: number; dim?: boolean }) {
  const low = v < LOW;
  return (
    <div className={cn("flex flex-col gap-1", dim && "opacity-60")}>
      <div className="flex items-center gap-2">
        <div className="h-1.5 w-11 overflow-hidden rounded-full bg-sunken">
          <div className={cn("h-full rounded-full", low ? "bg-st-warn-dot" : "bg-ai-strong")} style={{ width: `${Math.round(v * 100)}%` }} />
        </div>
        <span className={cn("tabular text-caption font-medium", low ? "text-st-warn-fg" : "text-fg-subtle")}>{Math.round(v * 100)}%</span>
      </div>
      {low && !dim && (
        <span className="inline-flex items-center gap-1 text-caption font-semibold text-st-warn-fg">
          <AlertTriangle className="size-4" /> 검토 필요
        </span>
      )}
    </div>
  );
}

function Due({ d, dim }: { d: string; dim?: boolean }) {
  const n = daysLeft(d);
  return (
    <div className={cn("flex flex-col leading-tight", dim && "opacity-60")}>
      <span className="tabular text-body text-fg">{mmdd(d)}</span>
      <span className={cn("tabular mt-0.5 text-caption", n <= 2 ? "text-st-warn-fg" : "text-fg-faint")}>{n === 0 ? "오늘" : `D-${n}`}</span>
    </div>
  );
}

function SourceQuote({ text, muted }: { text: string; muted?: boolean }) {
  return (
    <blockquote className={cn("mt-1.5 flex gap-1.5 border-l-2 pl-2 text-caption", muted ? "border-hairline text-fg-faint" : "border-ai-line text-fg-muted")}>
      <Quote className={cn("size-4 shrink-0", muted ? "text-fg-faint" : "text-ai-fg")} />
      <span className="min-w-0">{text}</span>
    </blockquote>
  );
}

/* ---------- 행 ---------- */
function CandidateRow({ c }: { c: Candidate }) {
  const accept = useApp((s) => s.acceptCandidate);
  const dismiss = useApp((s) => s.dismissCandidate);
  const restore = useApp((s) => s.restoreCandidate);
  const openAction = useApp((s) => s.openAction);
  const actionStatus = useApp((s) => s.actions.find((a) => a.key === c.acceptedKey)?.status ?? "대기");
  const patch = useCandidateDrafts((s) => s.patches[c.id]);
  const setPatch = useCandidateDrafts((s) => s.setPatch);
  const clearPatch = useCandidateDrafts((s) => s.clearPatch);

  const view = c.state === "pending" ? { ...c, ...patch } : c;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Required<CandidatePatch>>({ title: view.title, owner: view.owner, due: view.due });

  const startEdit = () => { setDraft({ title: view.title, owner: view.owner, due: view.due }); setEditing(true); };
  const save = () => {
    const p: CandidatePatch = {};
    if (draft.title.trim() && draft.title.trim() !== c.title) p.title = draft.title.trim();
    if (draft.owner !== c.owner) p.owner = draft.owner;
    if (draft.due && draft.due !== c.due) p.due = draft.due;
    if (Object.keys(p).length) setPatch(c.id, p); else clearPatch(c.id);
    setEditing(false);
    toast("후보 내용을 수정했습니다", { description: "확정하면 수정된 내용으로 원장에 등록됩니다." });
  };
  const doAccept = () => {
    accept(c.id, patch);
    clearPatch(c.id);
    const key = useApp.getState().candidates.find((x) => x.id === c.id)?.acceptedKey;
    if (key) {
      toast.success(`${key} Action 원장에 등록됨`, {
        description: view.title,
        action: { label: "열기", onClick: () => openAction(key) },
      });
    }
  };
  const doDismiss = () => {
    dismiss(c.id);
    setEditing(false);
    toast("후보를 제외했습니다", { description: view.title, action: { label: "되돌리기", onClick: () => restore(c.id) } });
  };

  const pending = c.state === "pending";
  const accepted = c.state === "accepted";
  const dismissed = c.state === "dismissed";

  return (
    <motion.div
      layout="position"
      transition={{ duration: 0.18, ease: "easeOut" }}
      className={cn(
        GRID,
        "group items-start border-b border-l-2 border-b-hairline py-3 pl-3.5 pr-3 transition-colors last:border-b-0",
        pending && !editing && "border-l-ai-line hover:bg-hover/50",
        editing && "border-l-brand bg-sunken",
        accepted && "border-l-transparent",
        dismissed && "border-l-transparent bg-sunken/60",
      )}
    >
      {/* 지시 내용 */}
      <div className="min-w-0">
        {editing ? (
          <input
            autoFocus
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") setEditing(false); }}
            className="h-7 w-full rounded-ctl border border-line bg-surface px-2 text-body font-medium text-fg outline-none focus:border-brand"
            aria-label="지시 내용"
          />
        ) : (
          <div className="flex min-w-0 items-center gap-2">
            {accepted && <CheckCircle2 className="size-4 shrink-0 text-st-done-dot" />}
            <span className={cn("min-w-0 text-body font-medium", dismissed ? "text-fg-faint line-through" : "text-fg")}>{view.title}</span>
            {pending && patch && <Tag className="shrink-0">수정됨</Tag>}
          </div>
        )}
        {!dismissed && <SourceQuote text={c.quote} muted={accepted} />}
      </div>

      {/* 담당 */}
      <div className={cn("min-w-0 pt-0.5", dismissed && "opacity-50")}>
        {editing ? <OwnerPicker value={draft.owner} onChange={(v) => setDraft({ ...draft, owner: v })} /> : <Person name={view.owner} size={20} />}
      </div>

      {/* 기한 */}
      <div className={cn("pt-0.5", dismissed && "opacity-50")}>
        {editing ? (
          <input
            type="date"
            value={draft.due}
            min="2026-12-08"
            onChange={(e) => setDraft({ ...draft, due: e.target.value })}
            className="tabular h-7 w-full rounded-ctl border border-line bg-surface px-1 text-caption text-fg outline-none focus:border-brand"
            aria-label="기한"
          />
        ) : <Due d={view.due} dim={dismissed} />}
      </div>

      {/* 신뢰도 */}
      <div className="pt-1"><Confidence v={c.confidence} dim={!pending} /></div>

      {/* 작업 */}
      <div className="flex min-h-7 justify-end">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={editing ? "edit" : c.state}
            initial={{ opacity: 0, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -3 }}
            transition={{ duration: 0.14 }}
            className="flex items-center justify-end gap-1"
          >
            {editing && (
              <>
                <Btn variant="ghost" onClick={() => setEditing(false)}>취소</Btn>
                <Btn variant="primary" onClick={save}><Check className="size-4" />저장</Btn>
              </>
            )}
            {pending && !editing && (
              <>
                <Btn variant="outline" onClick={doAccept} className="text-brand hover:bg-selected">
                  <Check className="size-4" />확정
                </Btn>
                <IconBtn label="수정" onClick={startEdit}><Pencil className="size-4" /></IconBtn>
                <IconBtn label="제외" onClick={doDismiss} className="hover:text-st-late-fg"><X className="size-4" /></IconBtn>
              </>
            )}
            {accepted && c.acceptedKey && (
              <div className="flex flex-col items-end gap-1">
                <div className="flex items-center gap-2">
                  <IssueKey k={c.acceptedKey} className="text-body" />
                  <StatusLozenge status={actionStatus} />
                </div>
                <span className="inline-flex items-center gap-1 text-caption text-fg-muted">
                  <CheckCheck className="size-4 text-st-done-dot" />원장 등록됨
                </span>
              </div>
            )}
            {dismissed && (
              <div className="flex items-center gap-2">
                <span className="text-caption text-fg-faint">제외됨</span>
                <Btn variant="link" onClick={() => restore(c.id)} className="text-caption">
                  <RotateCcw className="size-4" />되돌리기
                </Btn>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </motion.div>
  );
}

/* ---------- 섹션 ---------- */
export function CandidateSection() {
  const candidates = useApp((s) => s.candidates);
  const acceptCandidate = useApp((s) => s.acceptCandidate);
  const acceptAll = useApp((s) => s.acceptAll);
  const patches = useCandidateDrafts((s) => s.patches);
  const clearPatch = useCandidateDrafts((s) => s.clearPatch);
  const navigate = useNavigate();

  const total = candidates.length;
  const nAccepted = candidates.filter((c) => c.state === "accepted").length;
  const nDismissed = candidates.filter((c) => c.state === "dismissed").length;
  const pending = candidates.filter((c) => c.state === "pending");
  const pct = total ? (nAccepted / total) * 100 : 0;

  const onAcceptAll = () => {
    const n = pending.length;
    if (!n) return;
    // 수정 초안이 있는 후보는 수정 내용으로 먼저 확정
    pending.forEach((c) => { if (patches[c.id]) { acceptCandidate(c.id, patches[c.id]); clearPatch(c.id); } });
    acceptAll();
    toast.success(`${n}건이 Action 원장에 등록됨`, {
      description: "담당자에게 Teams 알림이 발송됩니다.",
      action: { label: "원장 보기", onClick: () => navigate("/actions") },
    });
  };

  return (
    <section className="overflow-hidden rounded-card border border-line bg-surface shadow-card">
      {/* 헤더 */}
      <header className="flex flex-wrap items-start justify-between gap-3 px-card pt-card">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-title fw-head text-fg">지시 사항 후보</h2>
            <AiBadge label={`AI 추출 ${total}건`} />
          </div>
          <p className="mt-1 text-caption text-fg-muted">
            주관자가 확정해야 Action 원장에 등록됩니다. 신뢰도 70% 미만은 원문 발언을 확인한 뒤 확정하세요.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Btn variant="primary" size="md" onClick={onAcceptAll} disabled={pending.length === 0}>
            <CheckCheck className="size-4" />
            모두 확정
            {pending.length > 0 && <span className="tabular rounded-tag bg-brand-fg/20 px-1.5 text-caption">{pending.length}</span>}
          </Btn>
        </div>
      </header>

      {/* 진행 */}
      <div className="flex items-center gap-3 px-card pb-3 pt-4">
        <span className="tabular whitespace-nowrap text-body font-semibold text-fg">
          확정 {nAccepted} <span className="font-normal text-fg-faint">/ {total}</span>
        </span>
        <div className="h-1.5 max-w-64 flex-1 overflow-hidden rounded-full bg-sunken">
          <motion.div
            className="h-full rounded-full bg-st-done-dot"
            initial={false}
            animate={{ width: `${pct}%` }}
            transition={{ duration: 0.35, ease: "easeOut" }}
          />
        </div>
        <span className="tabular ml-auto whitespace-nowrap text-caption text-fg-muted">
          대기 {pending.length} · 제외 {nDismissed}
        </span>
      </div>

      {/* 표 */}
      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          <div className={cn(GRID, "h-8 items-center border-y border-hairline bg-sunken pl-4 pr-3 text-caption font-semibold text-fg-muted")}>
            <span>지시 내용</span>
            <span>담당</span>
            <span>기한</span>
            <span>신뢰도</span>
            <span className="text-right">작업</span>
          </div>
          <div>
            {candidates.map((c) => <CandidateRow key={c.id} c={c} />)}
          </div>
        </div>
      </div>

      {/* 푸터 */}
      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-hairline bg-sunken/60 px-card py-2.5 text-caption text-fg-muted">
        <AnimatePresence mode="wait" initial={false}>
          {pending.length === 0 ? (
            <motion.span key="done" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
              className="inline-flex items-center gap-1.5 font-medium text-st-done-fg">
              <CheckCircle2 className="size-4" />
              모든 후보 처리 완료 · {nAccepted}건 원장 등록{nDismissed > 0 ? ` · ${nDismissed}건 제외` : ""}
            </motion.span>
          ) : (
            <motion.span key="todo" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              Teams Copilot 회의록 12-08 10:14 기준 추출 · 확정 시 담당자에게 Teams 알림
            </motion.span>
          )}
        </AnimatePresence>
        <Btn variant="link" onClick={() => navigate("/actions")} className="text-caption">
          Action 원장에서 보기 <ArrowRight className="size-4" />
        </Btn>
      </footer>
    </section>
  );
}
