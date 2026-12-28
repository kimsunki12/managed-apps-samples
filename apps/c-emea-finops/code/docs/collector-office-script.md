# 수집기 → Office Script (Copilot Studio 워크플로용 계산 스크립트)

[수집기](collector.md)의 계산을 Excel Online (Business) 「스크립트 실행」(Office Scripts)으로 옮긴 것이다. 역할은 이렇게 나눈다.

- **워크플로(Copilot Studio Agent flow)의 HTTP 노드**: 외부 통신을 모두 맡는다 — 토큰 발급, API 읽기, 페이지 넘김, SharePoint 쓰기. 무엇을 부를지는 스크립트가 `needs` 로 알려 준다 (워크플로는 받은 목록을 그대로 보내고 응답을 모으기만 한다).
- **Office Script (하나)**: 계산만 한다. JSON 문자열을 받아 JSON 문자열을 돌려주는 순수 함수다. `fetch` 같은 외부 호출도, 통합 문서(workbook) 접근도 하지 않는다. 사이트 · 리스트 ID 찾기, 리스트 읽기, 법인 리스트 · `FinOps_AllOrg` 쓰기(`$batch`)와 쓰기 재시도까지 모두 `needs` 로 낸다.
- AI(에이전트 노드)는 데이터를 다루지 않는다.

나중에 워크플로에 Code 노드가 생기면 스크립트 안의 `run(input)` 만 그 노드로 옮기면 된다. 입력 · 출력 형식은 그대로다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `office-scripts/collector-script.ts` | **스크립트** (생성 파일 — Excel 에 넣는다). 받은 HTTP 응답 → 아직 받지 못한 호출(needs) 또는 최종 보고 |
| `collector/officeScript/script.ts` | 스크립트 원본 (`run(inputJson) → outputJson`) — 읽기 → 법인 리스트 쓰기 → `FinOps_AllOrg` 쓰기 |
| `collector/officeScript/replay.ts` | 리플레이 계층: 받은 응답을 수집기 `CollectorApi` · `Sink` 로 돌려준다. 필요한 HTTP 호출(needs) 정의 · 사이트 · 리스트 ID 찾기 · `$batch` 쓰기 요청과 응답 세기 · 입력 해석 |
| `collector/officeScript/build.ts` | 한 파일로 묶기 + Office Scripts 제한 검사 |
| `collector/officeScript/harness.ts` | 워크플로 흉내 (테스트 · 측정용 — HTTP 노드 · Do until · `$batch` 실행) |
| `collector/officeScript/bench.ts` | 크기 · 시간 측정 (합성 사용자) |
| `tests/officeScript.test.ts` | 기존 수집기와의 동등성 비교 + 단위 테스트 |
| `tools/office-ts/` | 검사용 TypeScript 4.0.3 (Office Scripts 와 같은 버전) |

**기존 계산 코드는 고치지 않았다.** 스크립트는 `collect.ts` · `transform.ts` · `sink.ts` · `region.ts` 를 그대로 묶는다. 테스트가 `fixtures.ts` 를 끼우듯이 `CollectorApi` 와 `Sink` 자리에 "워크플로가 넘겨준 응답을 돌려주는" 리플레이 구현을 끼운다.

스크립트는 실행마다 처음부터 `collect(리플레이 API)` → `writeResult(리플레이 Sink)` 를 다시 돈다. 그래서 `planWrites` · `diffFields` · `writeResult` 뒷부분(settled · skipped) · `region.ts`(`applyOps` · `corpRegionRow` · `totalRegionRow` · `planRegion`)를 그대로 탄다. 받은 응답이 같으면 계산이 같아서 같은 쓰기 요청이 같은 키로 다시 나온다 — **응답을 이미 받은 키는 다시 내지 않는다** (중복 쓰기 없음).

0. **법인 표** — 입력 `tables.domainTable` 이 없으면 먼저 사이트 · 리스트 ID 를 찾고 `FinOps_Entities` 의 모든 항목(키 `items|FinOps_Entities`)을 읽어 법인 코드 · 메일 도메인 · 구독 ID 를 정한다. 스크립트에 고정된 법인은 없다. 쓸 수 있는 법인이 하나도 없으면 `error` 로 Setup 탭에서 법인을 추가하라고 알린다.
1. **읽기** — 응답이 없는 호출(API · 사이트 · 리스트 ID · 리스트 항목)을 `needs` 로 낸다 (`stage = read`). 읽는 중에는 쓰지 않는다.
2. **법인 리스트 쓰기** — 읽기가 끝나면 법인 리스트 쓰기를 `$batch` 요청으로 낸다 (`stage = write`). 받은 `$batch` 응답으로 실제 건수를 센다 (수집기 `GraphListSink.write` 와 같은 규칙 · 문구). 429 · 503 · 504 로 실패한 하위 요청만 다음 실행에 다시 낸다.
3. **`FinOps_AllOrg` 쓰기** — 법인 리스트 쓰기가 모두 끝나면 그 **실제 결과**로 `FinOps_AllOrg` 를 계산해 같은 방법으로 쓴다. 읽기나 쓰기에 실패한 법인은 `FinOps_AllOrg` 행을 이전 값 그대로 두고 notes 로 알린다.
4. 낼 것이 없으면 `done` — 수집기와 같은 보고(`reports`) · 단계(`steps`) · 경고(`warnings`) + 검증용 `checks`.

바꾼 기존 코드는 네 곳뿐이고 동작은 같다: `api.ts` 의 `COPILOT_COST` export, `collect.ts` 의 non-null 단언 하나(`e!.id`, TS 4.0 strict 대응), `sink.ts` `writeResult` 의 법인 루프에서 `filter` 콜백 대신 단순 루프로 센 것(TS 4.0 의 ES5 변환 버그 대응 — 아래 표), `region.ts` `applyOps` 의 `forEach` 를 `for` 루프로 바꾼 것(런타임이 기다리지 않는 async 콜백 대응 — 아래 표). 청구 지연 · 정책별 청구 기능이 더해진 뒤에도 수집기 코드는 그대로 묶는다 — 스크립트 쪽은 리플레이 키 · 번들러 · `checks.billedThrough` 만 더했다. 입력 `directory = needed`([사용자 수 한도](#입력-크기--사용자-수-한도-월말))를 위해 선택 항목 세 개를 더했다: `types.ts` `CollectorApi.userCount?()`, `collect.ts` Directory 단계가 그것이 있으면 부르고 notes 한 줄을 더함, `transform.ts` `assignPolicies` 의 `tenantUsers?` (전체 사용자 정책의 `MemberCount` 를 테넌트 전체로 셈). 수집기(`createHttpApi`)에는 `userCount` 가 없어 동작이 그대로다.

## 워크플로 흐름

```mermaid
flowchart TD
  A["입력 준비<br/>today · tables · site.siteUrl"] --> B["스크립트 실행<br/>input + responses"]
  B -->|"status = needs"| C["needs 마다 (차례로)<br/>HTTP 호출 · 페이지 끝까지"]
  C -->|"responses 에 { key, page } 더하기"| B
  B -->|"status = done / error"| D["결과 확인<br/>reports · steps · warnings · checks"]
```

1. **입력 준비** — `today` (UTC 날짜), 표(`tables`), 사이트 주소(`site.siteUrl`)를 정한다. `responses` 는 빈 배열로 시작한다. 트리거는 **되풀이 · 매일 06:00 UTC** 이고, `months` 는 매월 2일에만 3 · 다른 날 2 다 — 입력 식 `@{if(equals(dayOfMonth(utcNow()),2),3,2)}` 로 정한다 (노드를 늘리지 않는다 · [스케줄 제안](collector.md#스케줄-제안)과 같다).
2. **반복 (Do until `status ≠ needs`)** — 스크립트를 부르고, `needs` 가 오면 각 호출을 실행해 응답을 `responses` 에 더한 뒤 같은 입력으로 다시 부른다. 읽기 · 쓰기를 가리지 않고 **`need` 를 그대로 보낸다** (`$batch` 쓰기도 `need.method` · `need.url` · `need.body`). 픽스처 기준 6번 실행이다:
   1. 사용자 · 사용량 · 정책 · 구독 · 소매가 · 예약 · **사이트 ID**
   2. 정책 그룹 · 비용 쿼리(구독 × 월마다 Costs · PolicyBilling 두 개) · 예약 요약 · **리스트 ID**
   3. 그룹 구성원 · **리스트 항목** (법인 리스트 · `FinOps_AllOrg` × 월)
   4. 법인 리스트 `$batch` 쓰기 (`stage = write`)
   5. `FinOps_AllOrg` `$batch` 쓰기
   6. `done`

   `tables.domainTable` 을 주지 않으면(보통) 이 앞에 `FinOps_Entities` 를 읽는 실행이 더해진다 (위 0번).

   `directory = needed` 면 1번의 `users` 대신 `userCount` 를 내고, 3번 뒤에 **사용자 찾기**(`usersById` — 사용량 · 리스트 항목에 나온 사용자) 읽기 실행이 하나 더 있다 (픽스처 7번).

   쓰기가 크면 라운드를 나누고(`deferred`), 429 · 503 · 504 로 실패한 하위 요청은 다음 실행에 다시 나오므로 실행 수가 늘 수 있다. 상한은 60번쯤으로 둔다.
3. **결과 확인** — `status = error` 이면 멈추고 알린다. `done` 이면 `checks.failed` · `reports` · `steps` · `warnings` 를 실행 기록으로 남긴다.

**워크플로가 지킬 것**: `responses` 는 지우지 않고 계속 쌓아 넘긴다 (스크립트는 실행마다 처음부터 다시 계산한다). 응답을 받은 쓰기를 빼 버리면 그 쓰기를 다시 요청한다.

**응답 줄이기 (선택 · 입력 크기)**: 쓰기 `$batch`(`call = batch`) 응답이 200 이면, 하위 응답 중 성공한 것(`status` < 300)은 `{ "id": "…", "status": 201 }` 만 남겨 `{ "responses": [...] }` 로 담아도 된다. 스크립트는 성공 하위 응답의 `id` · `status` 만 쓴다. 실패한 하위 응답(오류 문구)과 `$batch` 자체의 실패, 사용자 찾기(`usersById` — 사용자 열을 쓴다)는 그대로 담는다. 워크플로에서는 「HTTP 호출」 뒤의 Select 노드 「응답 줄이기」 다 (Select 가 실패하면 원래 본문을 담는다). 테스트 · 측정의 `trimWrites` · `--trim` 이 같은 일을 한다.

## 입력 JSON

```json
{
  "today": "2026-11-11",
  "days": 2,
  "months": 2,
  "azure": true,
  "site": { "siteUrl": "https://contoso.sharepoint.com/sites/finops" },
  "tables": {},
  "maxWriteBytes": 4000000,
  "responses": []
}
```

| 필드 | 뜻 | 기본 |
| --- | --- | --- |
| `today` | 기준일(UTC) `YYYY-MM-DD`. 어제까지의 완료된 하루만 수집한다 (`npm run collect -- --today`) | 필수 |
| `days` | 다시 수집할 최근 완료 일수 | 2 |
| `months` | 다시 수집할 월 수 (이번 달 포함) | 2 |
| `azure` | Azure 비용 · 구독 · 예약을 읽는가 (`--no-azure` = `false`) | `true` |
| `reservationPattern` | Copilot 예약을 고르는 정규식 (대소문자 무시) | `copilot` |
| `site.siteUrl` | SharePoint 사이트 주소. 스크립트가 사이트 ID(`site`) · 리스트 ID(`lists`) 를 `needs` 로 찾는다 (수집기 `GraphListSink` 처음 두 호출과 같다). 오류 문구에도 쓴다 | 필수 (아래 둘을 주면 생략 가능) |
| `site.siteId` · `site.listIds` | 사이트 · 리스트 ID 를 바로 줄 때 (`{ "FinOps_ENT05": "…" }`). 그러면 `site` · `lists` 호출을 하지 않는다. `listIds` 에 없는 리스트는 "없는 리스트"로 보고 수집기와 같은 Setup 안내 오류를 낸다 | — |
| `tables` | `domainTable` · `subscriptionTable` (테스트 · 측정용 법인 표 — 형식은 `collector/fixtures.ts` `FIXTURE_TABLES`). 비우면 사이트의 `FinOps_Entities` 를 읽는다 (보통은 비운다) | `{}` |
| `maxWriteBytes` | 한 실행이 내는 쓰기 요청(`$batch` needs)의 크기 상한 (UTF-8 바이트). 넘으면 나머지를 다음 실행으로 미룬다 ([크기 한도](#크기--시간-한도)) | 4,000,000 |
| `directory` | 디렉터리 읽기. `all` = 테넌트 전체 사용자 목록(`users`) — 수집기와 같다. `needed` = 수집한 날 사용량과 법인 리스트 그 달 사용자 행에 나온 사용자만 ID 로 찾고(`usersById`) 테넌트 사용자 수는 `userCount` 로 센다 — 입력 크기가 테넌트 크기와 상관없어진다 ([사용자 수 한도](#입력-크기--사용자-수-한도-월말)). 리스트에 쓰는 값은 같다 (다른 것은 Directory · Policies 단계 notes 뿐) | `all` |
| `responses` | HTTP 노드가 받은 응답 — 지금까지 받은 것 모두 (아래) | 없음 |

### `responses` — HTTP 노드 응답을 넣는 곳

스크립트는 아직 받지 못한 응답을 `needs` 로 알려 준다. 워크플로는 `need` 를 그대로 호출하고 **모든 페이지**를 `responses` 에 넣는다 (`need.key` 로).

```json
{
  "key": "userUsage|2026-11-09",
  "call": "userUsage",
  "method": "GET",
  "url": "https://graph.microsoft.com/beta/copilot/costManagement/usageReports/userUsageRecords?startDate=2026-11-09&endDate=2026-11-10",
  "fallbackUrl": "https://graph.microsoft.com/beta/copilot/costManagement/usageReports/userUsageRecords?startDate=2026-11-09&endDate=2026-11-09",
  "headers": { "Accept": "application/json" },
  "auth": "graph",
  "paging": "odata"
}
```

| `need` 필드 | 워크플로가 할 일 |
| --- | --- |
| `method` · `url` · `headers` · `body` | 그대로 호출한다 (`body` 는 `costQuery` · `batch` · `usersById` · `corpUserCount` 의 POST 본문) |
| `auth` | `graph` = `https://graph.microsoft.com/.default` 토큰 · `arm` = `https://management.azure.com/.default` 토큰 · `none` = 토큰 없음 (소매가 API) |
| `paging` | `odata` = 응답의 `@odata.nextLink` (또는 `nextLink` · `NextPageLink`) 를 GET 으로 끝까지 따라간다 · `cost` = `properties.nextLink` 로 **같은 본문을 POST** 한다 · `none` = 한 번만 부른다 (`site` · `batch` · `userCount` · `usersById` · `corpUserCount`) |
| `fallbackUrl` | 첫 호출이 **400** 이면 이 URL 로 한 번 더 시도한다 (수집기 `userUsage` 와 같다) |
| 재시도 | 읽기: 429 · 503 · 504 는 `Retry-After` 만큼 기다렸다 다시 (수집기 `api.ts` 는 최대 6번) — HTTP 노드의 재시도 정책을 쓴다. `$batch` 의 **하위 요청** 재시도는 스크립트가 다음 실행에 다시 낸다 (워크플로는 하지 않는다) |

키와 호출 (URL · 쿼리는 수집기 `api.ts` `createHttpApi` 와 같다 — 테스트가 비교한다):

| 키 | 호출 | 토큰 | 페이지 |
| --- | --- | --- | --- |
| `users` | `GET graph/v1.0/users?$select=id,displayName,mail,userPrincipalName,department&$top=999` — `directory = all` | graph | odata |
| `userCount` | `GET graph/v1.0/users?$select=id&$top=1&$count=true` (헤더 `ConsistencyLevel: eventual` — `need.headers` 그대로) — `directory = needed`. `@odata.count` 만 쓴다 | graph | none |
| `usersById\|<첫 ID>\|<시도>` | `POST graph/v1.0/$batch` (본문 = `need.body` = 하위 요청 최대 20개, 하나에 `GET /users?$filter=id in ('…', 최대 15개)&$select=id,displayName,mail,userPrincipalName,department`) — `directory = needed`. 하위 요청 429 · 503 · 504 는 스크립트가 시도 번호를 올린 키로 다시 낸다 (6번째까지). 줄이지 않고 담는다 | graph | none |
| `corpUserCount\|<첫 하위 요청 id>\|<시도>` | `POST graph/v1.0/$batch` (본문 = `need.body` = 하위 요청 최대 20개. 확인된 법인 도메인마다 둘: `GET /users?$filter=endswith(mail,'@도메인')&$count=true&$top=1&$select=id` · `GET /users?$filter=mail eq null and endswith(userPrincipalName,'@도메인')&…` — 하위 요청 헤더 `ConsistencyLevel: eventual` 는 본문 안에 있다) — `directory = needed`, 매 실행. `@odata.count` 만 쓴다 (전체 사용자 정책의 `ConfiguredUsers`). 하위 요청 429 · 503 · 504 는 시도 번호를 올린 키로 다시 낸다. 줄이지 않고 담는다 | graph | none |
| `userUsage\|YYYY-MM-DD` | `GET graph/beta/copilot/costManagement/usageReports/userUsageRecords?startDate=…&endDate=다음 날` (400 → `fallbackUrl`) | graph | odata |
| `policies` | `GET graph/beta/copilot/costManagement/spendingPolicies` | graph | odata |
| `assignedGroups\|<policyId>` | `GET …/spendingPolicies/<id>/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups` | graph | odata |
| `groupMemberIds\|<groupId>` | `GET graph/v1.0/groups/<id>/transitiveMembers/microsoft.graph.user?$select=id,mail,userPrincipalName&$top=999` (메일 · UPN = 구성원의 법인 → `ConfiguredUsers`) | graph | odata |
| `subscriptions` | `GET arm/subscriptions?api-version=…` | arm | odata |
| `costQuery\|<subId>\|<from>\|<to>\|PricingModel+ChargeType\|usd` | **Costs** (일별): `POST arm/subscriptions/<id>/providers/Microsoft.CostManagement/query?api-version=…` (본문 = `need.body`, 합계 `Cost` + `CostUSD`). 청구 계정이 `CostUSD` 를 받지 않으면 `\|usd` 없는 키(합계 `Cost` 만)로 다시 묻는다 | arm | cost |
| `costQuery\|<subId>\|<from>\|<to>\|ResourceId` | **PolicyBilling** (정책별 청구): 같은 URL · 본문의 `grouping` 만 `ResourceId` | arm | cost |
| `retailPrices` | `GET https://prices.azure.com/api/retail/prices?currencyCode='USD'&$filter=…` | none | odata |
| `reservations` | `GET arm/providers/Microsoft.Capacity/reservations?api-version=…` | arm | odata |
| `reservationSummaries\|<orderId>\|<reservationId>` | `GET arm/providers/Microsoft.Capacity/reservationorders/…/reservationSummaries?grain=monthly&api-version=…` | arm | odata |
| `site` | `GET graph/v1.0/sites/{host}:/{sitePath}` (주소 끝의 `/` 는 뺀다) — `site.siteId` 가 없을 때 | graph | none |
| `lists` | `GET graph/v1.0/sites/<siteId>/lists?$select=id,displayName&$top=200` — `site.listIds` 가 없을 때 | graph | odata |
| `items\|<리스트>\|YYYY-MM` | `GET graph/v1.0/sites/<siteId>/lists/<listId>/items?$select=id,lastModifiedDateTime&$expand=fields($select=…)&$top=999&$filter=fields/Month eq '…'` (헤더 `Prefer: HonorNonIndexedQueriesWarningMayFailRandomly`) | graph | odata |
| `write\|<리스트>\|<청크>\|<시도>` | `POST graph/v1.0/$batch` (본문 = `need.body` = `{ requests: [최대 20건] }`) — [쓰기](#쓰기--batch-needs) | graph | none |

`responses` 값의 모양 (섞어 써도 된다):

| 모양 | 뜻 |
| --- | --- |
| `[{ "key": "…", "page": 페이지 }, …]` | 페이지마다 한 항목 (워크플로 「배열 변수에 추가」 그대로 — 같은 키가 여러 번이면 차례로 이어 붙인다) |
| `{ "<key>": [페이지1, 페이지2, …] }` | 키 → 페이지 배열. 한 페이지면 배열 대신 페이지 하나도 된다 |
| 페이지 = 2xx 본문 객체 · 본문 JSON 문자열 · HTTP 노드 출력 `{ "statusCode": 200, "body": … }` | 모두 받는다 |
| 실패 = `{ "statusCode": 403, "body": { "error": { "message": "…" } } }` 또는 `{ "error": { "message": "…" } }` | 수집기에서 그 호출이 던진 것과 같다 → 그 단계 · 날 · 달만 실패로 보고하고 기존 값을 둔다. 오류 문구도 같다 (`403 https://… — {…}` · `Could not read FinOps_ENT05 (403): …`) |
| 배열 항목 `{ key, pages: [...] }` · `{ key, statusCode, body }` · `{ key, error }` | `{ key, page }` 대신 쓸 수 있다 |

- **페이지는 워크플로가 끝까지 받는다.** 마지막 페이지에 다음 링크가 남아 있으면 그 단계는 `responses["…"] is incomplete` 오류가 된다 (값을 반쯤 쓰지 않는다).
- 리스트 항목은 `$select` 로 필요한 열만 받는다 (수집기 `GraphListSink` 는 `$expand=fields` 전체 — 필터 · `$top` 은 같고 열만 줄였다. 입력 크기를 줄이려는 것이다).

#### 비용 쿼리 두 가지 (구독 × 월마다)

수집기는 구독 하나 · 달 하나마다 Cost Management 쿼리를 **두 번** 부른다. 같은 구독 · 같은 기간이라 키 끝의 grouping 이름으로 나뉜다. **워크플로는 키마다 `need.body` 를 그대로 보내야 한다** (두 키의 URL 은 같고 본문만 다르다).

| | Costs | PolicyBilling |
| --- | --- | --- |
| 키 끝 | `…\|PricingModel+ChargeType` | `…\|ResourceId` |
| 용도 | P3 충당 · 미사용 · PAYG 금액, 청구된 마지막 사용일(`BilledThrough`) | 정책(ResourceId `…/microsoft.powerplatform/accounts/<정책 GUID 또는 소문자 이름>`)을 청구한 법인 → 다른 법인 사용자가 쓰면 경고 · `PolicyBilling` 열 |
| `body.dataset.grouping` | `PricingModel` · `ChargeType` | `ResourceId` |
| 실패하면 | 그 법인 · 달의 비용 값을 기존 값으로 둔다 | 이번 실행은 정책별 청구를 확인하지 않는다 (모든 법인의 `PolicyBilling` 기존 값 유지 · 경고 없음) |

두 쿼리 공통 본문 (예: 2026-11-11 실행의 11월):

```json
{
  "type": "AmortizedCost", "timeframe": "Custom",
  "timePeriod": { "from": "2026-11-02", "to": "2026-11-11" },
  "dataset": {
    "granularity": "Daily",
    "aggregation": { "totalCost": { "name": "Cost", "function": "Sum" } },
    "grouping": [{ "type": "Dimension", "name": "PricingModel" }, { "type": "Dimension", "name": "ChargeType" }],
    "filter": { "dimensions": { "name": "MeterCategory", "operator": "In", "values": ["Microsoft Copilot Studio"] } }
  }
}
```

- **Costs 는 합계를 두 개 묻는다**: `"totalCost": Cost` 와 `"totalCostUSD": { "name": "CostUSD", "function": "Sum" }`. 저장 금액은 `CostUSD`(USD)이고, 응답 `Currency` 열이 EUR 이면 `Cost ÷ CostUSD` = Azure 청구 환율을 법인 요약 행 `BillingEurPerUsd` 에 쓴다 (`BillingCurrency` = 청구 통화). PolicyBilling 은 `Cost` 만 묻는다.
- **일별(`Daily`)이다.** 응답 행마다 `UsageDate` 열(숫자 `YYYYMMDD`)이 있다. 행 수는 구독 × 일 × 몇 행(Costs = 가격 모델 · 청구 종류 조합, PolicyBilling = 청구된 정책 수 + 예약 미사용)이라 사용자 수와 상관없다.
- **기간은 하루 밀려 있다** (`costPeriod`, `BILLING_LAG_DAYS = 1`). Azure 는 사용을 다음 날 날짜로 기록하므로 M월 사용분 = `UsageDate` M월 2일 ~ 다음 달 1일이다. `to` 는 `today` 를 넘지 않는다. 그래서 매달 1일 실행에서는 그 달 기간이 비어(`to < from`) **그 달 쿼리를 아예 요구하지 않는다** (수집기도 부르지 않는다).
- 응답은 Costs 와 같이 `properties.nextLink` 로 같은 본문을 POST 해 끝까지 받는다 (`paging = cost`).
- 리스트 항목은 법인 요약 행(`<월>|corp`)의 새 열 `BilledThrough` · `PolicyBilling` 도 `$select` 에 들어간다 (기존 값과 합쳐 PATCH 한다 — `PolicyBilling` 의 사용 법인은 기존 값과 합친다).

## 출력 JSON

모든 출력에 `status` 가 있다. 스크립트는 던지지 않는다.

| `status` | 뜻 | 워크플로 |
| --- | --- | --- |
| `needs` | `{ status, stage, window, needs: [need…], deferred? }` — 아직 받지 못한 응답이 있다. `stage` = `read` (읽는 중 · 쓰기 없음) · `write` (`$batch` 쓰기). `deferred` = 크기 상한을 넘어 다음 실행으로 미룬 쓰기 요청 수 | needs 를 호출해 `responses` 에 더하고 다시 부른다 |
| `done` | 계산 · 쓰기 끝 (아래) | 결과를 남긴다 |
| `error` | `{ status, error }` — 입력이 잘못됐다 (JSON 아님 · `today` 형식 · `site.siteUrl` 없음 등) | 멈추고 알린다 |

### `status = done`

```json
{
  "status": "done",
  "window": { "days": ["2026-11-09", "2026-11-10"], "months": ["2026-10", "2026-11"] },
  "reports": [
    { "list": "FinOps_ENT05", "created": 4, "updated": 0, "failed": 0, "errors": [], "unchanged": 0 },
    { "list": "FinOps_AllOrg", "created": 14, "updated": 0, "failed": 0, "errors": [], "unchanged": 0, "notes": [] }
  ],
  "steps": [{ "step": "Directory", "rows": 13, "notes": ["…"] }],
  "warnings": [],
  "checks": {
    "usageRows": { "ENT05": 4 }, "credits": { "ENT05": 9000 }, "collectedDays": ["2026-11-09", "2026-11-10"], "billedThrough": "2026-11-09",
    "activeCorps": ["ENT05"], "unclassified": {}, "unconfirmed": {},
    "posts": 23, "patches": 0, "unchanged": 0, "emea": { "posts": 14, "patches": 0, "unchanged": 0 }, "failed": 0
  }
}
```

- `reports` — 수집기 `writeResult` 보고와 같은 모양 · 같은 값. 받은 `$batch` 응답으로 센 **실제** 건수다. `FinOps_AllOrg` 의 `notes` = 읽기 또는 쓰기에 실패한 법인 (그 법인의 `FinOps_AllOrg` 행은 이전 값 그대로) · 법인마다 다른 단가 같은 경고. 리스트 읽기에 실패하면 그 리스트는 쓰지 않고 수집기와 같은 오류를 `errors` 에 둔다.
- `steps` · `warnings` — 수집기 단계 보고 · 경고 그대로 (실패한 호출 · 미분류 도메인 · 다른 법인 구독으로 청구되는 정책 등).
- `checks` — 검증용: 법인별 행 수 · 이번에 수집한 날의 크레딧 합 · 응답을 받은 날 · 청구된 마지막 사용일(`billedThrough` — `collectedDays` 중 이보다 늦은 날은 청구 대기, 비용을 못 읽었으면 없음) · 쓰기 계획 건수(법인 리스트 합 · `emea` = `FinOps_AllOrg` 쓰기 — 필드 이름은 호환을 위해 그대로 둔다) · 실패한 쓰기 합(`failed` — 0 이 아니면 `reports` 를 본다).

### 쓰기 = `$batch` needs

읽기가 끝나면 스크립트가 쓰기를 Graph `$batch` 요청으로 낸다. 워크플로는 다른 need 와 똑같이 보낸다.

```json
{
  "key": "write|FinOps_ENT05|0|0",
  "call": "batch", "method": "POST", "url": "https://graph.microsoft.com/v1.0/$batch",
  "headers": { "Accept": "application/json", "Content-Type": "application/json" },
  "auth": "graph", "paging": "none", "list": "FinOps_ENT05",
  "body": { "requests": [
    { "id": "0", "method": "POST", "url": "/sites/<siteId>/lists/<listId>/items",
      "headers": { "Content-Type": "application/json" },
      "body": { "fields": { "Title": "2026-10|corp", "RowKey": "2026-10|corp", "Month": "2026-10", "DailyCredits": "{}", "P3Tier": 3, "…": "…" } } },
    { "id": "1", "method": "PATCH", "url": "/sites/<siteId>/lists/<listId>/items/57/fields",
      "headers": { "Content-Type": "application/json" }, "body": { "DailyCredits": "{\"9\":3000,\"10\":3000}" } }
  ] }
}
```

- 쓰기 목록은 수집기 `planWrites` 그대로다: 새 행은 POST (모든 열), 바뀐 행은 PATCH (바뀐 열만 · `null` = 지움). 요청은 수집기 `GraphListSink.write` 와 같고, 20건씩 한 청크다.
- 키 = `write|<리스트>|<청크 번호>|<시도 번호>`. 요청 `id` 는 **그 리스트 쓰기 목록 안의 순번**(0부터)이다 — 응답을 이 id 로 맞춘다 (Graph 는 응답 순서를 보장하지 않는다).
- **재시도**: 응답의 하위 요청 중 `status` 가 429 · 503 · 504 인 것만 모아 **다음 실행에 시도 번호를 하나 올린 새 키**로 낸다. 6번째 시도(`…|5`)까지 남으면 `still throttled after retries (N)` 로 실패 처리한다 (수집기와 같은 횟수 · 문구). 응답을 받은 키는 다시 내지 않으므로 같은 쓰기가 두 번 가지 않는다. 수집기는 시도 사이에 3초 × 시도 횟수만큼 기다리지만, 스크립트는 다음 실행까지의 시간(그 사이 다른 호출)이 대기다.
- **세는 규칙** (수집기와 같다): 하위 응답 2xx = 성공 (POST = created · PATCH = updated), 그 밖 = `<status> <message>` 로 실패, 응답이 없는 요청 = `batch returned no response for N request(s)`, `$batch` 자체가 200 이 아니면 그 청크의 남은 요청 모두 `batch <status> <message>` 로 실패. 오류 문구는 리스트마다 5개까지.
- **순서**: 한 리스트의 청크는 같은 실행에 모두 낸다. 법인 리스트 쓰기가 모두 끝나야(재시도 포함) `FinOps_AllOrg` 를 계산해 쓴다.
- **크기 상한** (`maxWriteBytes`, 기본 4,000,000바이트): 한 실행의 쓰기 needs 크기 합이 넘으면 **그 요청부터 끝까지** 다음 실행으로 미룬다 (`deferred`). 중간 것만 건너뛰지 않아서 쓰기 순서가 수집기와 같다. 첫 요청은 늘 낸다.

## 크기 · 시간 한도

워크플로 「스크립트 실행」 한도 ([Platform limits](https://learn.microsoft.com/office/dev/scripts/testing/platform-limits)): **응답 5MB · 120초 · 매개변수 30,000,000바이트(28.6MB) · 사용자당 하루 1,600회**.

`npm run bench:office-scripts -- --users 1000,5000` 로 쟀다. 합성 사용자를 5개 법인에 돌아가며 나누고, 모두 매일 사용한다. 두 달 윈도. 묶은 파일을 그대로 실행했고 (`harness.ts` 가 needs 에 답한다 — `$batch` 응답은 실제 Graph 처럼 POST = 만든 항목 전체 · PATCH = 바뀐 뒤의 열) 시간은 Node 기준이다 (Excel 은 더 느리다 — 하한으로만 본다).

- first run = 빈 리스트 (모든 행이 새 행) · 윈도 10-31 · 11-01 (두 달에 걸침)
- next day = 모든 행이 있고 하루 값이 바뀜
- month end = 10월 한 달 · 11월 28일치 행이 있는 리스트에 11-28 · 11-29 (DailyCredits JSON 이 가장 길고 기존 행 입력이 가장 크다)
- every user in ENT05 = 사용자 전부가 한 법인 (한 리스트에 쓰기가 몰린다)

| 사용자 | 경우 | 쓰기 (법인 · AllOrg) | 실행 수 (읽기 · 쓰기) | 미룬 실행 | HTTP 호출 (`$batch`) | 1회 최대 입력 MB | 1회 최대 출력 MB | 1회 최대 s | 합계 s |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1,000 | first run | 2013 · 14 | 6 (3 · 2) | 0 | 191 (107) | 2.11 | 1.40 | 0.25 | 0.70 |
| 1,000 | next day | 1011 · 6 | 6 (3 · 2) | 0 | 140 (56) | 2.61 | 0.26 | 0.25 | 1.00 |
| 1,000 | month end | 1011 · 6 | 6 (3 · 2) | 0 | 140 (56) | 3.55 | 0.52 | 0.42 | 1.37 |
| 5,000 | first run | 10013 · 14 | 7 (3 · 3) | 1 | 591 (507) | 10.16 | 3.81 | 1.15 | 5.03 |
| 5,000 | next day | 5011 · 6 | 6 (3 · 2) | 0 | 340 (256) | 12.63 | 1.28 | 1.19 | 5.02 |
| 5,000 | month end | 5011 · 6 | 6 (3 · 2) | 0 | 340 (256) | 17.07 | 2.58 | 2.22 | 7.64 |
| 5,000 | first run, every user in ENT05 | 10017 · 14 | 7 (3 · 3) | 1 | 591 (507) | 10.15 | 3.81 | 1.06 | 5.50 |
| 5,000 | month end, every user in ENT05 | 5015 · 6 | 6 (3 · 2) | 0 | 340 (256) | 17.02 | 2.57 | 2.79 | 10.24 |

「실행 수」의 마지막 한 번은 `done` 이다. 「HTTP 호출」은 needs 수다 (페이지 넘김은 빼고).

읽는 법:

- **시간은 여유가 크다.** 가장 오래 걸린 한 번이 2.8초다 (120초 한도). 실행마다 처음부터 다시 계산하므로 합계는 실행 수만큼 늘지만, 한도는 한 번마다다.
- **출력은 `maxWriteBytes` 가 막는다.** 쓰기 한 건이 약 0.7KB 라서 한 실행에 쓰기 약 5,500건이 4MB 다. 넘으면 다음 실행으로 미룬다 (5,000명 첫 실행 = 쓰기 실행 3번). 사용자 수와 상관없이 출력은 약 4MB 를 넘지 않는다.
- **입력은 받은 응답이 쌓이며 커진다.** 마지막 실행에 모든 읽기 응답 + 모든 `$batch` 응답이 들어간다. 월말이 가장 크다 (5,000명 17.1MB). 한도 28.6MB 에 닿는 사용자 수는 아래.

### 입력 크기 — 사용자 수 한도 (월말)

`directory = all` 5,000명 월말 마지막 실행 입력 17.07MB 의 구성: 법인 리스트 기존 행 9.95MB (사용자당 약 2.1KB — 지난달 · 이번 달 행, 이번 달 `DailyCredits` JSON) · `$batch` 응답 4.71MB (POST 는 만든 항목 전체) · 사용량 1.08MB · 사용자 목록 0.78MB · 그룹 구성원 0.40MB. 사용자 목록은 **테넌트 전체**라 Copilot 을 쓰지 않는 사람도 한 명에 약 170B 씩 든다.

줄이는 방법 두 가지 (함께 쓴다):

- **`directory = needed`** (입력) — 테넌트 전체 목록 대신 사용량 · 기존 행에 나온 사용자만 ID 로 찾는다. 입력이 테넌트 크기와 상관없어진다.
- **응답 줄이기** (워크플로) — 성공한 쓰기 `$batch` 하위 응답을 `{ id, status }` 만 담는다 ([워크플로 흐름](#워크플로-흐름)).

`npm run bench:office-scripts -- --users … --month-end [--others N] [--directory needed] [--trim]` (사이트 · 리스트 ID 를 준 입력 · Node). 「다른 사용자」 = 테넌트에서 Copilot 을 쓰지 않는 사용자 (`--others`). 시간은 기계 부하에 따라 크게 흔들린다 (같은 입력이 2~8초) — 크기만 믿는다.

| 방식 | Copilot 사용자 | 다른 사용자 | 실행 수 (읽기 · 쓰기) | HTTP 호출 (`$batch`) | 1회 최대 입력 MB | 1회 최대 출력 MB | 1회 최대 s | 합계 s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| all | 5,000 | 0 | 6 (3 · 2) | 340 (256) | 17.07 | 2.58 | 9.72 | 34.28 |
| all | 8,000 | 0 | 7 (3 · 3) | 490 (406) | 27.24 | 3.81 | — ¹ | — ¹ |
| all | 10,000 | 0 | 7 (3 · 3) | 590 (506) | **34.02 ⚠** | 3.81 | 43.25 | 191.72 |
| all | 5,000 | 20,000 | 6 (3 · 2) | 340 (256) | 20.28 | 2.58 | 21.64 | 90.74 |
| all | 8,000 | 20,000 | 7 (3 · 3) | 490 (406) | **30.45 ⚠** | 3.81 | 19.08 | 78.43 |
| all | 5,000 | 100,000 | 6 (3 · 2) | 340 (256) | **33.24 ⚠** | 2.58 | 9.44 | 30.77 |
| needed | 5,000 | 0 · 100,000 | 6 (3 · 2) | 357 (256) | 17.13 | 2.58 | 2.36 | 9.21 |
| needed | 10,000 | 0 · 100,000 | 7 (3 · 3) | 624 (506) | **34.14 ⚠** | 3.81 | 8.42 | 28.41 |
| needed + 줄이기 | 5,000 | 100,000 | 6 (3 · 2) | 357 (256) | 12.55 | 2.58 | 2.58 | 9.98 |
| needed + 줄이기 | 10,000 | 100,000 | 7 (3 · 3) | 624 (506) | 24.98 | 3.81 | 6.78 | 22.29 |
| needed + 줄이기 | 11,000 | 100,000 | 7 (3 · 3) | 677 (556) | 27.47 | 3.80 | 6.93 | 28.29 |
| needed + 줄이기 | 12,000 | 100,000 | 7 (3 · 3) | 730 (606) | **29.96 ⚠** | 3.81 | 3.79 | 18.56 |
| needed + 줄이기 | 15,000 | 100,000 | 8 (3 · 4) | 890 (756) | **37.43 ⚠** | 3.81 | 7.24 | 32.20 |
| needed + 줄이기 | 20,000 | 100,000 | 8 (3 · 4) | 1157 (1006) | **49.89 ⚠** | 3.81 | 13.93 | 73.28 |

¹ 다른 작업과 겹쳐 잰 시간이라 뺐다. `needed` 의 크기는 다른 사용자 0명 · 10만 명이 같다. 실제 워크플로처럼 `siteUrl` 만 주면 `needed` 는 읽기 실행이 하나 더 있다 (사용자 찾기가 리스트 항목 뒤 — 실행 수 +1, 입력 크기는 같다).

월말 입력 한도 28.6MB 에 닿는 Copilot 사용자 수 (= 이번 달 크레딧을 쓴 사용자):

| 테넌트의 다른 사용자 | `all` (전) | `needed` | `needed` + 줄이기 (후) |
|---:|---:|---:|---:|
| 0 | 약 8,400 | 약 8,400 | **약 11,400** |
| 20,000 | 약 7,400 | 약 8,400 | **약 11,400** |
| 100,000 | 약 3,600 | 약 8,400 | **약 11,400** |
| 약 17만 이상 | 0 (사용자 목록만으로 넘음) | 약 8,400 | **약 11,400** |

- `all` 은 월말 입력 ≈ Copilot 사용자당 3.4KB + 다른 사용자당 0.17KB, `needed` + 줄이기는 Copilot 사용자당 2.5KB 이고 테넌트 크기와 상관없다. `all` 은 또 `users` 를 999명씩 읽으므로 테넌트 약 99,900명에서 워크플로 페이지 반복 상한(100)에 닿는다 — `needed` 는 사용자 목록을 페이지로 읽지 않는다.
- 다른 한도는 그 전에 닿지 않는다: 출력은 `maxWriteBytes` 로 3.8MB 안 (5MB), 실행 수 7~8번 (+1, 반복 60 · 하루 1,600회), Node 로 한 번 최대 14초 (2만 명 · 120초 — Excel 은 더 느리니 실제 입력으로 다시 잰다). **먼저 닿는 것은 여전히 입력 크기다.**
- 실제 Graph 리스트 항목에는 `@odata.etag` 등이 더 붙어 (행당 약 0.2KB) 실제 한도는 약 10,000~10,500명일 수 있다.

## Office Scripts 제한과 대응

기준: [TypeScript restrictions in Office Scripts](https://learn.microsoft.com/office/dev/scripts/develop/typescript-restrictions). `npm run build:office-scripts` 가 묶은 뒤 **TypeScript 4.0.3 strict 타입 검사**와 **금지 문법 검사**를 돌리고, 하나라도 걸리면 파일을 쓰지 않는다.

| 제한 | 대응 |
| --- | --- |
| TypeScript 4.0.3 | 검사를 실제 4.0.3 컴파일러로 한다 (`tools/office-ts`). 4.0 에 없는 문법(`satisfies` · `accessor` 등)은 타입 검사에서 걸린다 |
| `any` 금지 (명시 · 암시) | 원본은 `unknown` + 타입 가드만 쓴다. 묶을 때 `catch (e)` → `catch (e: unknown)`, `new Array(n)` → `new Array<T>(n)` 로 바꾼다. 검사가 `any` 키워드와 `any` 타입 변수 · 매개변수를 모두 찾는다 |
| 배열 메서드 콜백은 화살표 함수만 | 기존 코드의 `xs.map(fn)` 같은 이름 콜백 10곳을 묶을 때 `xs.map((a, b, c) => fn(a, b, c))` 로 바꾼다. 화살표의 매개변수 타입이 `any` 로 추론되는 곳(예: `unknown` 을 배열로 좁힌 뒤 `v.filter(isCorp)`)은 원래 함수의 매개변수 타입을 붙인다 (`(arg0: unknown): arg0 is CountryCode => isCorp(arg0)`). 검사가 화살표가 아닌 첫 인수를 모두 찾는다 |
| `import` 불가 (한 파일) | 모듈 13개를 한 파일로 묶는다 (`src/config/countries.ts` · `src/data/schema.ts` · `src/data/policyBilling.ts` · `src/domain/dates.ts` 등 인라인). 겹치는 최상위 이름(`num` · `round` · `message`)은 모듈 이름을 붙여 바꾼다 |
| `eval` · `Excel` · `ExcelScript` · `console` 식별자 | 쓰지 않는다. 검사가 `eval` · `Function` · `require` · `fetch` · `XMLHttpRequest` · `console` · `process` · `globalThis` 와 `main` 타입 밖의 `ExcelScript` 를 찾는다 |
| ES2017 표준 라이브러리 (문서에 없음 — 가정) | 기존 코드가 쓰는 `Object.fromEntries` · `.at()` · `.flatMap()` 을 묶을 때 같은 동작의 도우미 함수(`objectFromEntries` · `arrayAt` · `arrayFlatMap`)로 바꾼다. `Error` 의 `{ cause }` 는 쓰지 않는다 |
| **ES5 로 낮춰 실행 · `downlevelIteration` 없음** (문서에 없음 — 테스트 테넌트에서 실제로 확인: 스택에 `__spreadArrays` · `_loop_N` · `__generator` 의 `step`) | `for…of` · 펼치기(`...`)는 배열 · 문자열만 돈다. Set 펼치기는 `RangeError: Invalid array length`, Map · Set · `.keys()` · `.values()` 의 `for…of` 는 **오류 없이 0번** 돈다. 묶을 때 배열 · 문자열이 아닌 곳을 `Array.from(…)` 으로 감싼다 (`for…of` 21곳 · 펼치기 42곳). 검사는 대상 ES5 로 해서 남은 곳을 `TS2569` 로 잡는다. 표준 라이브러리 함수(`Array.from` · `Map` · `Object.entries` …)는 그대로 돈다 |
| **try/catch 가 든 함수를 런타임이 async 로 바꾼다** (문서에 없음 — 확인) | 런타임이 try/catch 가 든 함수와 그 함수를 (간접으로) 부르는 함수에 `async` 를, 그 호출에 `await` 를 넣는다. ① **메서드 앞에 주석이 있으면 `async` 를 못 붙여** 실행할 때 `Unexpected identifier 'raw'` (객체 리터럴 메서드는 `TS1005 ',' expected`) — 묶을 때 모듈 코드의 주석을 모두 지운다 (설명은 원본에 있다). ② 생성자 · 접근자는 async 가 될 수 없다 — 검사가 생성자 · 접근자에서 try/catch 에 닿는 호출 경로를 찾는다. ③ **콜백 안에서만 부르면 콜백만 async 가 된다.** `.map` 은 런타임이 차례로 기다리지만 `.forEach` · 콜백 매개변수 · 나중에 부르는 함수 값은 **기다리지 않아** Promise 가 그대로 남는다 — `applyOps` 의 `forEach` 가 반환 뒤에 행을 넣어 FinOps_AllOrg 에서 마지막 법인(ENT18) 행이 빠졌다. try/catch 에 닿는 콜백은 `for` 루프로 바꾸고, 함수 값으로 넘기는 것은 처음부터 `async` 로 두고 `await` 한다 (`ReplaySink` 의 `respond` — `$batch` 응답을 세는 쓰기 콜백). 검사가 바로 호출되지 않는 화살표 · 함수 식 · 함수 이름이 try/catch 에 닿으면 잡는다 (명시적 `async` 는 타입이 `await` 를 강제하므로 제외) |
| **TypeScript 4.0 의 ES5 변환 버그** | `await` 가 있는 루프의 몸통을 콜백이 루프 변수를 잡아 함수(`_loop`)로 빼면, 그 안의 `??` · `?.` 임시 변수(`_a`)가 제너레이터 상태 변수와 이름이 겹쳐 `Cannot read properties of undefined (reading 'push')`. `writeResult` 의 법인 루프에서 콜백을 없앴다. 검사가 런타임처럼 async · await 를 넣고 4.0.3 으로 ES5 로 낮춘 뒤 상태 변수를 덮어쓰는 곳을 찾는다 |
| `main(workbook, …)` 진입점 | `async function main(workbook: ExcelScript.Workbook, input: string): Promise<string> { return run(input) }` — 얇은 래퍼. `workbook` 은 쓰지 않는다 |

## Excel 에 넣기

1. 아무 Excel 통합 문서(OneDrive 또는 SharePoint)를 연다 → **자동화 → 새 스크립트**.
2. `office-scripts/collector-script.ts` 내용을 통째로 붙여 넣고 저장한다 (예: `FinOps Collector`). 편집기에 붙여 넣기 어려우면 OneDrive `Documents/Office Scripts/` 에 `.osts` 파일로 올려도 된다.
3. 워크플로에서 **Excel Online (Business) → 스크립트 실행** 을 고르고, 그 통합 문서와 스크립트를 지정한다. 매개변수 `input` 에 입력 JSON 문자열을, 결과 `result` 를 JSON 으로 해석해 쓴다.

**Code 노드로 바꿀 때** — 생성 파일에서 `main` 을 빼고 `run(input)` 을 부른다 (TypeScript 그대로 받지 않으면 `tsc` 로 JavaScript 로 바꾼다 — `build.ts` 의 `loadScript` 가 같은 일을 한다). 입력 · 출력 형식은 그대로다.

## 동등성 비교 (자동 테스트)

`tests/officeScript.test.ts` 는 같은 입력으로 **기존 수집기** (`collect` → `writeResult` = `planWrites` → `MemorySink` 쓰기 → `writeRegion`) 와 **묶은 스크립트** (Node 에서 가짜 workbook 으로 `main` 실행 — 런타임처럼 TypeScript 4.0.3 으로 ES5 로 낮춰 돌린다 → `harness.ts` 가 needs 를 픽스처로 응답하고 `$batch` 를 `MemorySink` 에 실행) 를 돌려 비교한다. 동등성 테스트는 네 가지 워크플로로 돈다: 여러 페이지 · HTTP 노드 출력 모양(paged), 사이트 주소로 ID 찾기(site lookup), 쓰기를 여러 실행으로 나눔(writes split, `maxWriteBytes` 작게), `directory = needed` + 응답 줄이기 + 사이트 주소(실제 워크플로 입력과 같은 조합).

| 경우 | 비교 |
| --- | --- |
| 빈 리스트 첫 실행 → 늦게 도착한 값 · 정책 이동 → 같은 날 다시 → 달 바뀜 (기존 행이 있는 경우 포함) | 리스트별 `$batch` 요청 (수집기 `GraphListSink.write` 가 보낼 요청) · 보고 · 최종 행 (`FinOps_<법인>` · `FinOps_AllOrg`) 이 같다. 단계는 읽기 → 법인 쓰기 → `FinOps_AllOrg` 쓰기 순서다 |
| 없는 법인 리스트 (Setup 전) | 같은 오류 · `FinOps_AllOrg` 그 법인 행 유지 |
| 법인 리스트 읽기 403 → 다음 실행 | 같은 보고 · notes · 다음 실행에 따라잡음 |
| 쓰기 실패 (ENT18 한 행 · ENT05 전부) → 다음 실행 | 같은 건수 · 오류 · `FinOps_AllOrg` 이전 값 유지 · 다음 실행에 따라잡음 |
| 하위 요청 429 (두 번 뒤 성공) · 늘 503 | 429 인 요청만 다음 실행에 다시 · 503 은 6번 뒤 실패 · 응답을 받은 요청은 다시 보내지 않음 · 최종 행이 수집기와 같음 |
| `$batch` 전체 500 | 수집기와 같은 문구로 그 요청들 실패 · 그 법인 `FinOps_AllOrg` 행 유지 |
| API 오류 (사용량 하루 503 · 비용 쿼리 403) | 같은 steps · warnings · 쓰기 |
| 청구 대기: 아직 청구 없음 → 다음 실행에 청구됨 | 같은 Costs notes · `BilledThrough` (수집한 날보다 하루 늦은 그제) PATCH · 구독 없는 법인은 비움 |
| 다른 법인 구독으로 청구되는 정책 (ENT04 사용자 → ENT08 구독의 Tenant wide baseline) → 다음 날 ENT05 사용자도 | 같은 경고 · 두 법인 요약 행의 `PolicyBilling` JSON · 사용 법인 합치기 |
| 하루 밀린 월 경계 (11-30 → 12-01 → 12-02) | 12-01 은 12월 비용 쿼리를 요구하지 않음 · 12-02 에 11-30 사용분(UsageDate 12-01)이 11월 비용 · `BilledThrough` 11-30 으로 |
| ResourceId 형식 (법인 정책 = 소문자 이름 · 대문자 GUID, baseline = `%` 인코딩 · 대소문자 섞인 이름, 지운 정책) | 같은 `PolicyBilling` 항목 · 경고 · "not matched" notes |
| 정책별 청구 쿼리만 실패 | PolicyBilling 단계 오류 · `PolicyBilling` 기존 값 유지 · Costs 는 정상 (`BilledThrough` 씀) |
| `directory = needed` — 위 순서 전체 · 쓰기 실패 (needed 워크플로) | 같은 `$batch` 요청 · 보고 · 경고 · 최종 행. 단계는 Directory 의 건수 · notes 와 Policies notes 만 다르다 (디렉터리가 테넌트 일부) |
| `directory = needed`: Copilot 을 쓰지 않는 테넌트 사용자 40명 · 그날 사용량이 없는 기존 행 사용자 | 사용량 · 기존 행의 사용자만 찾음 (`users` 호출 없음 · `userCount` 한 번) · 전체 사용자 정책 `MemberCount` 포함 리스트가 같음 · 기존 행 사용자도 찾음 |
| `directory = needed`: 사용자 찾기 하위 요청 429 (두 번) · 403 | 429 인 하위 요청만 다음 시도로 · 403 은 사용자 목록 읽기 403 과 같은 Directory 오류 · 같은 결과 |
| 날짜별 정책 (픽스처: 11-13 에 만든 ENT05 Cowork 행에 들어간 11-12 사용분) → 다음 날 그룹에서 빠짐 | 11-12 를 Power User 행으로 옮김 · 11-14 유지 · 같은 "used by ENT05" · 정책 생성일 경고 · 기록한 날 유지 |
| needs: 비용 쿼리 두 가지 | 수집기와 같은 쿼리 · 본문 (일별 · grouping 별 키). `ResourceId` 응답이 빠지면 그것만 needs 로 요구하고 쓰지 않음 |
| needs: 사용자 찾기 · 사용자 수 (`needed`) | `id in (…)` 하나에 15명 · `$batch` 하나에 20개 · 수집기와 같은 사용자 열 · `$count` 에 `ConsistencyLevel: eventual` |
| 잘못된 입력 | `status = error` (던지지 않음) · 덜 받은 페이지는 그 단계 오류 · `directory` 가 `all` · `needed` 가 아님 |
| needs URL · `$batch` 본문 · 사이트 · 리스트 ID | 수집기 `createHttpApi` · `GraphListSink` 가 실제로 보내는 요청과 같다 · 사이트 403 · id 없음 · 리스트 403 은 `GraphListSink` 와 같은 문구 |
| `$batch` 응답 세기 (429 후 성공 · 500 · 응답 없음 · 늘 503) | `GraphListSink.write` 와 같은 건수 · 오류 문구 · 요청마다 같은 시도 횟수 |
| 쓰기 크기 상한 | 첫 요청은 늘 냄 · 한 번 미루면 뒤는 모두 미룸 |
| HTTP 노드 오류 페이지 | 수집기와 같은 오류 문구 |
| 생성 파일 | 원본과 일치 (`build:office-scripts` 를 잊으면 실패) · Office Scripts 검사 통과 · `any` · `eval` · `console` · 이름 콜백 · `import` 를 실제로 잡는지 · 런타임이 깨뜨리는 것(메서드 앞 주석 · 생성자에서 try/catch · 기다리지 않는 async 콜백 · Set `for…of` · 펼치기 · ES5 변환 버그)을 잡는지 |

## 명령

```powershell
npm run setup:office-scripts    # 한 번: 검사용 TypeScript 4.0.3 을 tools/office-ts 에 설치
npm run build:office-scripts    # 묶기 + 검사 → office-scripts/*.ts (검사에 걸리면 쓰지 않는다)
npm run check:office-scripts    # 검사만 + 생성 파일이 원본과 같은지 (CI 용)
npm test                        # 기존 테스트 + tests/officeScript.test.ts
node --test tests/officeScript.test.ts
npm run bench:office-scripts -- --users 1000,5000   # 크기 · 시간 (네트워크 없음, 약 1분)
npm run bench:office-scripts -- --users 10000,12000 --month-end --directory needed --trim --others 100000
#   --month-end 월말만 · --others N 테넌트에 Copilot 을 쓰지 않는 사용자 N명 · --directory needed · --trim 워크플로 응답 줄이기
```

`collector/` 의 계산 코드를 고치면 `npm run build:office-scripts` 로 다시 묶고 Excel 의 스크립트도 바꿔 넣는다. 테스트가 생성 파일이 낡았는지 확인한다.

## 남은 위험 · 확인할 것

- **Office Scripts 런타임의 동작은 문서에 없다.** 테스트 테넌트에서 실제로 확인한 것: ES5 로 낮춰 실행(`downlevelIteration` 없음), try/catch 에 닿는 함수 · 콜백의 async 변환, 표준 라이브러리는 그대로. `async main` 이 돌려준 문자열은 「스크립트 실행」 출력 `{ "result": "…", "logs": [] }` 의 `result` 로 받는다. (스크립트 두 개였을 때) 픽스처 10라운드의 입력을 실제 「스크립트 실행」 으로 돌려 출력이 Node 와 글자 단위로 같은지 확인했다. 런타임이 바뀌면(문서 없이) 다시 깨질 수 있으니, 스크립트를 바꿔 넣은 뒤에는 「이 노드 테스트」 로 한 번 돌려 본다.
- **입력이 쌓인다 (사용자 수 한도).** 실행마다 지금까지 받은 응답(읽기 + `$batch` 응답)을 모두 넘기므로 마지막 실행의 입력이 가장 크다. `directory = all` 은 테넌트 전체 사용자 목록이 들어가 월말 Copilot 사용자 약 8,400명(다른 사용자 0) · 3,600명(10만 명)에서 28.6MB 를 넘는다. **`directory = needed` + 응답 줄이기**면 테넌트 크기와 상관없이 약 11,400명이다 ([사용자 수 한도](#입력-크기--사용자-수-한도-월말)). 남은 입력은 대부분 법인 리스트 기존 행(사용자당 약 2.1KB)이라, 그보다 많으면 중간 결과를 통합 문서에 두고 새 응답만 넘기는 식으로 구조를 바꿔야 한다.
- **`directory = needed` 는 실제 테넌트에서 아직 돌려 보지 않았다.** `$batch` 안의 `$filter=id in (…)` (15개) 와 `$count` (`ConsistencyLevel: eventual`) 가 앱 토큰(`User.Read.All`)으로 되는지 첫 실행에서 본다 (Directory 단계 notes 의 `tenant N users` · 오류). `$count` 는 늦게 반영될 수 있어 사용자를 막 더하거나 지운 직후에는 전체 사용자 정책의 `MemberCount` 가 잠깐 `all` 과 다를 수 있다. 정책 그룹 구성원(`groupMemberIds`)은 그대로 다 읽는다 (구성원 한 명에 약 150B — `ConfiguredUsers` 를 위해 메일 · UPN 도 받는다). 법인 사용자 수(`corpUserCount`)의 `endswith` · `mail eq null` `` 필터도 실제 테넌트에서 아직 확인하지 않았다 — 실패하면 Directory 단계 notes 에 `corporation user counts not read` 가 남고 `ConfiguredUsers` 는 기존 값을 유지한다.
- **응답 줄이기 노드는 준비만 했다.** 워크플로 식(Select · `json(concat(…))`)은 디자이너 · 실행에서 아직 확인하지 않았다. Select 가 실패하면 원래 본문을 담으므로 결과는 같고 입력만 줄지 않는다.
- **쓰기가 많으면 실행 수가 는다.** 출력은 `maxWriteBytes` 로 나뉘어 5MB 를 넘지 않지만, 첫 실행 · 백필은 쓰기 실행이 늘고 재시도(429 · 503 · 504)도 한 번마다 실행 하나다. 워크플로 반복 상한(60쯤) · 전체 실행 시간 · 하루 1,600회 한도를 본다.
- **재시도 사이에 기다리지 않는다.** 수집기는 `$batch` 재시도 전에 3초 · 6초 … 기다리지만, 스크립트는 다음 실행에 바로 낸다 (그 사이 「스크립트 실행」 시간만큼이 대기다). 429 가 잦으면 반복 안에 지연 노드를 두는 것을 검토한다.
- **`$batch` 가 응답 없이 실패하면** (연결 오류 · HTTP 노드가 `{ error }` 를 넘김) 그 리스트 쓰기 전체를 실패로 센다. 같은 실행에 보낸 그 리스트의 다른 청크는 이미 써졌을 수 있다 (수집기도 fetch 가 던지면 같다). 다음 실행이 기존 행을 다시 읽어 따라잡는다. HTTP 노드 출력의 `statusCode` 가 비어 있으면 응답 없음으로 센다.
- **리스트 ID 는 `$top=200` + 다음 페이지까지 읽는다** (수집기 `GraphListSink` 는 첫 200개만). 사이트에 리스트가 200개를 넘을 때만 다르다.
- **월말로 갈수록 PATCH 가 커진다.** `DailyCredits` 가 그 달 모든 날의 JSON 이라 PATCH 한 건이 길어진다 (5,000명 월말 출력 2.58MB · 다음 날 1.28MB).
- **워크플로가 수집기와 같게 해야 하는 일**: 페이지를 끝까지 받기, `userUsage` 400 → `fallbackUrl`, 읽기의 429 · 503 · 504 재시도, `responses` 를 지우지 않고 쌓아 넘기기. 이 부분은 워크플로에서 따로 확인해야 한다 (여기 테스트는 `harness.ts` 의 흉내로 확인했다). 테스트 테넌트의 첫 실행(아래)에서 429 재시도 · `responses` 쌓기 · `$batch` 쓰기는 확인했다. 페이지 넘김 · `fallbackUrl` 은 그날 일어나지 않아 아직 실제로 보지 못했다.
- **실제 워크플로 실행 (테스트 테넌트 · 게시 후 첫 실행)**: 4분 19초 · 스크립트 실행 6번 (읽기 3 · 쓰기 2 · `done`) · HTTP 호출 65번 모두 200. 1회 최대 입력 0.21MB · 출력 0.03MB · 스크립트 한 번 8~13초. Cost Management 쿼리 3건이 429 를 받아 HTTP 노드 재시도 정책으로 8번 다시 시도한 뒤 성공했다 (그 대기가 약 2분 30초). 쓴 행은 법인 리스트 새 행 2 · 수정 2, `FinOps_AllOrg` 수정 3 으로 실행 전에 수집기 계산으로 센 남은 쓰기와 열 값까지 같았고, 실행 뒤 남은 쓰기는 0건이었다.
- **시간**: Node 에서 가장 긴 한 번이 2.8초, 실제 「스크립트 실행」 은 픽스처 입력으로 한 번에 약 6~18초 (호출 · 통합 문서 열기 포함) — 120초 한도까지 여유가 있지만 사용자가 많으면 실제 입력으로 다시 잰다.
- **비용 쿼리가 두 배다.** 구독 × 월마다 Costs 와 PolicyBilling 두 번 (호출 수 = 구독 수 × 달 수 × 2). 같은 URL 에 본문만 다르므로 워크플로가 **키마다 `need.body` 를 그대로** 보내야 한다 — 한 본문을 재사용하면 금액 또는 정책별 청구가 틀린다. Cost Management 쿼리는 호출 제한(429)이 잦으니 재시도 정책을 꼭 둔다. PolicyBilling 쿼리가 하나라도 실패하면 그 실행은 정책별 청구를 확인하지 않는다 (기존 값 유지).
- **하루 밀림(`BILLING_LAG_DAYS = 1`) 은 아직 실제 월말로 확인하지 않은 가정이다** (`docs/collector.md` 의 확인 항목). 운영 후 첫 월말(다음 달 1일 · 2일 실행)에 지난달 비용이 말일 사용분까지 들어오는지 한 번 확인한다. 값을 바꾸면 번들을 다시 만든다. 매달 1일 실행은 그 달 비용 쿼리를 부르지 않는 것이 정상이다.
- **새 열 `BilledThrough` · `PolicyBilling` 은 Setup 을 다시 실행해야 법인 리스트에 생긴다.** 없으면 법인 요약 행 PATCH 가 실패할 수 있다 (그 법인은 쓰기 실패 → `FinOps_AllOrg` 의 그 법인 행은 이전 값으로 둔다).
- **정책별 청구의 사용 법인은 이번에 수집한 날(최근 이틀)의 사용자 + 이번 실행에서 다른 정책 행으로 옮긴 날만 본다.** 그 달 전체는 기존 `PolicyBilling` 값과 합쳐 쌓는다. 정책 경고(다른 법인 정책 · 정책 생성일)는 쓰기 계획(`planWrites`)에서 나오며 `warnings` 에 그대로 들어간다 — 리플레이 키 · needs 는 그대로다.
