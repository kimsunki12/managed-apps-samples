import { useMemo } from 'react'
import { useCustomerInputs, useInputsState, useRegionInputs } from '../data/inputsStore.ts'
import { findMissingInputs, type MissingInputs } from '../domain/missingInputs.ts'
import { useViewer } from './viewerContext.ts'

/** 이번 달 기준 비어 있는 입력값 (예산 · 할인율 · 본사 유럽 예산) */
export function useMissingInputs(): MissingInputs {
  const viewer = useViewer()
  const inputs = useCustomerInputs()
  const region = useRegionInputs()
  const regionError = useInputsState().regionError
  return useMemo(() => findMissingInputs(viewer, inputs, regionError ? null : region), [viewer, inputs, region, regionError])
}
