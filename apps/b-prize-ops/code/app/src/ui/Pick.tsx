import { useEffect, useRef, useState, type ReactNode } from "react";

export interface PickOpt { value: string; label: ReactNode; meta?: ReactNode }

// 현황판 팝업과 같은 어두운 드롭다운 (기본 select 대체)
export function Pick({ value, options, onChange, placeholder, className = "" }: {
  value: string; options: PickOpt[]; onChange: (v: string) => void; placeholder?: ReactNode; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", off); document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc, true); };
  }, [open]);
  const cur = options.find((o) => o.value === value);
  return (
    <div className={`evpick ${className}`} ref={ref}>
      <button type="button" className={`evbtn ${open ? "on" : ""} ${value ? "set" : ""}`} onClick={() => setOpen(!open)}>
        <span className="evt"><b>{cur ? cur.label : placeholder}</b></span>
        <i>▾</i>
      </button>
      {open && (
        <div className="evlist">
          {options.map((o) => (
            <div key={o.value} className={`evit ${o.value === value ? "sel" : ""}`} onClick={() => { onChange(o.value); setOpen(false); }}>
              <span className="evt"><b>{o.label}</b></span>
              {o.meta != null && <span className="evm">{o.meta}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
