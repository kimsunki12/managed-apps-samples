// 메모리 모의 저장소: 시험과 화면 시연용 StoreTransport. SharePoint처럼 이름의 대소문자를 구분하지 않고(NFC 정규화 포함),
// 상위 폴더가 없으면 파일 · 폴더를 만들 수 없다. 일부러 오류를 내는 장치(1바이트 바꿔 저장, 요청 실패, 응답만 잃기, 중간 중단)와
// 호출 수 · 최대 동시 업로드 수 기록을 갖춘다. createStore에 끼운 모습은 createMemoryStore.
import { StoreError, type ResultStore, type StoreEntry, type StoreOptions, type StorePath, type StoreTransport } from "./types.ts";
import { createStore } from "./store.ts";
import { nameKey } from "./util.ts";

export type MemoryOp = "createFolder" | "createFile" | "readFile" | "statFile" | "statFolder" | "list" | "move" | "remove";
type Match = string | RegExp | undefined;

export interface MemoryOptions {
  /** 호출마다 기다리는 시간(ms). 0이어도 한 번은 양보하지만 동시 실행이 겹쳐 보이게 하려면 1 이상을 준다 */
  latencyMs?: number;
  /** 이미 있는 이름에 createFile을 부르면: "error"(기본, 오류) · "overwrite"(덮어씀). 저장 모듈은 어느 쪽에도 기대지 않는다 */
  existingFileOnCreate?: "error" | "overwrite";
  now?: () => Date;
  /** 시험용: 라이브러리가 파일을 올릴 때 다시 쓰는 것(Office 파일에 8KB 덧붙기)을 흉내 낸다. 돌려준 바이트가 저장된다 */
  rewriteOnCreate?: (name: string, bytes: Uint8Array) => Uint8Array;
}

export interface MemoryTransport extends StoreTransport {
  readonly calls: Record<MemoryOp, number>;
  /** createFile이 동시에 진행된 최대 수 */
  readonly maxConcurrentCreates: number;
  /** createFile 호출 순서(전체 경로) */
  readonly createLog: string[];
  /** 모든 파일 경로(대소문자는 만든 그대로)와 폴더 경로 */
  paths(): string[];
  folders(): string[];
  bytesOf(path: StorePath): Uint8Array | undefined;
  /** 파일을 곧바로 놓는다(폴더 자동 생성). 이어하기 시험의 '앞서 끊긴 저장이 남긴 파일' */
  seed(path: StorePath, bytes: Uint8Array): void;
  /** 다음 `count`번의 저장 때 저장된 내용의 1바이트를 바꾼다(크기 그대로). mode "truncate"면 한 바이트를 잘라 낸다 */
  corruptNextWrites(count: number, match?: Match, mode?: "flip" | "truncate"): void;
  /** 다음 `count`번의 읽기 결과의 1바이트를 바꾼다(저장된 내용은 그대로) */
  corruptNextReads(count: number, match?: Match): void;
  /** 다음 `count`번의 해당 호출을 실패시킨다 */
  failNext(op: MemoryOp, count: number, match?: Match, message?: string): void;
  /** 다음 `count`번의 createFile을 실제로 만든 뒤 오류로 응답한다(응답만 잃은 성공) */
  loseNextCreateResponses(count: number, match?: Match): void;
  /** createFile이 `successes`번 성공한 뒤로 모든 호출이 StoreError(ABORTED)로 끝난다(앱이 꺼진 것). clearInterrupt로 되살린다 */
  interruptAfterCreates(successes: number): void;
  clearInterrupt(): void;
}

interface Node { path: string; name: string; folder: boolean; bytes: Uint8Array; modified: string }
interface Fault { count: number; match: Match; message?: string; mode?: "flip" | "truncate" }

const matches = (match: Match, path: string) => match === undefined || (typeof match === "string" ? path.includes(match) : match.test(path));
const splitParent = (path: string) => { const at = path.lastIndexOf("/"); return at < 0 ? { parent: "", name: path } : { parent: path.slice(0, at), name: path.slice(at + 1) }; };

function flipOneByte(bytes: Uint8Array, mode: "flip" | "truncate"): Uint8Array {
  if (mode === "truncate") return bytes.slice(0, Math.max(0, bytes.byteLength - 1));
  const copy = bytes.slice();
  if (copy.byteLength === 0) return new Uint8Array([1]);
  copy[Math.floor(copy.byteLength / 2)] ^= 0x01;
  return copy;
}

export function createMemoryTransport(options: MemoryOptions = {}): MemoryTransport {
  const latency = options.latencyMs ?? 0;
  const existingMode = options.existingFileOnCreate ?? "error";
  const now = options.now ?? (() => new Date());
  const nodes = new Map<string, Node>();
  const calls: Record<MemoryOp, number> = { createFolder: 0, createFile: 0, readFile: 0, statFile: 0, statFolder: 0, list: 0, move: 0, remove: 0 };
  const createLog: string[] = [];
  const failures: { op: MemoryOp; fault: Fault }[] = [];
  const lostResponses: Fault[] = [];
  const writeCorruptions: Fault[] = [];
  const readCorruptions: Fault[] = [];
  let inFlightCreates = 0;
  let maxConcurrentCreates = 0;
  let createsDone = 0;
  let interruptAfter: number | null = null;

  const key = (path: string) => nameKey(path);
  const tick = () => latency > 0 ? new Promise<void>(resolve => setTimeout(resolve, latency)) : Promise.resolve();
  const take = (list: Fault[], path: string): Fault | undefined => {
    const fault = list.find(item => item.count > 0 && matches(item.match, path));
    if (fault) fault.count--;
    return fault;
  };

  async function enter(op: MemoryOp, path: string): Promise<void> {
    calls[op]++;
    await tick();
    if (interruptAfter !== null && createsDone >= interruptAfter) throw new StoreError("ABORTED", "모의 저장소: 앱이 꺼졌습니다.", path);
    const fail = failures.find(item => item.op === op && item.fault.count > 0 && matches(item.fault.match, path));
    if (fail) { fail.fault.count--; throw new Error(fail.fault.message ?? `모의 저장소: ${op} 요청 실패`); }
  }

  const entry = (node: Node): StoreEntry => ({ path: node.path, name: node.name, isFolder: node.folder, size: node.folder ? 0 : node.bytes.byteLength, modified: node.modified });
  const requireFolder = (parent: string, path: string) => {
    if (parent !== "" && !nodes.get(key(parent))?.folder) throw new Error(`모의 저장소: 상위 폴더가 없습니다: ${parent} (${path})`);
  };
  const put = (path: string, bytes: Uint8Array) => {
    nodes.set(key(path), { path, name: splitParent(path).name, folder: false, bytes, modified: now().toISOString() });
  };
  const putFolder = (path: string) => {
    if (!nodes.has(key(path))) nodes.set(key(path), { path, name: splitParent(path).name, folder: true, bytes: new Uint8Array(0), modified: now().toISOString() });
  };

  return {
    calls,
    get maxConcurrentCreates() { return maxConcurrentCreates; },
    createLog,
    paths: () => [...nodes.values()].filter(node => !node.folder).map(node => node.path).sort(),
    folders: () => [...nodes.values()].filter(node => node.folder).map(node => node.path).sort(),
    bytesOf: path => { const node = nodes.get(key(path)); return node && !node.folder ? node.bytes.slice() : undefined; },
    seed(path, bytes) {
      const parts = path.split("/");
      for (let depth = 1; depth < parts.length; depth++) putFolder(parts.slice(0, depth).join("/"));
      put(path, bytes.slice());
    },
    corruptNextWrites: (count, match, mode = "flip") => { writeCorruptions.push({ count, match, mode }); },
    corruptNextReads: (count, match) => { readCorruptions.push({ count, match, mode: "flip" }); },
    failNext: (op, count, match, message) => { failures.push({ op, fault: { count, match, message } }); },
    loseNextCreateResponses: (count, match) => { lostResponses.push({ count, match }); },
    interruptAfterCreates: successes => { interruptAfter = createsDone + successes; },
    clearInterrupt: () => { interruptAfter = null; },

    async createFolder(path) {
      await enter("createFolder", path);
      requireFolder(splitParent(path).parent, path);
      if (nodes.get(key(path)) && !nodes.get(key(path))!.folder) throw new Error(`모의 저장소: 같은 이름의 파일이 있습니다: ${path}`);
      putFolder(path);
    },

    async createFile(folder, name, bytes) {
      const path = `${folder}/${name}`;
      inFlightCreates++;
      maxConcurrentCreates = Math.max(maxConcurrentCreates, inFlightCreates);
      try {
        await enter("createFile", path);
        createLog.push(path);
        requireFolder(folder, path);
        const current = nodes.get(key(path));
        if (current?.folder) throw new Error(`모의 저장소: 같은 이름의 폴더가 있습니다: ${path}`);
        if (current && existingMode === "error") throw new Error(`모의 저장소: 이미 있는 이름입니다: ${path}`);
        const rewritten = options.rewriteOnCreate ? options.rewriteOnCreate(name, bytes) : bytes;
        const corrupt = take(writeCorruptions, path);
        const stored = corrupt ? flipOneByte(rewritten, corrupt.mode ?? "flip") : rewritten.slice();
        put(path, stored);
        createsDone++;
        if (take(lostResponses, path)) throw new Error("모의 저장소: 응답을 받지 못했습니다(파일은 만들어짐)");
        return { size: stored.byteLength };
      } finally {
        inFlightCreates--;
      }
    },

    async readFile(path) {
      await enter("readFile", path);
      const node = nodes.get(key(path));
      if (!node || node.folder) throw new StoreError("NOT_FOUND", `모의 저장소: 파일이 없습니다: ${path}`, path);
      return take(readCorruptions, path) ? flipOneByte(node.bytes, "flip") : node.bytes.slice();
    },

    async statFile(path) {
      await enter("statFile", path);
      const node = nodes.get(key(path));
      return node && !node.folder ? entry(node) : null;
    },

    async statFolder(path) {
      await enter("statFolder", path);
      const node = nodes.get(key(path));
      return node?.folder ? entry(node) : null;
    },

    async list(folder) {
      await enter("list", folder);
      return [...nodes.values()].filter(node => key(splitParent(node.path).parent) === key(folder)).map(entry);
    },

    async move(from, to, overwrite) {
      await enter("move", from);
      const source = nodes.get(key(from));
      if (!source || source.folder) throw new Error(`모의 저장소: 옮길 파일이 없습니다: ${from}`);
      const { parent, name } = splitParent(to);
      requireFolder(parent, to);
      const target = nodes.get(key(to));
      if (target?.folder) throw new Error(`모의 저장소: 같은 이름의 폴더가 있습니다: ${to}`);
      if (target && !overwrite) throw new Error(`모의 저장소: 도착 이름이 이미 있습니다: ${to}`);
      nodes.delete(key(from));
      nodes.set(key(to), { ...source, path: to, name, modified: now().toISOString() });
    },

    async remove(path) {
      await enter("remove", path);
      const node = nodes.get(key(path));
      if (!node || node.folder) return false;
      nodes.delete(key(path));
      return true;
    },
  };
}

/** 시험 · 시연용: 메모리 모의 위에 올린 ResultStore. 재시도 간격은 0이 기본이다 */
export function createMemoryStore(options: MemoryOptions & StoreOptions = {}): { store: ResultStore; memory: MemoryTransport } {
  const memory = createMemoryTransport(options);
  return { store: createStore(memory, { retryDelayMs: 0, ...options }), memory };
}
