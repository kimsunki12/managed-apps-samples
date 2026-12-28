/*
 * Analytics — 회사별로 흩어진 VOC 를 **제품 단위로 모은다.**
 *
 * ## VOC 탭과 무엇이 다른가
 *
 *   VOC 탭        고객사 하나 → 그 회사가 무슨 말을 하는가 → 폼 한 장
 *   Analytics    기간 하나  → 여러 회사에서 같은 요구가 나왔나 → 본사 목록
 *
 * 실제로 아픈 곳은 뒤쪽이다. 여러 회사에서 나온 같은 요구를 모아 본사에
 * 올리는 일이, 오래 걸리진 않아도 손으로 해야 해서 다들 미룬다.
 *
 * ## 어떻게 도는가
 *
 *   ① 기간을 정하면 자료가 있는 회사를 제안한다   (문서를 열지 않는다)
 *   ② 사람이 더하거나 뺀다
 *   ③ 그 회사들 문서를 읽어 기간 안 Activity 만 추린다
 *   ④ 묶어서 Work IQ 에 넘긴다 — 제품별로 모으라고 한다
 *   ⑤ 묶음이 여럿이면 다시 한 번 합친다            (같은 제품이 갈라지지 않게)
 *
 * ④ 까지가 기계, 그 뒤 다듬기와 Priority 고르기는 사람이다.
 */
import { askVocAgent } from "@/lib/vocAgent";
import { loadCompanyIndex, loadCompanyDoc, type CompanyIndexRow } from "@/lib/wiki";
import { isDemoMode, demoDelay } from "@/lib/demo";
import { demoVocRun } from "@/lib/demo-data";
import {
  AREA1,
  AREA2_KNOWN,
  areaOf,
  fitsArea,
  type Area1,
  type EscItem,
  type Evidence,
} from "@/lib/escalation";

/**
 * 처음에 제안할 회사 수. 사람이 더하거나 뺄 수 있다.
 *
 * 한 회사 문서가 30KB 를 넘기도 한다. 전부 넣으면 프롬프트가 터지고,
 * 무엇보다 모델이 다 못 읽고 앞쪽만 본다. 자료가 최근인 곳부터 10곳이면
 * 한 달 치 이야기가 대체로 들어온다.
 */
export const MAX_COMPANIES = 10;

/** 한 묶음에 넣을 글자 수 상한. VOC 탭과 같은 값을 쓴다. */
const BATCH_CHARS = 12000;

// ── 자료 모으기 ─────────────────────────────────────────────────────────

/** 한 회사에서 기간 안에 있었던 일. */
export interface CompanyChunk {
  company: string;
  /** `2026-08-28 · 회의 · 제목` 꼴의 줄들. */
  lines: string[];
  /** 프롬프트에 넣을 글. */
  text: string;
}

function inRange(date: string, from: string, to: string): boolean {
  const d = (date ?? "").slice(0, 10);
  return d >= from && d <= to;
}

/** 회사 문서를 읽어 기간 안 Activity 만 추린다. 실패한 곳은 건너뛴다. */
export async function loadChunks(
  rows: CompanyIndexRow[],
  from: string,
  to: string,
): Promise<CompanyChunk[]> {
  const got = await Promise.all(
    rows.map(async (r): Promise<CompanyChunk | null> => {
      try {
        const doc = await loadCompanyDoc(r.file);
        const acts = doc.activity.filter((a) => inRange(a.date, from, to));
        if (!acts.length) return null;
        const lines = acts.map((a) => `${a.date} · ${a.kind} · ${a.title}`);
        const text = acts
          .map((a) => `### ${a.date} · ${a.kind} · ${a.title}\n${a.body}`)
          .join("\n\n");
        return { company: r.child_account, lines, text };
      } catch {
        // 한 곳이 실패해도 나머지로 계속 간다.
        return null;
      }
    }),
  );
  return got.filter((c): c is CompanyChunk => c !== null);
}

/** 글자 수 기준으로 회사를 묶는다. 한 회사가 상한보다 커도 통째로 한 묶음이 된다. */
export function batchChunks(chunks: CompanyChunk[], limit = BATCH_CHARS): CompanyChunk[][] {
  const out: CompanyChunk[][] = [];
  let cur: CompanyChunk[] = [];
  let size = 0;
  for (const c of chunks) {
    if (cur.length && size + c.text.length > limit) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(c);
    size += c.text.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

// ── 뽑기 ────────────────────────────────────────────────────────────────

/**
 * 제품 목록을 프롬프트에 넣을 글로 만든다.
 *
 * `areas` 는 대분류(Area 1), `only` 는 제품(Area 2)이다. 둘 다 있으면
 * 둘 다 지나온 것만 남긴다. 목록 전부를 주면 모델이 딴 제품 요구까지
 * 끌어오므로 좁힐 때는 좁힌 것만 보여 준다.
 */
function areaListText(areas?: string[], only?: string[]): string {
  const wantA = areas?.length ? new Set(areas) : null;
  const wantP = only?.length
    ? new Set(only.map((s) => s.trim().toLowerCase()))
    : null;

  return AREA1.filter((a) => !wantA || wantA.has(a))
    .map((a) => {
      const sub = AREA2_KNOWN[a].filter(
        (s) => !wantP || wantP.has(s.trim().toLowerCase()),
      );
      if (wantP && !sub.length) return "";
      return sub.length
        ? `  - ${a}\n${sub.map((s) => `      · ${s}`).join("\n")}`
        : `  - ${a}   (아래 목록이 없습니다. 제품 이름을 자료에 나온 대로 쓰세요)`;
    })
    .filter(Boolean)
    .join("\n");
}

function buildPrompt(
  chunks: CompanyChunk[],
  from: string,
  to: string,
  areas?: string[],
  only?: string[],
): string {
  const blocks = chunks
    .map((c) => `<회사 이름="${c.company}">\n${c.text}\n</회사>`)
    .join("\n\n");

  /*
   * 좁혔으면 그 말을 맨 앞에 둔다. 규칙 3번에만 적으면 모델이 앞부분을
   * 읽고 이미 "다 뽑자" 로 마음을 정한 뒤라 잘 안 지킨다.
   */
  const what = only?.length
    ? only.join(" · ")
    : areas?.length
      ? `${areas.join(" · ")} 밑의 제품`
      : "";
  const narrow = what
    ? `\n⚠ 이번에는 **${what}** 에 관한 것만 뽑습니다.\n` +
      `다른 제품 이야기는 아무리 중요해 보여도 빼세요.\n`
    : "";

  return `당신은 Microsoft 한국 담당 팀의 분석가입니다.
아래는 **${from} ~ ${to}** 사이 고객사 ${chunks.length}곳에서 있었던 일입니다.

여기서 **본사 엔지니어링 팀에 올려야 할 요구·문제**를 골라, 제품 단위로 모으세요.
${narrow}
${blocks}

## 할 일

여러 회사에서 나온 **같은 취지의 요구는 한 건으로 합치세요.** 표현이 달라도
말하려는 바가 같으면 같은 건입니다. 그것이 이 작업의 핵심입니다.
반대로 같은 제품이어도 요구가 다르면 별도 건으로 나누세요.

## 규칙

1. **자료에 있는 것만** 쓰세요. 없는 요구를 지어내지 마세요.
2. 다음은 올릴 것이 아닙니다 — 제외하세요.
   - 일정 조율 · 회의 초대 · 파일 전달
   - 딜 진행 사실 통보, 계약·가격 협의
   - 우리 쪽에서 하면 되는 일 (본사가 고칠 것이 아닌 것)
   - 이미 해결된 것
3. area1 과 area2 는 **아래 목록에서 글자 그대로** 고르세요.
   area2 는 자기가 속한 area1 밑에서만 고를 수 있습니다 — "Copilot Studio"
   를 "M365" 밑에 넣거나 "Teams" 를 "M365 Copilot" 밑에 넣으면 안 됩니다.
   ${
     only?.length || areas?.length
       ? "아래에 없는 제품 이야기는 뽑지 마세요."
       : '목록에 없는 제품이면 area1 을 "Others" 로 하고 area2 에 제품 이름을 쓰세요.'
   }

${areaListText(areas, only)}

4. 세 칸은 각각 이렇게 씁니다. **한국어로** 쓰세요.

   featureRequest  무엇을 해 달라 — 요구. 둘 이상이면 "1. " "2. " 로 번호를 매기세요.
                   ⚠ **200자를 넘기지 마세요.** 이 칸은 한 줄짜리라 길면 목록이 거절합니다.
                      영어로 옮기면 더 길어지므로 여유를 두어야 합니다.
                      자세한 사정은 아래 두 칸에 적으세요 — 그 둘은 길어도 됩니다.
   issue           지금 무엇이 막혀 있나 — 1~2문장
   whyCritical     왜 시급한가 — 고객이 어떤 상황이고 무엇이 걸려 있는지. 3~5문장

5. companies 에는 이 건과 관련된 **회사 이름을 위 자료에 적힌 그대로** 적으세요.
   줄이거나 영문 약칭으로 바꾸지 마세요.
6. evidence 에는 근거가 된 항목을 적으세요. company · date · title 세 가지입니다.
   date 와 title 은 자료의 \`### 날짜 · 종류 · 제목\` 줄에서 그대로 가져오세요.
7. 올릴 만한 것이 없으면 빈 배열을 돌려주세요. 억지로 채우지 마세요.

## 출력

설명·머리말 없이 **JSON 배열만** 출력하세요. 코드펜스도 쓰지 마세요.

[
  {
    "area1": "M365 Copilot",
    "area2": "Copilot Studio",
    "featureRequest": "1. ...\\n2. ...",
    "issue": "...",
    "whyCritical": "...",
    "companies": ["회사 이름"],
    "evidence": [{"company":"회사 이름","date":"2026-08-28","title":"제목"}]
  }
]`;
}

/** 모델이 코드펜스나 설명을 덧붙여도 배열만 건져낸다. */
function parseArray(text: string): Record<string, unknown>[] {
  let s = text.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  if (!s.startsWith("[")) {
    const a = s.indexOf("[");
    const b = s.lastIndexOf("]");
    if (a === -1 || b <= a) {
      throw new Error(`JSON 배열을 찾지 못했습니다. 앞부분: ${text.slice(0, 200)}`);
    }
    s = s.slice(a, b + 1);
  }
  const v: unknown = JSON.parse(s);
  if (!Array.isArray(v)) throw new Error("응답이 배열이 아닙니다.");
  return v as Record<string, unknown>[];
}

let seq = 0;
const nextId = (): string => `esc-${Date.now().toString(36)}-${(seq += 1)}`;

function toItem(o: Record<string, unknown>): EscItem | null {
  const str = (k: string): string => {
    const v = o[k];
    return typeof v === "string" ? v.trim() : "";
  };
  const strs = (k: string): string[] => {
    const v = o[k];
    return Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string" && x.trim() !== "")
      : [];
  };

  const featureRequest = str("featureRequest");
  const rawArea2 = str("area2");
  if (!featureRequest || !rawArea2) return null;

  const rawArea1 = str("area1");
  let area1: Area1 = (AREA1 as readonly string[]).includes(rawArea1)
    ? (rawArea1 as Area1)
    : "M365 Copilot"; // 실물 23건 중 17건이 여기다. 모르면 이쪽이 덜 틀린다.

  /*
   * 제품 이름이 어느 Area 1 밑인지는 정본에 정해져 있다. agent 가 자리를
   * 틀리면(예: Copilot Studio 를 M365 밑에) 여기서 바로잡는다. 목록에 없는
   * 제품이면 Others 로 내린다 — 억지로 M365 Copilot 에 넣는 것보다 낫다.
   */
  const home = areaOf(rawArea2);
  if (home) {
    area1 = home;
  } else if (!fitsArea(area1, rawArea2)) {
    area1 = "Others";
  }

  // 대소문자만 다르면 정본 표기로 맞춘다.
  const area2 =
    AREA2_KNOWN[area1].find(
      (k) => k.toLowerCase() === rawArea2.trim().toLowerCase(),
    ) ?? rawArea2;

  const evidence: Evidence[] = Array.isArray(o.evidence)
    ? (o.evidence as Record<string, unknown>[])
        .map((e) => ({
          company: typeof e?.company === "string" ? e.company : "",
          date: typeof e?.date === "string" ? e.date : "",
          title: typeof e?.title === "string" ? e.title : "",
        }))
        .filter((e) => e.company || e.title)
    : [];

  return {
    id: nextId(),
    area1,
    area2,
    featureRequest,
    issue: str("issue"),
    whyCritical: str("whyCritical"),
    companies: strs("companies"),
    evidence,
    priority: null,
    engStatus: null,
  };
}

/** 묶음 하나를 Work IQ 에 넘긴다. */
async function extractOne(
  chunks: CompanyChunk[],
  from: string,
  to: string,
  areas?: string[],
  only?: string[],
): Promise<EscItem[]> {
  const text = await askVocAgent(buildPrompt(chunks, from, to, areas, only));
  if (text.startsWith("Error:")) throw new Error(text);
  const got = parseArray(text)
    .map(toItem)
    .filter((x): x is EscItem => x !== null);

  // 좁혀 뽑았으면 딴 것이 섞여 나온 것을 여기서 뺀다. 프롬프트로만 막으면
  // 새는 일이 있다 -- 규칙을 지키는 편이지만 늘 그렇지는 않다.
  const wantA = areas?.length ? new Set(areas) : null;
  const wantP = only?.length
    ? new Set(only.map((s) => s.trim().toLowerCase()))
    : null;
  if (!wantA && !wantP) return got;

  const kept = got.filter(
    (x) =>
      (!wantA || wantA.has(x.area1)) &&
      (!wantP || wantP.has(x.area2.trim().toLowerCase())),
  );

  /*
   * 다 걸러졌으면 알린다. 모델이 정본에 없는 제품 이름을 지어내면
   * areaOf 가 Others 로 내리고, 그것이 여기서 통째로 버려진다.
   * 조용히 0건이 되면 "자료가 없다" 로 잘못 읽힌다.
   */
  if (got.length && !kept.length) {
    const names = [...new Set(got.map((x) => `${x.area1} › ${x.area2}`))];
    throw new Error(
      `${got.length}건을 뽑았으나 고르신 제품에 드는 것이 없습니다.\n` +
        `나온 것: ${names.slice(0, 6).join(" · ")}`,
    );
  }
  return kept;
}

// ── 합치기 ──────────────────────────────────────────────────────────────

/**
 * 묶음이 여럿이면 같은 요구가 갈라져 나온다. 한 번 더 넘겨 합친다.
 *
 * 묶음 안에서는 회사들이 서로를 보므로 그 안의 반복은 이미 합쳐져 있다.
 * 여기서 다루는 것은 **묶음 경계를 넘는 반복**뿐이다.
 */
async function mergeItems(items: EscItem[]): Promise<EscItem[]> {
  if (items.length < 2) return items;

  const lines = items
    .map((it, i) =>
      [
        `${i + 1}. [${it.area1} › ${it.area2}]`,
        `   요구: ${it.featureRequest.replace(/\n/g, " ")}`,
        it.issue ? `   문제: ${it.issue}` : "",
        `   회사: ${it.companies.join(", ")}`,
      ]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n");

  const prompt = `아래는 같은 기간을 나눠 살펴본 결과라 **같은 요구가 여러 번 나왔을 수 있습니다.**

${lines}

## 할 일

같은 취지의 것을 한 건으로 합치세요. 합칠 때는

- featureRequest · issue · whyCritical 은 합쳐진 것들을 아우르도록 다시 쓰세요
- companies 는 합쳐진 모든 회사를 담으세요
- merged 에는 위 목록에서 합친 번호를 적으세요

합칠 것이 없는 건은 그대로 두되 merged 에 자기 번호만 적으세요.
**빠뜨리지 마세요** — 위 ${items.length}건이 모두 어딘가에 들어가야 합니다.

3. 규칙은 위와 같습니다. featureRequest 는 **200자를 넘기지 마세요.**

## 출력

설명·머리말·코드펜스 없이 **JSON 배열만** 출력하세요.

[
  {
    "area1": "...",
    "area2": "...",
    "featureRequest": "...",
    "issue": "...",
    "whyCritical": "...",
    "companies": ["..."],
    "merged": [1, 3]
  }
]`;

  const text = await askVocAgent(prompt);
  if (text.startsWith("Error:")) throw new Error(text);

  const out: EscItem[] = [];
  for (const o of parseArray(text)) {
    const it = toItem(o);
    if (!it) continue;
    // 근거는 모델이 다시 쓰게 하지 않는다 — 지어낼 여지를 준다.
    // 합친 번호로 원래 것에서 그대로 가져온다.
    const from = Array.isArray(o.merged)
      ? (o.merged as unknown[])
          .filter((n): n is number => typeof n === "number")
          .map((n) => items[n - 1])
          .filter(Boolean)
      : [];
    it.evidence = from.flatMap((x) => x.evidence);
    if (!it.companies.length) {
      it.companies = [...new Set(from.flatMap((x) => x.companies))];
    }
    out.push(it);
  }
  // 합치기가 무언가를 통째로 잃으면 원본이 낫다.
  return out.length ? out : items;
}

// ── 바깥에서 부르는 것 ───────────────────────────────────────────────────

export interface RunProgress {
  phase: string;
  done: number;
  total: number;
}

export interface RunResult {
  items: EscItem[];
  /** 실제로 본 회사. 화면에 "어디를 봤는지" 보여 준다. */
  companies: string[];
  /** 본 Activity 수. */
  activities: number;
}

/**
 * 고른 회사들에서 올릴 거리를 뽑는다.
 *
 * `onStep` 은 어디까지 왔는지 알려 준다 — 몇 분 걸리므로 화면이 멈춘 것처럼
 * 보이면 안 된다.
 */
export async function runAnalytics(args: {
  from: string;
  to: string;
  /** 볼 회사. 이름(`child_account`)으로 받는다. */
  companies: string[];
  /** 좁혀 뽑을 대분류(Area 1). 비면 전부 본다. */
  areas?: string[];
  /** 좁혀 뽑을 제품(Area 2). 비면 전부 본다. */
  products?: string[];
  onStep?: (p: RunProgress) => void;
}): Promise<RunResult> {
  const { from, to, onStep, areas, products } = args;
  const step = (phase: string, done: number, total: number) =>
    onStep?.({ phase, done, total });

  // 데모: agent · SharePoint 를 부르지 않고 가짜 결과를 거의 즉시 돌려준다.
  // 시연 흐름이 살아 보이도록 단계 표시만 짧게 지나간다.
  if (isDemoMode()) {
    if (!args.companies.length) return { items: [], companies: [], activities: 0 };
    // 데모 전용 경로라 화면에 그대로 나오는 단계 표시는 영어로 둔다.
    step("Reading company pages", 0, args.companies.length);
    await demoDelay(300);
    step("Finding requests", 1, 1);
    await demoDelay(400);
    const r = demoVocRun();
    step("Merging duplicate requests", 1, 1);
    return r;
  }

  if (!args.companies.length) {
    return { items: [], companies: [], activities: 0 };
  }

  step("회사 문서 읽는 중", 0, args.companies.length);
  const index = await loadCompanyIndex();
  const want = new Set(args.companies);
  const rows = index.filter((r) => want.has(r.child_account));

  const chunks = await loadChunks(rows, from, to);
  step("회사 문서 읽는 중", rows.length, rows.length);
  if (!chunks.length) {
    return { items: [], companies: rows.map((r) => r.child_account), activities: 0 };
  }

  const batches = batchChunks(chunks);
  step("요구 찾는 중", 0, batches.length);

  /*
   * 묶음을 한꺼번에 부른다. 세션을 따로 쓰므로 서로 간섭하지 않는다.
   *
   * 전에는 세 개씩 파를 나눠 보냈는데, `Promise.all` 이 **가장 느린 것을
   * 기다린다.** 앞 파가 다 끝나야 뒤 파가 시작하니 빨리 끝난 것은 놀았다.
   * 2026-09-04 에 여섯 묶음을 세 개씩 보내 45초쯤 걸렸다.
   *
   * 다만 한꺼번에 너무 많이 던지면 조여질 수 있다(429). 회사를 스무 곳
   * 고르면 열두 묶음이 된다. 그래서 상한을 둔다.
   *
   * 실패한 묶음은 건너뛰되 **까닭을 모아 둔다.** 전에는 조용히 빈 배열로
   * 삼켜서, 모델이 터졌는데도 화면에 「올릴 것이 없다」고만 떴다.
   */
  const found: EscItem[] = [];
  const failed: string[] = [];
  const AT_ONCE = 6;
  for (let i = 0; i < batches.length; i += AT_ONCE) {
    const wave = batches.slice(i, i + AT_ONCE);
    const got = await Promise.all(
      wave.map((b) =>
        extractOne(b, from, to, areas, products).catch((e) => {
          failed.push(e instanceof Error ? e.message : String(e));
          return [] as EscItem[];
        }),
      ),
    );
    for (const g of got) found.push(...g);
    step("요구 찾는 중", Math.min(i + AT_ONCE, batches.length), batches.length);
  }

  // 하나도 못 뽑았는데 전부 실패했다면 그것은 「없음」이 아니라 「고장」이다.
  if (!found.length && failed.length === batches.length) {
    throw new Error(
      `${batches.length}개 묶음이 모두 실패했습니다.\n\n${failed[0]}`,
    );
  }

  let items = found;
  if (batches.length > 1 && found.length > 1) {
    step("같은 요구 합치는 중", 0, 1);
    try {
      items = await mergeItems(found);
    } catch {
      // 합치기가 실패해도 찾은 것은 보여 준다. 중복은 사람이 본다.
      items = found;
    }
    step("같은 요구 합치는 중", 1, 1);
  }

  return {
    items,
    companies: chunks.map((c) => c.company),
    activities: chunks.reduce((n, c) => n + c.lines.length, 0),
  };
}
