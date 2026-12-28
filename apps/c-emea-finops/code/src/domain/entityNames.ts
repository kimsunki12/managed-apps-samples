import { ENTITY_NAME_MAX, defaultEntityName, isDefaultEntityLabel, normalizeEntityName, type CountryCode } from '../config/countries.ts'

/**
 * 관리자가 법인 이름을 바꿀 때의 규칙 (Budget Planning 의 이름 칸).
 * - 비우거나 그 법인의 기본 이름("Entity 3")을 넣으면 기본 이름으로 돌아간다 (stored = 기본 이름, custom = false).
 * - 40자까지. 다른 법인의 기본 이름 꼴("Entity 5")과 "All Org"(전체 합계 이름)는 쓸 수 없다.
 * - 이미 다른 법인이 쓰는 이름(내가 읽을 수 있는 법인만 비교)은 경고만 하고 저장은 허용한다 — 같은 이름이면 표에서 구분이 어렵다는 안내.
 */
export type EntityNameCheck = { ok: true; stored: string; custom: boolean; warning?: string } | { ok: false; error: string }

export function checkEntityName(code: CountryCode, raw: string, others: readonly { code: CountryCode; name: string }[]): EntityNameCheck {
  const typed = raw.trim()
  if (typed.length > ENTITY_NAME_MAX) return { ok: false, error: `Up to ${ENTITY_NAME_MAX} characters` }
  const name = normalizeEntityName(raw)
  const own = defaultEntityName(code)
  if (name === '' || name.toLowerCase() === own.toLowerCase()) return { ok: true, stored: own, custom: false }
  if (isDefaultEntityLabel(name)) return { ok: false, error: 'Names like “Entity 5” are reserved for the default names — pick another name' }
  if (name.toLowerCase() === 'all org') return { ok: false, error: '“All Org” is the name of the whole-organisation view — pick another name' }
  const clash = others.find((o) => o.code !== code && o.name.toLowerCase() === name.toLowerCase())
  return { ok: true, stored: name, custom: true, ...(clash ? { warning: `Another entity is already called “${clash.name}”` } : {}) }
}
