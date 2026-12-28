import type { DataSource } from './source.ts'

let sourcePromise: Promise<DataSource> | undefined

async function loadSharePoint(): Promise<DataSource> {
  // 호스트(Managed Runtime) 밖에서는 SDK 초기화가 실패하므로 동적으로 불러온다.
  const { createSharePointSource } = await import('./sharepoint/sharepointSource.ts')
  return createSharePointSource()
}

/** 앱이 읽는 데이터 소스 = SharePoint 커넥터 하나. 연결되지 않으면 오류를 그대로 올려 화면이 "연결 안 됨 / 데이터 없음" 을 보여 준다(가짜 데이터로 대체하지 않는다). */
export function getSource(): Promise<DataSource> {
  sourcePromise ??= loadSharePoint()
  return sourcePromise
}

/** Setup 이 사이트·리스트를 만든 뒤(또는 사이트 URL 이 바뀐 뒤, 새로 고침) 연결을 다시 확인하게 한다. */
export function resetSource(): void {
  sourcePromise = undefined
}

/** 테스트 전용: 호스트 없이 도메인 계산을 확인하려고 데이터 소스를 바꿔 끼운다. 앱 코드에서는 쓰지 않는다. */
export function setSourceForTests(source: DataSource | undefined): void {
  sourcePromise = source ? Promise.resolve(source) : undefined
}
