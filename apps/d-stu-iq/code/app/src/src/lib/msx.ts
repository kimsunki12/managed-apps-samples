/*
 * MSX 거래 코멘트 쓰기.
 *
 * 파이썬 s7_post.py 가 8/20 실측으로 알아낸 규칙을 그대로 옮긴 것이다.
 * 그 파일의 주석을 여기서 다시 적는 이유는, 이 규칙을 모르고 고치면
 * 고객 기록에 중복 줄이 남거나 한글이 깨지기 때문이다.
 *
 * ── 실측 (CustomerA 거래로 3차 시험) ──────────────────────────
 *     보낸 것        평문       이력 JSON   판정
 *     평문 + JSON    중복 2줄   2개         ✗
 *     JSON 만        안 생김    1개         ✗
 *     평문 만        1줄        1개         ✓  ← 이 방식
 *
 * MSX 서버에 플러그인이 있어서 평문 하나만 보내면
 *   · 앞에 "AB - 20/Aug - "(이니셜·날짜)를 스스로 붙이고
 *   · 이력 JSON 항목도 스스로 만든다.
 * 그래서 이니셜을 우리가 정할 수 없다. 대신 본문 앞에 [STU IQ 자동] 을
 * 넣어 사람이 쓴 것과 구분한다.
 *
 * ── 커넥터 (2026-08-27 실측) ────────────────────────────────
 * dataset 은 encodeURIComponent 로 한 번 인코딩해야 한다. 생 URL 을 넣으면
 * 슬래시가 경로를 깨뜨려 "No HTTP resource was found" 가 난다.
 *
 * 서버를 두지 않고 커넥터로 가는 이유: MSX 에는 IP 방화벽이 있어 Azure
 * 데이터센터에서 부르면 403 이 난다. 커넥터는 Power Platform 안에서
 * 나가므로 통과한다.
 *
 * ★ 여기 있는 함수는 고객 기록을 바꾼다. Dataverse 에 실행 취소는 없다.
 *   반드시 사람이 초안을 읽고 누른 뒤에만 부를 것.
 */
import { getUser } from "@microsoft/managed-apps/auth";
import { MicrosoftDataverseService } from "../../generated";
import { isDemoMode, simulatedWrite } from "./demo";
import { demoMsxOpp } from "./demo-data";

/** MSX 조직. 커넥터의 dataset 인자는 인코딩된 URL 이다. */
const MSX = encodeURIComponent("https://<msx-org>.crm.dynamics.com");
const TABLE = "opportunities";
const FIELD = "msp_forecastcomments";

/** 자동 생성 표시. 이니셜과 날짜는 MSX 서버가 붙인다. */
export const MARK = "[STU IQ 자동]";

/**
 * 실제로 누른 사람.
 *
 * 커넥터 연결을 팀이 공유해서 쓰기 때문에, MSX 가 앞에 붙이는 이니셜은
 * 연결 소유자 것으로 고정된다. 그대로 두면 팀 전원의 코멘트가 한 사람이
 * 쓴 것처럼 남아 나중에 되짚을 수가 없다.
 *
 * 그래서 본문 안에 누른 사람 이름을 같이 적는다. 이름은 화면에서 고른
 * 담당자가 아니라 호스트가 알려주는 로그인 사용자다(고를 수 없으니 틀릴 수 없다).
 */
async function whoami(): Promise<string> {
  try {
    const u = await getUser();
    return (u?.fullName ?? "").trim();
  } catch {
    return "";
  }
}

export interface MsxOpp {
  oppid: string;
  name: string;
  comment: string;
  modifiedon?: string;
}

function errText(e: unknown, n = 400): string {
  if (e && typeof e === "object" && "message" in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === "string") return m.slice(0, n);
  }
  return JSON.stringify(e).slice(0, n);
}

/**
 * 연결이 없어서 난 오류인가.
 *
 * 커넥터 연결은 사람마다 따로 만든다. 앱을 만든 사람 것이 남에게 따라가지 않는다.
 * 연결이 없으면 커넥터가 401 과 함께
 * "Key 'token' not found in connection profile" 을 돌려준다(2026-08-27 실측).
 * 그냥 401 로만 보이면 권한 문제로 오해하기 쉬워서 따로 가려낸다.
 *
 * 공유해서 한 번에 끝낼 수도 있다(레거시 Dataverse 의 Oauth 는 공유 가능하다).
 * 그러면 모두가 소유자 자격으로 쓰게 되어 MSX 에 남는 이름이 전부 같아진다.
 * 고객 기록에 누가 썼는지가 남아야 하므로, 각자 한 번씩 만드는 쪽을 택했다.
 */
function isNoConnection(e: unknown): boolean {
  const s = typeof e === "string" ? e : JSON.stringify(e ?? "");
  return /token' not found in connection profile/i.test(s);
}

const ENV_ID = "<ENV_ID>";

/** 이 사람 계정으로 Dataverse 연결을 만드는 화면. 최초 한 번이면 된다. */
export const CONNECT_URL =
  `https://make.powerapps.com/environments/${ENV_ID}` +
  `/connections/available?apiName=shared_commondataservice`;

const NO_CONN =
  "이 계정에는 MSX 연결이 아직 없습니다. 아래 주소에서 " +
  "Microsoft Dataverse 연결을 한 번 만들고 다시 시도하세요 (최초 1회).\n" +
  CONNECT_URL;

/**
 * 왜 안 되는지 가려내는 진단.
 *
 * 연결을 공유했는데도 실패하는 경우가 있어 넣었다. 커넥터가 돌려주는
 * 원문 오류에 어느 연결을 잡았는지가 들어 있어서, 그걸 그대로 보여 준다.
 */
export async function connDiag(): Promise<string> {
  const who = await whoami();
  const lines = [`사용자: ${who || "(모름)"}`];
  const r = await MicrosoftDataverseService.GetItems_V2(
    MSX,
    TABLE,
    undefined,
    undefined,
    undefined,
    1
  );
  lines.push(r.success ? "MSX 읽기: 성공" : `MSX 읽기 실패: ${errText(r.error, 600)}`);
  return lines.join("\n");
}

/** 거래 하나의 지금 상태. 올리기 전에 반드시 읽는다(덮어쓰지 않기 위해). */
export async function readOpp(oppid: string): Promise<MsxOpp> {
  // 데모: MSX 를 부르지 않고 가짜 거래 상태를 돌려준다(기존 코멘트는 비어 있음).
  if (isDemoMode()) return demoMsxOpp(oppid);
  const r = await MicrosoftDataverseService.GetItem_V2(MSX, TABLE, oppid);
  if (!r.success) {
    if (isNoConnection(r.error)) throw new Error(NO_CONN);
    throw new Error(`MSX 읽기 실패 — ${errText(r.error)}`);
  }
  const row = (r.data ?? {}) as Record<string, unknown>;
  return {
    oppid,
    name: typeof row.name === "string" ? row.name : "",
    comment: typeof row[FIELD] === "string" ? (row[FIELD] as string) : "",
    modifiedon:
      typeof row.modifiedon === "string" ? (row.modifiedon as string) : undefined,
  };
}

export type BuildResult =
  | { ok: true; text: string }
  | { ok: false; why: string };

/**
 * 보낼 평문을 만든다. 기존 코멘트는 아래에 남긴다(지우지 않는다).
 * 이미 STU IQ 기록이 있으면 막는다 — 두 번 눌러 중복되는 것을 방지.
 *
 * by 를 주면 표시가 [STU IQ 자동·홍길동] 이 된다. 연결을 공유해 쓰면
 * MSX 이니셜이 소유자로 고정되므로, 실제로 누른 사람은 여기에 남는다.
 */
export function buildComment(
  current: string,
  draft: string,
  by?: string
): BuildResult {
  const body = (draft ?? "").trim();
  if (!body) return { ok: false, why: "초안이 비어 있습니다." };
  if (current.includes(MARK))
    return { ok: false, why: "이미 STU IQ 기록이 있습니다. 사람이 먼저 정리해 주세요." };
  const mark = by?.trim() ? `[STU IQ 자동·${by.trim()}]` : MARK;
  const head = `${mark} ${body}`;
  return { ok: true, text: current.trim() ? `${head}\n${current}` : head };
}

/** 지금 로그인한 사람 이름까지 넣어 만든다. 화면에서는 이쪽을 쓴다. */
export async function buildCommentAsMe(
  current: string,
  draft: string
): Promise<BuildResult> {
  return buildComment(current, draft, await whoami());
}

/**
 * 실제로 올린다. 평문 하나만 보낸다 — 이력 JSON 은 보내면 중복된다.
 * 올린 뒤 되읽어 확인한다. 확인까지 통과해야 성공으로 본다.
 */
export async function postComment(
  oppid: string,
  text: string
): Promise<{ ok: boolean; detail: string }> {
  // 데모: Dataverse/MSX 에 절대 PATCH 하지 않는다. 그럴듯한 성공을 시뮬레이션한다.
  if (isDemoMode()) {
    return simulatedWrite("postComment(MSX PATCH)", {
      ok: true,
      detail: text.replace(/\s+/g, " ").trim().slice(0, 110),
    });
  }
  const w = await MicrosoftDataverseService.PatchItem_V2(MSX, TABLE, oppid, {
    [FIELD]: text,
  });
  if (!w.success) {
    if (isNoConnection(w.error)) return { ok: false, detail: NO_CONN };
    return { ok: false, detail: `쓰기 실패 — ${errText(w.error)}` };
  }

  // 되읽어 확인. 눈으로 본 것만 성공으로 친다.
  const after = await readOpp(oppid);
  const key = text.slice(0, 24);
  const n = after.comment.split(key).length - 1;
  if (n === 0) return { ok: false, detail: "썼는데 반영되지 않았습니다." };
  if (n > 1) return { ok: false, detail: `평문에 ${n}번 중복되었습니다.` };
  if (after.comment.slice(0, 300).includes("???"))
    return { ok: false, detail: "한글이 깨졌을 수 있습니다." };

  return { ok: true, detail: after.comment.split("\n")[0].slice(0, 110) };
}
