import { useEffect, useState } from "react";
import type { AllocRow, Dept, EventType, LogEntry, Mail, Member, MovieRow, Person, PrizeEvent, RuleRow, Theater } from "../types";
import type { Commit } from "../App";
import { STATUS_LABEL, STEPS, primaryAction, stepIndex, MY_STATUSES, AI_STATUSES, allocWarnings, approvalGate } from "../lib/flow";
import { getRules, missingFor } from "../lib/rules";
import { FORMATS, canHandle, deptOf, formatMatch, isOwner, otherDept, ownersOf, personName, sameMail } from "../lib/deptKey";
import { mockMovies } from "../data/mock";
import { addMovie, deleteMovie, loadEventDetail, loadGuidePdf, setMoviesExcluded, siteDiff } from "../data/sp";
import { PdfView } from "../components/PdfView";
import { SpImage } from "../components/SpImage";
import { DeptBadge } from "../components/DeptGate";
import { INPUT_FIELDS, MAIL_FIELDS, TEXT_FIELDS, labelOf } from "../data/fields";
import type { FieldMeta } from "../data/fields";
import { Field, FieldInput } from "../components/FieldInput";
import { prizeNoOptions } from "../data/prizeNo";
import { MODE_NA_NOTE, SPECIAL_MODES, modeOf } from "../data/prizeMode";
import { TagView } from "../components/TagView";
import { AllocPane, SimPane, aiProposal, allocSum, draftFor } from "./Alloc";
import { QCard, type QApply } from "./QCard";
import { CorrectionBanner } from "../components/CorrectionBanner";
import { correctionBlocks, pendingGroups } from "../lib/correction";
import { COS_SHARED_EMP_ID } from "../lib/upload/config";

interface Props {
  e: PrizeEvent;
  log: LogEntry[];
  mails: Mail[];
  live: boolean;
  theaters: Theater[];
  // 건 부서의 배분 규칙 (질문 카드 미리보기·"다음에도 이렇게" 저장)
  rules: RuleRow[];
  busy: boolean;
  // 지금 보고 있는 부서, 로그인 사용자, 부서 구성원(담당자 후보 · Fabrikam 월드ID)
  dept: Dept;
  me: Person;
  myEmpId?: string;
  members: Member[];
  // 담당자가 아닌 사람이 처리 중
  behalf: boolean;
  onClose: () => void;
  onCommit: (c: Commit) => Promise<boolean>;
  onAssign: (main: Person | null, others: Person[]) => Promise<boolean>;
  onCloseNA: (reason: string) => Promise<boolean>;
  onMove: (to: Dept, why?: string) => Promise<boolean>;
  onSaveRule?: (r: RuleRow, value: string) => Promise<boolean>;
  // 기준정보 > 기준정보 업로드 화면으로 이동 (극장 0곳일 때 실적·운영계획 파일 올리기)
  onUpload?: () => void;
}

const guideName = (url: string) => {
  try { return decodeURIComponent(url.split("?")[0].split("/").pop() || url); } catch { return url; }
};
// W3가 같은 폴더에 같은 이름의 .docx(수정용 원본)와 .pdf(미리보기)를 함께 저장함
const guideDocUrl = (url: string) => url.split("?")[0].replace(/\.pdf$/i, ".docx");

const EDITABLE: PrizeEvent["status"][] = ["정보입력대기", "배분안검수", "보류", "오류"];
const asPerson = (m: Member): Person => ({ name: m.name, email: m.email });

// 담당: 주 담당 1명 + 함께 담당 여러 명, 내가 담당, 부서 가져오기·넘기기 (설계안 3.1 건 상세 머리)
function OwnerBar({ e, dept, me, members, busy, ro, onAssign, onPull, onAskMove }: {
  e: PrizeEvent; dept: Dept; me: Person; members: Member[]; busy: boolean;
  // 다른 부서 건: 담당 표시만, 담당 지정·부서 이동 없음
  ro: boolean;
  onAssign: (main: Person | null, others: Person[]) => Promise<boolean>;
  onPull: () => void;
  onAskMove: () => void;
}) {
  const ed = deptOf(e);
  const pool = members.filter((m) => m.active && m.type === "구성원" && m.depts.includes(ed === "미지정" ? dept : ed));
  const [edit, setEdit] = useState(false);
  const [main, setMain] = useState(e.assignee?.email ?? "");
  const [others, setOthers] = useState<string[]>((e.assignees ?? []).map((p) => p.email));
  const owners = ownersOf(e);
  const closed = e.status === "완료" || e.status === "해당없음";
  const find = (email: string): Person | null => {
    const m = pool.find((x) => sameMail(x.email, email)) ?? members.find((x) => sameMail(x.email, email));
    if (m) return asPerson(m);
    return [e.assignee, ...(e.assignees ?? []), me].find((p) => p && sameMail(p.email, email)) ?? null;
  };
  const start = () => { setMain(e.assignee?.email ?? ""); setOthers((e.assignees ?? []).map((p) => p.email)); setEdit(true); };
  const save = async () => {
    const m = main ? find(main) : null;
    const os = others.filter((x) => !sameMail(x, main)).map(find).filter((p): p is Person => !!p);
    if (await onAssign(m, os)) setEdit(false);
  };
  // 주 담당이 없으면 내가 주 담당, 있으면 함께 담당에 추가
  const claim = () => (e.assignee ? onAssign(e.assignee, [...(e.assignees ?? []), me]) : onAssign(me, (e.assignees ?? []).filter((p) => !sameMail(p.email, me.email))));
  const toggle = (email: string) => setOthers((xs) => (xs.some((x) => sameMail(x, email)) ? xs.filter((x) => !sameMail(x, email)) : [...xs, email]));
  // 명단에서 빠진 기존 담당자도 목록에 남김
  const choices = [...pool.map(asPerson), ...owners.filter((p) => !pool.some((m) => sameMail(m.email, p.email)))];

  return (
    <div className="downer">
      <div className="dorow">
        <span className="dol">담당</span>
        {ro && <DeptBadge d={ed} small />}
        {owners.length
          ? owners.map((p, i) => <span key={p.email || p.name} className={`dop ${i === 0 && e.assignee ? "main" : ""}`} title={p.email}>{personName(p)}{i === 0 && e.assignee ? "(주)" : ""}</span>)
          : <span className="dop none">담당자 미지정</span>}
        {ro ? (
          <><div className="sp" /><span className="tag t-gray">보기 전용 · {ed} 담당 건</span></>
        ) : (<>
        {!edit && <button type="button" className="lnk" disabled={busy} onClick={start}>+ 담당자</button>}
        {!edit && !isOwner(e, me.email) && <button type="button" className="btn s" disabled={busy} onClick={claim}>내가 담당</button>}
        <div className="sp" />
        {ed === "미지정"
          ? <button type="button" className="btn s p" disabled={busy} onClick={onPull}>우리 부서({dept})로 가져오기</button>
          : !closed && <button type="button" className="btn s" disabled={busy} onClick={onAskMove}>다른 부서로 넘기기</button>}
        </>)}
      </div>
      {edit && !ro && (
        <div className="doedit">
          <label>주 담당</label>
          <select value={main} onChange={(x) => setMain(x.target.value)}>
            <option value="">없음</option>
            {choices.map((p) => <option key={p.email} value={p.email}>{personName(p)} · {p.email}</option>)}
          </select>
          <label>함께 담당</label>
          <div className="seg">
            {choices.filter((p) => !sameMail(p.email, main)).map((p) => (
              <button key={p.email} type="button" className={others.some((x) => sameMail(x, p.email)) ? "on" : ""} onClick={() => toggle(p.email)}>{personName(p)}</button>
            ))}
            {!choices.length && <small>{ed === "미지정" ? dept : ed} 부서 구성원이 없습니다 · 부서 구성원 화면에서 추가</small>}
          </div>
          <div className="dbtns">
            <button type="button" className="btn s" disabled={busy} onClick={() => setEdit(false)}>취소</button>
            <button type="button" className="btn s p" disabled={busy} onClick={save}>담당자 저장</button>
          </div>
        </div>
      )}
    </div>
  );
}

// 해당 없음 종료 · 다른 부서로 넘기기 사유 입력 (iframe 안이라 window.prompt 대신 화면 안에서 받음)
function Ask({ title, hint, placeholder, ok, need, busy, onOk, onCancel }: {
  title: string; hint: string; placeholder: string; ok: string; need: boolean; busy: boolean;
  onOk: (v: string) => void; onCancel: () => void;
}) {
  const [v, setV] = useState("");
  const blocked = need && !v.trim();
  return (
    <div className="dask">
      <b>{title}</b><small>{hint}</small>
      <textarea rows={2} value={v} autoFocus placeholder={placeholder} onChange={(x) => setV(x.target.value)} onKeyDown={(x) => { if (x.key === "Escape") { x.stopPropagation(); onCancel(); } }} />
      <div className="dbtns">
        <button type="button" className="btn s" disabled={busy} onClick={onCancel}>취소</button>
        <button type="button" className="btn s p" disabled={busy || blocked} onClick={() => onOk(v.trim())}>{ok}</button>
      </div>
    </div>
  );
}

const noop = () => undefined;

export function Drawer({ e, log, mails, live, theaters, rules, busy, dept, me, myEmpId, members, behalf, onClose, onCommit, onAssign, onCloseNA, onMove, onSaveRule, onUpload }: Props) {
  // 다른 부서 건(특별관 공유)은 보기 전용. 처리는 담당 부서만
  const ro = !canHandle(e, dept);
  const prizeNos = prizeNoOptions(deptOf(e), rules);
  const [tab, setTab] = useState(0);
  // 경품번호가 하나뿐인 부서(IMC)는 비어 있으면 미리 채움
  const [form, setForm] = useState<Record<string, string>>(() =>
    !ro && EDITABLE.includes(e.status) && prizeNos.length === 1 && !(e.fields.PrizeNo ?? "").trim() ? { ...e.fields, PrizeNo: prizeNos[0].no } : e.fields);
  const [type, setType] = useState<EventType>(e.type);
  const [format, setFormat] = useState(e.format ?? "");
  const [mode, setMode] = useState(e.specialPrizeMode ?? "");
  const [ask, setAsk] = useState<null | "na" | "move">(null);
  // 목업은 저장하지 않으므로 임시 음수 ID로 변경 비교만 함
  const [base, setBase] = useState<AllocRow[]>(() => (live ? [] : draftFor(e).map((r, i) => ({ ...r, id: -(i + 1) }))));
  const [rows, setRows] = useState<AllocRow[]>(base);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [rev, setRev] = useState(0);
  const [movies, setMovies] = useState<MovieRow[]>(() => (live ? [] : mockMovies(e.title, e.start)));
  const [movieBusy, setMovieBusy] = useState(false);
  const [movieErr, setMovieErr] = useState("");
  const [mvNew, setMvNew] = useState({ code: "", title: "", format: "" });
  const [detailLoading, setDetailLoading] = useState(live);
  const [detailErr, setDetailErr] = useState("");

  // 실데이터: 배분안·대상영화는 상세를 열 때와 단계가 바뀔 때 다시 읽음
  useEffect(() => {
    if (!live) return;
    let alive = true;
    setDetailLoading(true);
    loadEventDetail(e.id)
      .then((d) => {
        if (!alive) return;
        setBase(d.sites);
        setRows(d.sites);
        setExcluded(new Set(d.sites.flatMap((r, i) => (r.off ? [i] : []))));
        setMovies(d.movies);
        setDetailErr("");
      })
      .catch((err) => { if (alive) setDetailErr((err as Error).message ?? String(err)); })
      .finally(() => { if (alive) setDetailLoading(false); });
    return () => { alive = false; };
  }, [live, e.id, e.status, rev]);

  const types: EventType[] = live && e.type !== "얼터" ? ["전사대상", "단독개봉"] : ["전사대상", "단독개봉", "얼터"];
  const typeTouched = type !== e.type;
  // 건 추가로 직접 등록한 건 (IntakeSource 수동등록). 예전 건은 IntakeSource 가 비어 있어 원본 메일 유무로 봄
  const manual = e.intakeSource ? e.intakeSource !== "메일" : !e.mails;
  const ev = { ...e, type };
  const alt = type === "얼터";
  const infoStage = e.status === "정보입력대기";
  const editable = !ro && EDITABLE.includes(e.status);
  const allocMissing = missingFor(ev, "alloc", form);
  const cosMissing = missingFor(ev, "cos", form);
  const gate = infoStage ? allocMissing : e.status === "배분안검수" ? cosMissing : [];
  // IMC 건은 특별관 포맷(SpecialFormat) 필수
  const ed = deptOf(e);
  const imc = ed === "IMC";
  const fmtMissing = imc && !format && (infoStage || e.status === "배분안검수");
  const gateLabels = [...gate.map(labelOf), ...(fmtMissing ? ["특별관 포맷"] : [])];
  const missing = gateLabels.length;
  const siteEdit = { base, rows, excluded };
  const siteChanges = e.status === "배분안검수" && !detailLoading ? siteDiff(siteEdit) : [];
  const modeTouched = mode !== (e.specialPrizeMode ?? "");
  const fieldsDirty = typeTouched || modeTouched || format !== (e.format ?? "") || Object.keys(form).some((k) => (form[k] ?? "") !== (e.fields[k] ?? ""));
  const dirty = fieldsDirty || siteChanges.length > 0;
  // AI안 = 배분 스킬이 처음 낸 수량 (마지막 저장본이 아님). 사전 합의·직접 추가도 풀림
  const resetAlloc = () => {
    setRows(aiProposal(base));
    setExcluded(new Set());
  };
  const action = ro ? null : primaryAction(ev);
  // COS 등록 담당자 = 주 담당자의 Fabrikam 월드ID. 없으면 공용 ID로 등록하고 실제 담당자 이름은 처리 기록에 남김 (Fabrikam 11/12 회신)
  const toCos = action?.next === "COS등록대기";
  const cosPerson = e.assignee ?? null;
  const ownEmpId = cosPerson
    ? members.find((m) => sameMail(m.email, cosPerson.email))?.fabrikamEmpId || (sameMail(cosPerson.email, me.email) ? myEmpId : undefined)
    : undefined;
  const cosEmpId = cosPerson ? ownEmpId || COS_SHARED_EMP_ID : undefined;
  const cosNote = cosPerson ? `COS 담당자 ${personName(cosPerson)} (${ownEmpId ? `월드ID ${ownEmpId}` : `공용 ID ${COS_SHARED_EMP_ID}`})` : undefined;
  const mine = !ro && MY_STATUSES.includes(e.status);
  const ai = AI_STATUSES.includes(e.status);
  const cur = e.status === "오류" ? 2 : e.status === "보류" ? 1 : stepIndex(e.status);
  const label = STATUS_LABEL[e.status];
  const picked = movies.filter((m) => m.on).length;
  // 대상영화 체크는 COS 등록 전까지 바로 저장. 특별관 건은 그 포맷이 아닌 상품을 표시하고 한 번에 거를 수 있음
  const movieEditable = live ? editable : !ro;
  const movieFmt = format || e.format || "";
  const fmtKnown = formatMatch("", movieFmt) !== null;
  const otherFmt = (m: MovieRow) => formatMatch(m.format, movieFmt) === false;
  const fmtOnly = movies.map((m) => ({ ...m, on: !otherFmt(m) }));
  const canPickFmt = fmtKnown && movies.some(otherFmt) && movies.some((m, i) => m.on !== fmtOnly[i].on);
  const saveMovies = async (next: MovieRow[]) => {
    const prev = movies;
    setMovies(next);
    if (!live) return;
    const changes = next.flatMap((m, i) => (m.id != null && m.on !== prev[i]?.on ? [{ id: m.id, excluded: !m.on }] : []));
    if (!changes.length) return;
    setMovieBusy(true);
    try {
      await setMoviesExcluded(changes);
      setMovieErr("");
    } catch (err) {
      setMovieErr(`대상영화 선택을 저장하지 못했습니다 · ${(err as Error).message ?? String(err)}`);
      // 일부만 저장됐을 수 있으므로 저장된 값을 다시 읽음 (배분안 편집은 건드리지 않음)
      await loadEventDetail(e.id).then((d) => setMovies(d.movies)).catch(() => setMovies(prev));
    } finally {
      setMovieBusy(false);
    }
  };
  // 영화상품 API 전까지 영화상품번호 직접 입력. 영화명을 비우면 건의 영화명으로 넣음
  const mvCode = mvNew.code.trim();
  const mvDup = !!mvCode && movies.some((m) => m.code.trim() === mvCode);
  const addOne = async () => {
    if (!mvCode || mvDup) return;
    const m = { code: mvCode, title: mvNew.title.trim() || e.title, format: mvNew.format.trim() };
    const clear = () => setMvNew({ code: "", title: "", format: "" });
    if (!live) {
      setMovies((p) => [...p, { ...m, on: true, kind: "", category: "", release: "" }]);
      clear();
      return;
    }
    setMovieBusy(true);
    try {
      const row = await addMovie(e.id, m);
      setMovies((p) => [...p, row]);
      clear();
      setMovieErr("");
    } catch (err) {
      setMovieErr(`대상영화를 추가하지 못했습니다 · ${(err as Error).message ?? String(err)}`);
    } finally {
      setMovieBusy(false);
    }
  };
  const removeOne = async (i: number) => {
    const m = movies[i];
    if (!live || m.id == null) {
      setMovies((p) => p.filter((_, j) => j !== i));
      return;
    }
    setMovieBusy(true);
    try {
      await deleteMovie(m.id);
      setMovies((p) => p.filter((x) => x.id !== m.id));
      setMovieErr("");
    } catch (err) {
      setMovieErr(`대상영화를 삭제하지 못했습니다 · ${(err as Error).message ?? String(err)}`);
    } finally {
      setMovieBusy(false);
    }
  };
  const activeTheaters = rows.length - excluded.size;
  const noImage = !e.imageUrl;
  const set = (k: string) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const cosRules = getRules().filter((r) => r.group === "COS기본값");
  const fieldNeed = (k: string) => editable && gate.includes(k);
  const fieldLater = (k: string) => editable && infoStage && !allocMissing.includes(k) && cosMissing.includes(k);

  let ctaTitle = "";
  let ctaSub = "";
  let disabled = busy;
  let noSites = false;
  switch (e.status) {
    case "메일수신":
      ctaTitle = "메일 분석 중";
      ctaSub = "항목 추출이 끝나면 정보 입력 단계로 이동";
      break;
    case "정보입력대기":
      ctaTitle = missing ? `필수 항목 ${missing}개 미입력` : "입력 완료";
      ctaSub = missing ? gateLabels.join(" · ") : alt ? "얼터 이벤트: 배분 없이 상영 전 지점 진행 · 승인 시 COS 등록 단계로 이동" : `승인 시 ${type} 기준으로 극장 배분 계산`;
      disabled ||= missing > 0;
      break;
    case "배분안검수": {
      const total = allocSum(rows, excluded);
      const d = total - (e.qty ?? 0);
      ctaTitle = missing ? `COS 등록 필수 항목 ${missing}개 미입력` : `${activeTheaters}개 극장 · ${total.toLocaleString()}개`;
      ctaSub = missing ? `이벤트 정보 탭에서 입력 · ${gateLabels.join(" · ")}` : d ? `메일 수량과 ${d > 0 ? "+" : ""}${d.toLocaleString()} 차이 · 확인 후 승인` : "메일 수량과 일치 · 승인 시 COS 등록";
      disabled ||= missing > 0;
      // 배분안을 다 읽기 전이거나, 배분한 극장·수량이 없으면 COS 등록으로 넘기지 않음
      if (detailLoading) {
        ctaTitle = "배분안 불러오는 중";
        ctaSub = "잠시 후 승인할 수 있어요";
        disabled = true;
        noSites = true;
      } else if (detailErr) {
        ctaTitle = "배분안을 불러오지 못함";
        ctaSub = "창을 닫았다가 다시 열어 주세요";
        disabled = true;
        noSites = true;
      } else if (activeTheaters <= 0 || total <= 0) {
        ctaTitle = "배분한 극장 없음";
        ctaSub = `극장 배분 탭에서 다시 배분하거나 극장을 직접 고른 뒤 저장해 주세요${missing ? ` · COS 등록 필수 항목 ${missing}개도 남음` : ""}`;
        disabled = true;
        noSites = true;
      }
      break;
    }
    case "업무가이드검수":
      ctaTitle = "업무가이드 확인";
      ctaSub = "승인 시 대상 극장 현장 앱 공지 (API 연동 예정)";
      break;
    case "완료":
      ctaTitle = "현장 공지 완료";
      ctaSub = e.note?.text ?? "COS 등록 · 업무가이드 전송 완료";
      break;
    case "오류":
      ctaTitle = "처리 중 오류";
      ctaSub = e.lastError ?? e.note?.text ?? "다시 시도하거나 정보를 수정하세요";
      break;
    case "보류":
      ctaTitle = "보류 중";
      ctaSub = e.note?.text ?? "";
      break;
    case "해당없음":
      ctaTitle = "해당 없음으로 종료";
      ctaSub = e.closeReason ? `사유 · ${e.closeReason}` : "이 부서에서 처리하지 않는 건";
      break;
    default:
      ctaTitle = "AI 처리 중";
      ctaSub = `${label.text} · 완료되면 다음 단계로 자동 이동`;
  }
  // 승인 전 검사의 '승인 불가'(합계 ≠ 메일 수량·날짜 오류)는 버튼을 막고 이유를 보여 줌. '확인 필요'는 누를 때 한 번 더 확인
  const blocked = action && !missing && !noSites && (e.status === "정보입력대기" || e.status === "배분안검수")
    && (action.next === "배분중" || action.next === "COS등록대기")
    ? approvalGate(ev, action.next, {
        type, qty: Number(String(form.Quantity ?? "").replace(/[^\d]/g, "")) || e.qty,
        start: form.StartDate || e.start, end: form.EndDate || e.end,
        releases: movies.filter((m) => m.on).map((m) => m.release).filter(Boolean),
        ...(e.status === "배분안검수" && type !== "얼터" ? { sum: allocSum(rows, excluded) } : {}),
      }).block
    : [];
  if (blocked.length) {
    ctaTitle = "승인 불가";
    ctaSub = blocked.join(" · ");
    disabled = true;
  }
  // COS 등록으로 넘기기 전에 주 담당자 확인
  if (toCos && !missing && !noSites && !blocked.length) {
    if (!cosPerson) {
      ctaTitle = "주 담당자 없음";
      ctaSub = "COS 등록 담당자는 주 담당자입니다 · 위에서 [내가 담당]을 누르거나 담당자를 지정해 주세요";
      disabled = true;
    } else {
      ctaSub += ` · ${cosNote}`;
    }
  }
  const ownerNames = ownersOf(e).map(personName).join(", ") || "미지정";
  // 정정 메일 확인 전에는 승인 버튼이 없음: 정정 메일부터 처리하라고 안내
  if (!ro && correctionBlocks(e)) {
    const hasRows = pendingGroups(e).some((g) => g.items.some((x) => x.item.field));
    ctaTitle = "정정 메일 먼저 처리";
    ctaSub = `위 정정 메일에서 ${hasRows ? "[정정 반영]·[무시] 중 하나를 고르면" : "[확인]을 누르면"} 승인할 수 있어요${missing ? ` · 필수 항목 ${missing}개도 남음` : ""}`;
  }
  if (ro) {
    ctaTitle = `보기 전용 · ${label.text}`;
    ctaSub = `담당 부서: ${ed}, 담당자: ${ownerNames} · 승인·처리는 담당 부서에서`;
  }

  const send = async (next: PrizeEvent["status"] | null, detail: string) => {
    const sites = siteChanges.length ? { edit: siteEdit, changes: siteChanges } : undefined;
    const ok = await onCommit({
      next, detail, ...(editable ? { fields: form, type, format: format || undefined, ...(modeTouched ? { specialMode: mode } : {}) } : {}), sites,
      ...(next === "COS등록대기" ? { cosEmpId, cosNote } : {}),
    });
    // 새로 추가한 행의 ID 반영 및 실패 시 부분 저장 상태 확인을 위해 다시 읽음 (중복 추가 방지)
    if (sites && live && (!ok || !next)) setRev((v) => v + 1);
  };
  const approve = () => { if (action && !disabled) void send(action.next, action.label.replace(" →", "")); };

  // 질문 카드: AllocQuestions 를 저장하고, 다른 쪽을 고른 경우 AI안 행을 바꾼 배분안도 함께 저장
  const applyCard = async (q: QApply) => {
    const edit = q.rows ? { base, rows: q.rows, excluded: q.excluded ?? new Set<number>() } : null;
    const ok = await onCommit({ next: null, detail: q.detail, allocQuestions: q.allocQuestions, sites: edit ? { edit, changes: siteDiff(edit) } : undefined });
    if (!edit) return ok;
    // 실데이터: 새 행 ID 반영·부분 저장 확인을 위해 다시 읽음
    if (live) setRev((v) => v + 1);
    else if (ok) {
      let tmp = Math.min(0, ...base.map((r) => r.id ?? 0), ...edit.rows.map((r) => r.id ?? 0));
      const next = edit.rows.map((r, i) => ({ ...r, id: r.id ?? --tmp, off: edit.excluded.has(i) }));
      setBase(next);
      setRows(next);
      setExcluded(new Set(edit.excluded));
    }
    return ok;
  };

  const guideState = (i: number): "wait" | "run" | "done" | "api" => {
    if (i === 2) return "api";
    if (i === 0) return e.guideUrl || e.status === "업무가이드검수" || e.status === "완료" ? "done" : e.status === "업무가이드생성중" ? "run" : "wait";
    return e.status === "완료" ? "done" : e.status === "업무가이드검수" ? "run" : "wait";
  };

  const tabs = [
    "이벤트 정보",
    alt ? "극장 배분 · 전 지점" : `극장 배분${["배분안검수", "COS등록대기", "COS등록중", "업무가이드생성중", "업무가이드검수", "완료"].includes(e.status) ? ` · ${activeTheaters}` : ""}`,
    `대상영화${detailLoading ? "" : ` · ${picked}`}`,
    "업무가이드",
    "메일 · 이력",
  ];

  const renderFields = (list: FieldMeta[]) =>
    list.map((f) => (
      <Field key={f.key} label={f.label} need={fieldNeed(f.key)} later={fieldLater(f.key)} full={f.full}>
        <FieldInput f={f} value={form[f.key] ?? ""} set={set(f.key)} disabled={!editable} prizeNos={prizeNos} />
      </Field>
    ));

  return (
    <aside className="drawer" style={{ "--h": e.hue } as React.CSSProperties}>
      <div className="dhero">
        <div className="bg" />
        <div className="poster"><s>Fabrikam</s><b>{e.title}</b></div>
        <div className="dmeta">
          <div className="dtags"><DeptBadge d={ed} small /><TagView tag={label} />{e.format && <span className="dfmt">{e.format}</span>}{modeOf(e.specialPrizeMode) && <span className="dfmt" title={modeOf(e.specialPrizeMode)!.hint}>경품 방식 {e.specialPrizeMode}</span>}{ro && <span className="tag t-gray">보기 전용</span>}</div>
          <h2>{e.title}</h2>
          <div className="s"><span>{e.prize}</span><span>{e.start} – {e.end}</span><span>{e.qty == null ? "상영 전 지점" : `${e.qty.toLocaleString()}개`}</span><span>{e.mails > 1 ? `메일 ${e.mails}통 병합` : e.mails ? "메일 1통" : manual ? "직접 등록" : "메일 0통"}</span></div>
          <div>
            <span className="seg2">
              {types.map((t) => (
                <a key={t} className={type === t ? "on" : ""} onClick={() => { if (infoStage && !ro) setType(t); }} style={infoStage && !ro ? undefined : { cursor: "default" }}>{t}</a>
              ))}
            </span>
            <span className="ainote">
              {typeTouched ? <><b>직접 변경</b> · 승인 시 {alt ? "배분 없이 진행" : "배분 다시 계산"}</> : manual ? <><b>직접 등록</b> · 등록할 때 고른 유형</> : <><b>✦ AI 판단</b> · {e.missing?.some((m) => m.startsWith("EventType")) ? "메일에 단서 없음 · 기본값" : "메일 내용 기준"}</>}
            </span>
          </div>
        </div>
        <button className="close" onClick={onClose}>✕</button>
      </div>

      <OwnerBar e={e} dept={dept} me={me} members={members} busy={busy} ro={ro} onAssign={onAssign}
        onPull={() => onMove(dept)} onAskMove={() => setAsk(ask === "move" ? null : "move")} />

      <div className="steps">
        {STEPS.map((s, i) => <div key={s} className={i < cur ? "d" : i === cur ? "c" : ""}>{s}</div>)}
      </div>

      <CorrectionBanner e={e} mails={mails} busy={busy} ro={ro} owner={ed} onCommit={onCommit} onMail={() => setTab(4)} onApplied={(p) => setForm((f) => ({ ...f, ...p }))} />
      <div className="cta">
        <div style={{ flex: 1 }}><b>{ctaTitle}</b><small>{ctaSub}</small></div>
        {ai && <span className="tag t-ai"><span className="spin" />처리 중</span>}
        {busy && <span className="tag t-gray"><span className="spin" />저장 중</span>}
        {behalf && (editable || mine) && <span className="tag t-amb" title="담당자가 아니어서 처리 이력에 '대신 처리'로 남습니다">처리자 {me.name} (대신 처리)</span>}
        {editable && dirty && <button className="btn" disabled={busy} onClick={() => send(null, fieldsDirty ? "정보 수정" : "배분 수정")} title={siteChanges.join("\n") || undefined}>저장{siteChanges.length ? ` · 배분 ${siteChanges.length}건` : ""}</button>}
        {mine && <button className="btn" disabled={busy} onClick={() => send("보류", "보류")}>보류</button>}
        {editable && <button className="btn" disabled={busy} onClick={() => setAsk(ask === "na" ? null : "na")}>해당 없음</button>}
        {action && <button className="btn p" disabled={disabled} onClick={approve}>{action.label}</button>}
      </div>

      {ask === "na" && (
        <Ask title="해당 없음으로 종료" hint="이 부서에서 처리하지 않는 건으로 끝냅니다. 지우지 않으므로 같은 메일이 다시 와도 새 건이 생기지 않습니다." placeholder="사유 (필수) · 예: 특별관 전용 경품이라 IMC에서 진행"
          ok="해당 없음으로 종료" need busy={busy} onCancel={() => setAsk(null)} onOk={async (v) => { if (await onCloseNA(v)) setAsk(null); }} />
      )}
      {ask === "move" && ed !== "미지정" && (
        <Ask title={`${otherDept(ed)} 부서로 넘기기`} hint={`부서와 이벤트 키 앞부분이 ${otherDept(ed)}(으)로 바뀌고 담당자는 비워집니다. 받는 부서에서 담당자를 정합니다.`} placeholder="넘기는 이유 (선택)"
          ok="넘기기" need={false} busy={busy} onCancel={() => setAsk(null)} onOk={async (v) => { if (await onMove(otherDept(ed), v || undefined)) setAsk(null); }} />
      )}

      <div className="tabbar">
        <div className="tabs">
          {tabs.map((t, i) => <a key={i} className={tab === i ? "on" : ""} onClick={() => setTab(i)}>{t}</a>)}
        </div>
      </div>

      <div className="dbody">        {tab === 0 && (
          <div className="pane on">
            <div className="box">
              <h4>실무자 입력 {ro ? <span className="tag t-gray">보기 전용</span> : editable ? <span className={`tag ${missing || correctionBlocks(e) ? "t-red" : "t-ok"}`}>{missing ? `${missing}개 남음` : correctionBlocks(e) ? "정정 확인 필요" : "✓ 승인 가능"}</span> : <span className="tag t-gray">승인됨</span>}</h4>
              {ro && <div className="ref"><div className="v">담당 부서: {ed}, 담당자: {ownerNames} <small>승인·처리는 담당 부서에서</small></div></div>}
              <div className="fg">
                {imc && (
                  <Field label="특별관 포맷" need={editable && fmtMissing}>
                    <select value={format} disabled={!editable} onChange={(x) => setFormat(x.target.value)}>
                      <option value="">선택</option>
                      {[...FORMATS, ...(format && !FORMATS.includes(format) ? [format] : [])].map((f) => <option key={f}>{f}</option>)}
                    </select>
                  </Field>
                )}
                {renderFields(INPUT_FIELDS)}
                <Field label="특별관 경품 방식" full>
                  <select value={mode} disabled={!editable} onChange={(x) => setMode(x.target.value)}>
                    <option value="">선택 안 함</option>
                    {[...SPECIAL_MODES.map((m) => ({ v: m.v as string, label: m.label })), ...(mode && !modeOf(mode) ? [{ v: mode, label: mode }] : [])].map((m) => <option key={m.v} value={m.v}>{m.label}</option>)}
                  </select>
                  {modeOf(mode) && <small style={{ display: "block", marginTop: 6, color: "var(--sub)", fontSize: 12 }}>{modeOf(mode)!.hint}</small>}
                </Field>
              </div>
              {mode === "나" && <div className="ref" style={{ marginTop: 10, borderColor: "rgba(251,191,36,.35)" }}><div className="v" style={{ color: "#fcd34d" }}>{MODE_NA_NOTE}</div></div>}
            </div>
            <div className="box">
              <h4>{manual ? "등록 정보" : <>메일 추출 정보 <span className="tag t-ai">✦ AI 자동입력</span></>}</h4>
              <div className="fg">
                {renderFields(MAIL_FIELDS)}
                <Field label="경품 이미지" full>
                  <div className="prize">
                    {noImage
                      ? <div className="ph" style={{ borderStyle: "dashed", color: "#fda4ab", background: "rgba(255,45,61,.06)", border: "1px dashed rgba(255,45,61,.5)" }}>이미지 없음</div>
                      : live ? <SpImage className="ph" url={e.imageUrl!} /> : <div className="ph">{e.imageUrl}</div>}
                    <div style={{ color: "var(--sub)" }}>{noImage ? `${manual ? "등록된" : "메일 첨부에"} 이미지가 없습니다 · 앱에서 올리기는 준비 중` : manual ? "등록된 이미지" : "메일 첨부파일에서 가져옴"}</div>
                  </div>
                </Field>
              </div>
            </div>
            <div className="box">
              <h4>안내 문구 {!manual && <span className="tag t-ai">✦ AI 초안</span>}</h4>
              <div className="fg">{renderFields(TEXT_FIELDS)}</div>
            </div>
            <details className="adv">
              <summary>COS 등록 기본값 <span className="tag t-gray">규칙 설정 값 적용 · {cosRules.length}개</span></summary>
              <div className="fg">
                {cosRules.map((r) => (
                  <Field key={r.key} label={r.key.replace(/^COS_/, "").replace(/_/g, " ")} full={r.key === "COS_구매인정요일"}>
                    {r.key === "COS_구매인정요일"
                      ? <div className="days">{r.value.split(",").map((d) => <span key={d}>{d.trim()}</span>)}</div>
                      : <input value={r.value} disabled readOnly />}
                  </Field>
                ))}
              </div>
            </details>
          </div>
        )}
        {tab === 1 && (
          <div className="pane on">
            {detailErr && <div className="ref" style={{ borderColor: "rgba(251,191,36,.35)" }}><div className="v" style={{ color: "#fcd34d" }}>배분안을 불러오지 못했습니다 · {detailErr}</div></div>}
            {(e.specialPrizeMode ?? "") === "나" && <div className="ref" style={{ borderColor: "rgba(251,191,36,.35)" }}><div className="v" style={{ color: "#fcd34d" }}>{MODE_NA_NOTE}</div></div>}
            {ro && <div className="ref"><div className="v">보기 전용 · 담당 부서: {ed}, 담당자: {ownerNames}</div></div>}
            {alt ? <SimPane e={e} /> : (
              <fieldset disabled={ro} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                <AllocPane e={e} live={live} loading={detailLoading} theaters={theaters} rows={rows} excluded={excluded}
                  setRows={ro ? noop : setRows} setExcluded={ro ? noop : setExcluded} onReset={ro ? noop : resetAlloc}
                  busy={busy || ro} onRetry={() => { if (!ro) send("배분중", "다시 배분"); }} onUpload={ro ? undefined : onUpload} warns={allocWarnings(log)}
                  top={<QCard e={e} live={live} theaters={theaters} rules={rules} rows={rows} excluded={excluded} busy={busy || ro} onApply={applyCard} onSaveRule={onSaveRule} />} />
              </fieldset>
            )}
          </div>
        )}

        {tab === 2 && (
          <div className="pane on">
            <div className="ref"><div style={{ flex: 1 }}><div className="k">COS 대상영화</div>
              <div className="v">{live ? (movies.length ? <>{movies.length}개 상품 중 {picked}개 선택 <small>영화 마스터에서 찾았거나 직접 입력한 상품 · 선택한 상품만 COS에 등록</small></> : <>{movies.length}개 상품 <small>{movieEditable ? "영화상품 API 연동 전까지 영화상품번호를 직접 입력" : "COS 등록에 사용"}</small></>) : <>'{e.title}' 포함 상품 {movies.length}개 중 {picked}개 선택 <small>패키지 상품은 기본 제외</small></>}</div></div>
              {movieEditable && canPickFmt && <button type="button" className="btn s" disabled={busy || movieBusy} onClick={() => saveMovies(fmtOnly)}>{movieFmt} 상품만 선택</button>}
              {!live && !ro && <button className="btn s">+ 영화 검색</button>}</div>
            {movieErr && <div className="ref" style={{ borderColor: "rgba(251,191,36,.35)" }}><div className="v" style={{ color: "#fcd34d" }}>{movieErr}</div></div>}
            <div className="box">
              {movieEditable && !detailLoading && (
                <>
                  <div className="mvadd">
                    <input aria-label="영화상품번호" placeholder="영화상품번호" style={{ width: 150 }} value={mvNew.code} disabled={busy || movieBusy}
                      onChange={(x) => { const v = x.target.value; setMvNew((p) => ({ ...p, code: v })); }}
                      onKeyDown={(x) => { if (x.key === "Enter") { x.preventDefault(); void addOne(); } }} />
                    <input aria-label="영화명" placeholder={`영화명 · 비우면 '${e.title}'`} style={{ flex: 1 }} value={mvNew.title} disabled={busy || movieBusy}
                      onChange={(x) => { const v = x.target.value; setMvNew((p) => ({ ...p, title: v })); }}
                      onKeyDown={(x) => { if (x.key === "Enter") { x.preventDefault(); void addOne(); } }} />
                    <input aria-label="포맷" list="mv-fmt" placeholder={`포맷 (예: ${movieFmt && movieFmt !== "기타" ? movieFmt : "2D"})`} style={{ width: 150 }} value={mvNew.format} disabled={busy || movieBusy}
                      onChange={(x) => { const v = x.target.value; setMvNew((p) => ({ ...p, format: v })); }}
                      onKeyDown={(x) => { if (x.key === "Enter") { x.preventDefault(); void addOne(); } }} />
                    <datalist id="mv-fmt">{["2D", ...FORMATS.filter((f) => f !== "기타")].map((f) => <option key={f} value={f} />)}</datalist>
                    <button type="button" className="btn s" disabled={!mvCode || mvDup || busy || movieBusy} onClick={() => void addOne()}>+ 추가</button>
                  </div>
                  {mvDup && <div style={{ color: "#fcd34d", fontSize: 12, margin: "-4px 0 10px" }}>이미 목록에 있는 영화상품번호입니다</div>}
                </>
              )}
              {detailLoading ? (
                <div style={{ textAlign: "center", padding: "30px 0", color: "var(--mute)" }}><span className="spin" /> 대상영화 불러오는 중</div>
              ) : !movies.length ? (
                <div style={{ textAlign: "center", padding: "30px 0", color: "var(--mute)" }}>{e.status === "메일수신" ? "메일 분석이 끝나면 영화 마스터에서 찾은 대상영화가 표시됩니다" : movieEditable ? "영화 마스터에서 찾은 상품이 없습니다 · 위 칸에 영화상품번호를 넣어 추가해 주세요" : "영화 마스터에서 찾은 대상영화가 없습니다 (EventMovies)"}</div>
              ) : (
                <table className="mv">
                  <thead><tr><th /><th>영화코드</th><th>영화명</th><th>영진위 포맷</th><th>영화종류</th><th>상품카테고리</th><th>개봉일</th>{movieEditable && <th />}</tr></thead>
                  <tbody>
                    {movies.map((m, i) => (
                      <tr key={`${m.code}-${i}`} className={m.on ? "" : "un"}>
                        <td><input type="checkbox" className="ck" checked={m.on} disabled={!movieEditable || busy || movieBusy} onChange={() => saveMovies(movies.map((x, j) => (j === i ? { ...x, on: !x.on } : x)))} /></td>
                        <td style={{ fontVariantNumeric: "tabular-nums" }}>{m.code || "—"}</td><td><b>{m.title}</b></td>
                        <td>{m.format || "—"}{otherFmt(m) && <span className="tag" style={{ marginLeft: 6, background: "rgba(148,163,184,.15)", color: "var(--mute)" }}>{movieFmt} 아님</span>}</td>
                        <td>{m.kind || "—"}</td><td>{m.category || "—"}</td><td>{m.release || "—"}</td>
                        {movieEditable && <td style={{ textAlign: "right" }}><button type="button" className="btn s" disabled={busy || movieBusy} onClick={() => void removeOne(i)}>삭제</button></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {!live && <p style={{ color: "var(--mute)", fontSize: 12, margin: "14px 0 0" }}>영화 마스터에서 제목이 포함된 상품을 모두 자동 선택 · 체크 해제 시 COS 대상영화에서 제외</p>}
              {live && movies.length > 0 && <p style={{ color: "var(--mute)", fontSize: 12, margin: "14px 0 0" }}>{fmtKnown ? `특별관 건은 ${movieFmt} 상품만 자동 선택 · ` : ""}체크를 해제한 상품은 COS 등록에서 제외{!ro && !movieEditable ? " · COS 등록 단계부터는 바꿀 수 없음" : ""}</p>}
            </div>
          </div>
        )}

        {tab === 3 && (
          <div className="pane on">
            <div className="gsteps">
              {[
                ["업무가이드 생성", "COS 등록 완료 후 Word 양식으로 자동 생성"],
                ["실무자 검수", "내용 확인 · 틀린 곳은 Word에서 고친 뒤 승인"],
                ["현장 앱 전송", "대상 극장 현장 앱에 공지 등록. Fabrikam API 제공 시 활성화"],
              ].map(([t, p], i) => {
                const st = guideState(i);
                return (
                  <div key={t} className={`gs ${st === "wait" || st === "api" ? "wait" : ""}`}>
                    <div className="n">0{i + 1}</div><b>{t}</b><p>{p}</p>
                    {st === "wait" && <span className="tag t-gray">대기</span>}
                    {st === "run" && <span className="tag t-ai"><span className="spin" />{i === 0 ? "생성 중" : "검수 대기"}</span>}
                    {st === "done" && <span className="tag t-ok">✓ 완료</span>}
                    {st === "api" && <span className="tag t-amb">API 연동 예정</span>}
                  </div>
                );
              })}
            </div>
            {e.guideUrl ? (
              <div className="box guide">
                <div className="pdf doc">W</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <b>{guideName(guideDocUrl(e.guideUrl))}</b>
                  <small>{e.status === "업무가이드검수" ? "틀린 내용은 Word에서 바로 고치면 저장됩니다 · 확인 후 위에서 승인" : "생성된 업무가이드 (Word)"}</small>
                </div>
                {live && <a className="btn p" href={`${guideDocUrl(e.guideUrl)}?web=1`} target="_blank" rel="noreferrer">Word에서 수정</a>}
                {live && <a className="btn" href={e.guideUrl} target="_blank" rel="noreferrer">PDF</a>}
              </div>
            ) : null}
            {e.guideUrl && live && <p className="guide-note">아래는 처음 생성된 내용의 미리보기입니다. Word에서 고친 내용은 Word 파일에 저장되고, 여기에는 바로 보이지 않습니다.</p>}
            {e.guideUrl && live && <PdfView load={() => loadGuidePdf(e.guideUrl!)} deps={[e.guideUrl]} />}
            {e.guideUrl ? null : (
              <div className="a4">
                <div><i style={{ width: "60%", height: 16 }} /><i /><i style={{ width: "80%" }} /><div className="im" /><i /><i style={{ width: "70%" }} /></div>
                <div><i style={{ width: "40%" }} /><i /><i /><i style={{ width: "90%" }} /><i /><i style={{ width: "60%" }} /><i /><i style={{ width: "75%" }} /><i /><i style={{ width: "50%" }} /></div>
                <div className="ov">{e.status === "업무가이드생성중" ? <span><span className="spin" /> 업무가이드 생성 중</span> : "COS 등록이 끝나면 업무가이드를 만듭니다"}</div>
              </div>
            )}
          </div>
        )}
        {tab === 4 && (
          <div className="pane on">
            <div className="box">
              <h4>원본 메일 {e.mails}통</h4>
              {!e.mails ? (
                <div className="mail"><small>{manual ? "직접 등록한 건 · 원본 메일 없음" : "연결된 메일 없음 (SourceMailIds)"}</small></div>
              ) : live ? (
                <>
                  {mails.map((m) => (
                    <div key={m.id ?? m.messageId} className="mail"><b>{m.subject}</b><br /><small>{m.sender} · {m.receivedAt ? new Date(m.receivedAt).toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}{m.attachments ? ` · 📎 ${m.attachments}` : ""}</small></div>
                  ))}
                  {mails.length < e.mails && <div className="mail"><small>{e.mails - mails.length}통은 메일 목록에서 찾지 못함 (SourceMailIds {e.mailIds?.join(", ")})</small></div>}
                </>
              ) : (
                <>
                  <div className="mail"><b>[{e.distributor}] {e.title} 현장경품 안내</b><br /><small>10/01 09:12{noImage ? "" : ` · 📎 ${e.title}.jpg`}</small></div>
                  {e.mails > 1 && <div className="mail"><b>RE: {e.title} 수량 변경</b><br /><small>10/02 14:30 · 같은 이벤트로 자동 병합</small></div>}
                </>
              )}
            </div>
            <div className="box">
              <h4>처리 이력</h4>
              <div className="tl">
                {[...log].reverse().map((l, i) => <div key={i}>{l.text}<small>{l.meta}</small></div>)}
                {!live && !manual && (
                  <>
                    {e.mails > 1 && <div>메일 병합 (수량 갱신)<small>10/02 14:41 · AI</small></div>}
                    <div>유형 판단: {e.type} (발신 {e.distributor})<small>10/01 09:19 · AI</small></div>
                    {!noImage && <div>경품 이미지 수집<small>10/01 09:20 · 자동</small></div>}
                    <div>이벤트 생성<small>10/01 09:19 · AI</small></div>
                  </>
                )}
                {live && !log.length && <div>이력 없음<small>ActivityLog</small></div>}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
