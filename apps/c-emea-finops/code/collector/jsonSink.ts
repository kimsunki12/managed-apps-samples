// JSON 파일 적재 (dry-run: 무엇을 쓸지 파일로 남긴다 — SharePoint 는 읽지도 쓰지도 않는다).
// node:fs 를 쓰므로 sink.ts 와 나눠 둔다 — sink.ts 는 앱(브라우저)에서도 불러 쓴다.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RegionRow, UsageRow } from '../src/data/schema.ts'
import type { Sink, WriteCounts, WriteOp } from './sink.ts'

export class JsonFileSink implements Sink {
  readonly dir: string

  constructor(dir: string) {
    this.dir = dir
    mkdirSync(dir, { recursive: true })
  }

  describe() {
    return `JSON files in ${this.dir} (no SharePoint reads or writes — every row shows as new)`
  }

  async readUsage(): Promise<UsageRow[]> {
    return []
  }

  async readRegion(): Promise<RegionRow[]> {
    return []
  }

  async write(title: string, ops: WriteOp[]): Promise<WriteCounts> {
    writeFileSync(join(this.dir, `${title}.json`), JSON.stringify(ops.map((o) => o.fields), null, 1))
    return { created: ops.length, updated: 0, failed: 0, errors: [] }
  }
}
