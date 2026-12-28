import type { AllocRow } from "../types";

export interface RebalanceOpt {
  unit: number;
  // REMAINDER_POLICY 1위가산: 단위로 못 나눈 나머지를 첫 극장에 더함
  firstGetsRest: boolean;
  bounds: (r: AllocRow) => { lo: number; hi: number | null };
}

const total = (v: number[]) => v.reduce((a, b) => a + b, 0);

// 사전 합의·고정 수량·직접 추가 행은 그대로 두고, 남은 수량(메일 수량 − 그 합)에 맞춰 AI안 극장 수량을 다시 맞춤.
// 매번 AI안 수량에서 새로 계산: 모자라거나 남는 만큼을 배분 단위로 (AI안 − 최소) 비율에 따라 더하거나 빼고, 최소·최대 수량을 지킴.
// 극장 선정·순서는 바꾸지 않음. 남은 수량이 AI안 합과 같으면 AI안 그대로.
export function rebalance(rows: AllocRow[], excluded: Set<number>, target: number, opt: RebalanceOpt): AllocRow[] {
  const idx = rows.flatMap((r, i) => (!excluded.has(i) && r.origin !== "사전합의" && !r.locked && !r.added && r.ai != null ? [i] : []));
  if (!idx.length || !(target > 0)) return rows;
  const fixed = rows.reduce((a, r, i) => a + (excluded.has(i) || idx.includes(i) ? 0 : r.qty), 0);
  const ai = idx.map((i) => rows[i].ai ?? 0);
  const qty = [...ai];
  let d = target - fixed - total(ai);
  const lim = idx.map((i) => opt.bounds(rows[i]));
  if (d) {
    const unit = Math.max(1, Math.trunc(opt.unit) || 1);
    const sign = Math.sign(d);
    const weight = ai.map((v, k) => Math.max(v - Math.max(0, lim[k].lo), 0));
    // 늘릴 때는 최대 수량까지, 줄일 때는 최소 수량까지
    const room = ai.map((v, k) => (sign > 0 ? (lim[k].hi ? Math.max(lim[k].hi! - v, 0) : Infinity) : weight[k]));
    let units = Math.floor(Math.abs(d) / unit);
    while (units > 0) {
      const open = room.flatMap((r, k) => (r >= unit ? [k] : []));
      if (!open.length) break;
      let w = open.map((k) => weight[k]);
      if (!w.some(Boolean)) w = open.map(() => 1);
      const tw = total(w);
      const quota = w.map((x) => (units * x) / tw);
      const give = open.map((k, j) => Math.min(Math.floor(quota[j]), Math.floor(room[k] / unit)));
      let left = units - total(give);
      const frac = (j: number) => quota[j] - Math.floor(quota[j]);
      for (const j of open.map((_, j) => j).sort((a, b) => frac(b) - frac(a) || a - b)) {
        if (left <= 0) break;
        if ((give[j] + 1) * unit <= room[open[j]]) { give[j]++; left--; }
      }
      const moved = total(give);
      if (!moved) break;
      open.forEach((k, j) => { qty[k] += sign * give[j] * unit; room[k] -= give[j] * unit; });
      units -= moved;
      d -= sign * moved * unit;
    }
    if (d && opt.firstGetsRest) {
      // 나머지는 앞 극장부터 최대 수량 안에서 더함 / 줄일 때는 첫 극장이 최소 수량 아래로 안 내려갈 때만
      if (sign > 0) {
        for (let k = 0; k < qty.length && d > 0; k++) {
          const hi = lim[k].hi;
          const add = hi ? Math.min(d, Math.max(hi - qty[k], 0)) : d;
          qty[k] += add;
          d -= add;
        }
      } else if (-d < unit && qty[0] + d >= Math.max(0, lim[0].lo)) {
        qty[0] += d;
        d = 0;
      }
    }
  }
  // 그래도 남은 수량보다 많으면 아래 극장부터 최소 수량까지, 그래도 많으면 0까지 줄임 (메일 수량을 넘기지 않음)
  for (const floor of [(k: number) => Math.max(0, lim[k].lo), () => 0]) {
    for (let k = qty.length - 1; k >= 0 && d < 0; k--) {
      const cut = Math.min(-d, Math.max(qty[k] - floor(k), 0));
      qty[k] -= cut;
      d += cut;
    }
  }
  const next = [...rows];
  idx.forEach((i, k) => { if (next[i].qty !== qty[k]) next[i] = { ...next[i], qty: qty[k] }; });
  return next;
}