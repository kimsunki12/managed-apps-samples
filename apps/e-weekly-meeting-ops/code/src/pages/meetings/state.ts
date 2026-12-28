import { create } from "zustand";
import type { Candidate } from "@/lib/mock";

/* ---------- 날짜 ---------- */
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
export const dowOf = (d: string) => DOW[new Date(`${d}T00:00:00`).getDay()];

/* ---------- 후보 수정 초안 (페이지 로컬, 화면 이동해도 유지) ---------- */
export type CandidatePatch = Partial<Pick<Candidate, "title" | "owner" | "due">>;
interface DraftState {
  patches: Record<string, CandidatePatch>;
  setPatch: (id: string, p: CandidatePatch) => void;
  clearPatch: (id: string) => void;
}
export const useCandidateDrafts = create<DraftState>((set, get) => ({
  patches: {},
  setPatch: (id, p) => set({ patches: { ...get().patches, [id]: p } }),
  clearPatch: (id) => {
    const next = { ...get().patches };
    delete next[id];
    set({ patches: next });
  },
}));
