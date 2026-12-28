/** 주소에 `?demo=1` 이 있을 때만 데모 기능(예시 데이터 패널)을 보인다 — 운영 사이트에서는 쓰지 않는다 */
export function demoMode(search: string = typeof location === 'undefined' ? '' : location.search): boolean {
  return new URLSearchParams(search).get('demo') === '1'
}
