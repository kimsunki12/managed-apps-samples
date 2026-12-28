// 기준정보 업로드 설정값 (기준정보_업로드_설계안 12장 결정). 규칙 설정(AllocationRules)에 같은 이름의 키가 있으면 그 값을 씀.
export interface MasterConfig {
  /** 운영계획에서 배분 후보로 쓰는 사이트 상태 (7-1: 확정 03만) */
  planStatusInclude: string[];
  /** 실적 합산 일수 기본값 (7-2). 0 = 파일 전체 기간 */
  salesDays: number;
  dayOptions: number[];
  /** 실적 마지막 날짜가 오늘보다 이 일수 넘게 지나면 경고 */
  staleDays: number;
  /** 합산 실적에 포맷별 행(일반·IMAX·4DX…)도 저장할지. 지금 배분 엔진은 극장별 마지막 행을 쓰므로 '전체' 행만 저장 */
  summaryFormatRows: boolean;
  /** 일자별 실적 저장 (7-6) */
  saveDaily: boolean;
  /** 원본 엑셀 보관 (7-5) */
  keepOriginal: boolean;
  /** 확정 합계 100% 허용 오차 */
  finalTol: number;
  library: string;
  originalFolder: string;
  newSitePrefix: string;
}

export const MASTER_CONFIG: MasterConfig = {
  planStatusInclude: ["03"],
  salesDays: 7,
  dayOptions: [3, 7, 14, 21, 0],
  staleDays: 10,
  summaryFormatRows: false,
  saveDaily: true,
  keepOriginal: true,
  finalTol: 0.15,
  library: "SalesData",
  originalFolder: "원본",
  newSitePrefix: "NEW-",
};

const RULE_KEYS = {
  MASTER_PLAN_STATUS: "planStatusInclude",
  MASTER_SALES_DAYS: "salesDays",
  MASTER_STALE_DAYS: "staleDays",
  MASTER_SUMMARY_FORMAT_ROWS: "summaryFormatRows",
  MASTER_SAVE_DAILY: "saveDaily",
  MASTER_KEEP_ORIGINAL: "keepOriginal",
} as const;

export function masterConfig(rules: Record<string, string | undefined> = {}): MasterConfig {
  const c: MasterConfig = { ...MASTER_CONFIG, planStatusInclude: [...MASTER_CONFIG.planStatusInclude] };
  for (const [key, field] of Object.entries(RULE_KEYS)) {
    const raw = rules[key]?.trim();
    if (!raw) continue;
    if (field === "planStatusInclude") c.planStatusInclude = raw.split(",").map((s) => s.trim()).filter(Boolean);
    else if (field === "salesDays" || field === "staleDays") {
      const n = Number(raw);
      if (Number.isInteger(n) && n >= 0) c[field] = n;
    } else c[field] = /^(y|yes|true|1|예)$/i.test(raw);
  }
  return c;
}

// ---------- 운영계획 업로드 알림 (Fabrikam 회신 11/17: 금요일 오후 3시, 콘텐츠운영팀 담당자F) ----------
export const REMIND_KEYS = { day: "UPLOAD_REMIND_DAY", time: "UPLOAD_REMIND_TIME", to: "UPLOAD_REMIND_TO" } as const;
export const REMIND_DEFAULT = { day: "금", time: "15:00", to: "담당자F <user02@b-customer.example>" } as const;

// ---------- COS 등록 담당자 공용 ID (Fabrikam 회신 11/12: DEV 담당자 ID ab0000, 실제 처리자 이름은 앱 기록에) ----------
// 주 담당자에게 Fabrikam 월드ID가 없으면 이 ID로 등록. 운영 전환 때 월드ID 방식 다시 확인
export const COS_SHARED_EMP_ID = "ab0000";
const DAY_KO = ["월", "화", "수", "목", "금", "토", "일"];
const DAY_EN = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export interface Recipient { name: string; email: string }
export interface RemindConfig {
  /** ISO 요일 1=월 … 7=일 */
  day: number;
  /** 'HH:MM' 24시간 */
  time: string;
  to: Recipient[];
  /** 예: '매주 금요일 15:00 · 담당자F' */
  label: string;
  /** 규칙 값을 못 읽어 기본값을 쓴 키 */
  fallback: string[];
}

/** '금', '금요일', 'Fri', '5'(ISO) → 5 */
export function parseRemindDay(raw: string | undefined): number | null {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/^[1-7]$/.test(s)) return Number(s);
  const ko = DAY_KO.findIndex((d) => s.startsWith(d));
  if (ko >= 0) return ko + 1;
  const en = DAY_EN.findIndex((d) => s.startsWith(d));
  return en >= 0 ? en + 1 : null;
}

/** '15:00', '15', '15시', '15시 30분', '오후 3시', '3:30 PM' → 'HH:MM' */
export function parseRemindTime(raw: string | undefined): string | null {
  const s = (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const m = /^(오전|오후|am|pm)?\s*(\d{1,2})\s*(?:(?::|시)\s*(\d{1,2})?\s*분?)?\s*(am|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[2]);
  const min = Number(m[3] ?? 0);
  const ap = m[1] ?? m[4];
  if (ap === "오후" || ap === "pm") { if (h < 12) h += 12; } else if ((ap === "오전" || ap === "am") && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** '담당자F <user02@b-customer.example>; 홍길동 a@b.com' → [{name, email}] */
export function parseRecipients(raw: string | undefined): Recipient[] {
  return (raw ?? "").split(/[;,\n]+/).map((part) => {
    const email = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(part)?.[0] ?? "";
    const name = part.replace(email, "").replace(/[<>()"']/g, "").trim();
    return { name: name || email.split("@")[0], email: email.toLowerCase() };
  }).filter((r) => r.name || r.email);
}

export function remindConfig(rules: Record<string, string | undefined> = {}): RemindConfig {
  const fallback: string[] = [];
  const pick = <T,>(key: string, parse: (v: string | undefined) => T | null, def: string): T => {
    const v = parse(rules[key]);
    if (v != null && !(Array.isArray(v) && !v.length)) return v;
    fallback.push(key);
    return parse(def)!;
  };
  const day = pick(REMIND_KEYS.day, parseRemindDay, REMIND_DEFAULT.day);
  const time = pick(REMIND_KEYS.time, parseRemindTime, REMIND_DEFAULT.time);
  const to = pick(REMIND_KEYS.to, parseRecipients, REMIND_DEFAULT.to);
  return { day, time, to, label: `매주 ${DAY_KO[day - 1]}요일 ${time} · ${to.map((r) => r.name).join(", ")}`, fallback };
}
