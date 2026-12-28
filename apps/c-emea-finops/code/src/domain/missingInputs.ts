import { entityList, type CountryCode } from '../config/countries.ts'
import type { ViewerScope } from '../config/viewers.ts'
import type { CustomerInputs, RegionInputs } from '../data/inputsStore.ts'

// 사람이 앱에 넣어야 하는 값(예산 · 계약 할인율) 중 비어 있는 것. 비어 있으면 앱은 0 으로 계산하지 않고
// 예산 화면은 "—", 비용은 정가로 계산하므로 — 누가 무엇을 넣어야 하는지 화면에 띄운다.

export interface CorpMissing {
  corp: CountryCode
  /** 월 예산이 없다 (0 이하) */
  budget: boolean
  /** 계약 할인율이 입력되지 않았다 (정가로 계산 중) */
  discount: boolean
  /** 로그인 사용자가 FinOps_Inputs_<법인> 에 쓸 수 있다 */
  editable: boolean
}

export interface MissingInputs {
  /** 빈 값이 하나라도 있는 법인만 */
  corps: CorpMissing[]
  /** 본사: 유럽 전체 월 예산(FinOps_Inputs_AllOrg)이 없다 */
  regionBudget: boolean
  regionEditable: boolean
  /** 빈 값 개수 (법인 예산 · 할인율 · 유럽 예산) */
  total: number
  /** 그중 로그인 사용자가 직접 넣을 수 있는 개수 */
  editableCount: number
}

type Viewer = Pick<ViewerScope, 'countries' | 'editable' | 'isAll' | 'regionEditable'>

/** region = null: FinOps_Inputs_AllOrg 를 읽지 못함 — 비어 있는지 모르므로 묻지 않는다 */
export function findMissingInputs(
  viewer: Viewer,
  inputs: Pick<CustomerInputs, 'monthlyBudgetCredits' | 'discountSet'>,
  region: Pick<RegionInputs, 'monthlyBudget'> | null,
): MissingInputs {
  const corps: CorpMissing[] = []
  for (const corp of viewer.countries) {
    const budget = !(inputs.monthlyBudgetCredits[corp] > 0)
    const discount = !inputs.discountSet[corp]
    if (budget || discount) corps.push({ corp, budget, discount, editable: viewer.editable.includes(corp) })
  }
  const regionBudget = viewer.isAll && region !== null && !(region.monthlyBudget > 0)
  const count = (rows: CorpMissing[]) => rows.reduce((n, r) => n + Number(r.budget) + Number(r.discount), 0)
  const regionEditable = regionBudget && viewer.regionEditable
  return {
    corps,
    regionBudget,
    regionEditable,
    total: count(corps) + Number(regionBudget),
    editableCount: count(corps.filter((r) => r.editable)) + Number(regionEditable),
  }
}

/** 법인 목록 → 화면 이름 "Entity 3, Entity 4" (4개 이상이면 "Entity 3, Entity 4, Entity 11 +1") */
export function corpList(corps: readonly CountryCode[], max = 3): string {
  return entityList(corps, max)
}
