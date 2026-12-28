import type { ReactNode } from "react";
import type { FieldMeta } from "../data/fields";
import type { PrizeNoOption } from "../data/prizeNo";

// 처리 화면(Drawer)과 건 추가(NewEvent)가 같이 쓰는 입력 칸
export function Field({ label, need, later, children, full }: { label: string; need?: boolean; later?: boolean; full?: boolean; children: ReactNode }) {
  return (
    <div className={`fl ${need ? "need" : ""} ${later ? "later" : ""} ${full ? "full" : ""}`}>
      <label>{label}{need ? <span>필수</span> : later ? <span>COS 등록 전 필수</span> : null}</label>
      {children}
    </div>
  );
}

export function FieldInput({ f, value, set, disabled, prizeNos = [] }: { f: FieldMeta; value: string; set: (v: string) => void; disabled: boolean; prizeNos?: PrizeNoOption[] }) {
  if (f.locked) return <input className="locked" value="" placeholder={f.placeholder} disabled readOnly title="COS에서도 입력하지 않는 칸입니다" />;
  switch (f.kind) {
    case "num":
      return <input inputMode="numeric" placeholder={f.placeholder} value={value} disabled={disabled} onChange={(x) => set(x.target.value.replace(/[^\d]/g, ""))} />;
    case "date":
      return <input type="date" value={value} disabled={disabled} onChange={(x) => set(x.target.value)} />;
    case "choice":
      return <select value={value} disabled={disabled} onChange={(x) => set(x.target.value)}><option value="">선택</option>{f.options!.map((o) => <option key={o}>{o}</option>)}</select>;
    case "prizeNo": {
      // 목록에 없는 예전 값도 지우지 않고 보여 줌
      const legacy = value && !prizeNos.some((o) => o.no === value);
      return (
        <select value={value} disabled={disabled} onChange={(x) => set(x.target.value)}>
          <option value="">선택</option>
          {prizeNos.map((o) => <option key={o.no} value={o.no}>{o.label} · {o.no}</option>)}
          {legacy && <option value={value}>{value} (목록 외)</option>}
        </select>
      );
    }
    case "bool":
      return <select value={value === "true" ? "true" : "false"} disabled={disabled} onChange={(x) => set(x.target.value)}><option value="true">예</option><option value="false">아니오</option></select>;
    case "area":
      return <textarea rows={f.key === "CustomerNotice" ? 3 : 2} value={value} disabled={disabled} onChange={(x) => set(x.target.value)} />;
    default:
      return <input placeholder={f.placeholder} value={value} disabled={disabled} onChange={(x) => set(x.target.value)} />;
  }
}
