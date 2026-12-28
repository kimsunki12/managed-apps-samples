// 원본 변환기(Python convert_sources 의 TypeScript 포팅) 공개 진입점.
export { convertSources, convertSourcesAsync, convertSourcesSync, detectYear, batchField, checkRawFiles } from "./convertSources.ts";
export type { ConvertAsyncOptions, ConvertOptions, ConvertResult, ManifestEntry } from "./convertSources.ts";
export { DEFAULT_SLICE_MS, emptyStats } from "./yielding.ts";
export type { ProgressInfo, SliceStats, YieldOptions } from "./yielding.ts";
export { ConvertSourcesError } from "./errors.ts";
