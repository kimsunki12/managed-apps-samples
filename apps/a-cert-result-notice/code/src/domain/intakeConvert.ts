// 「변환 시작」: 업로드 현황 표에서 체크한 분야의 원천 파일을 모아 변환기에 넘기고, 돌아온 확인표를 확인 화면에 넘긴다.
// 변환이 어디서 도는지(스킬 · 브라우저 · 시험용 가짜)는 ConversionRunner 하나로 가린다 — 실제 실행 위치는 라이브 확인 뒤에 정한다.
// 변환은 회차 키를 쓰지 않는다. 키는 확인 화면의 「확정」(confirmIntake)에서만 만든다. 이 파일은 순수 규칙이라 SharePoint · 화면을 부르지 않는다.
import { parseIntakePlan, type IntakePlan, type IntakeSource } from "./intake.ts";
import { inboxRoundInfo, INBOX_ROLES, type InboxRole, type InboxRound, type InboxRow, type InboxTable } from "./intakeInbox.ts";
import type { SourceFileInfo } from "./sourceBoard.ts";
import type { RoundNumber } from "./intakeKeys.ts";

export const INBOX_ROLE_LABEL: Record<InboxRole, string> = { quiz: "퀴즈·서술형", results: "결과", links: "결과 링크", word: "문항 Word", mapping: "매핑 Excel" };

export type ConversionRole = InboxRole | "hr" | "criteria" | "coreSkills";

export interface ConversionFileRef {
  role: ConversionRole;
  name: string;
  /** SharePoint 서버 상대 경로(변환 실행기가 파일을 읽을 때 쓴다). 알 수 없으면 null */
  path: string | null;
  /** 분야 폴더 이름. 회차 폴더 바로 아래 파일이면 null */
  folder: string | null;
  modified: string | null;
}

export interface ConversionField { key: string; label: string; field: string; round: RoundNumber; online: boolean }

export interface ConversionInput {
  /** 회차 폴더 이름(예: 2027-1) */
  roundKey: string;
  year: number;
  /** 사용자가 체크한 분야·차수 */
  fields: ConversionField[];
  /** 그 분야에 필요한 파일 + 인사 Excel(+ 있으면 매핑 Excel). 같은 파일은 한 번만 */
  files: ConversionFileRef[];
}

/** 변환 실행기. 확인표(변환기가 만드는 intake-plan-v1 JSON)를 돌려주면 된다. 키를 만들거나 SharePoint에 쓰지 않는다 */
export interface ConversionRunner {
  id: "skill" | "browser" | "offline-fake";
  label: string;
  convert(input: ConversionInput): Promise<unknown>;
}

const MONITO_AND_WORD: readonly InboxRole[] = ["quiz", "results", "links", "word"];

/** 이 줄(분야·차수)을 변환 대상으로 체크할 수 없는 이유. 비어 있으면 체크할 수 있다 */
export function conversionBlockReasons(_table: InboxTable, row: InboxRow): string[] {
  const reasons: string[] = [];
  if (!row.key) reasons.push("회차 키를 만들 수 없는 분야입니다");
  for (const role of MONITO_AND_WORD) {
    const state = row.cells[role].state;
    if (state === "누락") reasons.push(`${INBOX_ROLE_LABEL[role]} 파일이 없습니다`);
    else if (state === "오류" || state === "중복") reasons.push(`${INBOX_ROLE_LABEL[role]} 파일에 ${state}가 있습니다`);
  }
  const mapping = row.cells.mapping.state;
  if (mapping === "오류" || mapping === "중복") reasons.push(`${INBOX_ROLE_LABEL.mapping} 파일에 ${mapping}가 있습니다`);
  return reasons;
}

/** 줄과 상관없이 변환을 막는 이유(인사 Excel은 회차 폴더에 하나, 열 이름이 맞아야 한다) */
export function conversionCommonReasons(table: InboxTable): string[] {
  const hr = table.common.hr.state;
  if (hr === "누락") return ["인사 Excel(인사기본사항)이 회차 폴더 바로 아래에 없습니다"];
  if (hr === "오류" || hr === "중복") {
    const detail = table.common.hr.problems.join(" / ");
    return [`인사 Excel에 ${hr}가 있습니다${detail ? `: ${detail}` : ""}`];
  }
  return [];
}

/** 「처리 시작」을 막는 공용 파일 이유. 변환 공통 이유에 더해 기준 정보 통합파일이 하나 있어야 한다(변환기가 꼭 요구한다). 핵심스킬 정의 Excel은 앱이 요구하지 않는다(실제 PM 원본은 이 파일이나 스킬에 실은 사본이 있어야 변환된다. 없으면 스킬이 사유와 함께 멈춘다) */
export function processingCommonReasons(table: InboxTable): string[] {
  const reasons = conversionCommonReasons(table);
  const criteria = table.shared.criteria.state;
  if (criteria === "누락") reasons.push("기준 정보 통합파일(기술인증제 및 기준 정보 통합파일 Excel)이 회차 폴더 바로 아래에 없습니다");
  else if (criteria !== "도착") reasons.push(`기준 정보 통합파일에 ${criteria}가 있습니다`);
  const coreSkills = table.shared.coreSkills.state;
  if (coreSkills === "중복") reasons.push("핵심스킬 정의 Excel에 중복이 있습니다");
  return reasons;
}

export type ConversionPrepared = { ok: true; input: ConversionInput } | { ok: false; problems: string[] };

/** 체크한 줄(row.key)로 변환 입력을 만든다. 문제가 하나라도 있으면 만들지 않는다 */
export function buildConversionInput(round: InboxRound, table: InboxTable, keys: readonly string[]): ConversionPrepared {
  const info = inboxRoundInfo(round.key);
  if (!info) return { ok: false, problems: [`회차 폴더 이름(${round.key})이 회차 키 모양이 아닙니다`] };
  if (!keys.length) return { ok: false, problems: ["변환할 분야를 먼저 체크하세요"] };
  const chosen = new Set(keys);
  const rows = table.rows.filter(row => row.key !== null && chosen.has(row.key));
  const problems: string[] = [];
  for (const key of keys) if (!rows.some(row => row.key === key)) problems.push(`${key}: 현황 표에 없는 분야입니다`);
  for (const row of rows) {
    const reasons = conversionBlockReasons(table, row);
    if (reasons.length) problems.push(`${row.label}: ${reasons.join(" · ")}`);
  }
  problems.push(...conversionCommonReasons(table));
  if (problems.length) return { ok: false, problems };

  const refs = new Map<string, ConversionFileRef>();
  const add = (role: ConversionRole, name: string) => {
    const file = round.files.find(item => item.name === name);
    if (!file) return;
    const ref = refOf(role, file);
    refs.set(ref.path ?? `${ref.folder ?? ""}/${ref.name}`, ref);
  };
  for (const row of rows) for (const role of INBOX_ROLES) {
    if (role === "mapping") continue;
    for (const name of row.cells[role].files) add(role, name);
  }
  for (const name of table.common.hr.files) add("hr", name);
  for (const name of table.common.mapping.files) add("mapping", name);
  for (const name of table.shared.criteria.files) add("criteria", name);
  for (const name of table.shared.coreSkills.files) add("coreSkills", name);
  return {
    ok: true,
    input: {
      roundKey: round.key, year: info.year,
      fields: rows.map(row => ({ key: row.key!, label: row.label, field: row.field, round: row.round, online: row.online })),
      files: [...refs.values()],
    },
  };
}

function refOf(role: ConversionRole, file: SourceFileInfo): ConversionFileRef {
  return { role, name: file.name, path: file.serverRelativePath ?? null, folder: file.folder ?? null, modified: file.modified ?? null };
}

/** 돌아온 확인표가 요청과 맞는지. 문제가 없으면 빈 목록 */
export function convertedPlanProblems(plan: IntakePlan, input: ConversionInput): string[] {
  const problems: string[] = [];
  if (plan.year !== input.year) problems.push(`변환 결과의 연도(${plan.year})가 회차 폴더의 연도(${input.year})와 다릅니다`);
  for (const field of input.fields) {
    if (!plan.rows.some(row => row.key === field.key)) problems.push(`변환 결과에 ${field.label}(${field.key})가 없습니다`);
  }
  return problems;
}

/**
 * 변환을 한 번 돌려 확인 화면에 넘길 입구. 체크한 분야 줄만 남기고, 요청과 안 맞으면 확인표를 내지 않고 이유를 던진다.
 * 이 입구를 여는 것만으로는 어떤 키도 만들지 않는다.
 */
export function convertedPlanSource(runner: ConversionRunner, input: ConversionInput): IntakeSource {
  return {
    id: "sharepoint-library",
    label: `변환 결과 · ${input.roundKey} · ${input.fields.length}개 분야`,
    readPlan: async () => {
      let raw: unknown;
      try { raw = await runner.convert(input); }
      catch (error) { throw new Error(`변환에 실패했습니다: ${error instanceof Error ? error.message : String(error)}`); }
      const plan = parseIntakePlan(raw);
      const problems = convertedPlanProblems(plan, input);
      if (problems.length) throw new Error(`변환 결과가 요청과 다릅니다. ${problems.join(" · ")}`);
      const wanted = new Set(input.fields.map(field => field.key));
      return { ...plan, rows: plan.rows.filter(row => wanted.has(row.key)) };
    },
  };
}
