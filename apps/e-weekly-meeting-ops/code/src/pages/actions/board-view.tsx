import { useRef, useState } from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { STATUSES, type Action, type Status } from "@/lib/mock";
import { useApp } from "@/lib/store";
import { OrgDot, PersonAvatar, PriorityIcon, statusDot } from "@/components/kit";
import { DueLabel, LinkCount, ParentHint } from "./shared";

function CardBody({ a }: { a: Action }) {
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="tabular text-caption font-medium text-fg-muted">{a.key}</span>
        <span className="flex items-center gap-1.5">
          <LinkCount k={a.key} />
          <PriorityIcon p={a.priority} />
        </span>
      </div>
      <p className={cn("mt-1.5 line-clamp-2 text-body font-medium leading-snug", a.status === "완료" ? "text-fg-muted line-through decoration-fg-faint" : "text-fg")}>
        {a.title}
      </p>
      {a.parent && <div className="mt-1"><ParentHint parent={a.parent} /></div>}
      <div className="mt-3 flex items-center gap-2 text-caption">
        <span className="min-w-0 flex-1 truncate"><OrgDot team={a.team} /></span>
        <DueLabel a={a} compact className="text-caption" />
        <PersonAvatar name={a.owner} size={22} />
      </div>
    </>
  );
}

const cardCls = "block w-full rounded-card border border-line bg-surface p-3 text-left";

function DraggableCard({ a, onOpen }: { a: Action; onOpen: (k: string) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: a.key, data: { status: a.status } });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      aria-label={`${a.key} ${a.title}`}
      onClick={() => onOpen(a.key)}
      className={cn(cardCls, "cursor-pointer shadow-raised outline-none transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand",
        isDragging && "opacity-40")}
    >
      <CardBody a={a} />
    </div>
  );
}

function Column({ status, items, onOpen, dragging }: { status: Status; items: Action[]; onOpen: (k: string) => void; dragging: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  return (
    <section
      ref={setNodeRef}
      className={cn("flex min-h-[420px] flex-col rounded-panel bg-sunken p-2 transition-colors",
        isOver && "bg-selected ring-2 ring-brand/40", dragging && !isOver && "ring-1 ring-line")}
    >
      <header className="flex h-8 items-center gap-2 px-1.5">
        <span className={cn("size-2 rounded-full", statusDot(status))} />
        <span className="text-caption font-semibold text-fg-subtle">{status}</span>
        <span className="tabular rounded-tag bg-hover px-1.5 text-caption font-medium text-fg-muted">{items.length}</span>
      </header>
      <div className="mt-1 flex flex-1 flex-col gap-2">
        {items.map((a) => <DraggableCard key={a.key} a={a} onOpen={onOpen} />)}
        {items.length === 0 && (
          <div className="flex h-20 items-center justify-center rounded-card border border-dashed border-line text-caption text-fg-faint">
            여기로 끌어 놓기
          </div>
        )}
      </div>
    </section>
  );
}

export function BoardView({ rows }: { rows: Action[] }) {
  const setStatus = useApp((s) => s.setStatus);
  const openAction = useApp((s) => s.openAction);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const justDropped = useRef(false);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );

  const active = rows.find((a) => a.key === activeKey) ?? null;

  const onDragStart = (e: DragStartEvent) => setActiveKey(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setActiveKey(null);
    justDropped.current = true;
    window.setTimeout(() => { justDropped.current = false; }, 0);
    const key = String(e.active.id);
    const to = e.over?.id as Status | undefined;
    const from = (e.active.data.current as { status?: Status } | undefined)?.status;
    if (!to || to === from) return;
    setStatus(key, to);
    toast.success(`${key} → ${to}`, { description: "상태가 변경되었습니다." });
  };

  const open = (k: string) => {
    if (justDropped.current) return;
    openAction(k);
  };

  const byDue = (a: Action, b: Action) => a.due.localeCompare(b.due);

  return (
    <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActiveKey(null)}>
      <div className="grid grid-cols-[repeat(4,minmax(240px,1fr))] gap-3 overflow-x-auto pb-2">
        {STATUSES.map((s) => (
          <Column key={s} status={s} items={rows.filter((a) => a.status === s).sort(byDue)} onOpen={open} dragging={activeKey !== null} />
        ))}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" }}>
        {active && (
          <div className={cn(cardCls, "w-full rotate-2 cursor-grabbing shadow-overlay")}>
            <CardBody a={active} />
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}
