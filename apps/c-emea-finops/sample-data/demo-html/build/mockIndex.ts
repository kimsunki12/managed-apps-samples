// Demo replacement for src/data/index.ts: always serves the in-memory sample data.
import type { DataSource } from '@repo/src/data/source.ts'
import { createDemoSource } from './demoSource.ts'

let sourcePromise: Promise<DataSource> | undefined

export function getSource(): Promise<DataSource> {
  sourcePromise ??= createDemoSource()
  return sourcePromise
}

export function resetSource(): void {}

export function setSourceForTests(): void {}
