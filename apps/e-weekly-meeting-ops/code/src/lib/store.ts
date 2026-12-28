import { create } from "zustand";
import { ACTIONS, MEETINGS, personOf, type Action, type Candidate, type Status } from "./mock";

export type Theme = "pro" | "soft";

function initialTheme(): Theme {
  const q = new URLSearchParams(window.location.search).get("theme");
  if (q === "pro" || q === "soft") return q;
  const s = localStorage.getItem("demo-theme");
  return s === "soft" ? "soft" : "pro";
}
function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("demo-theme", t);
}

interface AppState {
  theme: Theme;
  setTheme: (t: Theme) => void;

  actions: Action[];
  setStatus: (key: string, status: Status) => void;
  addAction: (a: Action) => void;

  /** Action 상세 시트 — 어디서든 openAction(key)로 열기 */
  openKey: string | null;
  openAction: (key: string | null) => void;

  candidates: Candidate[]; // 12-08 회의 지시 후보
  acceptCandidate: (id: string, patch?: Partial<Candidate>) => void;
  dismissCandidate: (id: string) => void;
  restoreCandidate: (id: string) => void;
  acceptAll: () => void;
}

let seq = 170;
const toAction = (c: Candidate): Action => {
  const key = `ACT-${seq++}`;
  const team = personOf(c.owner)?.team ?? "인사팀";
  return {
    key, title: c.title, status: "대기", owner: c.owner, team, due: c.due, priority: "중", parent: null,
    by: "대표이사", meeting: "M-1208", quote: c.quote,
    desc: "12-08 주간 경영회의 AI 추출 → 주관자 확정으로 등록된 Action.", created: "2026-12-08", updated: "2026-12-08",
  };
};

export const useApp = create<AppState>((set, get) => {
  const theme = initialTheme();
  applyTheme(theme);
  return {
    theme,
    setTheme: (t) => { applyTheme(t); set({ theme: t }); },

    actions: ACTIONS.map((a) => ({ ...a })),
    setStatus: (key, status) =>
      set({ actions: get().actions.map((a) => (a.key === key ? { ...a, status, updated: "2026-12-08" } : a)) }),
    addAction: (a) => set({ actions: [...get().actions, a] }),

    openKey: null,
    openAction: (key) => set({ openKey: key }),

    candidates: MEETINGS[0].candidates.map((c) => ({ ...c })),
    acceptCandidate: (id, patch) => {
      const c = get().candidates.find((x) => x.id === id);
      if (!c || c.state === "accepted") return;
      const merged = { ...c, ...patch };
      const a = toAction(merged);
      set({
        candidates: get().candidates.map((x) => (x.id === id ? { ...merged, state: "accepted", acceptedKey: a.key } : x)),
        actions: [...get().actions, a],
      });
    },
    dismissCandidate: (id) => set({ candidates: get().candidates.map((x) => (x.id === id ? { ...x, state: "dismissed" } : x)) }),
    restoreCandidate: (id) => set({ candidates: get().candidates.map((x) => (x.id === id && x.state === "dismissed" ? { ...x, state: "pending" } : x)) }),
    acceptAll: () => get().candidates.filter((c) => c.state === "pending").forEach((c) => get().acceptCandidate(c.id)),
  };
});
