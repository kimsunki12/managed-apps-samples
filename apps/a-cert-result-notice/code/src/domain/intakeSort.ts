// 원천 폴더 자동 정리의 인식 규칙(J46). Contoso가 `원천/` 바로 아래에 올린 파일을 `원천/<회차>/<분야>/`로 옮기는 흐름이 따를 규칙을 코드로 적은 기준 구현이다.
// 흐름은 같은 규칙을 Power Automate 식으로 옮긴다(docs/원본_직접_업로드_설계.md 14절). 이 파일은 흐름을 만들 때 기준이 되고, 시험(tests/intakeSort.test.ts)이 규칙을 못 박는다.
// 이름을 바꾸지 않고, 덮어쓰지 않고, 모르는 것은 추측하지 않는다.
import { classify, explainUnclassified, type SourceKind } from "./sourceBoard.ts";
import { RESULT_NAMES } from "../engine/convert/standardNames.ts";
import { isCoreSkillsFileName, isCriteriaFileName, UNSORTED_FOLDER } from "./intakeInbox.ts";

export interface SortFile { name: string }
/** 이미 만들어진 회차 폴더와 그 안의 분야 폴더 이름. 지금 올라온 파일에서 회차를 정할 수 없을 때만 참고한다 */
export interface SortExisting { rounds: readonly { key: string; fields: readonly string[] }[] }
export type SortAction = "move" | "wait" | "unsorted";
export interface SortMove {
  name: string;
  action: SortAction;
  /** move: 원천 기준 목적지 폴더(`2026-1/PM`, `2026-1`), unsorted: `_미분류`, wait: 제자리(원천 바로 아래) */
  to: string;
  reason: string;
}

/** 폴더 이름에 `/`는 쓸 수 없어 `-`로 바꾼다(예: Security(PC-서버-내부정보)). 앱은 기호 차이를 무시하고 같은 분야로 읽는다 */
export const fieldFolderName = (field: string) => field.replace(/\//g, "-");

const nameYear = (name: string) => /^(\d{4}) 기술인증제 /.exec(name.normalize("NFKC"))?.[1];
const nameRound = (name: string) => /_(\d)차수/.exec(name.normalize("NFKC"))?.[1];
const isOffice = (name: string) => /\.(xlsx|docx)$/i.test(name);

type Recognized =
  | { type: "monito"; year: string; field: string; round?: string; kind: SourceKind }
  | { type: "field"; field: string; kind: SourceKind }
  | { type: "shared" }
  | { type: "none" };

function recognize(name: string, year: string): Recognized {
  if (name.startsWith("~$") || !isOffice(name)) return { type: "none" };
  if (isCriteriaFileName(name) || isCoreSkillsFileName(name)) return { type: "shared" };
  const found = classify(name, Number(year));
  if (!found) return { type: "none" };
  if (found.kind === "hr" || found.kind === "mapping") return { type: "shared" };
  if (found.kind === "word") return { type: "field", field: found.field!, kind: "word" };
  // 표준 결과 파일 이름에 「_N차수」가 없으면(AA, DS_온라인) RESULT_FILES가 1차수로 보므로 여기서도 1차수로 옮긴다
  const round = nameRound(name) ?? "1";
  return { type: "monito", year: nameYear(name) ?? year, field: found.field!, round, kind: found.kind };
}

/**
 * 원천 바로 아래에 있는 파일 전부를 한꺼번에 보고 어디로 갈지 정한다(흐름은 파일이 올라올 때마다 이 목록을 다시 읽어 같은 판정을 한다. 이미 정리된 파일은 목록에 없으므로 되풀이해도 같다).
 * 결과 action: move(옮김) · wait(회차를 아직 모름: 제자리) · unsorted(`_미분류`).
 */
export function planSort(files: readonly SortFile[], existing: SortExisting = { rounds: [] }, now = new Date()): SortMove[] {
  return planSortDetail(files, existing, now).moves;
}

export interface SortDetail {
  moves: SortMove[];
  /** moves와 같은 순서: 회차 폴더마다 한 부씩 필요한 공용 파일(기준 정보 · 핵심스킬 정의 · 인사 · 매핑)인지 */
  shared: boolean[];
  /** 이 묶음에서 이름만으로 정해진 결과 파일의 회차들 */
  roundKeys: string[];
}

/** planSort와 같은 판정에 「공용 파일인지」와 「같이 올라온 회차 목록」을 더해 돌려준다. 업로드 화면이 공용 파일을 회차마다 한 부씩 올릴 때 쓴다 */
export function planSortDetail(files: readonly SortFile[], existing: SortExisting = { rounds: [] }, now = new Date()): SortDetail {
  const years = files.map(file => nameYear(file.name)).filter((year): year is string => !!year);
  const yearHint = [...years].sort((a, b) => years.filter(y => y === b).length - years.filter(y => y === a).length)[0] ?? String(now.getFullYear());
  const recognized = files.map(file => ({ file, found: recognize(file.name, nameYear(file.name) ?? yearHint) }));

  // 이 묶음에서 이름만으로 회차가 정해진 Monito 파일의 회차 · 분야
  const monitoRounds = recognized.flatMap(({ found }) => found.type === "monito" ? [found] : []);
  const roundKeys = [...new Set(monitoRounds.map(found => `${found.year}-${found.round}`))];
  const roundsOfField = (field: string, year?: string) => [...new Set(monitoRounds
    .filter(found => found.field === field && (!year || found.year === year)).map(found => `${found.year}-${found.round}`))];

  const moves = recognized.map(({ file, found }): SortMove => {
    const { name } = file;
    if (found.type === "none") {
      return { name, action: "unsorted", to: UNSORTED_FOLDER, reason: explainUnclassified(name, Number(nameYear(name) ?? yearHint)) };
    }
    if (found.type === "monito") {
      return { name, action: "move", to: `${found.year}-${found.round}/${fieldFolderName(found.field)}`, reason: "파일 이름의 연도 · 차수 · 분야" };
    }
    if (found.type === "field") {
      const fromBatch = roundsOfField(found.field);
      const fromTree = fromBatch.length ? [] : existing.rounds
        .filter(round => round.fields.some(folder => folder.normalize("NFC") === fieldFolderName(found.field).normalize("NFC"))).map(round => round.key);
      const candidates = fromBatch.length ? fromBatch : fromTree;
      if (candidates.length === 1) {
        return { name, action: "move", to: `${candidates[0]}/${fieldFolderName(found.field)}`, reason: `같은 분야의 결과 파일이 ${fromBatch.length ? "같이 올라온" : "이미 있는"} 회차(${candidates[0]})` };
      }
      return { name, action: "wait", to: "", reason: candidates.length
        ? `같은 분야가 여러 회차(${candidates.join(" · ")})에 있어 회차를 정할 수 없습니다. 회차 폴더로 직접 옮겨 주세요.`
        : "같은 분야의 결과 파일이 아직 없어 회차를 정할 수 없습니다. 결과 파일이 올라오면 정리됩니다." };
    }
    if (roundKeys.length === 1) return { name, action: "move", to: roundKeys[0], reason: `같이 올라온 결과 파일의 회차(${roundKeys[0]})` };
    return { name, action: "wait", to: "", reason: roundKeys.length
      ? `같이 올라온 결과 파일의 회차가 둘 이상(${roundKeys.join(" · ")})이라 정할 수 없습니다. 회차 폴더로 직접 옮겨 주세요.`
      : "같이 올라온 결과 파일이 없어 회차를 정할 수 없습니다. 결과 파일이 올라오면 정리됩니다." };
  });
  return { moves, shared: recognized.map(({ found }) => found.type === "shared"), roundKeys };
}

/** 흐름이 쓰는 이름 표: 결과 파일 이름 머리 → 분야 폴더 이름. 표준 결과 파일 목록과 어느 분야든 받는 「코드_N차수」 꼴 이름에서 만든다 */
export function fieldNameTable(): { base: string; folder: string }[] {
  return RESULT_NAMES.map(({ field, name }) => ({ base: name.replace(/\.$/, ""), folder: fieldFolderName(field) }));
}
