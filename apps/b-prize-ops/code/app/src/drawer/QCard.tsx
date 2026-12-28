import { useEffect, useMemo, useState } from "react";
import type { AllocRow, PrizeEvent, RuleRow, Theater } from "../types";
import { Q_ASK_KEY, encodeAllocQ, findQuestions, parseAllocQ, readChoices, type AllocQ, type Choices, type QFind, type QKey, type QOption, type RuleMap, type SimEvent } from "../lib/allocate";
import { Q_EXPLAIN, Q_HINT, Q_LABEL, autoKeys, fmtNames, hasManualEdits, loadQFiles, nextAq, pendingKeys, qTitle, rebalanceOpt, replaceAi, simEventOf, type QFiles } from "../lib/qcard";
import { askOf, askText } from "../lib/rules";
import { deptOf } from "../lib/deptKey";
import "./qcard.css";

export interface QApply {
  // ActivityLog 문구
  detail: string;
  // 저장할 Events.AllocQuestions
  allocQuestions: string;
  // 배분안을 바꿀 때만: 새 행과 제외 행
  rows?: AllocRow[];
  excluded?: Set<number>;
}

interface Props {
  e: PrizeEvent;
  live: boolean;
  theaters: Theater[];
  // 건 부서의 규칙
  rules: RuleRow[];
  rows: AllocRow[];
  excluded: Set<number>;
  busy: boolean;
  onApply: (x: QApply) => Promise<boolean>;
  onSaveRule?: (r: RuleRow, v: string) => Promise<boolean>;
}

const errText = (err: unknown) => (err as Error)?.message ?? String(err);

// 배분안 검수: 정책이 애매한 항목을 카드로 묻고, 고르면 미리 계산한 결과로 AI안 극장을 바꿈
export function QCard({ e, live, theaters, rules, rows, excluded, busy, onApply, onSaveRule }: Props) {
  const aq = useMemo(() => parseAllocQ(e.allocQuestions), [e.allocQuestions]);
  const review = e.status === "배분안검수";
  const pending = review ? pendingKeys(aq) : [];
  const auto = autoKeys(aq);
  const show = pending.length > 0;
  const salesPath = aq?.sales ?? "";
  const planPath = aq?.plan ?? "";
  const fileKey = `${live}|${salesPath}|${planPath}`;

  const [files, setFiles] = useState<{ key: string; data?: QFiles; err?: string } | null>(null);
  const [keep, setKeep] = useState<Partial<Record<QKey, boolean>>>({});
  const [confirm, setConfirm] = useState<{ k: QKey; o: QOption } | null>(null);
  const [working, setWorking] = useState(false);

  // 카드가 보일 때만 파일을 읽음 (같은 파일은 lib/qcard 에서 한 번만 받음)
  useEffect(() => {
    if (!show) return;
    let alive = true;
    loadQFiles(salesPath, planPath, live).then(
      (data) => { if (alive) setFiles({ key: fileKey, data }); },
      (err) => { if (alive) setFiles({ key: fileKey, err: errText(err) }); },
    );
    return () => { alive = false; };
  }, [show, salesPath, planPath, live, fileKey]);

  const ruleSig = JSON.stringify(rules.map((r) => [r.key, r.value]));
  const ruleMap = useMemo<RuleMap>(() => Object.fromEntries(JSON.parse(ruleSig) as [string, string][]), [ruleSig]);
  const sevSig = JSON.stringify(simEventOf(e));
  const sev = useMemo<SimEvent>(() => JSON.parse(sevSig), [sevSig]);
  const choicesSig = JSON.stringify(aq?.choices ?? {});
  const rec = useMemo(() => { try { return readChoices(ruleMap); } catch { return null; } }, [ruleMap]);

  const cur = files?.key === fileKey ? files : null;
  const data = cur?.data;
  const qf = useMemo<QFind | { error: string } | null>(() => {
    if (!show || !data) return null;
    try {
      return findQuestions(sev, theaters, data.sales, ruleMap, data.plan, JSON.parse(choicesSig) as Choices);
    } catch (err) {
      return { error: errText(err) };
    }
  }, [show, data, sev, theaters, ruleMap, choicesSig]);

  if (!aq || (!show && !auto.length)) return null;

  const found = qf && "base" in qf ? qf : null;
  const base = found?.base ?? null;
  const error = cur?.err ?? (qf && "error" in qf ? qf.error : base && !base.ok ? base.error : "");
  const loading = show && !error && !found;
  const items = found && base?.ok ? [...found.ask, ...found.auto] : [];
  const target = e.qty ?? 0;
  const ropt = rebalanceOpt(e.type, ruleMap, theaters);
  const lock = busy || working;

  const ruleRow = (k: string) => rules.find((r) => r.key === k && (r.dept ?? "콘텐츠운영") === deptOf(e));
  const canKeep = !!onSaveRule && !!ruleRow(Q_ASK_KEY);

  // "다음에도 이렇게": 부서 규칙 값을 고른 값으로, 그 항목은 다음부터 묻지 않음
  const saveKeep = async (k: QKey, value: string) => {
    const qRow = ruleRow(k);
    const askRow = ruleRow(Q_ASK_KEY);
    if (!onSaveRule || !qRow || !askRow) return;
    if (qRow.value !== value && !(await onSaveRule(qRow, value))) return;
    const ask = askText(askOf(askRow.value).filter((x) => x !== k));
    if (askRow.value !== ask) await onSaveRule(askRow, ask);
  };

  const run = async (k: QKey | null, next: AllocQ, detail: string, value: string, change?: { rows: AllocRow[]; excluded: Set<number> }) => {
    setWorking(true);
    try {
      const keepIt = !!(k && keep[k] && canKeep);
      const ok = await onApply({ detail: keepIt ? `${detail} · 다음에도 이렇게` : detail, allocQuestions: encodeAllocQ(next), ...change });
      if (ok && k && keepIt) await saveKeep(k, value);
    } finally {
      setWorking(false);
    }
  };

  const pick = (k: QKey, o: QOption, force = false) => {
    if (!data || lock) return;
    const label = `질문 카드: ${Q_LABEL[k]} → ${o.value}`;
    if (o.value === aq.choices[k]) {
      setConfirm(null);
      return run(k, nextAq(aq, k, o.value, false), `${label} (지금 안 유지)`, o.value);
    }
    if (!o.result.ok) return;
    if (!force && hasManualEdits(rows, excluded, target, ropt)) {
      setConfirm({ k, o });
      return;
    }
    setConfirm(null);
    const change = replaceAi(rows, excluded, o.result.sites, theaters, target, ropt);
    let again: QFind | null;
    try {
      again = findQuestions(sev, theaters, data.sales, ruleMap, data.plan, { ...aq.choices, [k]: o.value });
    } catch {
      again = null;
    }
    return run(k, nextAq(aq, k, o.value, true, again), label, o.value, change);
  };

  // 미리보기를 못 만들었을 때: 지금 안 그대로 확인
  const keepAll = (keys: QKey[], why: string) => {
    if (lock) return;
    let next = aq;
    for (const k of keys) next = nextAq(next, k, aq.choices[k], false);
    return run(null, next, `질문 카드: 지금 안 그대로 (${why})`, "");
  };
  // 어느 쪽을 골라도 극장이 같을 때: 지금 안 값으로 답함
  const same = (k: QKey) => {
    if (lock) return;
    const v = aq.choices[k];
    return run(k, nextAq(aq, k, v, false), `질문 카드: ${Q_LABEL[k]} → ${v} (차이 없음)`, v);
  };
  const recOf = (k: QKey) => rec?.[k] ?? String(ruleMap[k] ?? "").trim();

  const keepBox = (k: QKey) => (
    <label className={`qc-keep ${canKeep ? "" : "dis"}`} title={canKeep ? "고른 값을 부서 규칙으로 저장하고 다음부터 묻지 않아요" : "이 부서 규칙이 아직 없어 저장할 수 없어요"}>
      <input type="checkbox" disabled={!canKeep || lock} checked={!!keep[k] && canKeep} onChange={(x) => setKeep({ ...keep, [k]: x.target.checked })} />
      다음에도 이렇게 {!canKeep && <small>(규칙 없음)</small>}
    </label>
  );

  return (
    <>
      {show && (
        <div className="qc">
          <div className="qc-h"><span className="tag t-amb">확인할 질문 {pending.length}</span>배분 방법을 골라 주세요</div>
          <div className="qc-sub">부서 규칙대로 배분안을 먼저 만들었어요. 다른 쪽을 고르면 AI안 극장만 바뀌고 사전 합의·고정 수량은 그대로예요.</div>
          {loading && <div className="qc-wait"><span className="spin" /> 미리보기를 만드는 중</div>}
          {error && (
            <div className="qc-item">
              <div className="qc-row">
                <span>미리보기를 만들 수 없어요: {error}</span>
                <button className="btn s" disabled={lock} onClick={() => keepAll(pending, "미리보기 불가")}>지금 안 그대로</button>
              </div>
            </div>
          )}
          {!loading && !error && pending.map((k) => {
            const it = items.find((x) => x.key === k);
            return (
              <div key={k} className="qc-item">
                <div className="qc-t">{qTitle(k, base)}</div>
                <div className="qc-x">{Q_EXPLAIN[k]}</div>
                {!it ? (
                  <div className="qc-row">
                    <span>지금 자료로는 어느 쪽을 골라도 같은 극장이에요. 지금 안은 {aq.choices[k]}예요.</span>
                    <button className="btn s" disabled={lock} onClick={() => same(k)}>확인</button>
                  </div>
                ) : (
                  <>
                    <div className="qc-opts">
                      {it.options.map((o) => {
                        const now = o.value === aq.choices[k];
                        return (
                          <div key={o.value} className={`qc-opt ${now ? "cur" : ""}`}>
                            <div className="nm">
                              {o.value}
                              {recOf(k) === o.value && <span className="tag t-ok">추천</span>}
                              {now && <span className="tag t-ai">지금 안</span>}
                            </div>
                            {Q_HINT[k][o.value] && <div className="hint">{Q_HINT[k][o.value]}</div>}
                            {o.result.ok
                              ? <div className="qc-num"><b>{o.result.sites.length}</b>곳 · <b>{o.result.total.toLocaleString()}</b>개</div>
                              : <div className="qc-num">계산할 수 없어요: {o.result.error}</div>}
                            {o.added.length > 0 && <div className="chg"><span className="up">+</span> {fmtNames(o.added)}</div>}
                            {o.removed.length > 0 && <div className="chg"><span className="dn">−</span> {fmtNames(o.removed)}</div>}
                            <button className={`btn s ${now ? "" : "p"}`} disabled={lock || (!now && !o.result.ok)} onClick={() => pick(k, o)}>
                              {now ? "지금 안 그대로 두기" : "이걸로 바꾸기"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    {confirm?.k === k && (
                      <div className="qc-ask">
                        <span>직접 고친 수량은 사라집니다. 바꿀까요?</span>
                        <button className="btn s p" disabled={lock} onClick={() => pick(k, confirm.o, true)}>바꾸기</button>
                        <button className="btn s" onClick={() => setConfirm(null)}>취소</button>
                      </div>
                    )}
                  </>
                )}
                {keepBox(k)}
              </div>
            );
          })}
        </div>
      )}
      {auto.length > 0 && (
        <details className="qc-auto">
          <summary>규칙대로 자동 처리한 항목 {auto.length}개</summary>
          <ul>{auto.map((k) => <li key={k}>{Q_LABEL[k]}: <b>{aq.choices[k]}</b></li>)}</ul>
        </details>
      )}
    </>
  );
}
