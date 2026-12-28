// RunLedger가 목록을 읽고 쓰는 최소 창구. 시험은 메모리 구현(memoryStore.ts), 실제 앱은 sharepoint.ts의 sharePointListStore를 쓴다.
export type ListName = "CONTOSO_Batches" | "CONTOSO_Runs" | "CONTOSO_ValidationLogs";

/** 행에는 Id와 "@odata.etag"가 들어 있다(수정할 때 그대로 되돌려 준다). */
export type ListRow = Record<string, unknown>;

/** 같음(eq) 조건만 쓴다. 여러 개면 and */
export type ListWhere = Record<string, string | number>;

export interface ListStore {
  read(list: ListName, where?: ListWhere): Promise<ListRow[]>;
  /** 만든 행을 돌려준다. 실패하면 던진다 */
  create(list: ListName, fields: ListRow): Promise<ListRow>;
  /** row의 etag가 현재 값과 다르면 HTTP 412 문구의 오류를 던진다(다른 탭이 먼저 고친 경우) */
  update(list: ListName, row: ListRow, fields: ListRow): Promise<void>;
}
