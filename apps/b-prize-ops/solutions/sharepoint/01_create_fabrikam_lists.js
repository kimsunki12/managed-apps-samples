// Fabrikam 경품 이벤트 Agent - SharePoint 스키마 생성 스크립트
// 사용법: 대상 SharePoint 사이트 접속 → F12 → Console → 붙여넣기 → Enter (사이트 주소는 현재 페이지에서 자동 인식)
// 재실행 안전(이미 있는 리스트/컬럼은 건너뜀)
(async () => {
  const m = location.pathname.match(/^\/(?:sites|teams)\/[^/]+/);
  const site = (await (await fetch(`${location.origin}${m ? m[0] : ""}/_api/contextinfo`, {
    method: "POST", headers: { Accept: "application/json;odata=nometadata" } })).json()).WebFullUrl;
  console.log("대상 사이트:", site);
  const H = { Accept: "application/json;odata=nometadata", "Content-Type": "application/json;odata=nometadata" };
  const digest = (await (await fetch(`${site}/_api/contextinfo`, { method: "POST", headers: H })).json()).FormDigestValue;
  const call = async (url, body, method = "POST", extra = {}) => {
    const r = await fetch(`${site}/_api/${url}`, {
      method, headers: { ...H, "X-RequestDigest": digest, ...extra }, body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok && r.status !== 404) throw new Error(`${r.status} ${url}: ${await r.text()}`);
    return r.status === 204 || r.status === 404 ? { status: r.status } : r.json();
  };
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const ids = {};

  const ensureList = async (title, label, template = 100) => {
    const ex = await call(`web/lists/getbytitle('${title}')?$select=Id`, null, "GET");
    if (ex.Id) { ids[title] = ex.Id; console.log(`= ${title} (exists)`); return; }
    const l = await call("web/lists", { Title: title, BaseTemplate: template, Description: label });
    ids[title] = l.Id;
    console.log(`+ ${title}`);
  };

  const fieldXml = (f) => {
    const a = `Name="${f.n}" StaticName="${f.n}" DisplayName="${f.n}"${f.req ? ' Required="TRUE"' : ""}${f.idx ? ' Indexed="TRUE"' : ""}`;
    switch (f.t) {
      case "text": return `<Field Type="Text" ${a} MaxLength="255"/>`;
      case "note": return `<Field Type="Note" ${a} NumLines="6" RichText="FALSE" UnlimitedLengthInDocumentLibrary="TRUE"/>`;
      case "num": return `<Field Type="Number" ${a} Decimals="${f.dec ?? 0}"/>`;
      case "date": return `<Field Type="DateTime" ${a} Format="DateOnly"/>`;
      case "dt": return `<Field Type="DateTime" ${a} Format="DateTime"/>`;
      case "bool": return `<Field Type="Boolean" ${a}><Default>${f.def ? 1 : 0}</Default></Field>`;
      case "user": return `<Field Type="User" ${a} UserSelectionMode="PeopleOnly"/>`;
      case "url": return `<Field Type="URL" ${a} Format="Hyperlink"/>`;
      case "choice": return `<Field Type="Choice" ${a} Format="Dropdown">${f.def ? `<Default>${esc(f.def)}</Default>` : ""}<CHOICES>${f.c.map((c) => `<CHOICE>${esc(c)}</CHOICE>`).join("")}</CHOICES></Field>`;
      case "lookup": return `<Field Type="Lookup" ${a} List="{${ids[f.list]}}" ShowField="Title"/>`;
    }
  };

  const ensureFields = async (list, titleLabel, fields) => {
    const existing = new Set((await call(`web/lists/getbytitle('${list}')/fields?$select=InternalName`, null, "GET")).value.map((x) => x.InternalName));
    if (titleLabel) await call(`web/lists/getbytitle('${list}')/fields/getbyinternalnameortitle('Title')`, { Title: titleLabel }, "POST", { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" });
    for (const f of fields) {
      if (existing.has(f.n)) continue;
      await call(`web/lists/getbytitle('${list}')/fields/createfieldasxml`, { parameters: { SchemaXml: fieldXml(f), Options: 8 | 16 } });
      await call(`web/lists/getbytitle('${list}')/fields/getbyinternalnameortitle('${f.n}')`, { Title: f.l }, "POST", { "X-HTTP-Method": "MERGE", "IF-MATCH": "*" });
    }
    console.log(`  ${list}: ${fields.length} fields ok`);
  };

  const STATUS = ["메일수신", "정보입력대기", "배분중", "배분안검수", "COS등록대기", "COS등록중", "업무가이드생성중", "업무가이드검수", "완료", "오류", "보류"];

  // ---------- Lists ----------
  await ensureList("Theaters", "극장 마스터");
  await ensureList("Movies", "영화 마스터");
  await ensureList("AllocationRules", "배분 규칙 파라미터 (실무자 수정 가능)");
  await ensureList("IntakeMails", "Cowork가 수집한 배급사 메일 원문");
  await ensureList("Events", "경품 이벤트 (단계 관리 단위)");
  await ensureList("EventSites", "이벤트별 대상극장/배분수량");
  await ensureList("EventMovies", "이벤트별 대상영화");
  await ensureList("ActivityLog", "처리/승인/오류 이력");
  await ensureList("SalesData", "주간 예매실적/상영스케줄 Excel", 101);
  await ensureList("GuideImages", "업무 가이드 JPG", 101);

  await ensureFields("Theaters", "극장명", [
    { n: "SiteCode", l: "사이트코드", t: "text", idx: true },
    { n: "SalesTeam", l: "영업팀", t: "choice", c: ["기타", "서울경기1", "서울경기2", "영남", "충청호남", "컨세션사업팀"] },
    { n: "Region", l: "권역", t: "text" },
    { n: "EventOp", l: "경품운영", t: "choice", c: ["O", "△", "X"] },
    { n: "EventActive", l: "이벤트대상여부", t: "bool", def: true },
    { n: "IsDirect", l: "직영여부", t: "bool" },
    { n: "Seats", l: "좌석수", t: "num" },
    { n: "Capa", l: "규모", t: "text" },
    { n: "MinQty", l: "최소수량", t: "num" },
    { n: "MaxQuantity", l: "최대수량", t: "num" },
    { n: "MinQtyExclusive", l: "최소수량(단독)", t: "num" },
    { n: "MaxQtyExclusive", l: "최대수량(단독)", t: "num" },
    { n: "TheaterNote", l: "특이사항", t: "note" },
  ]);

  await ensureFields("Movies", "영화명", [
    { n: "NormalizedTitle", l: "정규화영화명", t: "text", idx: true },
    { n: "MovieCode", l: "영화코드", t: "text" },
    { n: "ReleaseDate", l: "개봉일", t: "date" },
    { n: "Director", l: "감독", t: "text" },
    { n: "Cast", l: "출연", t: "note" },
    { n: "Genre", l: "장르", t: "text" },
    { n: "Series", l: "시리즈", t: "text" },
    { n: "FormatCode", l: "영진위포맷코드", t: "text" },
    { n: "MovieKind", l: "영화종류", t: "text" },
    { n: "Category", l: "상품카테고리", t: "text" },
  ]);

  await ensureFields("AllocationRules", "규칙키", [
    { n: "RuleValue", l: "값", t: "text" },
    { n: "RuleDesc", l: "설명", t: "note" },
    { n: "RuleGroup", l: "구분", t: "choice", c: ["사이트선정", "수량배분", "유사영화", "COS기본값", "입력검증"] },
  ]);

  await ensureFields("IntakeMails", "메일제목", [
    { n: "MessageId", l: "메시지ID", t: "text", idx: true },
    { n: "Sender", l: "발신자", t: "text" },
    { n: "ReceivedAt", l: "수신일시", t: "dt" },
    { n: "Mailbox", l: "수집메일함", t: "text" },
    { n: "Body", l: "본문", t: "note" },
    { n: "AttachmentInfo", l: "첨부정보", t: "note" },
    { n: "ProcessStatus", l: "처리상태", t: "choice", c: ["신규", "처리중", "완료", "대상아님", "오류"], def: "신규", idx: true },
    { n: "ProcessNote", l: "처리결과", t: "note" },
  ]);

  await ensureFields("Events", "이벤트명", [
    { n: "EventKey", l: "이벤트키", t: "text", idx: true },
    { n: "Status", l: "단계", t: "choice", c: STATUS, def: "메일수신", idx: true },
    { n: "EventType", l: "이벤트유형", t: "choice", c: ["전사대상", "단독개봉", "얼터"] },
    { n: "MovieTitle", l: "영화명", t: "text" },
    { n: "PrizeName", l: "경품명", t: "text" },
    { n: "Quantity", l: "총수량", t: "num" },
    { n: "StartDate", l: "시작일", t: "date" },
    { n: "EndDate", l: "종료일", t: "date" },
    { n: "YearWeek", l: "연주차", t: "text" },
    { n: "Distributor", l: "배급사", t: "text" },
    { n: "Shipper", l: "배송사/연락처", t: "text" },
    { n: "RemainingItem", l: "잔여경품처리", t: "choice", c: ["회수", "폐기"] },
    { n: "Assignee", l: "담당자", t: "user" },
    { n: "PrizeNo", l: "경품번호", t: "text" },
    { n: "MaxPerCustomer", l: "고객별최대지급수량", t: "num" },
    { n: "MaxPerCustomerDaily", l: "고객별일최대지급수량", t: "num" },
    { n: "CertClub", l: "인증클럽", t: "text" },
    { n: "UntilExhausted", l: "소진시까지", t: "bool" },
    { n: "PrizeImageUrl", l: "경품이미지URL", t: "url" },
    { n: "PrizeDesc", l: "경품설명", t: "note" },
    { n: "CustomerNotice", l: "미소지기안내문", t: "note" },
    { n: "MissingFields", l: "미입력항목", t: "note" },
    { n: "SourceMailIds", l: "원본메일ID", t: "note" },
    { n: "COSEventNo", l: "COS이벤트번호", t: "text" },
    { n: "GuideImageUrl", l: "업무가이드URL", t: "url" },
    { n: "LastError", l: "최근오류", t: "note" },
  ]);

  await ensureFields("EventSites", "극장명", [
    { n: "Event", l: "이벤트", t: "lookup", list: "Events", idx: true },
    { n: "EventId", l: "이벤트ID", t: "num", idx: true }, // MCP 는 조회 컬럼을 못 써서 에이전트는 이 숫자 컬럼을 쓴다
    { n: "SiteCode", l: "사이트코드", t: "text" },
    { n: "SalesTeam", l: "영업팀", t: "text" },
    { n: "Rank", l: "순위", t: "num" },
    { n: "DraftQty", l: "AI초안수량", t: "num" },
    { n: "FinalQty", l: "확정수량", t: "num" },
    { n: "FirstCome", l: "선착순지급", t: "bool", def: true },
    { n: "Origin", l: "출처", t: "choice", c: ["AI", "수동추가"], def: "AI" },
    { n: "Reason", l: "선정사유", t: "note" },
  ]);

  await ensureFields("EventMovies", "영화명", [
    { n: "Event", l: "이벤트", t: "lookup", list: "Events", idx: true },
    { n: "EventId", l: "이벤트ID", t: "num", idx: true }, // MCP 는 조회 컬럼을 못 써서 에이전트는 이 숫자 컬럼을 쓴다
    { n: "MovieCode", l: "영화코드", t: "text" },
    { n: "FormatCode", l: "영진위포맷코드", t: "text" },
    { n: "MovieKind", l: "영화종류", t: "text" },
    { n: "Category", l: "상품카테고리", t: "text" },
    { n: "ReleaseDate", l: "개봉일", t: "date" },
  ]);

  await ensureFields("ActivityLog", "작업", [
    { n: "Event", l: "이벤트", t: "lookup", list: "Events", idx: true },
    { n: "EventId", l: "이벤트ID", t: "num", idx: true }, // MCP 는 조회 컬럼을 못 써서 에이전트는 이 숫자 컬럼을 쓴다
    { n: "Actor", l: "수행자", t: "text" },
    { n: "FromStatus", l: "이전단계", t: "text" },
    { n: "ToStatus", l: "다음단계", t: "text" },
    { n: "Detail", l: "상세", t: "note" },
  ]);

  await ensureFields("SalesData", null, [
    { n: "DataType", l: "데이터유형", t: "choice", c: ["예매실적", "상영스케줄", "기타"] },
    { n: "YearWeek", l: "연주차", t: "text" },
  ]);

  // ---------- AllocationRules seed ----------
  const rules = [
    ["SITE_COUNT_DIVISOR", "3.2", "사이트 수 n = int(√총수량 / 값)", "사이트선정"],
    ["SALES_TEAM_PRIORITY", "서울경기1:2,서울경기2:2,충청호남:1,영남:1", "영업팀별 우선 선정 수 (최대 6)", "사이트선정"],
    ["RANK_PRIMARY", "발매수량", "전주 실적 정렬 1순위", "사이트선정"],
    ["RANK_TIEBREAK", "객석률", "동점 시 2순위", "사이트선정"],
    ["MIN_QTY_전사대상", "100", "사이트당 최소 수량 (전사 대상)", "수량배분"],
    ["MIN_QTY_단독개봉", "150", "사이트당 최소 수량 (단독 개봉)", "수량배분"],
    ["ALLOC_UNIT", "10", "배분 단위", "수량배분"],
    ["SIMILAR_ORDER", "시리즈,감독,출연,장르", "유사영화 탐색 순서", "유사영화"],
    ["SIMILAR_GENRE_TOPN", "3", "장르 기준 최근 N편", "유사영화"],
    ["COS_구매인정매출유형", "발매", "", "COS기본값"],
    ["COS_구매인정일구분", "상영일", "", "COS기본값"],
    ["COS_공휴일구매인정", "인정", "", "COS기본값"],
    ["COS_구매인정요일", "일,월,화,수,목,금,토", "", "COS기본값"],
    ["COS_동일회차지급제한", "8", "", "COS기본값"],
    ["COS_발권티켓수_최소", "1", "", "COS기본값"],
    ["COS_발권티켓수_최대", "99", "", "COS기본값"],
    ["COS_무료티켓여부", "YES", "", "COS기본값"],
    ["COS_이벤트지급구분", "판매번호", "", "COS기본값"],
  ];
  const have = new Set((await call(`web/lists/getbytitle('AllocationRules')/items?$select=Title&$top=500`, null, "GET")).value.map((x) => x.Title));
  for (const [k, v, d, g] of rules) {
    if (have.has(k)) continue;
    await call(`web/lists/getbytitle('AllocationRules')/items`, { Title: k, RuleValue: v, RuleDesc: d, RuleGroup: g });
  }
  console.log("%c✅ Fabrikam 스키마 생성 완료", "color:green;font-weight:bold");
})().catch((e) => console.error("❌", e));
