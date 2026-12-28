// ─────────────────────────────────────────────────────────────────────────────
// DEMO MODE — 실물 데이터 없이 라이브 시연을 하기 위한 옵트인 스위치
//
//  · 기본값은 **꺼짐**이다. 켜지 않으면 이 파일은 아무 것도 하지 않으며
//    프로덕션 동작은 한 글자도 달라지지 않는다.
//  · 켜는 법:  주소에 ?demo=1  (또는 demo=true / demo=on)
//  · 끄는 법:  주소에 ?demo=0  (또는 demo=false / demo=off)
//  · 한 번 켜면 localStorage 에 남아 다음에 열 때도 켜져 있다. ?demo=0 로 끈다.
//
//  ⚠ 데모에서는 **쓰기 경로가 전부 막힌다.** Dataverse/MSX · SharePoint 피드백 ·
//     Escalation 올리기는 실제 백엔드에 닿지 않고 「가짜 성공」을 돌려준다.
//     (demo-data.ts 의 mock 값과 함께 쓴다.)
// ─────────────────────────────────────────────────────────────────────────────

const STORAGE_KEY = "stuiq:demo";

/** 주소 · localStorage 를 보고 데모 여부를 한 번만 정한다. 이후로는 고정. */
function resolveDemo(): boolean {
  // 서버 사이드/비브라우저 환경에서도 안전하게.
  if (typeof window === "undefined") return false;
  try {
    const q = new URLSearchParams(window.location.search).get("demo");
    if (q != null) {
      const on = /^(1|true|on|yes)$/i.test(q);
      const off = /^(0|false|off|no)$/i.test(q);
      if (on) {
        try {
          window.localStorage.setItem(STORAGE_KEY, "1");
        } catch {
          // localStorage 가 막혀도 이번 세션은 켠다.
        }
        return true;
      }
      if (off) {
        try {
          window.localStorage.removeItem(STORAGE_KEY);
        } catch {
          // 무시 — 어차피 이번 세션은 끈다.
        }
        return false;
      }
    }
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

// 모듈이 처음 불릴 때 한 번 정한다. 렌더마다 바뀌면 화면이 흔들리므로 캐시한다.
const DEMO = resolveDemo();

if (DEMO) {
  // 시연자가 콘솔만 봐도 데모임을 알 수 있게 한 줄 남긴다.
  console.info(
    "%c[STU IQ] DEMO MODE 켜짐 — 모든 데이터는 가짜이며 쓰기는 시뮬레이션됩니다.",
    "color:#f59e0b;font-weight:bold",
  );
}

/** 지금 데모 모드인가. 기본값은 false. */
export function isDemoMode(): boolean {
  return DEMO;
}

/**
 * 데모에서 실제 쓰기를 대신하는 「가짜 성공」.
 * 무엇을 삼켰는지 콘솔에 남겨, 시연 중에도 아무 것도 나가지 않았음을 확인할 수 있다.
 */
export function simulatedWrite<T>(label: string, value: T): T {
  console.info(`%c[STU IQ · DEMO] 쓰기 차단 — ${label} (시뮬레이션)`, "color:#f59e0b");
  return value;
}

/** 시연 흐름이 살아 보이도록 짧게 기다린다. */
export function demoDelay(ms = 700): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 데모용 초간단 번역기.
 *
 * 2026-09-13 부터 데모도 한국어로 한다 — MWC Seoul 은 한국 청중 앞이라
 * 화면이 영어면 읽는 데 힘이 들어간다. 그래서 데모/프로덕션 모두 한국어를 준다.
 * 영어가 다시 필요해지면 여기 한 줄만 되돌리면 된다(`isDemoMode() ? en : ko`).
 * 호출부(수백 곳)는 그대로 두어 되돌리기 쉽게 남긴다.
 */
export function t(ko: string, _en: string): string {
  return ko;
}
