/**
 * 물어보기 — 앱에서 agent 를 바로 부르고, 끝날 때까지 지켜본다.
 *
 * ## agent 호출은 두 걸음이다
 *
 * `InvokeAgent` 는 답을 주지 않는다. **시작했다고만 알리고 끊는다.**
 *
 *     POST  .../conversations              →  201  { conversationId }
 *     GET   .../conversations/{id}         →  202  아직 하는 중
 *     GET   .../conversations/{id}         →  200  { status, result }
 *
 * Flow(Logic Apps)는 이 되묻기를 대신 해 주기 때문에 Flow 안에서는 한 번
 * 부르면 답이 온다. 앱의 SDK 에는 그 기다림이 없어서, 8/31 에는 돌아온
 * `conversationId` 만 보고 「앱에서는 답을 못 받는다」고 판단했다.
 * 실제로는 **되물으면 답이 온다**(2026-09-01 확인 · 28초).
 *
 * ## 왜 우편함을 걷어냈나
 *
 * 그동안은 질문을 SharePoint 에 파일로 올리고 Flow 가 그것을 감지해
 * agent 를 부른 뒤, 답 파일이 생기기를 지켜봤다. 이유는 둘이었다.
 *
 *   1. 앱에서 부르면 답을 못 받는다  → 틀렸다. 되물으면 온다
 *   2. agent 를 공유받지 못한 팀원은 404  → 27명 전원에게 넣었다
 *
 * 둘 다 풀렸으므로 우편함도 Flow 도 뺐다. 트리거 감지에 걸리던 60초가
 * 사라지고, 주고받은 파일이 폴더에 쌓이지도 않는다.
 *
 * ## 권한
 *
 * 앱 안의 커넥터는 **접속자 본인 권한**으로 불린다. 그래서 agent 를
 * 나눠 주지 않으면 그 사람만 404 가 난다. 새 사람이 팀에 오면
 * `ABS_IQ/0901/share_agent.py --go` 를 한 번 돌려야 한다.
 */
import { useSyncExternalStore } from "react";
import { getClient } from "@microsoft/managed-apps/data";
import type { IOperationResult } from "@microsoft/managed-apps/data";
import dataSources from "../../generated/dataSources";
import { AgentsService } from "../../generated";
import { isDemoMode } from "./demo";
import { demoAnswer } from "./demo-data";

/**
 * Copilot Studio 의 agent 스키마 이름.
 *
 * 「STU IQ 위키 질의」 — 읽기만 하는 agent 다. SharePoint 쓰기 도구를
 * 주지 않아, 잘못 굴러도 위키를 건드리지 못한다.
 * 규칙은 `skill/ASK.md` 에 있고 agent 가 매번 그것을 읽는다.
 *
 * 위키를 고치는 쪽은 `<WIKI_WRITER_AGENT_SCHEMA>`(STU IQ 위키 작성)이며 Flow 가 부른다.
 * 앱에서는 부르지 않는다.
 */
export const AGENT_ID = "<WIKI_QA_AGENT_SCHEMA>";

/** 되묻는 간격과 포기 시각. agent 가 문서를 여러 장 읽으면 몇 분이 걸린다. */
const POLL_MS = 3000;
const GIVE_UP_MS = 8 * 60 * 1000;

// ── 되묻기 통로 ─────────────────────────────────────────────────────────
//
// `GetConversationStatus` 는 커넥터에 있지만 `x-ms-visibility: internal` 이라
// 코드 생성기가 건너뛴다. 그래서 생성물에 없다.
//
// 다행히 클라이언트는 `dataSources` 에 적힌 대로 요청을 만들 뿐이므로,
// 그 표에 한 줄을 얹으면 부를 수 있다. 생성물 파일을 고치지 않고 여기서
// 복사본에 얹는다 — 생성물은 데이터 원본을 다시 붙일 때마다 덮어써진다.

const STATUS_OP = "GetConversationStatus";

const patched = {
  ...dataSources,
  agentnode: {
    ...dataSources.agentnode,
    apis: {
      ...dataSources.agentnode.apis,
      [STATUS_OP]: {
        path: "/{connectionId}/powerautomate/agentnodes/conversations/{conversationId}",
        method: "GET",
        parameters: [
          { name: "connectionId", in: "path", required: true, type: "string" },
          { name: "conversationId", in: "path", required: true, type: "string" },
        ],
        responseInfo: {
          "200": { type: "object" },
          "202": { type: "object" },
          default: { type: "void" },
        },
      },
    },
  },
};

const client = getClient(patched as unknown as typeof dataSources);

interface Turn {
  conversationId?: string;
  /** `InProgress` · `Completed` 등. **끝났는지는 이것으로만 판단한다.** */
  status?: string;
  /** 끝나기 전에는 보낸 질문이 들어 있다. `status` 를 먼저 볼 것. */
  result?: string;
}

async function poll(conversationId: string): Promise<IOperationResult<Turn>> {
  return client.executeAsync<{ conversationId: string }, Turn>({
    connectorOperation: {
      tableName: "agentnode",
      operationName: STATUS_OP,
      parameters: { conversationId },
    },
  });
}

// ── 지금 보고 있는 회사 ──────────────────────────────────────────────────
//
// 패널이 탭 바깥에 떠 있어서 선택 상태를 알 길이 없다. 화면 쪽에서 알려주면
// 질문 앞에 붙여 "지금 이 회사 이야기" 라고 agent 에게 일러 준다.

let ctx: string | null = null;
const subs = new Set<() => void>();

export function setAskContext(company: string | null): void {
  if (ctx === company) return;
  ctx = company;
  for (const f of subs) f();
}

export function useAskContext(): string | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => ctx,
  );
}

// ── 부르기 ──────────────────────────────────────────────────────────────

/** agent 한 마디. `who` 는 사람인지 agent 인지. */
export interface AskTurn {
  who: "me" | "agent";
  text: string;
  at: number;
  /** 물을 때 보고 있던 회사. 뒤에 다른 회사로 옮겨도 이 값은 안 바뀐다. */
  company?: string | null;
  /** 실패했을 때만 채운다. */
  error?: boolean;
}

/**
 * agent 에게 넘길 말.
 *
 * 답하는 규칙은 여기 두지 않는다 — `skill/ASK.md` 에 있고 agent 가 그것을
 * 읽는다. 두 군데 두면 한쪽만 고쳐서 어긋난다.
 *
 * 여기서 알려 줄 것은 **agent 가 알 수 없는 것** 하나뿐이다.
 * 지금 어느 회사를 보고 있는지.
 */
function withContext(question: string, company?: string | null): string {
  if (!company) return question;
  return [
    question,
    "",
    "---",
    "",
    `지금 보고 있는 회사: ${company}`,
    "「이 회사」 라고만 해도 이 회사를 가리킵니다.",
  ].join("\n");
}

/**
 * agent 가 답을 JSON 으로 감싸 돌려주면 풀어 준다.
 *
 * 「본문만 적으세요」 라고 일러 두어도 종종 `"\uC548\uB155..."` 처럼
 * 따옴표로 감싸고 한글을 이스케이프해 돌려준다(2026-08-28 · 08-31 실측).
 * 그대로 보여 주면 사람이 읽을 수 없다. 부탁으로 막히지 않으므로 받는
 * 쪽에서 푼다.
 */
function unwrap(text: string): string {
  const s = text.trim();
  if (!s.startsWith('"') && !s.startsWith("{")) return text;
  try {
    const v: unknown = JSON.parse(s);
    if (typeof v === "string") return v;
    if (v && typeof v === "object") {
      for (const k of ["answer", "result", "text", "content", "message", "body"]) {
        const x = (v as Record<string, unknown>)[k];
        if (typeof x === "string" && x.trim()) return x;
      }
    }
  } catch {
    // JSON 이 아니었다. 원문을 그대로 쓴다.
  }
  return text;
}

function brief(e: unknown, n = 500): string {
  if (e == null) return "";
  if (typeof e === "string") return e.slice(0, n);
  if (e instanceof Error) return e.message.slice(0, n);
  try {
    return JSON.stringify(e).slice(0, n);
  } catch {
    return String(e).slice(0, n);
  }
}

/** 커넥터가 「그런 것 없다」고 하면 agent 를 못 받은 사람이다. */
function isNotShared(e: unknown): boolean {
  return /404|file not found|not found/i.test(brief(e));
}

const NOT_SHARED =
  "이 agent 를 쓸 권한이 없습니다.\n\n" +
  "앱에서 agent 는 접속한 사람의 권한으로 불립니다.\n" +
  "만든 사람에게 「STU IQ 위키 질의」 공유를 요청하세요.";

/**
 * 물어보고 답을 받는다.
 *
 * `onWait` 는 몇 초째 기다리는지 알려 준다 — 화면이 멈춘 것처럼 보이지
 * 않게 하기 위함이다.
 */
export async function ask(
  question: string,
  company?: string | null,
  onWait?: (sec: number) => void,
): Promise<string> {
  // 데모: agent 를 부르지 않고 미리 준비한 영어 답을 짧은 지연 뒤에 돌려준다.
  if (isDemoMode()) {
    onWait?.(1);
    await new Promise((r) => setTimeout(r, 900));
    return demoAnswer(question, company ?? null);
  }

  const began = Date.now();
  const tell = () => onWait?.(Math.round((Date.now() - began) / 1000));

  // ① 시작시킨다. 여기서는 대화 번호만 돌아온다.
  const started = (await AgentsService.InvokeAgent({
    agentId: AGENT_ID,
    prompt: withContext(question, company),
    // 답이 막히면 연결 주인에게 메일을 보내는 기능. 기본이 켜짐이라 끈다 —
    // 질문 한 번에 메일이 날아가면 곤란하다. 승인 없이 도는 통로로 만든다.
    isHitlEscalationEnabled: false,
  })) as unknown as IOperationResult<{ conversationId?: string }>;

  if (started?.success === false) {
    if (isNotShared(started.error)) throw new Error(NOT_SHARED);
    throw new Error(`agent 를 부르지 못했습니다.\n\n받은 것\n${brief(started.error, 800)}`);
  }

  const cid = started?.data?.conversationId;
  if (!cid) {
    throw new Error(
      "대화 번호를 받지 못했습니다.\n\n받은 것\n" + brief(started?.data ?? started, 800),
    );
  }

  // ② 끝날 때까지 되묻는다. 200 이면 끝, 202 면 아직이다.
  let lastErr = "";
  let tries = 0;

  while (Date.now() - began < GIVE_UP_MS) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    tell();
    tries += 1;

    const r = await poll(cid);

    if (r?.success === false) {
      // 되묻는 중의 실패는 일시적일 수 있다. 기록만 하고 계속 물어본다 --
      // 한 번 삐끗했다고 포기하면 다 끝난 답을 버리게 된다.
      lastErr = brief(r.error);
      if (isNotShared(r.error)) throw new Error(NOT_SHARED);
      continue;
    }

    const body = r?.data;

    // ⚠ **끝났는지는 `status` 로만 판단한다.**
    //
    //   진행 중에도 `result` 에 값이 들어 있다. 그런데 그 값이 답이 아니라
    //   **방금 보낸 질문**이다(2026-09-01 실측 — 99초 동안 계속 49자,
    //   내용은 내가 보낸 프롬프트 그대로). 그것을 답으로 알고 화면에 내면
    //   사람이 물을 때마다 자기 질문을 되돌려 받는다.
    //
    //     202  status=InProgress  result=질문 그대로
    //     200  status=Completed   result=진짜 답
    const st = (body?.status ?? "").toLowerCase();

    if (/fail|error|cancel/.test(st)) {
      throw new Error(`agent 가 답을 만들지 못했습니다. (${body?.status})`);
    }
    if (st && st !== "completed") continue;

    const text = typeof body?.result === "string" ? body.result.trim() : "";
    if (text) return unwrap(text);

    // status 를 안 주는 응답이 섞일 수 있다. 그때는 다음 차례에 다시 본다.
    if (!st) continue;

    throw new Error("agent 가 끝났다고 했지만 답이 비어 있습니다.");
  }

  throw new Error(
    `8분을 기다렸지만 답이 오지 않았습니다. (${tries}번 확인)\n\n` +
      `대화 번호\n${cid}\n\n` +
      (lastErr ? `마지막 오류\n${lastErr}` : "agent 가 아직 답을 만들고 있을 수 있습니다."),
  );
}
