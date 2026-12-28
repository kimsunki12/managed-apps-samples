// PDF 일괄 생성이 끝났을 때 짧은 알림음(J108). 브라우저는 사용자가 누르지 않은 소리를 막으므로,
// 버튼을 누른 그 순간에 prime()으로 AudioContext를 만들어 깨워 두고, 끝날 때 play()로 낸다. 안 되면 조용히 건너뛴다.
export type ChimeTone = "ok" | "warn" | "error";

interface AudioLike {
  state: string;
  currentTime: number;
  destination: unknown;
  resume(): Promise<void>;
  createOscillator(): { type: string; frequency: { setValueAtTime(v: number, t: number): void }; connect(n: unknown): unknown; start(t: number): void; stop(t: number): void };
  createGain(): { gain: { setValueAtTime(v: number, t: number): void; exponentialRampToValueAtTime(v: number, t: number): void }; connect(n: unknown): unknown };
}

const NOTES: Record<ChimeTone, number[]> = { ok: [660, 880, 1175], warn: [660, 523], error: [440, 330, 262] };

export function createDoneChime(makeContext: () => AudioLike | null = defaultContext) {
  let ctx: AudioLike | null = null;
  return {
    /** 버튼 클릭 처리 안에서 바로 부른다 */
    prime(): void {
      try {
        ctx ??= makeContext();
        if (ctx && ctx.state === "suspended") void ctx.resume().catch(() => undefined);
      } catch { ctx = null; }
    },
    /** 소리를 냈으면 true */
    play(tone: ChimeTone): boolean {
      try {
        if (!ctx) return false;
        if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
        const start = ctx.currentTime + 0.02;
        NOTES[tone].forEach((freq, i) => {
          const at = start + i * 0.16;
          const osc = ctx!.createOscillator();
          const gain = ctx!.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(freq, at);
          gain.gain.setValueAtTime(0.0001, at);
          gain.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.15);
          osc.connect(gain);
          gain.connect(ctx!.destination);
          osc.start(at);
          osc.stop(at + 0.16);
        });
        return true;
      } catch { return false; }
    },
  };
}

function defaultContext(): AudioLike | null {
  const g = globalThis as unknown as { AudioContext?: new () => AudioLike; webkitAudioContext?: new () => AudioLike };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  return Ctor ? new Ctor() : null;
}

/** 다른 창을 보고 있을 때만, 이미 허락된 경우에만 브라우저 알림을 띄운다. 허락을 묻지 않는다(앱이 다른 사이트 안에 들어 있어 물어도 막힐 수 있다) */
export function notifyIfAllowed(title: string, body: string): boolean {
  try {
    const N = (globalThis as unknown as { Notification?: { permission: string; new (t: string, o?: { body?: string }): unknown } }).Notification;
    if (!N || N.permission !== "granted") return false;
    if (typeof document !== "undefined" && document.hasFocus()) return false;
    new N(title, { body });
    return true;
  } catch { return false; }
}
