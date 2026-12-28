/**
 * 물어보기 패널 — 오른쪽에 붙어 있는 대화창.
 *
 * 탭이 아니라 옆에 둔 이유는, 위키를 읽다가 그 자리에서 묻기 위해서다.
 * 지금 보고 있는 회사를 질문에 얹어 보내므로 "이 회사" 라고만 해도 통한다.
 *
 * 고치는 일은 아직 하지 않는다. agent 에게도 "무엇을 어떻게 바꿀지만
 * 말하라" 고 일러 두었다. 승인 절차(HITL)를 갖추기 전에 위키가 대화로
 * 바뀌기 시작하면 되돌리기가 사후 수습밖에 안 된다.
 */
import { useEffect, useRef, useState } from "react";
import {
  SparklesIcon,
  SendIcon,
  XIcon,
  Loader2Icon,
  AlertTriangleIcon,
  BuildingIcon,
  MessageSquareIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfidentialBadge } from "@/components/stuiq/shared";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Markdown } from "@/components/stuiq/markdown";
import { ask, useAskContext, type AskTurn } from "@/lib/ask";
import { isDemoMode, t } from "@/lib/demo";

/** 처음 열었을 때 보여 주는 예시. 무엇을 물어도 되는지 알려 준다. */
const SAMPLES = [
  t("이 회사 최근 한 달에 무슨 일이 있었어?", "What happened with this company in the last month?"),
  t("Copilot 관련해서 진행 중인 게 뭐야?", "What’s in progress on Copilot?"),
  t("지금 막혀 있는 건 뭐고 누가 봐야 해?", "What’s blocked right now, and who should look at it?"),
];

export function AskPanel({
  open,
  wide,
  onWide,
  onClose,
}: {
  open: boolean;
  wide: boolean;
  onWide: (v: boolean) => void;
  onClose: () => void;
}) {
  const company = useAskContext();
  const [turns, setTurns] = useState<AskTurn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [waited, setWaited] = useState(0);
  /** 지금 답을 기다리는 질문이 어느 회사 것인가. */
  const [asking, setAsking] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns, busy]);

  useEffect(() => {
    if (open) setTimeout(() => boxRef.current?.focus(), 80);
  }, [open]);

  async function send(q: string) {
    const question = q.trim();
    if (!question || busy) return;
    // 물을 때의 회사를 붙잡아 둔다. 답을 기다리는 사이에 다른 회사로 옮겨도
    // 이 질문은 그때 보던 회사에 관한 것이다.
    const asked = company;
    setText("");
    setTurns((prev) => [...prev, { who: "me", text: question, at: Date.now(), company: asked }]);
    setBusy(true);
    setWaited(0);
    setAsking(asked);
    try {
      const answer = await ask(question, asked, setWaited);
      setTurns((prev) => [
        ...prev,
        { who: "agent", text: answer, at: Date.now(), company: asked },
      ]);
    } catch (e) {
      setTurns((prev) => [
        ...prev,
        {
          who: "agent",
          text: e instanceof Error ? e.message : t("알 수 없는 문제가 생겼습니다.", "Something went wrong."),
          at: Date.now(),
          company: asked,
          error: true,
        },
      ]);
    } finally {
      setBusy(false);
      setAsking(null);
    }
  }

  return (
    <aside
      aria-hidden={!open}
      className={cn(
        "fixed right-0 top-0 z-40 flex h-dvh w-full flex-col border-l border-border bg-card/95 backdrop-blur",
        "transition-[transform,width] duration-300 ease-out",
        wide ? "sm:w-[760px]" : "sm:w-[440px] lg:w-[500px]",
        open ? "translate-x-0" : "pointer-events-none translate-x-full",
      )}
    >
      {/* 머리 */}
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <SparklesIcon className="size-4 text-primary" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-sm font-semibold">{t("물어보기", "Ask")}</span>
            <ConfidentialBadge />
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {busy
              ? t("답을 기다리는 중입니다", "Waiting for an answer")
              : company
                ? t(`${company} 문서를 보며 답합니다`, `Answering from the ${company} page`)
                : t("위키 전체에서 답합니다", "Answering across the whole wiki")}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="hidden sm:inline-flex"
          onClick={() => onWide(!wide)}
          aria-label={wide ? t("좁게", "Narrow") : t("넓게", "Wide")}
          title={wide ? t("좁게 보기", "Show narrower") : t("넓게 보기", "Show wider")}
        >
          {wide ? (
            <ChevronsRightIcon className="size-4" />
          ) : (
            <ChevronsLeftIcon className="size-4" />
          )}
        </Button>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={t("닫기", "Close")}>
          <XIcon className="size-4" />
        </Button>
      </div>

      {/* 대화 */}
      <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {turns.length === 0 && (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t("위키에 있는 것만 답합니다. 없으면 없다고 합니다.", "Answers only from the wiki. If it’s not there, it says so.")}
            </p>
            <div className="space-y-1.5">
              {SAMPLES.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="w-full rounded-lg border border-border/60 px-3 py-2 text-left text-sm text-muted-foreground transition hover:border-primary/50 hover:bg-accent hover:text-foreground"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((turn, i) => {
          // 물을 때 보던 회사가 지금 보는 회사와 다르면 눈에 띄게 알린다.
          // 답을 기다리는 사이에 다른 회사로 옮기는 일이 흔하고, 그때
          // 이 답이 어느 회사 것인지 헷갈리기 때문이다.
          const stale = !!turn.company && !!company && turn.company !== company;
          return (
            <div
              key={`${turn.at}-${i}`}
              className={cn("flex", turn.who === "me" ? "justify-end" : "justify-start")}
            >
              <div className={cn("max-w-[92%]", turn.who === "me" && "flex flex-col items-end")}>                {turn.who === "me" && turn.company && (
                  <div
                    className={cn(
                      "mb-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                      stale
                        ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                        : "border-border bg-muted text-muted-foreground",
                    )}
                  >
                    <BuildingIcon className="size-3" />
                    {turn.company}
                    {stale && <span className="opacity-80">· {t("지금 보는 회사와 다름", "different from the company you’re viewing")}</span>}
                  </div>
                )}
                <div
                  className={cn(
                    "inline-block rounded-2xl px-3.5 py-3 text-left text-sm",
                    turn.who === "me"
                      ? "whitespace-pre-wrap rounded-br-sm bg-primary py-2.5 leading-relaxed text-primary-foreground"
                      : turn.error
                        ? "whitespace-pre-wrap rounded-bl-sm border border-destructive/40 bg-destructive/10 leading-relaxed"
                        : "rounded-bl-sm bg-muted",
                  )}
                >
                  {turn.error && (
                    <div className="mb-1 flex items-center gap-1.5 text-xs font-medium text-destructive">
                      <AlertTriangleIcon className="size-3.5" /> {t("답을 받지 못했습니다", "Couldn’t get an answer")}
                    </div>
                  )}
                  {turn.who === "agent" && !turn.error ? <Markdown text={turn.text} /> : turn.text}
                </div>
              </div>
            </div>
          );
        })}

        {busy && (
          <div className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
            <Loader2Icon className="size-4 animate-spin" />
            <span>
              {t("위키를 읽는 중입니다", "Reading the wiki")}
              {waited > 0 && <span className="tabular-nums"> · {t(`${waited}초`, `${waited}s`)}</span>}
            </span>
          </div>
        )}
        {/* 기다리는 동안 다른 회사로 옮기면 미리 알린다 — 답이 온 뒤에
            "왜 저 회사 얘기지" 하고 놀라지 않게 한다. */}
        {busy && asking && company && asking !== company && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
            <>
              <b>{asking}</b> 에 대해 물었습니다. 지금 보시는 <b>{company}</b> 이 아니라
              그 회사 이야기로 답이 옵니다.
            </>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* 입력 */}
      <div className="border-t border-border p-3">
        <div className="flex items-end gap-2">
          <Textarea
            ref={boxRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(text);
              }
            }}
            placeholder={t("무엇이 궁금하세요", "What do you want to know?")}
            rows={2}
            className="max-h-40 min-h-[52px] resize-none"
          />
          <Button size="icon" disabled={busy || !text.trim()} onClick={() => send(text)}>
            {busy ? <Loader2Icon className="size-4 animate-spin" /> : <SendIcon className="size-4" />}
          </Button>
        </div>
        <p className="mt-1.5 text-[11px] text-muted-foreground">
          {t(
            "Enter 로 보내고 Shift+Enter 로 줄을 바꿉니다. 아직 위키를 고치지는 않습니다.",
            "Enter to send, Shift+Enter for a new line. This doesn’t change the wiki yet.",
          )}
        </p>
      </div>
    </aside>
  );
}

/** 패널을 여는 단추. 패널이 열려 있으면 숨는다. */
export function AskButton({ hidden, onClick }: { hidden: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "fixed bottom-6 right-6 z-30 flex items-center gap-2 rounded-full bg-primary px-4 py-3 text-sm font-medium text-primary-foreground shadow-lg",
        "transition hover:brightness-110 active:scale-95",
        hidden && "pointer-events-none translate-y-4 opacity-0",
      )}
    >
      <MessageSquareIcon className="size-4" />
      {t("물어보기", "Ask")}
    </button>
  );
}
