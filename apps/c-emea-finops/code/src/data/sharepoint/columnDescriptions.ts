// SharePoint 열 설명(영어) — 리스트 설정 · 새 항목/편집 양식에 보이는 문구. Setup 이 열을 만들 때 쓴다 (250자 이하).
// 문구 원본은 schema.ts 의 ColumnDef.description 하나다 (Office Script 번들에도 같은 문구가 묶인다 — 바꾸면 npm run build:office-scripts).
import { ENTITY_COLUMNS, INPUT_COLUMNS, REGION_COLUMNS, REGION_INPUT_COLUMNS, USAGE_COLUMNS, type ColumnDef } from '../schema.ts'
import type { ListKind } from './setup.ts'

const byName = (columns: readonly ColumnDef[]): Record<string, string> => Object.fromEntries(columns.map((c) => [c.name, c.description]))

export const COLUMN_DESCRIPTIONS: Record<ListKind, Record<string, string>> = {
  data: byName(USAGE_COLUMNS),
  inputs: byName(INPUT_COLUMNS),
  region: byName(REGION_COLUMNS),
  'region-inputs': byName(REGION_INPUT_COLUMNS),
  entities: byName(ENTITY_COLUMNS),
}

/** Setup 이 SharePoint 에 넣는 열 설명 (테스트가 모든 열에 영어 설명이 있는지 확인한다) */
export const columnDescription = (kind: ListKind, def: ColumnDef): string => COLUMN_DESCRIPTIONS[kind][def.name] ?? def.description