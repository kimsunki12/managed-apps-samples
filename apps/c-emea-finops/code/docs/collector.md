# 수집기(collector) — API → SharePoint 리스트 (ERD 2)

앱은 API 를 직접 호출하지 않는다. **수집기**가 Swagger 의 API 를 호출하고, 응답을 ERD 2 의 행으로 바꿔 SharePoint 리스트에 **합쳐 쓴다**(merge). 앱은 그 리스트만 읽는다. 열 정의의 기준은 `src/data/schema.ts` 이고, 리스트 설명은 [스키마 문서](sharepoint-list-schema.md)에 있다.

```
Copilot 비용 API · Graph · Azure ──▶ collector/ (법인 분류 · 정책 판정 · 행 만들기 · 합치기) ──▶ FinOps_<법인> × 법인 수
                ▲                                                                        └─▶ FinOps_AllOrg (조직 전체 · 본사 전용)
   FinOps_Entities (법인 코드 · 메일 도메인 · 구독 ID)
```

코드 위치:

| 파일 | 역할 |
| --- | --- |
| `collector/transform.ts` | 응답 → 값 (순수 함수) |
| `collect.ts` | 파이프라인 · 수집 범위 |
| `api.ts` | HTTP · 페이징 · 429 재시도 |
| `sink.ts` | 기존 행과 합치기 · SharePoint(Graph) · 메모리 |
| `jsonSink.ts` | `--dry-run` JSON 파일 (Node 전용 — 앱에서 불러오지 않는다) |
| `region.ts` | `FinOps_AllOrg`: 법인 리스트 최종 상태 → 월 × 법인 행 + 조직 합계 행 |
| `officeScript/` | 같은 계산을 Copilot Studio 워크플로의 Excel 「스크립트 실행」으로 묶은 것 — [Office Script 문서](collector-office-script.md) |
| `auth.ts` | 토큰 · 디바이스 코드 |
| `run.ts` | CLI |
| `fixtures.ts` | Swagger 예시 모양의 응답 · 예시 법인 표. **테스트 · `plan` 출력 · 데모 예시 데이터 전용** |

> **가짜 데이터 없음** — 수집기는 실제 API 응답만 쓴다. API 가 실패한 날 · 달은 0 으로 쓰지 않고 **아예 쓰지 않는다**(기존 값 유지). `fixtures.ts` 는 단위 테스트와 `plan` 출력, 그리고 데모용 예시 데이터([아래](#데모-예시-데이터-넣기))에만 쓰인다.

## 리스트 (법인 수 × 2 + 3개)

| 리스트 | 행 | 수집기가 쓰나 |
| --- | --- | --- |
| `FinOps_Entities` | 법인 하나 = 행 하나 (코드 · 표시 이름 · 메일 도메인 · 구독 ID) | **쓰지 않는다** (읽기만. 관리자가 앱 Setup 탭이나 SharePoint 에서 편집) |
| `FinOps_<법인>` × 법인 수 | 사용자 × 월 × 정책 (+ 정책 행 · 법인 월 행) | 쓴다 |
| `FinOps_Inputs_<법인>` × 법인 수 | 법인 담당자가 앱에서 입력하는 월 값 | **쓰지 않는다** (앱만 쓴다) |
| `FinOps_AllOrg` | 월 × 법인 + 월마다 조직 합계(`YYYY-MM|ALL`) | 쓴다 (법인 리스트를 다 쓴 뒤) |
| `FinOps_Inputs_AllOrg` | 본사가 앱에서 입력하는 조직 예산 · 공동 P3 계획 (환율 `EurPerUsd` 는 각 `FinOps_Inputs_<코드>` 에 있다) | **쓰지 않는다** (앱만 쓴다) |

> 예전 버전의 전사 리스트 두 개(이름이 `_EMEA` 로 끝나는 것)는 Setup 이 데이터를 그대로 둔 채 `FinOps_AllOrg` · `FinOps_Inputs_AllOrg` 로 이름을 바꾼다. 이때 예전 합계 행(`YYYY-MM|EMEA`)의 키도 같은 항목에서 `YYYY-MM|ALL` 로 고친다 (수집기 · Office Script 는 예전 이름을 모른다).

수집기는 `FinOps_<법인>` 과 `FinOps_AllOrg` 에 쓴다. 법인 비용(`SubscriptionName` · `P3CoveredCost` · `P3UnusedCost` · `PaygCost` · `P3Utilization` 등)은 그 법인 구독에서 읽어 각 법인 리스트에 들어간다. 본사 조직 합계는 법인 리스트에서 계산해 `FinOps_AllOrg` 에 쓴다 (아래 "조직 전체").

법인은 코드에 고정되어 있지 않다. 실행할 때마다 사이트의 `FinOps_Entities` 를 읽는다(CLI 는 `--entities <file.json>` 으로 바꿀 수 있다). 법인 코드는 영문 대문자로 시작하는 영문 대문자 · 숫자 2–10자이고, `ALL` · `ALLORG` · `EMEA` · `ENTITIES` · `INPUTS` 는 쓸 수 없다.

### RowKey (Title = RowKey)

| 모양 | 뜻 | DailyCredits |
| --- | --- | --- |
| `YYYY-MM\|<userId>\|<policyId>` | 사용자의 그 달 · 그 정책 사용량. 정책이 없으면 policyId 자리에 `none` | 사용한 날만 |
| `YYYY-MM\|policy:<policyId>` | 그 달에 사용자 행이 하나도 없는 정책 (이번 달만 만든다) | `{}` |
| `YYYY-MM\|corp` | 법인 월 요약 행. 사용자가 없어도 그 달 법인 값을 싣는다 (ERD 2 확장) | `{}` |

- `DailyCredits` 는 `{"1":300,"2":500}` 처럼 쓴 JSON 이다. 사용이 있었던 날만 들어가고, 없는 날은 0 으로 본다. 키는 **UTC 날짜의 일(day)** 이다.

## 법인 판정 — `FinOps_Entities`

기준 표는 사이트의 `FinOps_Entities` 리스트다(`src/config/countries.ts` `setEntities` 가 읽어 채운다). Entra `companyName` 은 쓰지 않는다.

| 열 | 뜻 |
| --- | --- |
| `Title` | 법인 코드 (리스트 이름 `FinOps_<코드>` 에 쓴다) |
| `EntityName` | 화면 이름 (비우면 "Entity N") |
| `EmailDomains` | `;` 로 나눈 메일 도메인. `@` 가 들어간 값은 **개별 사용자 주소**이고 도메인보다 먼저 맞춘다 |
| `SubscriptionIds` | `;` 로 나눈 Azure 구독 ID (법인 하나에 여러 개 가능) |

- **사용자** → 메일로 판정한다(`countryFromMail`).
  - 메일이 비어 있으면 UPN 을 쓴다.
  - 먼저 `EmailDomains` 의 개별 주소와 맞춘다. 공용 도메인(예: `contoso.onmicrosoft.com`)을 쓰는 사용자를 법인에 하나씩 넣을 때 쓴다.
  - 그다음 도메인 = 메일의 마지막 `@` 뒤. 대소문자는 무시하고, 도메인 전체가 같아야 한다. 하위 도메인(`mail.ent05.example.com`)은 다른 도메인이다.
  - 도메인 · 주소 하나는 법인 하나에만 속한다. 두 법인에 같은 값이 있으면 오류로 멈춘다.
- **미분류 사용자**는 사용량 행을 만들지 않고, 도메인별 인원 수만 로그에 남긴다. 미분류는 다음 세 경우다:
  - 도메인 · 주소가 표에 없음
  - 메일 · UPN 이 모두 비어 있음 (`(no mail)`)
  - 사용자 목록에 없는 사용자 (`(not in directory)`)

  로그 예:
  ```
  unclassified (mail domain is not a confirmed corporation domain — usage skipped): gmail.com 2, (no mail) 1
  ```
- **정책 행**(`policy:`) → 정책 이름 안의 법인 코드로 판정한다(`countryFromPolicyName`, 예: `ENT05-RND-POWER` → ENT05). 코드가 없으면 정책 행을 만들지 않고 로그에 남긴다. 그 정책을 쓰는 사용자 행은 사용자의 법인 리스트에 그대로 들어간다.
- **Azure 구독** → `SubscriptionIds` 로 판정한다(`countryFromSubscriptionId`, 구독 하나 = 법인 하나). GUID 는 대소문자를 무시한다. 구독 이름은 쓰지 않는다. 같은 구독 ID 가 두 법인에 있으면 오류로 멈춘다.
  - 표에 없는 구독은 건너뛰고 `Subscriptions` 단계 로그에 이름 · ID 를 남긴다.
  - 표에 있지만 API 응답에 없는 구독(권한 없음 · ID 오류)도 로그에 남긴다.
  - 구독이 없는 법인은 비용 · P3 값이 비어 있다.
- **P3 예약** → 예약 범위가 `Single` 이고 그 구독이 표에 있는 법인 구독일 때 그 법인으로 판정한다. 공유 범위 예약 · 법인 구독이 아닌 예약은 무시하고 로그에 남긴다.

수집기 테스트와 `plan` 출력은 픽스처 표(`collector/fixtures.ts` `FIXTURE_TABLES` · `FIXTURE_ENTITIES`, 법인 코드 `ENT08` · `ENT05` · `ENT18` … , 도메인 `ent05.example.com` 등, 가짜 구독 ID `00000000-0000-4000-8000-0000000000NN`)를 넘겨 쓴다(`collect` 옵션 `domainTable` · `subscriptionTable`). 그래서 테스트는 실제 사이트의 표에 기대지 않는다.

### 법인을 추가 · 바꾸려면

1. 앱의 **Setup** 탭(모든 사용자에게 보인다. 쓰기는 사이트 소유자 권한이 필요하고, "Check" 는 읽기만 한다)이나 SharePoint 에서 `FinOps_Entities` 에 행을 추가 · 수정한다.
2. 새 법인이면 Setup 을 다시 실행한다 — 앱의 Setup 탭이나 `npm run collect -- --setup`. 새 법인의 두 리스트가 만들어진다(멱등).

다음 수집부터 그 도메인 · 주소의 사용자가 그 법인 리스트에 들어간다. 수집기 코드는 고치지 않는다.

### 첫 배포 뒤 확인할 것

- [ ] **P3 비용의 미터 분류** — 비용은 `MeterCategory = Microsoft Copilot Studio` 만 센다(아래 §값의 출처). P3 충당 · 미사용 행도 이 분류로 나오는지 첫 `--dry-run` 의 `costQuery` 표본에서 확인한다.
- [ ] **Azure 청구 하루 지연 (첫 월말)** — 다음 달 1일 수집에서 전달 말일 사용분이 전달 비용에 들어갔는지, P3 미사용 행도 하루 밀리는지 본다(아래 "Azure 청구 지연"). 다르면 `BILLING_LAG_DAYS` 를 고친다.
- [ ] **`--reservation-pattern`** 기본값(`copilot`)이 실제 예약 SKU · 이름과 맞는지 `Reservations` 단계로 확인한다.

## 사용자 → 정책

사용량 API 는 정책을 알려 주지 않는다. 그래서 수집기가 **사용한 날마다 그날의 정책**을 다음 순서로 계산한다 (`collector/transform.ts` `assignPolicies` · `policyOnDay`).

1. `spendingPolicies` 를 읽는다.
2. `selectedGroupsSpendingPolicy` 정책마다 `assignedGroups` 를 읽고, 그룹의 **전이 사용자 구성원**을 모은다. 호출은 `GET /v1.0/groups/{id}/transitiveMembers/microsoft.graph.user?$select=id,mail,userPrincipalName&$top=999` 이고 (메일 · UPN 은 구성원의 법인 → `ConfiguredUsers`) `@odata.nextLink` 로 페이징한다.
3. `allUsersSpendingPolicy` 만 **모든 사용자** 정책으로 본다. 디렉터리의 모든 사용자(그룹 정책 구성원 포함)가 이 정책의 후보다. 그 밖의 `@odata.type`(리소스 기반 정책 — 예: Default 환경의 Copilot Studio 워크플로 — 처럼 사용자가 아니라 환경 · 에이전트에 붙는 정책, 또는 형식이 없는 정책)은 **사용자 배정 후보와 정책 행에서 뺀다**. 뺀 정책은 `Policies` 단계 note 에 `N policy(ies) excluded from user assignment … : 이름 [형식]` 으로 남고, 그 정책의 청구 계정은 `PolicyBilling` 단계 note 로만 알린다(못 맞춘 계정과 같게 `id` 없음).
4. **사용한 날(UTC)마다** 그날이 끝날 때까지 아직 만들지 않은 정책(`createdDateTime` ≥ 다음 날 00:00Z)은 후보에서 뺀다. 남은 후보(사용자가 지금 속한 그룹 정책 + 모든 사용자 정책)가 여럿이면 [Microsoft 규칙](https://learn.microsoft.com/en-us/copilot/implement/usage-based-billing-manage-copilot-credits)("Users in multiple policies")대로 하나를 고른다. 그룹 정책과 모든 사용자 정책을 같은 기준으로 비교한다. 활성 정책 2개 이상에 걸린 사용자 수는 로그(`Policies` 단계)에 남긴다.
   1. 활성(enabled/active) — 비활성 정책은 적용되지 않으므로 뒤로 보낸다 (수집기 규칙)
   2. 1인당 한도(`perUserLimit`)가 높은 것. 1인당 한도가 없으면(무제한) 정책 한도(`periodLimit`)를 1인당 값으로 쓰고, 둘 다 무제한이면 가장 높다
   3. 정책 한도(`periodLimit`)가 큰 것 (무제한이 가장 크다)
   4. 최근에 만든 것(`createdDateTime`). 생성일이 없으면 뒤
   5. id (마지막 기준 — 결과를 고정한다)

   고른 정책 하나가 그대로 적용되고, 다른 정책의 설정은 합치지 않는다. `createdDateTime` 은 순서를 정할 때만 쓰고 행에는 쓰지 않는다. 행에는 `PolicyLimit` = `periodLimit`, `PolicyPerUserLimit` = `perUserLimit` (없으면 비움 = 1인당 한도 없음)을 쓴다.

   예 (픽스처): `ENT05 Cowork Policy` 는 11-13 05:05Z 에 만들었다. User1 은 `Power User Policy` 와 `ENT05 Cowork Policy` 그룹에 모두 있다. 한도가 같아 최근에 만든 ENT05 Cowork 가 이기지만, 11-12 에는 ENT05 Cowork 가 아직 없었으므로 11-12 사용분은 Power User 다.
5. **정책을 만든 날의 사용분** — 사용량이 하루 단위라 만든 시각 전후로 나눌 수 없다. 만든 정책을 포함해 4번 규칙으로 고르고(그날 전체가 새 정책), 리포트에 `! warn` `<날>: N user(s) (법인) used credits on the day policy '<이름>' was created …(check the bill)` 을 남긴다. 그날 일부는 이전 정책으로 청구됐을 수 있다.

> **서비스 구분** — Microsoft 는 서비스별로 정책을 고르지만, 사용량 API 는 사용자별 합계만 준다. 그래서 수집기는 서비스를 나누지 않고 사용자마다 정책 하나를 고른다.
>
> **`userBalances/{userId}`** — 사용자에게 실제로 적용된 정책을 한 명씩 조회할 수 있지만, 전체 목록을 한 번에 조회할 수 없어 쓰지 않는다.
>
> **그룹 소속 이력은 없다** — Graph 는 그룹 구성원의 과거 이력을 주지 않는다. 그래서 그룹 구성원은 수집 시점 값으로 보고, 대신 한 번 기록한 날은 바꾸지 않는다(아래 "ERD 2 쓰기 규칙"). 매일 수집하면 사용자가 그룹을 옮긴 날의 오차는 하루 이내다.

`MemberCount` 는 이렇게 센다:

| 정책 | MemberCount |
| --- | --- |
| 그룹 정책 | 할당된 그룹들의 서로 다른 전이 사용자 구성원 수 |
| 모든 사용자 정책 | 디렉터리 사용자 중 지금(수집 시점) 이 정책으로 판정되는 사람 수 |

`PolicyName` · `PolicyStatus` · `PolicyLimit`(비면 무제한) · `MemberCount` 는 그 정책의 **현재 값**이다. 이번 실행이 쓰는 그 정책의 모든 행에 들어간다. 앱은 정책별로 Modified 가 가장 최근인 행의 값을 읽는다.

## ERD 2 쓰기 규칙

- **크레딧은 그날의 정책 행으로 간다** (위 "사용자 → 정책" 4번). 사용자의 정책이 달 중간에 바뀌면 새 RowKey 의 행이 생긴다. 이전 정책의 행은 그대로 둔다.
- **한 번 기록한 날은 그 행에 남는다.** 기존 행에 이미 들어 있는 날은 나중 실행에서 정책이 달라 보여도(그룹을 옮김 등) 그 행에서 값만 바꾼다.
  - **예외 — 그날 없던 정책**: 기존 행의 정책이 그날 끝까지 만들어지지 않았으면(`createdDateTime` ≥ 다음 날 00:00Z) 그날을 4번 규칙으로 다시 고른 정책 행으로 **옮기고** 원래 행에서 지운다(없으면 새 행). 수집 창 밖의 날이어도 수집 창에 걸린 달의 기존 행이면 옮긴다. 이전 수집기가 수집 시점 정책을 수집 창의 모든 날에 붙인 행(예: 11-12 사용분이 11-13 에 만든 정책 행에 들어감)이 다음 보통 수집 한 번으로 고쳐진다.
  - 지금 정책 목록에 있는 정책의 행만 본다. `none` 행 · 지운 정책의 행 · 법인을 모르는 사용자의 행은 그대로 둔다.
- **같은 날을 다시 수집하면 그날 값만 덮어쓴다.** 수집기는 그 법인 · 그 달의 기존 행을 `Month eq 'YYYY-MM'` 로 한 번에 읽는다(페이징). 행을 합치는 방식은 다음과 같다:
  - 다른 날의 값은 그대로 둔다.
  - 이번에 수집한 날은 새 값으로 바꾼다. 그날 값이 이미 들어 있는 행(이전 정책의 행일 수 있음)은 그 행에서 바꾼다.
  - 다시 수집한 날의 사용량이 0 이면 그날 키를 지운다. 0 을 쓰지 않는다.
- **API 실패는 오류다.** 실패한 날 · 달 · 법인 비용은 행에 넣지 않는다. SharePoint 의 기존 값이 그대로 남고, 실패는 `steps[].error` 와 종료 코드 2 로 알린다. 아직 집계되지 않은 날(빈 응답)은 "값 없음"으로 보고 기존 값을 유지한다.
- **법인 월 값은 행마다 반복**한다. 다음 값이 그 법인 · 그 달의 행 중 이번 실행이 쓰는 모든 행과 `YYYY-MM|corp` 행에 같은 값으로 들어간다:
  - `SubscriptionName` · `P3Tier` · `P3Expiry` · `UnitPrice`
  - `P3CoveredCost` · `P3UnusedCost` · `PaygCost` · `P3Utilization`

  앱은 이 값들을 더하지 않고, 그 달에서 Modified 가 가장 최근인 행의 값을 읽는다. 구독이 없는 법인은 비용 열을 비워 둔다(0 이 아니라 "해당 없음"). P3 예약이 없으면 `P3Tier = 0`(없음)이다.
- **바뀐 값만 쓴다.** 바뀐 행은 PATCH, 새 행은 POST 로 쓴다. Graph `$batch` 로 20건씩 묶고 429/503/504 는 재시도한다. 같은 실행을 두 번 하면 두 번째는 `0 updated` 다.
- **리스트가 없으면** 그 리스트만 실패로 보고하고 "run Setup first" 를 안내한다. 다른 리스트는 계속 쓴다.
- 시간은 모두 UTC, 금액은 USD.

### 값의 출처

| 열 | 출처 |
| --- | --- |
| `DailyCredits`, `UserName` | `userUsageRecords` (완료된 UTC 하루, `consumedQuantity`) · 사용자 `displayName` |
| `PolicyName` · `PolicyStatus` · `PolicyLimit` · `MemberCount` | `spendingPolicies` (`periodLimit`) · `assignedGroups` · `transitiveMembers` |
| `SubscriptionName` | `FinOps_Entities.SubscriptionIds` 에 있는 그 법인 Azure 구독의 이름 |
| `P3CoveredCost` · `P3UnusedCost` · `PaygCost` | Cost Management `AmortizedCost`, **일별(`Daily`)** · `PricingModel` × `ChargeType` × `UsageDate`: Reservation/Usage = 충당, Reservation/UnusedReservation = 미사용, OnDemand = PAYG. 기간은 `UsageDate` 기준 그 달 2일 ~ 다음 달 1일(오늘로 상한, 아래 "Azure 청구 지연"). 조건 `MeterCategory In ['Microsoft Copilot Studio']` 로 **Copilot 크레딧만** 센다 — 같은 구독의 다른 Azure 비용(보안 · 저장소 등)은 뺀다. Cowork · Copilot Studio · Work IQ API 사용분은 모두 이 이름으로 청구된다([Microsoft Learn](https://learn.microsoft.com/en-us/copilot/implement/usage-based-billing-compare-dashboard-views)). 합계는 `CostUSD`(USD, 저장 금액)와 `Cost`(청구 통화)를 같이 묻는다 |
| `BillingCurrency` · `BillingEurPerUsd` (법인 요약 행) | 위 Costs 응답의 `Currency` 열 · EUR 청구면 그 달 `Cost` 합 ÷ `CostUSD` 합 = Azure 청구 환율 (1 USD = ? EUR). USD 청구면 환율은 비운다. 앱은 손으로 정한 환율(`FinOps_Inputs_<코드>.EurPerUsd`)이 있으면 그것을 먼저 쓴다 ([스키마 §7.2](sharepoint-list-schema.md)) |
| `BilledThrough` (법인 요약 행) | 위 비용 쿼리의 가장 늦은 `UsageDate` − 지연일 = 비용에 반영된 마지막 사용일. 구독이 있고 비용을 읽은 법인만 |
| `PolicyBilling` (법인 요약 행) | 같은 비용 쿼리를 `ResourceId` 로 묶은 결과(…`/providers/microsoft.powerplatform/accounts/<정책>`) + `spendingPolicies` + 정책 구성원의 법인. JSON, 금액 없음 |
| `P3Tier` · `P3Expiry` | 패턴(`--reservation-pattern`, 기본 `copilot`)에 맞는 P3 예약. Tier 는 `src/config/p3Tiers.ts` `detectTier` (SKU 이름의 `TierN`, 없으면 예약 수량 = CCCU 수). 그 달에 활성인 예약 중 늦게 끝나는 것 |
| `P3Utilization` (%) | `reservationSummaries` (월, 예약 수량 가중 평균) |
| `UnitPrice` | 소매가 미터 `Pay As You Go Copilot Credit` (크레딧당 USD, 모든 법인 같은 값) |

ERD 2 에 열이 없어서 빼는 것:

- 그룹별 사용량 (`groupUsageRecords`)
- 그룹 인원 `$count`
- P3 구매 거래 (`reservationTransactions`, 청구 계정 ID)
- `FinOps_Common`
- 법인으로 나눌 수 없는 테넌트 전체 값 (Cowork 서비스 하루 합계 · 자금원별 사용량 · 선불 크레딧 잔액)
- 행 종류(`RecordType`)
- 보기 권한 등록(`--register-viewer`)

### Azure 청구 지연 · 다른 법인 정책 (경고만)

테스트 테넌트에서 읽기 전용으로 확인한 사실이 근거다:

- **Azure 는 Copilot 사용을 다음 날 날짜(`UsageDate` = 사용일 + 1)로 청구한다.** 금액은 크레딧 × $0.01 로 센트까지 맞았다 (예: 사용 11-12 1,452.915 크레딧 → `UsageDate` 11-13 $14.529).
- **비용 행의 `ResourceId` 에 청구한 정책이 찍힌다**: `/subscriptions/{구독}/resourcegroups/<리소스 그룹>/providers/microsoft.powerplatform/accounts/{정책}`. `{정책}` 은 오래된 정책은 소문자 표시 이름(`power user policy`), 새 정책은 정책 GUID 다. Graph `spendingPolicies` 에는 청구 구독 필드가 없어서, 정책이 어느 법인 구독으로 청구되는지는 이 값으로만 안다.
- 청구는 **사용 순간의 정책** 기준이다. 정책이 바뀐 날의 사용분은 두 정책으로 나뉘어 청구된다.

수집기가 하는 일 (`collector/transform.ts` 순수 함수, 지연 일수는 `src/domain/dates.ts` `BILLING_LAG_DAYS = 1` 하나):

| 하는 일 | 함수 |
| --- | --- |
| 월 비용 기간 = `UsageDate` 그 달 2일 ~ 다음 달 1일(오늘로 상한). 10-31 사용분(`UsageDate` 11-01)은 10월 비용 | `costPeriod` · `costSplit` (`BillingMonth` 열이 없으면 `UsageDate − 지연일`의 달) |
| 비용에 반영된 마지막 사용일 → `BilledThrough`, 리포트 note `Azure has billed usage through …` | `lastBilledDay` |
| `ResourceId` → (구독, 정책) → 정책 ID. GUID 는 ID 로, 이름은 같은 이름의 정책이 **하나뿐일 때만** 맞춘다. 못 맞춘 계정은 note 로 알린다 | `parsePolicyResource` · `matchPolicy` · `policyCharges` · `policyBillingEntries` |
| 정책을 청구한 구독의 법인 ≠ 그 정책을 쓴 사용자의 법인 → 경고(`! warn`). ① 다른 법인 사용자만 쓴 경우 "was used by", ② 여러 법인이 함께 쓴 경우 "is also used by" | `policyWarnings` (쓰기 계획 `planWrites` 에서 옮긴 날까지 반영해 낸다) |
| 정책을 만든 날에 그 정책으로 고른 사용분 → 경고(`! warn` "… was created … (check the bill)") | `planWrites` · `createdOn` |

- **금액은 옮기지 않는다.** 경고 · 화면 안내만 한다.
- `PolicyBilling` 의 사용 법인(`usedBy`)은 **날짜별 정책**(위 "사용자 → 정책" 4번) 기준이다: 수집한 날 + 이번 실행에서 다른 정책 행으로 옮긴 날(수집 창 밖 포함)의 사용자 법인. 기존 값과 합친다(`src/data/policyBilling.ts` `mergePolicyBilling`). 청구 법인 · 이름은 이번 값으로 바꾼다.
- **청구 법인 행에만** `credits` = 다른 법인 사용자가 그 정책으로 쓴 크레딧(그 달 1일 ~ 그 법인의 `BilledThrough`, 사용자 행 합). 청구 법인이 하나인 정책만 적는다. 다른 법인 리스트를 읽을 수 없는 법인 범위 사용자도 "이 비용에 든 다른 법인 사용분"과 단가를 보게 하려는 값이다 (`withOtherCorpCredits` in `sink.ts` `planWrites`).
- 사용자 정책이 아닌 정책(리소스 기반 등)의 청구 계정은 `PolicyBilling` 에 `id` 없이 남고 note `N billed account(s) belong to a policy excluded from user assignment` 로 알린다.
- `PolicyBilling` 단계는 `Costs` 와 같은 쿼리를 `ResourceId` 로 한 번 더 부른다 (Cost Management 호출이 법인 × 월마다 1회 늘어난다).
- **[ ] 첫 월말에 실제 확인**: 전달 말일 사용분이 `UsageDate` 다음 달 1일로 들어와 전달 비용에 잡히는지, P3 미사용(`UnusedReservation`) 행도 하루 밀리는지. 다르면 `BILLING_LAG_DAYS` · `costSplit` 을 고친다.

앱 (`src/domain/billing.ts` · `chargeback.ts`, Chargeback 탭):

- `BilledThrough` 뒤의 사용분은 0 / $0 이 아니라 **Pending billing** 으로 보인다. 다음 수집에서 채워진다.
- 자기 구독 청구가 전혀 없는 사용분은 **Not on this bill**, 다른 법인 구독으로 청구된 정책은 법인 카드와 상단에 경고로 보인다.
- **단가(effective · average per billed credit · PAYG @)의 분모 = 그 구독이 실제로 청구한 크레딧**: 이 법인 사용 − 청구 대기 − 다른 법인 구독으로 청구된 사용분 + 다른 법인 사용자가 이 구독으로 쓴 사용분. 크레딧 수(Credits used)는 이 법인 사용자가 쓴 크레딧 그대로 두고, 차이는 카드 부제(예: "787.06 billed to ENT08 — not in this cost" · "incl. 787.06 used by ENT05")와 상단 KPI 에 보인다. 여러 법인을 함께 보면 서로 오간 크레딧은 지워진다(이중으로 빼지 않는다). 다른 법인 사용분 크레딧을 알 수 없으면(그 법인 리스트를 못 읽고 `credits` 도 없음) 단가를 "—" 로 둔다. Consumption 탭의 P3 · PAYG 분해(월별 · 주별 그래프 막대)는 이 법인 사용자 사용분 기준 세 칸이다: P3 · 자기 법인 구독 PAYG · "Wrong subscription"(이 법인 사용자가 썼지만 다른 법인 구독이 청구한 크레딧, 청구한 법인별 — 그 구독에서 P3 로 처리됐을 수도 있어 PAYG 라 하지 않는다) — 비용 값이 없거나 청구 대기인 사용분은 "P3 or PAYG unknown" 으로 남긴다. 주별 막대는 Azure 비용이 월 값뿐이라 **추정**이다: 그 주의 크레딧을 그 달의 분해 비율로 안분한다(두 달에 걸친 주는 날짜 범위를 달별로 나눠 각 달의 비율을 쓴다). 한 달 안의 주를 합치면 월별 분해와 같다. 3번 카드는 "P3 credits used"(P3 가 충당한 크레딧 ÷ 그 달 P3 크레딧)다. 청구한 구독은 다른 법인 사용분을 자기 PAYG 에서 먼저, 남으면 P3 에서 뺀다. 정책 하나의 청구 법인이 둘 이상이면 합계와 법인 이름만, 크레딧을 모르는 부분은 그래프 막대에서 "P3 or PAYG unknown" 에 들어간다.
- 공동 P3 비교(Chargeback 의 "vs one shared P3" 카드 · 월별 이력의 공동 P3 열 · CSV 열)는 화면에서 뺐다.
- 화면 위에 "실시간이 아님 — 하루 한 번 수집, Azure 청구는 하루 늦음, 마지막 수집 시각"을 안내한다. 옛 수집기 데이터(`BilledThrough` 없음)는 어제 − 지연일로 본다.
- 새 열 `BilledThrough` · `PolicyBilling` 은 Setup 을 다시 실행해야 리스트에 생긴다 (멱등).

## 조직 전체 `FinOps_AllOrg` (본사 전용)

열과 행 규칙은 [스키마 문서](sharepoint-list-schema.md) 에 있다. 수집기는 법인 리스트를 모두 쓴 뒤 마지막에 이 리스트를 쓴다 (`writeResult` → `region.ts` `writeRegion`). 이 리스트를 읽을 수 있는 사용자가 앱에서 본사(HQ) 사용자로 보인다 — 권한으로 정하고, 코드에 고정된 본사 도메인은 없다.

- **법인 행** `YYYY-MM|<법인>` 은 그 법인 리스트의 **쓰기 뒤 상태**(이번에 읽은 기존 행 + 이번 쓰기, `applyOps`)에서 수집 범위의 달(`--months`)마다 계산한다. 최근 `--days` 일만 다시 받아도 앞선 날의 값이 들어간다. 일별 합 · 크레딧 > 0 인 사용자 수 · 월 값 8개(가장 최근 `Modified` 행의 값).
- **조직 합계 행** `YYYY-MM|ALL` 은 그 달 `FinOps_AllOrg` 법인 행의 최종 상태(새로 계산한 행 + 남긴 행)의 합이다: 일별 크레딧 · 사용자 수 · `P3CoveredCost` · `P3UnusedCost` · `PaygCost`. `UnitPrice` 는 모든 법인이 같을 때만, 나머지 월 값은 비운다.
- **건너뛰기**: 법인 리스트를 읽지 못했거나 쓰기가 하나라도 실패한 법인은 그 법인의 `FinOps_AllOrg` 행을 그대로 두고 경고(`! note`)로 알린다. 실패로 세지 않는다 (그 법인 리스트의 실패는 이미 보고된다). 합계 행은 남긴 행을 포함해 다시 계산한다.
- `UnitPrice` 가 법인마다 다르면 합계 행의 `UnitPrice` 를 비우고 경고한다.
- **멱등**: 합계는 소수 6자리로 반올림하고 바뀐 열만 쓴다. 같은 데이터로 다시 실행하면 `FinOps_AllOrg` 도 `0 created · 0 updated` 다.
- `FinOps_AllOrg` 가 없으면 그 리스트만 실패로 보고하고 "run Setup first" 를 안내한다.
- `--dry-run` 은 `FinOps_AllOrg.json` 도 남긴다 (SharePoint 를 읽지 않으므로 이번 수집 행만으로 계산한 값).
- `FinOps_Inputs_AllOrg` 는 쓰지 않는다 (본사가 앱에서 입력).

## 실행 방법

| 명령 | 하는 일 | 필요한 것 |
| --- | --- | --- |
| `npm run collect` | **계획만** 출력한다(네트워크 · 로그인 없음): 기간, API 호출 목록, 권한, 리스트별 행 수(픽스처 기준 — 예시 법인) | 없음 |
| `npm run collect -- --setup` | **사이트 · 리스트(법인 수 × 2 + 3) · 열 · 인덱스를 만든다**(행은 넣지 않는다). 앱의 Setup 탭과 같은 코드다. 법인은 `--entities` 나 사이트의 `FinOps_Entities` 에서 읽는다. `--check-only` 면 읽기만 한다 | SharePoint `AllSites.Manage` (관리자 동의) |
| `npm run collect -- --dry-run` | 읽기 API 를 호출하고, 쓸 행을 `collector/out/<시각>/FinOps_*.json` 에 저장한다. **SharePoint 쓰기 없음** | Graph · Azure 토큰 |
| `npm run collect -- --execute` | 읽기 API 를 호출하고, `FinOps_<법인>` 의 기존 행과 합쳐 쓴 뒤 `FinOps_AllOrg` 를 다시 계산한다 | + SharePoint 쓰기 권한 |

옵션:

| 옵션 | 뜻 |
| --- | --- |
| `--site-url` | 사이트 주소 `https://<tenant>.sharepoint.com/sites/<site>`. 환경 변수 `FINOPS_SITE_URL` 로 줘도 된다. 기본값은 없다 |
| `--entities <file.json>` | 사이트의 `FinOps_Entities` 대신 쓸 법인 표 |
| `--date YYYY-MM-DD` | 기준일. 기본 오늘(UTC) |
| `--days N` | 다시 받을 최근 완료 일수. 기본 2 |
| `--months N` | 월 값을 다시 받을 월 수(이번 달 포함). 기본 2 |
| `--reservation-pattern <정규식>` · `--all-reservations` | P3 예약 식별 |
| `--no-azure` | 구독 · 비용 · P3 단계를 건너뛴다. 그 값들은 기존 값을 유지한다 |
| `--same-day-end` | 사용량 보고서를 `endDate = startDate` 로 요청한다 |
| `--tenant` · `--client-id` · `--consent-all` · `--no-token-cache` · `--logout` | 로그인 |
| `--out` | `--dry-run` 결과를 저장할 폴더 |

전체 목록은 `node collector/run.ts --help` 로 본다. 없어진 옵션: `--only` · `--no-group-usage` · `--billing-account-id` · `--register-viewer` · `--skip-collect` · `--backfill-months`(주면 종료 코드 1).

종료 코드:

| 코드 | 뜻 |
| --- | --- |
| 0 | 성공 |
| 1 | 설정 · 인증 오류 (사이트 주소 없음, `FinOps_Entities` 에 쓸 수 있는 법인이 없음 등) |
| 2 | 일부 단계 또는 쓰기 실패. 성공한 부분은 이미 적재되어 있다 |

다시 실행해도 안전하다.

### 단계

| 단계 | 하는 일 |
| --- | --- |
| `Directory` | 사용자 · 메일(UPN) → 법인 (개별 주소 → 도메인) |
| `Policies` | 정책 · 그룹 · 전이 구성원 |
| `UserUsage` | 하루 단위 |
| `RetailPrice` | 크레딧 단가 |
| `Subscriptions` | 법인 구독 (`SubscriptionIds`) |
| `Costs` | 법인 구독 × 월 (일별 · `UsageDate` 하루 밀린 기간) → 비용 · `BilledThrough` |
| `PolicyBilling` | 법인 구독 × 월, `ResourceId` 별 → 정책을 청구한 법인 · 다른 법인 정책 경고 |
| `Reservations` | P3 예약 |
| `ReservationSummaries` | P3 사용률 |

한 단계가 실패해도 나머지 단계는 계속한다. 의존하는 단계는 건너뛰고 사유를 남긴다. 예를 들어 `Directory` · `Policies` 가 실패하면 사용자 행을 만들지 않는다(법인 · 정책을 모르는 행을 쓰지 않는다).

- **완료된 UTC 하루만** 받는다. 요청은 `startDate=D&endDate=D+1` 이다(끝 날짜는 배타).
  - API 가 이 형식을 400 으로 거절하면 `endDate=D` 로 한 번 더 시도하고, 성공한 형식을 기억한다.
  - 기준일이 1일이면 전달 말일까지 받는다.
- **재수집 범위**:
  - 하루 값은 최근 `--days` 일을 다시 받는다(늦게 들어오는 데이터 보정).
  - 월 값은 `--months` 개월을 다시 받는다.
  - 행은 지우지 않는다.
- **첫 실행도 같은 범위**다. 리스트가 비어 있어도 과거 몇 개월을 한꺼번에 받는 최초 적재(백필)는 하지 않는다. 기본값이면 어제까지 이틀과 이번 · 지난 달만 쓴다. 더 넓게 받으려면 `--days` · `--months` 를 늘린다.

## 인증 방식

수집기가 쓰는 Copilot 비용 API(사용자 사용량 · 지출 정책 · 정책 그룹)는 **위임(사용자) 권한만** 지원한다. 그래서 수집기는 **FinOps 읽기 권한이 있는 사용자가 로그인한 토큰**으로 실행한다.

토큰을 주는 방법(택1):

1. **환경 변수**: `GRAPH_ACCESS_TOKEN`(Graph) · `ARM_ACCESS_TOKEN`(Azure). SharePoint 를 다른 계정으로 쓰려면 `SP_GRAPH_ACCESS_TOKEN` 을 쓴다.
2. **디바이스 코드 로그인(권장)**: 자기 테넌트의 **자체 Entra 앱 등록**으로 로그인한다.
   - 명령: `npm run collect -- --dry-run --tenant <테넌트 ID> --client-id <앱 등록 ID>`. 환경 변수 `COLLECTOR_TENANT` · `COLLECTOR_CLIENT_ID` 로 줘도 된다.
   - 화면에 나온 코드를 `https://microsoft.com/devicelogin` 에 입력한다.
   - **로그인은 한 번만** 하면 된다. refresh token 을 Windows DPAPI(현재 사용자 · 이 PC)로 암호화해 `~/.finops-collector/<client id>.login` 에 저장하고, 이후 실행은 재로그인 없이 갱신한다. 잊게 하려면 `--logout`, 저장하지 않으려면 `--no-token-cache` 를 쓴다.
   - 디바이스 코드 로그인은 한 번에 **리소스 하나**의 범위만 받는다(AADSTS28000). 그래서 Graph 로 로그인하고, Azure · SharePoint 토큰은 refresh 로 따로 받는다.

### Entra 앱 등록 (한 번, 관리자)

1. 단일 테넌트로 새 앱을 등록하고 **공용 클라이언트 흐름 허용 = 예** 로 둔다.
2. 아래 **위임** 권한을 추가하고 **관리자 동의**를 준다. `--setup` 에만 SharePoint `AllSites.Manage` 가 더 필요하다.
3. 수집을 실행할 사용자에게 아래 표의 역할을 준다.

> ⚠️ **`az ad app permission admin-consent` 를 쓰지 말 것.** 이 명령은 기존 동의를 지운다(AADSTS65001).
>
> 동의를 추가할 때는 다음 중 하나를 쓴다:
> - Entra 포털의 "관리자 동의 부여"
> - `POST /v1.0/oauth2PermissionGrants`

| 리소스 | 범위 (위임) | 용도 |
| --- | --- | --- |
| Microsoft Graph | `CopilotCostManagement-UserData.Read.All` | 사용자별 하루 크레딧 |
| 〃 | `CopilotCostManagement-Policy.Read.All` · `-Assignment.Read.All` | 지출 정책 · 정책에 할당된 그룹 |
| 〃 | `User.Read.All` | 사용자 `id` · `displayName` · `mail` · `userPrincipalName`(법인 판정) · `department`(`Department` 열). `department` 는 기본 프로필 밖이라 `User.ReadBasic.All` 로는 오류 없이 `null` 이 온다 — 그래서 `User.Read.All` 을 요청한다. 위임 권한이고 **관리자 동의가 필요하다** ([권한 참조](https://learn.microsoft.com/en-us/graph/permissions-reference#userreadall) · [List users](https://learn.microsoft.com/en-us/graph/api/user-list?view=graph-rest-1.0)). 법인별 사용자 수(`ConfiguredUsers`)의 `endswith` · `$count` 고급 쿼리도 이 권한으로 부른다 |
| 〃 | `GroupMember.Read.All` | 그룹 전이 구성원(사용자 → 정책) |
| 〃 | `Sites.ReadWrite.All` | 리스트 행 읽기 · 쓰기(Graph, `FinOps_Entities` 읽기 포함) |
| SharePoint | `AllSites.Manage` | `--setup`: 사이트 · 리스트 · 열 · 인덱스 |
| Azure Resource Manager | `user_impersonation` | 구독 · 비용 · 예약 읽기 |

| API | 필요한 역할 |
| --- | --- |
| Copilot 비용 API (`/beta/copilot/costManagement/…`) | Billing Administrator · Global Reader · AI Administrator 중 하나 |
| `GET /subscriptions` · `POST …/Microsoft.CostManagement/query` | 각 법인 구독의 **Reader** · **Cost Management Reader** |
| `…/Microsoft.Capacity/reservations` · `…/reservationSummaries` | `/providers/Microsoft.Capacity` 범위의 **Reservations Reader** |
| `prices.azure.com` | 없음 (공개 API) |
| SharePoint 리스트 쓰기 | 사이트 **구성원(편집)** 이상 |

## 실행 순서

```powershell
$T = '<테넌트 ID>'
$C = '<수집기 앱 등록 client id>'
$S = 'https://<tenant>.sharepoint.com/sites/<site>'

# 1) 계획 확인 (로그인 없음, 예시 법인)
npm run collect

# 2) 법인 표 준비 — 앱 Setup 탭에서 FinOps_Entities 를 편집하거나, JSON 파일로 --entities 를 준다
# 3) 사이트 · 리스트(법인 수 × 2 + 3) · 열 · 인덱스 만들기 (행 없음, 멱등)
npm run collect -- --setup --site-url $S --tenant $T --client-id $C

# 4) 읽기 확인 — 미분류 도메인 · 구독 표 · 실패 단계 확인
npm run collect -- --dry-run --site-url $S --tenant $T --client-id $C

# 5) 매일 (어제까지 이틀 + 이번/지난 달 보정) — 첫 실행도 같다. 다시 실행해도 안전
npm run collect -- --execute --site-url $S --tenant $T --client-id $C
```

첫 실행에만 디바이스 코드 로그인이 필요하다. 출력에 코드가 나오므로 파이프로 감싸지 말고 화면을 확인한다.

## 스케줄 제안

- **매일 06:00 UTC** `--execute` — 전날 UTC 데이터가 확정된 뒤다. 시간대에 맞게 조정한다.
- **매월 2일** `--months 3` — 월 마감을 보정한다.

위임 토큰은 사용자 로그인이 필요하다. 완전 무인으로 돌리려면 다음 중 하나가 필요하다:

- 전용 서비스 계정과 저장된 로그인
- 조직 정책에 맞춘 별도 설계 (예: Copilot Studio 워크플로 — [Office Script 문서](collector-office-script.md))

## 제한 · 주의

- Copilot 비용 API 는 `/beta` 라 바뀔 수 있다. 응답 모양이 바뀌면 `collector/transform.ts` 와 테스트 픽스처를 같이 고친다.
- Cost Management 쿼리는 호출 한도가 낮다. 429 는 `Retry-After` 를 따라 자동으로 재시도한다.
- `--reservation-pattern` 기본값(`copilot`)이 실제 SKU · 이름과 맞는지는 첫 `--dry-run` 의 `Reservations` 단계로 확인한다.

## 데모: 예시 데이터 넣기

Copilot 비용 API 나 Azure 구독이 없는 테스트 · 데모 사이트에서는 실제 수집이 안 된다. 화면을 확인하려면 리스트에 행이 있어야 하므로, 앱의 Setup 탭에 **Sample data (demo only)** 패널을 두었다. 앱 주소에 `?demo=1` 을 붙였을 때만 보인다(`demoMode`). 수집기 CLI 와 디바이스 코드 로그인이 필요 없다.

- 먼저 Setup 탭의 법인 표에서 **Use sample entities** 로 예시 법인(픽스처 코드)을 넣고 Run setup 을 실행한다.
- **Load sample data** — 수집기 파이프라인을 그대로 돌린다: `collect(createFixtureApi(today))` → `writeResult`. 기준일은 오늘(UTC), 범위는 지난 달 1일 ~ 어제의 모든 날, 월은 2개(지난 달 · 이번 달)다. 쓰기는 Setup 과 같은 앱의 SharePoint 커넥터로 한다(`src/data/sharepoint/connectorSink.ts` 의 `ConnectorListSink`). `FinOps_AllOrg`(법인 행 + `ALL` 합계)도 다시 계산한다. 합치기 규칙이 수집기와 같으므로 다시 눌러도 바뀌는 행이 없다(만들기 0 · 고치기 0).
- **Clear sample data** — 모든 `FinOps_<법인>` 리스트에서 예시 행만 지운 뒤, 남은 행으로 `FinOps_AllOrg` 를 다시 만든다. 다음 중 하나면 예시 행이다:
  1. 사용자 ID(RowKey 의 userId 또는 `UserId` 열)가 픽스처 사용자
  2. 정책 ID(RowKey 의 policyId, `policy:<id>` 행 포함)가 픽스처 정책
  3. 법인 월 요약 행 `<YYYY-MM>|corp` (모든 월)

  `FinOps_Inputs_<법인>` 은 읽지도 쓰지도 않는다.
- 두 버튼 모두 확인을 한 번 더 묻는다. 결과는 리스트별 표(Created · Updated · Unchanged · Failed, 지우기는 Deleted · Failed)와 오류로 보여 주고, 끝나면 앱 데이터를 다시 읽는다. 리스트나 열이 없으면 "Run Setup first" 가 나온다 — 먼저 Setup 을 실행한다.

> **운영 사이트에서는 쓰지 않는다.** 예시 데이터는 가짜 값이고, 지우기 규칙 3) 은 수집기가 쓴 법인 월 행까지 지운다.
