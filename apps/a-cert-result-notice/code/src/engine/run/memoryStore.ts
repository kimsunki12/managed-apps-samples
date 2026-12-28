import type { ListName, ListRow, ListStore, ListWhere } from "./listStore.ts";

type ColumnType = "text" | "number" | "date";
interface Column { type: ColumnType; choices?: readonly string[] }

const text: Column = { type: "text" };
const number: Column = { type: "number" };
const date: Column = { type: "date" };

/** backend/sharepoint_schema.json 의 열·선택지와 같다(기준 자료 baseline_schema.json 도 같은 열). 실제 목록은 없는 열 쓰기와 선택지 밖의 값 쓰기를 거부한다. */
export const SCHEMA: Record<ListName, Record<string, Column>> = {
  CONTOSO_Batches: {
    Title: text, Year: number, Round: number, ExamDate: date, ActiveRunId: text, PendingRunId: text,
    Status: { type: "text", choices: ["Empty", "Uploaded", "Processing", "Review", "Confirmed", "Failed", "Cancelled"] },
    CriteriaVersion: text,
  },
  CONTOSO_Runs: {
    Title: text, BatchKey: text,
    Status: { type: "text", choices: ["Uploaded", "Queued", "Running", "CancelRequested", "Cancelled", "AwaitingReview", "Completed", "Failed"] },
    Step: number, InputHash: text, SourceManifest: text, CriteriaVersion: text, RunError: text,
    StartedAt: date, FinishedAt: date, ResultCount: number, ResultStorageVersion: text, WorkflowRunId: text,
    RunMode: { type: "text", choices: ["Parent", "Child"] }, ParentRunId: text, ChunkNo: number, ChunkCount: number,
    ChunkRange: text, Attempt: number, ChunkParams: text, ChunkMeta: text, MetaBytes: number, MetaSha256: text,
  },
  CONTOSO_ValidationLogs: {
    Title: text, RunId: text, BatchKey: text, Stage: number,
    Severity: { type: "text", choices: ["Info", "Warning", "Error"] },
    Code: text, Detail: text,
  },
};

export class SimulatedCrashError extends Error {
  constructor() { super("simulated crash"); this.name = "SimulatedCrashError"; }
}

interface Stored { id: number; version: number; fields: ListRow }

/** 시험용 메모리 목록. 열·선택지·Title 유일·etag(412)를 SharePoint처럼 지킨다. */
export class MemoryListStore implements ListStore {
  private lists = new Map<ListName, Stored[]>([["CONTOSO_Batches", []], ["CONTOSO_Runs", []], ["CONTOSO_ValidationLogs", []]]);
  private nextId = 1;
  /** create·update가 일어날 때마다 1씩 늘어난다(읽기는 세지 않는다) */
  writes = 0;
  /** writes가 이 값에 닿는 쓰기 직전에 SimulatedCrashError를 던진다(프로세스가 죽은 상황) */
  crashAtWrite: number | null = null;
  /** 쓰기 직전 호출(다른 탭이 끼어드는 경쟁 상황을 만들 때 쓴다) */
  beforeWrite: ((op: "create" | "update", list: ListName, fields: ListRow) => void | Promise<void>) | null = null;

  /** 시험 준비용: 검증 없이 행을 넣는다(Batch 한 행 만들기 등). 열·선택지는 확인한다. */
  seed(list: ListName, fields: ListRow): ListRow {
    this.validate(list, fields);
    const stored: Stored = { id: this.nextId++, version: 1, fields: this.complete(list, fields) };
    this.lists.get(list)!.push(stored);
    return this.view(stored);
  }

  snapshot(list: ListName): ListRow[] {
    return this.lists.get(list)!.map(stored => this.view(stored));
  }

  async read(list: ListName, where: ListWhere = {}): Promise<ListRow[]> {
    await Promise.resolve();
    return this.lists.get(list)!
      .filter(stored => Object.entries(where).every(([key, value]) => {
        this.column(list, key);
        return stored.fields[key] === value;
      }))
      .map(stored => this.view(stored));
  }

  async create(list: ListName, fields: ListRow): Promise<ListRow> {
    await Promise.resolve();
    await this.gate("create", list, fields);
    this.validate(list, fields);
    const title = fields.Title;
    if (typeof title !== "string" || !title.trim()) throw new Error("HTTP 400: Title 필수");
    if (this.lists.get(list)!.some(stored => stored.fields.Title === title)) throw new Error(`HTTP 400: Title 중복 ${title}`);
    const stored: Stored = { id: this.nextId++, version: 1, fields: this.complete(list, fields) };
    this.lists.get(list)!.push(stored);
    return this.view(stored);
  }

  async update(list: ListName, row: ListRow, fields: ListRow): Promise<void> {
    await Promise.resolve();
    await this.gate("update", list, fields);
    this.validate(list, fields);
    const stored = this.lists.get(list)!.find(item => item.id === row.Id);
    if (!stored) throw new Error("HTTP 404: 항목 없음");
    if (row["@odata.etag"] !== `"${stored.version}"`) throw new Error("HTTP 412 Precondition Failed: etag 불일치");
    if ("Title" in fields && this.lists.get(list)!.some(item => item !== stored && item.fields.Title === fields.Title)) {
      throw new Error(`HTTP 400: Title 중복 ${String(fields.Title)}`);
    }
    Object.assign(stored.fields, fields);
    stored.version += 1;
  }

  private async gate(op: "create" | "update", list: ListName, fields: ListRow) {
    if (this.beforeWrite) await this.beforeWrite(op, list, fields);
    this.writes += 1;
    if (this.crashAtWrite !== null && this.writes >= this.crashAtWrite) throw new SimulatedCrashError();
  }

  private column(list: ListName, name: string): Column {
    const column = SCHEMA[list][name];
    if (!column) throw new Error(`HTTP 400: ${list}에 ${name} 열이 없습니다`);
    return column;
  }

  private validate(list: ListName, fields: ListRow) {
    for (const [name, value] of Object.entries(fields)) {
      const column = this.column(list, name);
      if (value === null) continue;
      if (column.type === "number" && typeof value !== "number") throw new Error(`HTTP 400: ${name}은 숫자여야 합니다`);
      if (column.type !== "number" && typeof value !== "string") throw new Error(`HTTP 400: ${name}은 문자열이어야 합니다`);
      if (column.type === "date" && Number.isNaN(Date.parse(value as string))) throw new Error(`HTTP 400: ${name}은 날짜여야 합니다`);
      if (column.choices && !column.choices.includes(value as string)) throw new Error(`HTTP 400: ${name} 선택지에 없는 값 ${String(value)}`);
    }
  }

  private complete(list: ListName, fields: ListRow): ListRow {
    const row: ListRow = {};
    for (const name of Object.keys(SCHEMA[list])) row[name] = null;
    return Object.assign(row, fields);
  }

  private view(stored: Stored): ListRow {
    return { Id: stored.id, "@odata.etag": `"${stored.version}"`, ...structuredClone(stored.fields) };
  }
}
