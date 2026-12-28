/*
 * Escalation List — 본사에 올리는 곳.
 *
 * ⚠ **지금 쓰는 팀 사이트와 다른 사이트다.**
 *    wiki 를 읽는 곳은 `teams/KoreaMWSTU`, 여기는 `teams/<EscalationSite>`.
 *    권한이 따로일 수 있으므로 실패하면 목록 소유자에게 요청해야 한다.
 *    (2026-09-01 Graph 로 만들기·읽기·지우기 모두 확인 — 201 / 200 / 204)
 *
 * ## 칸 이름이 화면과 다르다
 *
 * 목록을 만든 사람이 열 이름을 나중에 바꿨다. SharePoint 는 내부 이름을
 * 그대로 두므로 화면에 보이는 이름으로 쓰면 조용히 무시된다.
 *
 *     화면 Product Area 2   →  내부 Product
 *     화면 Why critical     →  내부 Whycritical
 *     화면 Impacted Customers → 내부 Customer
 *     화면 Priority         →  내부 field_1
 *
 * `Latest Engineering Status` 라는 이름의 칸이 **둘** 있다. 글 칸(`field_5`)과
 * 선택 칸(`Status`)이고, 필수인 것은 선택 칸이다.
 */
import { SharePointService } from "../../generated";
import { askVocAgent } from "@/lib/vocAgent";
import { isDemoMode, simulatedWrite, demoDelay } from "@/lib/demo";

export const ESC_SITE =
  "https://<tenant>.sharepoint.com/teams/<EscalationSite>";
export const ESC_LIST = "<LIST_ID>";

/** 화면에 보이는 목록 주소. 올린 뒤 확인하러 갈 때 쓴다. */
export const ESC_URL = `${ESC_SITE}/Lists/Escalation%20List/AllItems.aspx`;

// ── 선택지 ──────────────────────────────────────────────────────────────

export const AREA1 = ["M365", "M365 Copilot", "Others"] as const;
export const PRIORITY = ["P0", "P1", "P2"] as const;
export const ENG_STATUS = ["At risk", "Potential risk", "On Track"] as const;

export type Area1 = (typeof AREA1)[number];
export type Priority = (typeof PRIORITY)[number];
export type EngStatus = (typeof ENG_STATUS)[number];

/**
 * Area 2 — 실제 제품 자리. 선택 칸이 아니라 **글 칸**이라 무엇이든 쓸 수 있다.
 *
 * 아래는 목록을 운영하는 쪽이 정한 정본이다(2026-09-03 확인). 실물 23건에
 * 쓰여 있던 말과 다른 데가 있는데, 정본을 따른다.
 *
 *     실물에 있던 말                정본
 *     Outlook / WXP            →   Outlook · WXP 로 나눔
 *     Teams / Intune / Identity →  Teams · Intune/Identity 로 나눔
 *     PowerPoint (M365 밑)      →   PPT (M365 Copilot 밑)   ← 자리가 바뀐다
 *     M365 Copilot Chat         →   Copilot Chat
 *     Copilot Connector         →   Extensibility (Connector)
 *     Agent - Agent Store       →   Agent Store
 *     Agent - Agent Dashboard   →   없앰
 *     Teams CMD                 →   없앰
 *
 * ⚠ 어느 Area 1 밑에 있느냐가 정해져 있다. `Copilot Studio` 를 `M365` 밑에
 * 넣거나 `Teams` 를 `M365 Copilot` 밑에 넣으면 안 된다.
 */
export const AREA2_KNOWN: Record<Area1, string[]> = {
  M365: ["Teams", "Outlook", "WXP", "Intune/Identity"],
  "M365 Copilot": [
    "Copilot Chat",
    "PPT",
    "Word",
    "Excel",
    "Copilot Studio",
    "Agent Store",
    "Copilot Analytics",
    "Cowork",
    "Extensibility (Connector)",
  ],
  Others: [],
};

/**
 * 제품 이름이 그 Area 1 밑에 있는 것인가.
 *
 * 목록이 글 칸이라 아무 말이나 받아 주므로, 올리기 전에 우리가 잰다.
 * `Others` 는 정본이 없어 무엇이든 통과시킨다.
 */
export function fitsArea(area1: Area1, area2: string): boolean {
  const known = AREA2_KNOWN[area1];
  if (!known.length) return true;
  const norm = (s: string) => s.trim().toLowerCase();
  return known.some((k) => norm(k) === norm(area2));
}

/** 제품 이름이 잘못된 자리에 있으면, 맞는 Area 1 을 알려 준다. */
export function areaOf(area2: string): Area1 | null {
  const norm = (s: string) => s.trim().toLowerCase();
  for (const a of AREA1) {
    if (AREA2_KNOWN[a].some((k) => norm(k) === norm(area2))) return a;
  }
  return null;
}

// ── 칸 길이 ─────────────────────────────────────────────────────────────
//
// ⚠ **한 줄짜리 칸은 255자까지다.** 넘으면 목록이 400 을 낸다.
//
//     텍스트 값이 잘못되었습니다.
//     텍스트 필드에 잘못된 데이터가 들어 있습니다.
//
// 어느 칸이 문제인지 알려 주지 않아서, 받은 쪽에서 먼저 재야 한다
// (2026-09-01 실측 — 255자 성공, 256자 실패).
//
//   Product · Customer                    한 줄  → 255
//   FeatureRequest · Issue · Whycritical   여러 줄 → 넉넉함(3000자 확인)
//
// ⚠ **FeatureRequest 는 2026-10-06 에 「여러 줄」로 바뀌었다.**
//    그전에는 한 줄이라 164건 중 61건이 길다는 이유로 막혔다. 목록 소유자가
//    열 종류를 바꿔 풀렸고, Graph 로 열 메타를 읽어 확인했다. 그래서 이제
//    이 한도는 **Product 와 Customer 에만** 쓰인다.
export const ONE_LINE_MAX = 255;

/** 한 줄 칸에 들어갈 수 있는가. Product · Customer 를 재는 데 쓴다. */
export function tooLong(s: string): boolean {
  return (s ?? "").trim().length > ONE_LINE_MAX;
}

// ── 올릴 한 건 ──────────────────────────────────────────────────────────

/** 어느 회사 문서 어느 날짜에서 나왔는지. 사람이 근거를 되짚을 수 있어야 한다. */
export interface Evidence {
  company: string;
  date: string;
  title: string;
}

export interface EscItem {
  id: string;
  area1: Area1;
  area2: string;
  /** 아래 셋은 한국어다. 올리기 직전에만 영어로 바꾼다. */
  featureRequest: string;
  issue: string;
  whyCritical: string;
  /** 위키 이름 그대로. 약칭으로 바꾸지 않는다 — 사람마다 달라 표부터 틀린다. */
  companies: string[];
  evidence: Evidence[];
  /** 사람이 고른다. 조직 사정과 본사 진행 상태라 우리가 알 수 없다. */
  priority: Priority | null;
  engStatus: EngStatus | null;
  /** 올린 뒤 채운다. 두 번 올리지 않게. */
  postedId?: string;
}

/**
 * 고객사 표기.
 *
 * 네 곳 이상이면 `Multiple` — 실물에도 3건 있는 관행이다.
 * 세 곳 이하면 위키 이름을 그대로 쉼표로 잇는다.
 */
export function customerField(names: string[]): string {
  const xs = names.map((s) => s.trim()).filter(Boolean);
  if (xs.length === 0) return "";
  if (xs.length >= 4) return "Multiple";
  return xs.join(", ");
}

// ── 번역 ────────────────────────────────────────────────────────────────

/**
 * 올리기 직전에 영어로 바꾼다.
 *
 * 화면에서는 끝까지 한국어로 본다 — 사람이 읽고 고치는 게 먼저다.
 * 목록은 본사가 읽는 곳이고 기존 23건이 전부 영어라 여기서만 바꾼다.
 *
 * 번역이 실패하면 **한국어 그대로 올리지 않고 멈춘다.** 반쯤 번역된 글이
 * 목록에 남는 것보다 안 올라간 게 낫다.
 */
export async function toEnglish(item: EscItem): Promise<{
  featureRequest: string;
  issue: string;
  whyCritical: string;
}> {
  const prompt = `아래 세 덩어리를 **영어로** 옮기세요. Microsoft 본사 엔지니어링 팀이 읽습니다.

<feature_request>
${item.featureRequest}
</feature_request>

<issue>
${item.issue}
</issue>

<why_critical>
${item.whyCritical}
</why_critical>

## 규칙

1. 뜻을 바꾸지 마세요. 없는 내용을 덧붙이지 마세요.
2. 제품 이름(Copilot Studio · Cowork · M365 Copilot 등)과 회사 이름은 그대로 두세요.
3. Feature Request 에 번호가 매겨져 있으면 번호를 유지하세요.
4. 사무적인 문장으로 쓰세요. 과장하지 마세요.

## 출력

설명·머리말·코드펜스 없이 **JSON 객체만** 출력하세요.

{"featureRequest":"...","issue":"...","whyCritical":"..."}`;

  const text = await askVocAgent(prompt);
  if (text.startsWith("Error:")) throw new Error(`번역 실패 — ${text}`);

  const o = parseObject(text);
  const pick = (k: string, fallback: string): string => {
    const v = o[k];
    return typeof v === "string" && v.trim() ? v.trim() : fallback;
  };
  return {
    featureRequest: pick("featureRequest", item.featureRequest),
    issue: pick("issue", item.issue),
    whyCritical: pick("whyCritical", item.whyCritical),
  };
}

/** 모델이 코드펜스나 설명을 덧붙여도 객체만 건져낸다. */
function parseObject(text: string): Record<string, unknown> {
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  if (!s.startsWith("{")) {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a === -1 || b <= a) throw new Error(`JSON 을 찾지 못했습니다. 앞부분: ${text.slice(0, 200)}`);
    s = s.slice(a, b + 1);
  }
  const v: unknown = JSON.parse(s);
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("응답이 객체가 아닙니다.");
  return v as Record<string, unknown>;
}

// ── 올리기 ──────────────────────────────────────────────────────────────

export interface PostResult {
  ok: boolean;
  /** 만들어진 항목 ID. 성공했을 때만. */
  id?: string;
  detail: string;
}

/**
 * 한 건을 Escalation List 에 올린다.
 *
 * `Priority` 와 `Latest Engineering Status` 는 원래 필수였는데 목록을 고쳐
 * 비어도 받게 되었다(2026-09-03). 그래서 여기서 막지 않는다. 다만 비면
 * 아예 보내지 않는다 — 빈 값을 선택 칸에 넣으면 커넥터가 거절한다.
 */
export async function postEscalation(item: EscItem): Promise<PostResult> {
  // 데모: Escalation List(SharePoint)에 절대 올리지 않는다. 번역도 부르지 않는다.
  if (isDemoMode()) {
    await demoDelay(500);
    return simulatedWrite("postEscalation(SharePoint PostItem)", {
      ok: true,
      id: `DEMO-${Math.floor(Math.random() * 9000 + 1000)}`,
      detail: "Posted. (Demo — nothing was actually sent.)",
    });
  }
  if (!item.area2.trim()) return { ok: false, detail: "제품(Area 2)이 비어 있습니다." };
  if (!item.featureRequest.trim()) return { ok: false, detail: "Feature Request 가 비어 있습니다." };

  let en: { featureRequest: string; issue: string; whyCritical: string };
  try {
    en = await toEnglish(item);
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }

  /*
   * ⚠ **Feature Request 는 더 이상 재지 않는다.**
   *
   * 2026-10-06 에 목록 소유자가 이 열을 「한 줄」에서 **「여러 줄」로 바꿨다.**
   * Graph 로 열 메타를 읽어 확인했다.
   *
   *     FeatureRequest   여러 줄      ← 풀림
   *     Issue            여러 줄
   *     Whycritical      여러 줄
   *     Product          한 줄 · 255  ← 그대로
   *     Customer         한 줄 · 255  ← 그대로
   *
   * 그전에는 길다는 이유로 164건 중 61건이 막혔다. 이제 그 일은 없다.
   * 아래 두 칸은 아직 한 줄이므로 계속 잰다.
   */
  if (tooLong(customerField(item.companies))) {
    return { ok: false, detail: `고객사 이름이 너무 깁니다. (${ONE_LINE_MAX}자 넘음)` };
  }
  if (tooLong(item.area2)) {
    return { ok: false, detail: `Product Area 2 가 너무 깁니다. (${ONE_LINE_MAX}자 넘음)` };
  }

  /*
   * ⚠ **선택 칸은 `{ Value: "P0" }` 꼴로 보내야 한다.**
   *
   * 글자만 넣으면 오류 없이 조용히 비어서 들어간다(2026-09-01 실측 —
   * 항목은 만들어지고 목록에 「필수 정보」라고 표시됨). SharePoint 커넥터가
   * 선택 칸을 `SPListExpandedReference` 로 다루기 때문이다. 읽을 때도
   * `{ "@odata.type": "...SPListExpandedReference", "Id": 0, "Value": "P0" }`
   * 로 온다.
   *
   * 글 칸(Product · FeatureRequest · Issue · Whycritical · Customer)은
   * 그냥 글자로 보낸다.
   *
   * ⚠ `Title` 은 넣지 않는다. SharePoint 목록이 기본으로 갖고 태어나는 칸이지만
   *    이 목록은 **화면에서 그 열을 빼 두었다**(2026-09-01 확인 — 23건 중 15건이
   *    비어 있고, 채운 8건도 화면에 안 보인다). 안 보이는 데 글을 쓰면 나중에
   *    누가 왜 있는지 몰라 헤맨다.
   */
  const choice = (v: string) => ({ Value: v });

  const fields: Record<string, unknown> = {
    Product_x0020_Area_x0020_1: choice(item.area1),
    Product: item.area2,
    FeatureRequest: en.featureRequest,
    Issue: en.issue,
    Whycritical: en.whyCritical,
    Customer: customerField(item.companies),
  };

  // 안 고른 선택 칸은 아예 보내지 않는다. 빈 글자를 선택 칸에 넣으면
  // 커넥터가 거절한다 -- 목록은 비어도 받지만 보내는 길이 막힌다.
  if (item.priority) fields.field_1 = choice(item.priority);
  if (item.engStatus) fields.Status = choice(item.engStatus);

  const r = await SharePointService.PostItem(ESC_SITE, ESC_LIST, fields);
  if (!r.success) {
    const said = brief(r.error);
    if (/403|denied|permission|unauthorized/i.test(said)) {
      return {
        ok: false,
        detail:
          "목록에 쓸 권한이 없습니다.\n" +
          "Escalation List 는 다른 사이트(<EscalationSite>)라 권한이 따로입니다.",
      };
    }
    return { ok: false, detail: `올리기 실패 — ${said}` };
  }

  const row = (r.data ?? {}) as Record<string, unknown>;
  const id = row.ID ?? row.Id ?? row.id;

  // 되읽어 확인한다. 눈으로 본 것만 성공으로 친다 --
  // 선택 칸은 형태가 틀려도 오류 없이 조용히 비어서 들어간다(2026-09-01).
  // 그때 "올렸습니다" 라고 하면 사람이 목록에 가서야 알게 된다.
  //
  // 보낸 것만 잰다. Priority · Eng Status 는 안 골라도 되므로(2026-09-03)
  // 애초에 안 보냈으면 비어 있는 게 맞다.
  const got = (v: unknown): string => {
    if (typeof v === "string") return v;
    const o = (v ?? {}) as Record<string, unknown>;
    return typeof o.Value === "string" ? o.Value : "";
  };
  const missing = [
    got(row.Product_x0020_Area_x0020_1) ? "" : "Product Area 1",
    !item.priority || got(row.field_1) ? "" : "Priority",
    !item.engStatus || got(row.Status) ? "" : "Latest Eng Status",
  ].filter(Boolean);

  if (missing.length) {
    return {
      ok: false,
      detail:
        `항목은 만들어졌지만 ${missing.join(" · ")} 이(가) 비어 있습니다.\n\n` +
        (id === undefined
          ? "목록에서 찾아 채우거나 지워 주세요."
          : `목록의 항목 ${String(id)} 을 찾아 채우거나 지워 주세요.`),
    };
  }

  return {
    ok: true,
    id: id === undefined ? undefined : String(id),
    detail: id === undefined ? "올렸습니다." : `올렸습니다. (항목 ${String(id)})`,
  };
}

function brief(e: unknown): string {
  if (e == null) return "알 수 없는 오류";
  if (typeof e === "string") return e.slice(0, 400);
  if (e instanceof Error) return e.message.slice(0, 400);
  try {
    return JSON.stringify(e).slice(0, 400);
  } catch {
    return String(e).slice(0, 400);
  }
}
