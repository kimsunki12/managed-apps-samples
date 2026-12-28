import { useEffect, useState } from "react";
import type { Dept, EventType } from "../types";
import type { ManualInput } from "../data/sp";
import { FORMATS } from "../lib/deptKey";
import { getRules } from "../lib/rules";
import { DeptBadge } from "../components/DeptGate";
import { Field, FieldInput } from "../components/FieldInput";
import { ALL_FIELDS, INPUT_FIELDS, MAIL_FIELDS, TEXT_FIELDS, labelOf, type FieldMeta } from "../data/fields";
import { prizeNoOptions } from "../data/prizeNo";
import { MODE_NA_NOTE, SPECIAL_MODES, modeOf } from "../data/prizeMode";

const TYPES: EventType[] = ["전사대상", "단독개봉", "얼터"];
// ManualInput 기본 칸으로 보내는 키. 나머지 입력 항목은 fields 로
const CORE = ["MovieTitle", "PrizeName", "Quantity", "StartDate", "EndDate", "Distributor"];
const NEED = ["MovieTitle", "PrizeName", "StartDate"];

// 건 추가(수동 등록). 입력 항목 = 처리 화면(Drawer)과 같은 data/fields 정의 (Fabrikam 회신 요청 3). 부서 = 지금 부서, IMC 는 포맷 필수
export function NewEvent({ dept, busy, onSubmit, onClose }: {
  dept: Dept;
  busy: boolean;
  onSubmit: (x: ManualInput) => Promise<boolean>;
  onClose: () => void;
}) {
  const [prizeNos] = useState(() => prizeNoOptions(dept, getRules()));
  const [form, setForm] = useState<Record<string, string>>(() => (prizeNos.length === 1 ? { PrizeNo: prizeNos[0].no } : {}) as Record<string, string>);
  const [type, setType] = useState<EventType>("전사대상");
  const [format, setFormat] = useState("");
  const [mode, setMode] = useState("");
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const set = (k: string) => (v: string) => { setForm((f) => ({ ...f, [k]: v })); setErr(""); };
  const val = (k: string) => (form[k] ?? "").trim();

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => { if (ev.key === "Escape") { ev.stopPropagation(); onClose(); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const submit = async () => {
    const need = [
      ...NEED.filter((k) => !val(k)).map(labelOf),
      dept === "IMC" && !format && "특별관 포맷",
    ].filter(Boolean);
    if (need.length) { setErr(`${need.join(", ")}을(를) 입력해 주세요`); return; }
    if (val("EndDate") && val("EndDate") < val("StartDate")) { setErr("종료일이 시작일보다 앞입니다"); return; }
    const fields: Record<string, string> = {};
    for (const f of ALL_FIELDS) {
      if (CORE.includes(f.key)) continue;
      // 예·아니오는 보이는 값 그대로 저장
      const v = f.kind === "bool" ? (form[f.key] === "true" ? "true" : "false") : val(f.key);
      if (v) fields[f.key] = v;
    }
    const ok = await onSubmit({
      title: val("MovieTitle"), prize: val("PrizeName"), start: val("StartDate"), end: val("EndDate") || val("StartDate"),
      qty: val("Quantity") ? Number(val("Quantity")) : null, type, distributor: val("Distributor"),
      format: dept === "IMC" ? format : undefined, note, fields, specialMode: mode || undefined,
    });
    if (ok) onClose();
  };

  const ph: Record<string, string> = {
    MovieTitle: "예: 군체",
    PrizeName: dept === "IMC" ? "예: IMAX 오리지널 티켓" : "예: A3 포스터",
    Quantity: "비우면 상영 전 지점",
  };
  const render = (list: FieldMeta[]) =>
    list.map((f) => (
      <Field key={f.key} label={f.label} need={NEED.includes(f.key) && !val(f.key)} full={f.full}>
        <FieldInput f={ph[f.key] ? { ...f, placeholder: ph[f.key] } : f} value={form[f.key] ?? ""} set={set(f.key)} disabled={busy} prizeNos={prizeNos} />
      </Field>
    ));

  return (
    <div className="dmodal" onMouseDown={onClose}>
      <div className="dsheet" style={{ width: "min(760px, 94vw)" }} onMouseDown={(ev) => ev.stopPropagation()}>
        <div className="eyebrow">건 추가 · 수동 등록</div>
        <h3>새 현장경품 건</h3>
        <p className="dsub"><DeptBadge d={dept} small /> 부서로 등록합니다. 처리 화면과 같은 입력 항목이며, 등록한 사람이 주 담당이 됩니다.</p>
        <div className="box">
          <h4>등록 정보</h4>
          <div className="fg">
            <Field label="이벤트 유형" full>
              <div className="seg">{TYPES.map((t) => <button type="button" key={t} className={type === t ? "on" : ""} onClick={() => setType(t)}>{t}</button>)}</div>
            </Field>
            {render(MAIL_FIELDS)}
            <Field label="경품 이미지" full>
              <div style={{ color: "var(--sub)", fontSize: 12 }}>앱에서 올리기 준비 중</div>
            </Field>
          </div>
        </div>
        <div className="box">
          <h4>실무자 입력</h4>
          <div className="fg">
            {dept === "IMC" && (
              <Field label="특별관 포맷" need={!format}>
                <div className="seg">{FORMATS.map((f) => <button type="button" key={f} className={format === f ? "on" : ""} onClick={() => { setFormat(f); setErr(""); }}>{f}</button>)}</div>
              </Field>
            )}
            {render(INPUT_FIELDS)}
            <Field label="특별관 경품 방식" full>
              <select value={mode} disabled={busy} onChange={(x) => setMode(x.target.value)}>
                <option value="">선택 안 함</option>
                {SPECIAL_MODES.map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}
              </select>
              {modeOf(mode) && <small style={{ display: "block", marginTop: 6, color: "var(--sub)", fontSize: 12 }}>{modeOf(mode)!.hint}</small>}
            </Field>
          </div>
          {mode === "나" && <div className="ref" style={{ marginTop: 10, borderColor: "rgba(251,191,36,.35)" }}><div className="v" style={{ color: "#fcd34d" }}>{MODE_NA_NOTE}</div></div>}
        </div>
        <div className="box">
          <h4>안내 문구</h4>
          <div className="fg">{render(TEXT_FIELDS)}</div>
        </div>
        <div className="fg">
          <Field label="메모" full>
            <textarea rows={2} value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="등록 이유 (진행 이력에 남음)" />
          </Field>
        </div>
        {err && <p className="gerr">{err}</p>}
        <div className="dbtns">
          <button type="button" className="btn s" onClick={onClose}>취소</button>
          <button type="button" className="btn s p" disabled={busy} onClick={submit}>{busy ? "등록하는 중…" : "등록"}</button>
        </div>
      </div>
    </div>
  );
}
