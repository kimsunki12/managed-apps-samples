# 법인별 SharePoint 리스트 스키마 설계서 — Copilot Cowork FinOps

> 리스트 수 = **법인 수 × 2 + 3** (`listCountFor`) — 법인마다 수집 데이터 `FinOps_<code>` · 입력 `FinOps_Inputs_<code>`, 그리고 전사(조직 전체) 리스트 3개 `FinOps_AllOrg` · `FinOps_Inputs_AllOrg` · `FinOps_Entities`. 법인은 코드에 고정하지 않는다 — 고객사가 `FinOps_Entities` 에 적은 법인이 곧 앱 · 수집기의 법인 목록이다 (§8).
> 법인 담당자는 자기 입력 리스트만 수정하고, 수집 데이터는 읽기만 한다.
> 코드의 단일 출처: `src/data/schema.ts` (앱 · Setup · 수집기 · 테스트가 같이 쓴다). 아래 열 표는 이 파일의 열 정의와 같다 — 열을 바꾸면 표도 같이 바꾼다.
> 표시: **기본** = 처음 설계에 있던 열 · **확장** = 화면 값을 담을 곳이 없어 덧붙인 열 · 행 패턴 (§7).

## 1. 구조 한눈에 보기

```mermaid
flowchart LR
  T[("FinOps_Entities<br/>법인 표 · 코드 · 이름 · 메일 도메인 · 구독")] -->|"법인 목록 · 판정 규칙"| A
  A["API<br/>Copilot 비용 · Graph · Azure"] -->|"수집기 collector/<br/>법인 판정 · 정책 배정 · 구독/P3/정가 부착"| B[("FinOps_&lt;code&gt; × 법인 수<br/>수집 데이터 · 읽기 전용")]
  M["법인 담당자"] -->|"예산 · 종량제 할인율 · P3 계획 · 이름 표시"| I[("FinOps_Inputs_&lt;code&gt; × 법인 수<br/>입력")]
  B -->|"SharePoint 커넥터 · 로그인 사용자 권한"| C["Managed Runtime 앱"]
  I --> C
  T --> C
  B -->|"수집기: 법인 리스트 최종 상태 → 월 × 법인 집계 + 전사 합계 행"| E[("FinOps_AllOrg<br/>전사 총괄 · 본사 전용")]
  H["본사 (HQ)"] -->|"전사 예산 · 공동 P3 계획"| J[("FinOps_Inputs_AllOrg<br/>전사 입력")]
  E --> C
  J --> C
  C -->|"필터 · 합계 · 단가 · 예산 사용률 · P3/PAYG 분해"| D["Consumption · Budgets · Chargeback"]
```

- **법인 표** `FinOps_Entities`: 1행 = 법인. `Title` = 법인 코드, 화면 이름 · 메일 도메인 · Azure 구독 ID (§8). 본사(사이트 소유자)가 앱 Setup 탭에서 편집하고, 앱 · 수집기는 실행할 때마다 읽는다.
- **수집 데이터** `FinOps_<code>`: 수집기만 쓴다. 1행 = 사용자 × 월 × 정책. 법인 담당자는 읽기만 한다.
- **입력** `FinOps_Inputs_<code>`: 법인 담당자가 자기 법인 리스트만 고친다. 1행 = 적용 시작 월. 수집기는 쓰지 않는다.
- 두 리스트는 같은 법인 코드로 연결된다: `FinOps_<code>` ↔ `FinOps_Inputs_<code>`.
- **전사 총괄** `FinOps_AllOrg` (**확장**, 본사 전용): 수집기가 법인 리스트를 다 쓴 뒤 쓴다. 1행 = 월 × 법인, 월마다 전사 합계 행(`YYYY-MM|ALL`) 1행 더 (§13).
- **전사 입력** `FinOps_Inputs_AllOrg` (**확장**): 본사가 앱에서 고친다. 전사 월 예산 · 공동 P3 계획. 종량제(PAYG) 할인율은 법인마다 다르므로 법인 입력에만 있다.
- 법인마다 Azure 구독이 따로 있다 → 법인 비용(구독 · P3 · PAYG)은 그 법인 리스트에 있고, 본사의 전사 합계는 법인 리스트에서 계산해 둔 `FinOps_AllOrg` 의 합계 행에서 읽는다 (§13). 테넌트 전체 값용 리스트는 두지 않는다 (§12).
- 앱은 API 를 직접 호출하지 않고 리스트만 읽는다. 필터 · 합계 · 단가 · 예산 사용률 · P3/PAYG 분해는 앱이 한다 (저장하지 않음).

## 2. 사이트 · 리스트 (법인 수 × 2 + 3)

| 구분 | 이름 | 개수 | 1행 | 쓰는 주체 | 출처 |
| --- | --- | --- | --- | --- | --- |
| 사이트 | `https://<tenant>.sharepoint.com/sites/<site>` (팀 사이트 `STS#3`) | 1 | — | Setup | — |
| 수집 데이터 | `FinOps_<code>` | 법인 수 | 사용자 × 월 × 정책 | 수집기 | 기본 |
| 입력 | `FinOps_Inputs_<code>` | 법인 수 | 적용 시작 월 | 법인 담당자 (앱) | 기본 |
| 전사 총괄 | `FinOps_AllOrg` | 1 | 월 × 법인 + 월마다 전사 합계 1행 | 수집기 | **확장** (§13) |
| 전사 입력 | `FinOps_Inputs_AllOrg` | 1 | 적용 시작 월 | 본사 (앱) | **확장** (§13) |
| 법인 표 | `FinOps_Entities` | 1 | 법인 | 본사 (앱 Setup 탭) | **확장** (§8) |

- 사이트 기본값은 없다 (`DEFAULT_SITE_URL` = 빈 값). 사이트는 Setup 화면(브라우저에 저장) · `?site=` 링크 · 빌드 설정 `VITE_FINOPS_SP_SITE` 로 정한다 (`src/data/siteConfig.ts`).
- 리스트 이름 · 순서는 `ALL_LIST_TITLES`: 수집 데이터 (법인 표 순서) → 입력 (같은 순서) → `FinOps_AllOrg` → `FinOps_Inputs_AllOrg` → `FinOps_Entities`. 법인 표가 바뀌면(`setEntities`) 이 목록도 다시 채워진다.
- 법인 코드 규칙: 영문 대문자로 시작하는 대문자 · 숫자 2~10자 (`/^[A-Z][A-Z0-9]{1,9}$/`, 예: `ENT1`). `ALL` · `ALLORG` · `EMEA` · `ENTITIES` · `INPUTS` 는 예약어라 쓸 수 없다 (리스트 이름 · 합계 행과 겹친다). 코드는 리스트 이름에 들어가므로 정한 뒤에는 바꾸지 않는다.

예 — 저장소의 테스트 픽스처 법인 18곳 (`collector/fixtures.ts`, 가짜 코드) → 18 × 2 + 3 = **39개**:

| # | 법인 코드 | 수집 데이터 | 입력 |
| --- | --- | --- | --- |
| 1 | ENT01 | `FinOps_ENT01` | `FinOps_Inputs_ENT01` |
| 2 | ENT03 | `FinOps_ENT03` | `FinOps_Inputs_ENT03` |
| 3 | ENT09 | `FinOps_ENT09` | `FinOps_Inputs_ENT09` |
| 4 | ENT04 | `FinOps_ENT04` | `FinOps_Inputs_ENT04` |
| 5 | ENT05 | `FinOps_ENT05` | `FinOps_Inputs_ENT05` |
| 6 | ENT08 | `FinOps_ENT08` | `FinOps_Inputs_ENT08` |
| 7 | ENT06 | `FinOps_ENT06` | `FinOps_Inputs_ENT06` |
| 8 | ENT16 | `FinOps_ENT16` | `FinOps_Inputs_ENT16` |
| 9 | ENT07 | `FinOps_ENT07` | `FinOps_Inputs_ENT07` |
| 10 | ENT10 | `FinOps_ENT10` | `FinOps_Inputs_ENT10` |
| 11 | ENT12 | `FinOps_ENT12` | `FinOps_Inputs_ENT12` |
| 12 | ENT11 | `FinOps_ENT11` | `FinOps_Inputs_ENT11` |
| 13 | ENT13 | `FinOps_ENT13` | `FinOps_Inputs_ENT13` |
| 14 | ENT14 | `FinOps_ENT14` | `FinOps_Inputs_ENT14` |
| 15 | ENT15 | `FinOps_ENT15` | `FinOps_Inputs_ENT15` |
| 16 | ENT17 | `FinOps_ENT17` | `FinOps_Inputs_ENT17` |
| 17 | ENT18 | `FinOps_ENT18` | `FinOps_Inputs_ENT18` |
| 18 | ENT02 | `FinOps_ENT02` | `FinOps_Inputs_ENT02` |

+ `FinOps_AllOrg` · `FinOps_Inputs_AllOrg` · `FinOps_Entities`. 법인이 2곳이면 2 × 2 + 3 = 7개다.

**이전 이름**: 이전 버전은 전사 리스트를 `FinOps_EMEA` · `FinOps_Inputs_EMEA` 로, 합계 행을 `YYYY-MM|EMEA` 로 만들었다. Setup 은 이 두 리스트의 이름만 `FinOps_AllOrg` · `FinOps_Inputs_AllOrg` 로 바꾸고(행은 그대로, `LEGACY_LIST_TITLES`), 같은 실행에서 `|EMEA` 합계 행의 RowKey · Title · Corp 를 `|ALL` 로 고친다 (`LEGACY_ORG_TOTAL`, setup.ts 에만 있다 — 앱 읽기 · 수집기 · Office Script 는 예전 이름을 모른다). 그래서 Setup 은 법인 코드 `EMEA` 를 받지 않는다. 그 밖에 이전 리스트는 지우지 않는다.

## 3. 설계 원칙

1. **법인별 리스트 2개**: 권한을 법인 단위로 나눈다 — 담당자는 자기 `FinOps_Inputs_<code>` 만 수정하고 수집 데이터는 읽기만 한다. 모든 수집 리스트의 열이 같고 (`USAGE_COLUMNS`), 모든 입력 리스트도 같다 (`INPUT_COLUMNS`).
2. **법인은 설정 값**: 법인 목록 · 메일 도메인 · 구독은 `FinOps_Entities` 에 둔다. 법인을 더하거나 빼도 코드를 고치거나 다시 배포하지 않는다 (§8).
3. **1행 = 사용자 × 월 × 정책**: 일별 값은 행을 늘리지 않고 `DailyCredits` JSON 안에 쌓는다 → 한 법인 한 달 행 수 ≈ 사용자 수 (+ 한 달 안에 정책을 옮긴 사람 · 사용량 0 정책).
4. **형식 통일**: `Month` = 텍스트 `YYYY-MM` · 시각 = UTC · 금액 = USD.
5. **저장 vs 계산**: 필터 · 합계 · 단가 · 예산 사용률 · P3/PAYG 분해는 앱이 한다 (§11).
6. **키와 인덱스**: 키 열(`FinOps_<code>`: `RowKey`, 입력: `Month`)은 인덱스 + 고유 → 수집기가 키로 업서트한다 (재수집 = 덮어쓰기, 중복 없음). 앱이 필터에 쓰는 `Month` 는 인덱스. 리스트당 인덱스는 2개 이하 (SharePoint 한도 20).
7. **SharePoint 기본 열**: `Title` 에는 키 값을 넣는다 (`FinOps_<code>`: `RowKey`, 입력: `Month`, `FinOps_Entities`: 법인 코드). `Modified` 는 "가장 최근 행"을 고르는 데 쓴다 (§5.3). 표에서는 생략.
8. **형식 세부**: 텍스트 최대 길이 · 숫자 소수 자릿수 · 필수 여부는 아래 표가 정답이다.
9. **확장은 최소로**: 화면에 필요한데 담을 곳이 없는 값만 덧붙였고 모두 **확장**으로 표시한다 (§7). 확장은 기본 열의 의미를 바꾸지 않는다.

## 4. `FinOps_<code>` — 수집 데이터 (법인마다 1개, 같은 스키마)

PK = `RowKey` (월 + 사용자 + 정책) · IDX = `Month`. 열 24개 (기본 16개 + 확장 `P3Utilization` · `BilledThrough` · `PolicyBilling` · `Department` · `PolicyPerUserLimit` · `ConfiguredUsers` · `BillingCurrency` · `BillingEurPerUsd`) + 기본 열 `Title`.

| 열 | 형식 | 소수 자릿수 | 인덱스 · 고유 | 필수 | 출처 | 설명 |
| --- | --- | --- | --- | --- | --- | --- |
| `RowKey` | Text (최대 255자) | — | 인덱스 · **고유** | 예 | 기본 | 행 키. `YYYY-MM\|userId\|policyId` (정책 없으면 none) · `YYYY-MM\|policy:policyId` (사용자 없는 정책) · `YYYY-MM\|corp` (법인 월 요약, 확장) |
| `Month` | Text (최대 7자) | — | 인덱스 | 예 | 기본 | 기준 월 YYYY-MM. 앱은 이 열로 한 달씩 읽는다 |
| `UserId` | Text (최대 40자) | — | — | — | 기본 | Entra 사용자 ID (GUID). 정책 행 · 요약 행은 비움 |
| `UserName` | Text (최대 255자) | — | — | — | 기본 | 사용자 표시 이름 (개인정보 — ShowUserNames=0 이면 화면에서 가림) |
| `DailyCredits` | Note (여러 줄 일반 텍스트) | — | — | — | 기본 | 일별 크레딧 JSON {"1":300,"2":500}. 쓴 날만 저장, 없는 날 = 0 |
| `PolicyName` | Text (최대 255자) | — | — | — | 기본 | 지출 정책 이름 (정책 없으면 비움) |
| `PolicyStatus` | Text (최대 30자) | — | — | — | 기본 | 지출 정책 상태 |
| `PolicyLimit` | Number | 0 | — | — | 기본 | 정책 월 한도(크레딧). 비어 있으면 무제한 |
| `MemberCount` | Number | 0 | — | — | 기본 | 정책 대상 인원 수 |
| `SubscriptionName` | Text (최대 100자) | — | — | — | 기본 | 법인 Azure 구독 이름 |
| `P3Tier` | Number | 0 | — | — | 기본 | P3 Tier 번호 (0 = 없음) |
| `P3Expiry` | Text (최대 10자) | — | — | — | 기본 | P3 만료일 YYYY-MM-DD |
| `UnitPrice` | Number | 6 → 자동 (SharePoint 는 0~5 만 지정) | — | — | 기본 | 크레딧당 정가 (USD) |
| `P3CoveredCost` | Number | 2 | — | — | 기본 | 월 P3 로 충당된 금액 (USD). 그 달 모든 행에 같은 값 — 합산 금지 |
| `P3UnusedCost` | Number | 2 | — | — | 기본 | 월 P3 미사용 금액 (USD). 그 달 모든 행에 같은 값 — 합산 금지 |
| `PaygCost` | Number | 2 | — | — | 기본 | 월 PAYG 금액 (USD). 그 달 모든 행에 같은 값 — 합산 금지 |
| `P3Utilization` | Number | 1 | — | — | **확장** | 월 P3 사용률(%). 그 달 모든 행에 같은 값 — 합산 금지 |
| `BilledThrough` | Text (최대 10자) | — | — | — | **확장** | 이 월 비용(P3 · PAYG)에 반영된 마지막 사용일 YYYY-MM-DD. Azure 는 하루 늦게 청구하므로 그 뒤 사용분은 청구 대기. **법인 요약 행(`YYYY-MM\|corp`)만** |
| `PolicyBilling` | Note (여러 줄 일반 텍스트) | — | — | — | **확장** | 정책별 청구 법인 · 사용 법인 JSON `{"policies":[{"account","id","name","to":[법인],"usedBy":[법인],"credits":{법인:크레딧}}]}` — 다른 법인 정책 경고 · 단가용, 금액 없음. `credits`(선택) = 다른 법인 사용자가 이 구독으로 쓴 크레딧. **법인 요약 행만** |
| `Department` | Text (최대 255자) | — | — | — | **확장** | 사용자 부서 (Entra ID `department`). **사용자 행만**. Entra ID 에 없으면 비움. 수집기가 그 사용자를 읽을 때마다 지금 값으로 바꾼다 |
| `PolicyPerUserLimit` | Number | 0 | — | — | **확장** | 정책 1인당 월 한도(크레딧, Graph `perUserLimit`). 비어 있으면 1인당 한도 없음. 정책 열 규칙(§5.3)을 따른다 |
| `ConfiguredUsers` | Number | 0 | — | — | **확장** | 이 법인 사용자 중 사용 중인(enabled) 지출 정책 대상인 사람 수 (§7.1). **법인 요약 행만**, 수집하는 달이 이번 달일 때 쓰고 지난달 값은 그대로 둔다 |
| `BillingCurrency` | Text (최대 10자) | — | — | — | **확장** | 그 달 Azure 청구 통화 (Cost Management 응답 `Currency`, 예: EUR). USD 청구면 비움. **법인 요약 행만** (§7.2) |
| `BillingEurPerUsd` | Number | 6 → 자동 | — | — | **확장** | 그 달 Azure 청구 환율 1 USD = ? EUR (= `Cost` ÷ `CostUSD`). EUR 청구일 때만, USD 청구면 비움. **법인 요약 행만** (§7.2) |
- `UnitPrice` 는 소수 6자리 값이다. SharePoint 숫자 열은 소수 자릿수를 0~5 만 지정할 수 있어 Setup 은 지정하지 않는다 (자동 — 값은 그대로 저장된다).
- `SubscriptionName` · `P3Tier` · `P3Expiry` · `UnitPrice` 는 수집기가 법인(구독) 단위 값을 행마다 붙인다.

## 5. 행 키 · 일별 크레딧 · 월 값 규칙

### 5.1 `RowKey` 패턴

| 패턴 | 행 | `DailyCredits` | 출처 |
| --- | --- | --- | --- |
| `YYYY-MM\|userId\|policyId` | 사용자 행. 정책이 없으면 policyId 자리에 `none` | 그 정책에서 쓴 날 | 기본 |
| `YYYY-MM\|policy:policyId` | 사용자 없는 정책 행 — 그 달 사용량 0 인 정책을 유지 | `{}` | 기본 |
| `YYYY-MM\|corp` | 법인 월 요약 행 — 사용자 · 정책 행이 없는 달에도 법인 월 값(구독 · P3 · 단가 · 월 비용)을 둘 자리 | `{}` | **확장** |

- 같은 키는 한 행이다: 재수집하면 덮어쓰고, 달이 바뀌면 새 행.
- 한 사용자 · 한 날에는 정책이 정확히 하나다 (실제 배정 정책 API 기준). 한 달 안에 정책을 옮기면 정책마다 1행 — 이전 정책 행은 그대로 두고 새 정책 행만 추가한다.
- 예: 11월 15일에 사용자 `u1` 이 정책 A → B 로 옮긴 경우 → 행 2개.

| `RowKey` | `DailyCredits` | 뜻 |
| --- | --- | --- |
| `2026-11\|u1\|polA` | `{"1":300,"2":500,"14":200}` | 정책 A 에서 쓴 날 (1 · 2 · 14일) |
| `2026-11\|u1\|polB` | `{"15":400,"16":600}` | 정책 B 에서 쓴 날 (15 · 16일) |

### 5.2 `DailyCredits` JSON

- 형식: `{"<일>":<크레딧>}` — 키 = 그 달의 일(1~31, 문자열), 값 = 그날 쓴 크레딧. 예: `{"1":300,"2":500}`.
- **쓴 날만 저장**한다. 키가 없는 날 = 사용 0. 사용자 없는 행은 `{}`.
- 읽을 때 1~31 이 아닌 키 · 0 이하 · 숫자가 아닌 값은 버린다 (`parseDaily`). 쓸 때는 날짜 순으로 정렬해 쓴다 (`stringifyDaily`).
- 여러 줄 일반 텍스트(Note, 서식 없음) 열이라 인덱스 · 필터 대상이 아니다. 기간 자르기는 앱이 키로 한다.
- **수집 규칙**: 매일 그날의 실제 배정 정책으로 (월 · 사용자 · 정책) 행의 오늘 칸을 추가한다. 이전 정책 행은 건드리지 않는다. 같은 날 재수집은 덮어쓴다 (중복 없음). 수집 실패는 에러로 처리하고 0 으로 쓰지 않는다.
- **프론트 규칙**: `Month` 로 행을 읽고 `DailyCredits` 의 키로 기간을 자르고 합산한다. Active users = 기간 안에 키가 있는 사용자 수. 안 쓴 날 = 사용 0.

### 5.3 월 값 — 반복 저장 · 합산 금지 · 가장 최근 `Modified`

- `P3CoveredCost` · `P3UnusedCost` · `PaygCost` 와 `P3Utilization` (**확장**) 은 **월 값**이다. 그 달 같은 구독의 모든 행에 같은 값이 반복된다 → **합산 금지**.
- 앱은 그 달 **가장 최근 수정된 행**(SharePoint 기본 `Modified` 열)에서 한 값만 읽는다 (`latestModified`).
- `PolicyStatus` · `PolicyLimit` · `PolicyPerUserLimit` · `MemberCount` 는 정책별로 가장 최근 수정된 행에서 읽는다 (`PolicyPerUserLimit` 은 확장).
- 청구 전 구간은 앱이 `DailyCredits` 합 × `UnitPrice` 로 추정한다.
- **Azure 청구 지연 (확장)**: Azure 는 Copilot 크레딧 사용분을 사용 **다음 날**로 기록한다. 그래서 수집기는 월 비용을 UsageDate "그 달 2일 ~ 다음 달 1일"로 묶고(`BILLING_LAG_DAYS` = 1), 법인 요약 행의 `BilledThrough` 에 청구에 반영된 마지막 사용일을 적는다. 앱은 그 뒤 사용분을 **Pending billing**(청구 대기)으로 보여 주고, 0 / $0 이나 단일 P3 비교를 그것으로 만들지 않는다. 값이 없으면(이전 수집기) 앱은 "수집 마지막 날 − 1일"로 본다.
- **다른 법인 정책 (확장)**: 정책 하나는 그것을 청구한 한 법인 구독에 속한다. `PolicyBilling` 은 정책마다 청구 법인(`to`)과 사용 법인(`usedBy`)을 적고, 둘이 다르면 앱이 경고한다. 금액은 옮기지 않는다. 같은 달 재수집 때 `usedBy` 는 합집합, `to` · 이름은 새 값으로 합친다 (`mergePolicyBilling`). 청구 법인 행의 `credits` 는 다른 법인 사용분 크레딧(그 달 1일 ~ `BilledThrough`)이다. 앱은 이 값(또는 읽을 수 있으면 그 법인 리스트)으로 구독이 실제로 청구한 크레딧을 구해 단가를 낸다. 열 추가 없음.

## 6. `FinOps_Inputs_<code>` — 입력 (법인마다 1개, 같은 스키마)

PK = `Month` (적용 시작 월). 열 8개 (기본 5개 + 확장 `EntityName` · `EurPerUsd` · `EurPerUsdSetBy`) + 기본 열 `Title` (= `Month`). 법인 담당자가 앱에서 자기 법인 리스트만 고친다. 수집기는 쓰지 않으므로 재수집이 입력을 덮어쓰지 않는다.

| 열 | 형식 | 소수 자릿수 | 인덱스 · 고유 | 필수 | 출처 | 설명 |
| --- | --- | --- | --- | --- | --- | --- |
| `Month` | Text (최대 7자) | — | 인덱스 · **고유** | 예 | 기본 | 적용 시작 월 YYYY-MM (그 달부터 다음 행 전까지 유효). 행 키 |
| `MonthlyBudget` | Number | 0 | — | — | 기본 | 월 예산 (크레딧). 앱은 관리자가 입력한 **연 예산 ÷ 12** 를 반올림 없이 여기에 쓴다 (열 정의는 소수 0자리라 표시만 정수) |
| `DiscountRate` | Number | 4 | — | — | 기본 | 종량제(PAYG) 크레딧 계약 할인율 0~1 (P3 Tier 금액에는 미적용) |
| `P3PlanTier` | Number | 0 | — | — | 기본 | 계획 P3 Tier (0 = 없음) |
| `ShowUserNames` | Number | 0 | — | — | 기본 | 사용자 이름 표시 1 / 가림 0 |
| `EntityName` | Text (최대 40자) | — | — | — | **확장** | 앱에 보이는 법인 이름 (관리자가 Budget Planning 에서 바꾼다). 비어 있거나 `Entity N` 꼴이면 기본 이름 |
| `EurPerUsd` | Number | 6 | — | — | **확장** | 화면 통화 EUR 환율 (1 USD = 이 값 EUR). 본사가 앱의 통화 선택기에서 손으로 넣는다 — 0 보다 크면 Azure 청구 환율(`BillingEurPerUsd`)을 덮어쓰고, 0 = Azure 청구 환율로 돌아감. 저장 값은 모두 USD · 크레딧 그대로이고 이 값은 표시 · 입력 환산에만 쓴다 |
| `EurPerUsdSetBy` | Text (최대 255자) | — | — | — | **확장** | `EurPerUsd` 를 바꾼 사람 · 시각 `<이름>\|<UTC 시각>`. 앱이 `EurPerUsd` 와 같이 쓴다 (“Set manually by <이름> · <날짜>”) |

### 6.1 의미 — 적용 시작 월

- 행의 `Month` = 그 값이 **적용되기 시작하는 달**이다. 다음 행 전까지 유효하다.
- 달 M 의 값은 **열마다 따로** 정한다: `Month ≤ M` 인 행 중 **그 열이 채워진** 가장 늦은 행의 값. 빈 칸은 "바꾸지 않음" — 앞 행의 값을 이어받는다.
- `Month ≤ M` 인 행에 그 열 값이 하나도 없으면 미설정이다 (앱은 값을 지어내지 않는다).
- 예 (설명용):

| `Month` | `MonthlyBudget` | `DiscountRate` |
| --- | --- | --- |
| `2026-09` | 100000 | 0.1 |
| `2026-11` | 120000 | (빈 칸) |

→ 2026-10 = 예산 100000 · 할인율 0.1, 2026-12 = 예산 120000 · 할인율 0.1 (9월 행에서 이어받음), 2026-08 = 미설정.

- `ShowUserNames` = 1 이면 그 법인 사용자 이름 표시를 승인한 것이고, 0 이면 가린다 (`UserName` 은 개인정보).
- `EntityName` = 그 법인의 화면 이름이다. 이름은 이 열 → `FinOps_Entities` 의 `EntityName` → 기본 `Entity N` (N = 법인 표의 순서) 순으로 정한다. 다른 열처럼 `Month ≤ M` 인 행 중 값이 있는 가장 늦은 행이 이긴다. **이름을 지우면** 앱은 빈 칸이 아니라 그 법인의 기본 이름(예: `Entity 5`)을 이번 달 행에 저장해 이전 달 행의 이름을 덮는다 — `Entity N` 꼴 값은 "이름 없음(기본)" 으로 읽는다. 40자까지, 다른 법인의 기본 이름 꼴과 `All Org` 는 쓸 수 없다. 법인 담당자가 자기 법인 이름만 바꾸고(Inputs 리스트 편집 권한), 본사는 읽을 수 있는 모든 법인의 이름을 앱을 열거나 Refresh 할 때 입력 리스트를 읽으며 같이 읽는다 (실시간 아님 · 추가 SharePoint 호출 없음). 이 열이 없는 리스트에서는 기본 이름으로 읽고, 저장은 실패하며 앱이 "Setup 을 다시 실행해 열 추가" 를 안내한다.
- `EurPerUsd` = 손으로 정한 환율 (1 USD = 값 EUR). 기본은 Azure 청구 환율(§7.2)이고, 이 값이 0 보다 크면 그것을 덮어쓴다. 0 = "Azure 청구 환율로 돌아감" (앱의 “Use Azure billing rate” 버튼). 본사(고칠 수 있는 법인이 있는 HQ 화면)가 통화 선택기에서 저장하면 **고칠 수 있는 모든 법인** 리스트의 이번 달 행에 같은 값을 쓴다 — 법인 담당자도 자기 리스트에서 같은 환율을 읽게 하려고 (`FinOps_Inputs_AllOrg` 는 본사 전용이라 법인이 못 읽는다). `EurPerUsdSetBy` 에 바꾼 사람 · 시각을 같이 쓴다. 앱은 읽을 수 있는 법인 리스트 중 `Month ≤ 이번 달` 이고 `EurPerUsd` 가 채워진(0 포함) 가장 늦은 행(같은 달이면 나중에 바뀐 행)의 값을 쓴다. 손 환율도 Azure 환율도 없으면 EUR 를 골라도 USD 로 보여 주고 환율 입력(본사) · 요청(법인)을 안내한다 — 환율을 지어내지 않는다. 두 열이 없는 리스트는 Setup 을 다시 실행해야 저장된다.
- `DiscountRate` 는 종량제(PAYG) 크레딧 할인율 0~1 (예: 0.15 = 15%). P3 Tier 금액에는 적용하지 않는다. `P3PlanTier` 0 = 계획 없음.

## 7. 확장 — `P3Utilization` · `BilledThrough` · `PolicyBilling` · `Department` · `PolicyPerUserLimit` · `ConfiguredUsers` · `BillingCurrency` · `BillingEurPerUsd` · `EntityName` · `EurPerUsd` · `EurPerUsdSetBy` · `YYYY-MM|corp`

**이유**: 화면의 P3 사용률 추이 · 사용자/정책 행이 없는 달의 법인 월 값 · Azure 청구 지연(청구 대기) · 다른 법인 정책 경고 · 부서 필터 · 1인당 한도 · Active / Configured % · 법인 화면 이름 · EUR 환율을 담을 곳이 기본 열에 없음. 법인 리스트를 늘리지 않고 수집 리스트 열 8개 · 입력 리스트 열 3개 · 행 패턴 1개만 덧붙였다 (`FinOps_AllOrg` 에도 `ConfiguredUsers` 1개). 전사 리스트 3개는 §8 · §13.

| 확장 | 위치 | 담는 값 | 왜 따로 |
| --- | --- | --- | --- |
| `P3Utilization` 열 | `FinOps_<code>` | 월 P3 사용률(%) | P3 사용률 추이를 그릴 값이 없다. 월 값 규칙(§5.3)을 그대로 따른다 |
| `BilledThrough` 열 | `FinOps_<code>` 법인 요약 행 | Azure 청구에 반영된 마지막 사용일 | 청구 전 사용분을 0 이 아니라 "청구 대기"로 보이려면 어디까지 청구됐는지 알아야 한다 (§5.3) |
| `PolicyBilling` 열 | `FinOps_<code>` 법인 요약 행 | 정책별 청구 법인 · 사용 법인 JSON | 정책 → 청구 구독은 Graph 정책 객체에 없고 Azure 비용 행 `ResourceId` 로만 안다 (§5.3) |
| `Department` 열 | `FinOps_<code>` 사용자 행 | Entra ID 부서 | Usage details 의 부서 열 · 필터. 기본 사용자 열은 ID · 이름뿐이다 |
| `PolicyPerUserLimit` 열 | `FinOps_<code>` 정책이 있는 행 | 정책 1인당 월 한도 | Usage details 의 "Per-user limit" 열(정책 보기 · 사용자 보기). `PolicyLimit` 은 정책 전체 한도뿐이며 "Policy limit" 열이 쓴다 |
| `ConfiguredUsers` 열 | `FinOps_<code>` 법인 요약 행 · `FinOps_AllOrg` | 정책 대상 인원 (§7.1) | Active / Configured %. 법인별 전체 인원은 사용 기록(`DailyCredits`)에서 알 수 없다 |
| `BillingCurrency` · `BillingEurPerUsd` 열 | `FinOps_<code>` 법인 요약 행 | Azure 청구 통화 · 청구 환율 (§7.2) | EUR 금액을 Microsoft 가 실제 청구한 환율로 보이려면 그 환율을 담을 곳이 필요하다. 청구 계정 전체 값이라 같은 달의 모든 법인 요약 행에 같은 값 — 합산 금지. Setup 재실행으로 열을 추가해야 수집기가 쓸 수 있다 |
| `EntityName` 열 | `FinOps_Inputs_<code>` | 법인 화면 이름 (§6.1) | Budget Planning 의 이름 칸. 기본 `Entity N`, 지우면 기본 이름을 저장한다. Setup 재실행으로 열을 추가해야 저장된다 |
| `EurPerUsd` · `EurPerUsdSetBy` 열 | `FinOps_Inputs_<code>` | 손으로 정한 EUR 환율 · 바꾼 사람과 시각 (§6.1) | 통화 선택기(USD / EUR). Azure 청구 환율을 덮어쓰는 값이라 누가 언제 바꿨는지 보여야 한다. 모든 사용자가 같은 환율을 보도록 앱 밖이 아니라 리스트에 둔다. Setup 재실행으로 열을 추가해야 저장된다 |
| `YYYY-MM\|corp` 행 | `FinOps_<code>` | 법인 월 요약 | §5.1 |

### 7.1 `ConfiguredUsers` — 정의

- **그 법인 사용자 중 사용 중(enabled)인 Copilot 지출 정책 대상인 사람 수.** 사람마다 한 번만 센다.
- 전체 사용자 정책(`allUsersSpendingPolicy`)이 사용 중이면 → 그 법인 전체 사용자 수.
  - 디렉터리 = all(Node 수집기 기본): 테넌트 사용자를 §8 메일 규칙으로 법인별로 센 값.
  - 디렉터리 = needed(Office Script): 법인 도메인마다 Graph `$count` (메일 `endswith(mail,'@도메인')` + 메일이 없으면 `endswith(userPrincipalName,'@도메인')`, `ConsistencyLevel: eventual`). `EmailDomains` 에 적은 개별 주소는 그 법인에 1명씩 더한다.
- 그렇지 않으면 → 사용 중인 그룹 정책 그룹의 **transitive 구성원**을 합친 집합 중 그 법인 사람 수 (법인은 §8 규칙).
- 법인 표에 없는 도메인의 사용자는 세지 않는다.
- 이번 달 법인 요약 행에만 쓴다. 지난달은 그 달에 마지막으로 쓴 값이 남는다 (이 열을 만들기 전 달은 비어 있음). 세지 못하면(Graph 실패) 쓰지 않고 실행 경고로 알린다.

### 7.2 `BillingCurrency` · `BillingEurPerUsd` — Azure 청구 환율

- 수집기의 Costs 단계는 Cost Management Query(`AmortizedCost`, 일별)를 `Cost`(청구 통화 금액)와 `CostUSD`(USD 금액) 두 합계로 묻는다 ([Query – Usage](https://learn.microsoft.com/en-us/rest/api/cost-management/query/usage) · [사용량 세부 정보 필드](https://learn.microsoft.com/en-us/azure/cost-management-billing/automate/understand-usage-details-fields): `CostInBillingCurrency` · `CostInUsd` · `ExchangeRatePricingToBilling`).
- 저장 금액(`P3CoveredCost` · `P3UnusedCost` · `PaygCost`)은 `CostUSD` 가 오면 그것(USD)을 쓴다. 응답 열 `Currency` = 청구 통화.
- 그 달 모든 구독의 청구 통화가 EUR 이고 `CostUSD` 합 > 0 이면: `BillingEurPerUsd` = `Cost` 합 ÷ `CostUSD` 합 (소수 6자리, 0.5~2 밖이면 버린다).
- 청구 통화가 USD 이면 두 열 모두 쓰지 않는다 (앱은 환율 없음으로 본다 · Setup 을 다시 실행하기 전 리스트에서도 요약 행 쓰기가 실패하지 않는다). 통화가 섞이면 `BillingCurrency` = `MIXED`. EUR 청구 테넌트는 Setup 을 다시 실행해 두 열을 만든 뒤에 수집기를 돌린다.
- 청구 계정이 `CostUSD` 를 받지 않으면(일부 EA) `Cost` 만 다시 묻고 환율은 쓰지 않는다 — 이때 금액은 청구 통화라는 경고가 실행 notes 에 남는다.
- 앱: 손으로 정한 환율(`FinOps_Inputs_<code>.EurPerUsd` > 0)이 있으면 그것(“Set manually by <이름> · <날짜>”)이 Azure 값을 덮어쓴다. 없으면 이번 달부터 3개월 거슬러 법인 요약 행의 값이 있는 첫 달을 보고, `BillingEurPerUsd` 가 있으면 그 환율(“Azure billing rate · <월>”), 둘 다 없으면 USD 로 둔다. “Use Azure billing rate” 는 `EurPerUsd` = 0 을 저장해 덮어쓰기를 끝낸다.

## 8. `FinOps_Entities` — 법인 표 · 법인 판정 · 보기 범위

PK = `Title` (= 법인 코드, 대문자). 열 3개 + 기본 열 `Title`. 본사(사이트 소유자)가 앱 **Setup** 탭의 법인 표에서 편집하고 *Run setup* 으로 저장한다 (Setup 이 리스트 행을 화면 표와 같게 맞춘다 — 더하기 · 고치기 · 빠진 법인 행 지우기. 그 법인의 리스트는 지우지 않는다). 앱 · 수집기는 실행할 때마다 읽는다 (`setEntities`). 모든 앱 사용자와 수집기 계정은 이 리스트를 **읽을** 수 있어야 한다.

| 열 | 형식 | 소수 자릿수 | 인덱스 · 고유 | 필수 | 출처 | 설명 |
| --- | --- | --- | --- | --- | --- | --- |
| `Title` | Text (SharePoint 기본 열) | — | — | 예 | **확장** | 법인 코드 (§2 코드 규칙). 리스트 이름 `FinOps_<code>` · `FinOps_Inputs_<code>` 에 쓴다 |
| `EntityName` | Text (최대 40자) | — | — | — | **확장** | 앱에 보이는 법인 이름. 비어 있으면 `Entity N` (N = 표 순서). 법인 담당자가 앱에서 바꾼 이름(`FinOps_Inputs_<code>` 의 `EntityName`)이 이긴다. 열 이름을 `DisplayName` 으로 하면 안 된다 — SharePoint REST 에서 `items?$select=DisplayName` 은 이 열이 아니라 항목의 기본 표시 이름(= Title)을 돌려준다 |
| `EmailDomains` | Note (여러 줄 일반 텍스트) | — | — | — | **확장** | 이 법인 사용자의 메일 도메인, `;` 로 구분 (예: `contoso.com; fabrikam.com`). 전체 주소(`name@domain`)를 적으면 그 사용자 한 명만 이 법인으로 정한다. 도메인 · 주소 하나는 법인 하나에만 속한다 |
| `SubscriptionIds` | Note (여러 줄 일반 텍스트) | — | — | — | **확장** | 이 법인의 Copilot 크레딧을 내는 Azure 구독 ID (GUID), `;` 로 구분. 비어 있으면 이 법인의 비용 · P3 값은 비어 있다 |

**표 검사** (`validateEntities` — Setup 은 문제가 있으면 저장하지 않는다; 실행 중 읽은 표의 잘못된 행은 건너뛰고 경고한다):

- 코드가 규칙에 맞지 않거나 예약어이거나 두 번 나오면 오류.
- 도메인 · 주소가 메일 도메인 꼴이 아니거나 두 법인에 같이 적혀 있으면 오류.
- 구독 ID 가 GUID 가 아니거나 두 법인에 같이 적혀 있으면 오류.

**판정 규칙**

- **사용자 → 법인**: 사용자의 메일(비면 UPN)로 정한다 (`countryFromMail`, 표 `CORP_DOMAINS` — `src/config/countries.ts`). 먼저 `EmailDomains` 의 전체 주소와 맞추고, 없으면 도메인(마지막 `@` 뒤)으로 맞춘다. 대소문자를 무시하고 도메인 전체가 같아야 한다 — `a@Contoso.COM` → `contoso.com` 를 적은 법인. Entra 회사(`companyName`) 값은 쓰지 않는다.
- **모든 법인이 활성이다**: 법인 표에 적은 법인은 모두 수집 · 표시 대상이다 (`ACTIVE_COUNTRY_CODES` = `COUNTRY_CODES`). 임시 · 미확정 법인은 표에 적지 않는다.
- **모르는 값은 저장하지 않는다**: 표에 없는 도메인이나 메일 · UPN 이 빈 사용자는 어느 리스트에도 넣지 않고 수집 로그에 건수만 남긴다.
- 사용자 없는 정책 행의 법인 = 정책 이름의 첫 법인 코드 (`ENT05-RND-POWER` → ENT05, `countryFromPolicyName`). 구독 → 법인 = `SubscriptionIds` (`CORP_SUBSCRIPTIONS`, `countryFromSubscriptionId`). 표에 없는 구독은 건너뛴다. 비용은 그 구독의 Copilot 크레딧 비용만 센다(`MeterCategory` = `Microsoft Copilot Studio`).
- **법인 추가**: Setup 탭의 법인 표에 한 행 더하고 *Run setup* → 새 법인의 리스트 2개만 만들어지고 나머지는 그대로 → 그 리스트 권한 부여(§9.1) → 수집기 실행. 코드 변경 · 재배포는 필요 없다.

**보기 범위 = 로그인한 사용자가 읽을 수 있는 리스트** (`src/config/viewers.ts`). 앱은 SharePoint 커넥터의 로그인 사용자 권한(SSO)으로 읽으므로, 읽을 수 없는 법인 리스트는 화면에 나오지 않는다. 별도 `Viewer` 행이나 보기 권한 리스트는 없다 — 접근 통제는 SharePoint 리스트 권한 하나뿐이다 (§9.1).

- 보이는 법인 = 법인 표에 있고 `FinOps_<code>` 를 읽을 수 있는 법인. 표에 없는 법인의 리스트(예: 지운 법인의 남은 리스트)는 보이지 않는다.
- "읽을 수 있다" = 리스트의 **항목 보기**(`EffectiveBasePermissions.Low` 의 ViewListItems `0x1`) 권한이 있다. 리스트별 권한을 받은 담당자에게 SharePoint 는 사이트 **제한된 액세스**를 자동으로 붙이는데, 그 권한으로는 다른 리스트의 정보(항목 수)는 열려도 행은 보이지 않는다 — 앱은 이런 리스트를 "권한 없음"으로 친다.
- 법인 편집 = 그 법인 `FinOps_Inputs_<code>` 의 편집 권한.
- **본사(HQ) = `FinOps_AllOrg` 를 읽을 수 있는 사람**. 메일 도메인으로 정하지 않는다. 본사는 역할 "HQ (All Org)" 와 전사 화면(All Org 합계 · 전사 예산)을 받는다. 본사가 아니면 읽을 수 있는 법인 리스트만 본다.
  - 데이터 접근은 여전히 리스트 권한이다: 본사라도 법인 리스트에서 403 이면 그 데이터는 "권한 없음"으로 보이고 앱은 멈추지 않는다. `FinOps_Inputs_AllOrg` 편집 = 본사 && 그 리스트 편집 권한.
  - 사이트 소유자는 모든 리스트를 읽으므로 본사로 보인다. 본사 화면을 받으면 안 되는 사람은 `FinOps_AllOrg` 에서 빼야 한다 (§9.1).

## 9. 사이트 · 리스트 만들기 (Setup) · 권한

구조는 **같은 코드(`runSetup`, `src/data/sharepoint/setup.ts`)** 로 두 곳에서 만든다 — ① 앱의 **Setup** 탭 (로그인한 앱 소유자의 SharePoint 커넥터 연결, 관리자 동의 불필요), ② 수집기 `npm run collect -- --setup` (`--check-only` 면 읽기만). 둘 다 멱등이고 **데이터 행은 넣지 않는다** — `FinOps_Entities` 의 법인 행만 Setup 탭의 표대로 맞춘다.

1. **사이트**: 사이트를 열어 본다. 없으면 `_api/SPSiteManager/create` 로 팀 사이트(`STS#3`)를 만들고 준비될 때까지 기다린다 (5초 간격, 최대 36번). 자기 서비스 사이트 생성이 막혀 있으면 SharePoint 에서 직접 만들고 그 URL 을 Setup 에 입력한다.
2. **(선택) 사이트 소유자 추가**: Setup 탭의 *Additional site owners* (메일, 쉼표 구분 → `extraOwners`). 메일마다 `POST _api/web/ensureuser` (`{ logonName: 'i:0#.f|membership|<메일>' }`) → `POST _api/web/AssociatedOwnerGroup/users` (`{ LoginName }`). 이미 소유자면 건너뛴다. 실패(테넌트에 없는 사용자 · 권한 없음 · 메일 형식 오류)는 **경고**로만 알리고 Setup 은 계속한다. *Check only* 는 소유자인지 확인만 한다.
3. **이전 이름 바꾸기**: `FinOps_EMEA` · `FinOps_Inputs_EMEA` 가 있으면 `FinOps_AllOrg` · `FinOps_Inputs_AllOrg` 로 이름만 바꾼다 (§2).
   - **법인 코드 바꾸기** (`renames`): Setup 탭에서 사이트에 저장된 법인의 코드를 고치면(`was OLD` 표시) `FinOps_<OLD>` · `FinOps_Inputs_<OLD>` 의 이름만 `<NEW>` 로 바꾸고(행 · 열 그대로, 리스트 웹 주소는 예전 코드 그대로), `FinOps_AllOrg` 의 `YYYY-MM|OLD` 행(Title · RowKey · Corp)과 법인 요약 행(`YYYY-MM|corp`)의 `PolicyBilling` 안 코드를 새 코드로 고친다 (같은 항목). 법인 표는 같은 항목의 Title 만 바꾼다 — 순서 · Entity N 번호 그대로. 먼저 모두 확인하고 새 이름의 리스트가 이미 있으면 아무것도 바꾸지 않고 멈춘다. 멱등.
4. **법인 표**: `FinOps_Entities` 를 만들고(없으면) Setup 탭의 표와 같게 맞춘 뒤 다시 읽는다. 법인이 하나도 없으면 문제로 알린다.
5. **리스트 (법인 수 × 2 + 3)**: `_api/web/lists`, 일반 목록 템플릿 `100`, `ALL_LIST_TITLES` 순서. 한 번에 1개씩 만든다 (동시에 여러 개를 바꾸면 커넥터 404 가 더 자주 몰려 온다).
6. **열 (법인 수 × 29 + 20)**: 법인마다 `USAGE_COLUMNS` 22 + `INPUT_COLUMNS` 7, 그리고 `FinOps_AllOrg` 14 · `FinOps_Inputs_AllOrg` 3 · `FinOps_Entities` 3. `fields/createfieldasxml`, §4 · §6 · §8 · §13 표 그대로. 한 열이 실패해도 그 리스트의 나머지 열은 계속 만들고, 빠진 열은 결과에 남긴다 (Setup 을 다시 누르면 빠진 열만 다시 시도).
   - Text → `Type="Text" MaxLength="…"` · Number → `Type="Number" Decimals="…"` (0~5 일 때만) · Note → `Type="Note" NumLines="6" RichText="FALSE" RichTextMode="Compatible" UnlimitedLengthInDocumentLibrary="FALSE"` (서식 없는 여러 줄 텍스트).
   - 필수 → `Required="TRUE"`. 인덱스 → `Indexed="TRUE"`. 고유 → `Indexed="TRUE" EnforceUniqueValues="TRUE"` (SharePoint 는 고유 열에 인덱스가 필요하다).
   - Note 열에는 인덱스 · 고유를 걸지 않는다 (SharePoint 가 허용하지 않는다).
7. **결과**: 리스트별 열 수 · 키 열(인덱스 · 고유) · 항목 수 · 경고를 표로 보여 준다. 성공하면 사이트 URL 을 이 브라우저에 기억한다 (모든 사용자에게 적용하려면 `?site=` 링크나 빌드 설정 `VITE_FINOPS_SP_SITE` 를 쓴다).

**멱등 · 삭제 없음**

- 있는 리스트 · 열은 그대로 둔다 — 빠진 리스트 · 열만 만든다. 다시 실행하면 아무것도 바꾸지 않는다.
- 이미 있던 열의 형식 · 인덱스 · 고유가 표와 다르면 고치지 않고 **경고**로 알린다 (예: `DailyCredits is Text (expected Note)`, `Month is not indexed`). 필요하면 SharePoint 에서 직접 고친다.
- 리스트 · 열 · 데이터 행은 지우지 않는다. 법인 표에서 뺀 법인의 리스트도 남는다 (앱에는 보이지 않는다). 지우는 것은 `FinOps_Entities` 의 법인 행뿐이다.
- **커넥터 404 재시도**: SharePoint 커넥터는 멀쩡한 사이트 · 리스트에도 404(`FILE NOT FOUND`)를 몇 초씩 몰아서 돌려준다 (실측). 읽기(GET)는 1 · 2 · 3초 쉬고 다시 묻고, 구조 변경(POST)은 2 · 4 · 8 · 15 · 30초 쉬고 다시 보낸다. 리스트는 이미 만들어진 것을 다시 보내면 "already exists" 가 돌아오고 성공으로 친다. 앱의 리스트 읽기도 404 면 0.5 · 1.5초 쉬고 다시 묻는다.
- **열은 다시 보내기 전에 확인한다**: `createfieldasxml` 은 같은 이름의 열이 있어도 오류 없이 `Month0` 같은 열을 하나 더 만든다 (실측: 커넥터가 실제로 만든 뒤에도 404 · 500 을 돌려줘 재시도가 중복을 만들었다). 그래서 열은 보낼 때마다(첫 시도 · 재시도 · 다른 본문 형식) 직전에 열 목록을 다시 읽어 이미 있으면 보내지 않는다. 열 목록을 못 읽으면 그 리스트는 아무것도 만들지 않고 오류로 멈춘다.
- **중복 열은 오류로 알리고 지우지 않는다**: 스키마 열 이름 뒤에 숫자만 붙은 열(`Month0` 등)이 있거나 만든 열이 다른 이름으로 생기면 그 리스트를 오류로 표시한다 (*Check only* 도 같다). 값이 있을 수 있으므로 지우지 않는다 — 비어 있는지 확인한 뒤 리스트 설정에서 직접 지운다.
- **동시에 두 번 돌리지 않는다**: 한 앱 안에서는 실행 중이면 버튼이 막히고 탭을 옮겨도 진행 상태가 남는다 (Setup 탭에 점 표시). 다른 브라우저 탭 · 다른 사용자 사이에는 잠금이 없으므로 화면 안내로 한 곳에서만 돌리게 한다.
- *Check only* 는 읽기만 하고, 빠진 리스트 · 열을 문제로 보고한다.
- 권한은 바꾸지 않는다 (§9.1).

### 9.1 권한 부여 (사이트 소유자가 SharePoint 에서 직접)

법인 담당자는 자기 입력 리스트만 수정하고 수집 데이터는 읽기만 한다. Setup 은 테넌트의 담당자 · 그룹을 모르므로 **상속을 끊거나 그룹을 지정하지 않는다** — 만든 직후 모든 리스트는 사이트 권한을 상속한다 (사이트 소유자는 모두 읽기/쓰기).

| 대상 | `FinOps_<code>` | `FinOps_Inputs_<code>` | `FinOps_Entities` | 방법 |
| --- | --- | --- | --- | --- |
| 사이트 소유자 (앱 소유자 · `extraOwners`) | 편집 | 편집 | 편집 | 사이트 소유자 그룹 |
| 수집기 실행 계정 | 편집 | — (쓰지 않음) | 읽기 | 사이트 구성원 또는 리스트별 편집 |
| 그 법인 담당자 | **읽기** | **편집** | 읽기 | 두 법인 리스트의 상속을 끊고 부여 |
| 다른 법인 담당자 | 없음 | 없음 | 읽기 | 상속을 끊은 리스트에서 제외 |

예 — 법인 코드 `ENT05`:

1. `FinOps_ENT05` → 목록 설정 → 이 목록에 대한 권한 → **권한 상속 중지**. `FinOps_Inputs_ENT05` 도 같이 한다.
2. ENT05 담당자(또는 그룹)에게 `FinOps_ENT05` **읽기**, `FinOps_Inputs_ENT05` **편집**을 준다.
3. 두 리스트에서 볼 필요가 없는 사이트 그룹(방문자 · 구성원 등)을 뺀다. 수집기 계정의 `FinOps_ENT05` 편집은 남긴다.

전사 리스트 (본사 전용) — 두 리스트의 상속을 끊고 본사 팀에게만 준다. 앱은 `FinOps_AllOrg` 를 읽을 수 있는 사람에게 본사 화면을 보여 준다 (§8):

| 대상 | `FinOps_AllOrg` | `FinOps_Inputs_AllOrg` |
| --- | --- | --- |
| 사이트 소유자 | 편집 | 편집 |
| 수집기 실행 계정 | 편집 | — (쓰지 않음) |
| 본사 팀 | **읽기** | **편집** |
| 법인 담당자 | 없음 | 없음 |

Setup 탭의 *Access* 패널과 Setup 의 마지막 단계(`permissions`, `PERMISSION_GUIDE`)도 같은 안내를 보여 준다.

## 10. 빈 상태 — 가짜 데이터는 없다

- 리스트에는 **수집기가 적재한 실제 행**과 **담당자가 입력한 실제 값**만 들어간다. Setup 은 구조와 법인 표만 만들고 데이터 행을 넣지 않는다.
- 리스트가 없거나 비어 있으면 앱은 숫자를 지어내지 않고 "데이터 없음 — 수집 대기"를 보여 준다.
- 샘플 데이터 패널은 데모 링크(`?demo=1`)에서만 보인다. 테스트는 메모리 안의 가짜 SharePoint 와 가짜 법인 표(`collector/fixtures.ts`)로 Setup · 변환을 검증한다 — 앱 런타임 데이터가 아니다.

## 11. 저장 vs 계산 (앱이 계산하는 값은 리스트에 저장하지 않는다)

| 화면 값 | 저장 (열) | 앱 계산 |
| --- | --- | --- |
| 사용 크레딧 합계 · 기간 비교 · Active users | `DailyCredits` | 기간 키로 자르고 합산 · 키가 있는 사용자 수 |
| Active / Configured % | `ConfiguredUsers` (**확장**, 법인 요약 행) · `DailyCredits` | 활성 사용자 ÷ 선택 법인 `ConfiguredUsers` 합 (활성 사용자가 있는 선택 법인 중 값이 없는 법인이 있으면 % 를 보이지 않는다) |
| 부서 열 · 필터 | `Department` (**확장**) | 사용자의 가장 최근 행 값 |
| 종량제 단가 | `UnitPrice` · `DiscountRate` | 종량제 정가 × (1 − 종량제 할인율). P3 Tier 금액은 할인 없음 |
| 청구 전 구간 비용 | `DailyCredits` · `UnitPrice` | 크레딧 합 × 단가 |
| 예산 사용률 | `MonthlyBudget` · `DailyCredits` | 사용 ÷ 예산 |
| P3 / PAYG 분해 | `P3CoveredCost` · `P3UnusedCost` · `PaygCost` (월 값 1개, §5.3) | 비율 · 합계 |
| P3 사용률 추이 | `P3Utilization` (**확장**) | 월별 나열 |
| 정책 표 | `PolicyName` · `PolicyStatus` · `PolicyLimit` · `PolicyPerUserLimit` · `MemberCount` · `DailyCredits` | 정책별 합산 · 한도 사용률 · "정책 한도 + 1인당 한도" 표시 |
| P3 Tier · 계획 | `P3Tier` · `P3Expiry` · `P3PlanTier` | Tier 비교 |
| 사용자 이름 | `UserName` · `ShowUserNames` | 승인 전에는 가림 |
| 법인 이름 | `EntityName` (입력 리스트 · `FinOps_Entities`) | 입력 리스트 이름 → 법인 표 이름 → `Entity N` |
| All Org 합계 (본사) | `FinOps_AllOrg` 합계 행 · `FinOps_Inputs_AllOrg` | 기간 자르기 · 전사 예산 사용률 |

## 12. 설계 결정과 이유

| 결정 | 이유 | 검토한 대안 · 안 쓴 이유 |
| --- | --- | --- |
| **법인별 리스트 2개** | 권한을 법인 단위로 나눈다 — 담당자는 자기 입력만 수정, 수집 데이터는 읽기만. 개인정보(`UserName`)가 법인별로 격리되고, 앱은 "어느 리스트에서 읽었나"로 법인을 안다 | 전 법인 리스트 1개 + 법인 열: 행 단위 권한이 없어 격리할 수 없다 |
| **법인 표를 리스트로 (`FinOps_Entities`)** | 고객사마다 법인 · 도메인 · 구독이 다르다. 코드에 두면 고객사마다 빌드 · 배포가 필요하고, 리스트에 두면 본사가 Setup 탭에서 고치고 앱 · 수집기가 같은 표를 읽는다 | 코드 상수 (이전): 법인을 바꿀 때마다 코드 수정 · 재배포 |
| **1행 = 사용자 × 월 × 정책, 일별은 JSON** | 행 수가 사용자 수 수준에 머물러 목록 보기 5,000건 임계값에서 멀다. 정책 이동은 행으로 구분된다 | 사용자 × 일 행: 행 수가 약 30배 |
| **월 값 반복 + 최근 `Modified`** | 월 비용용 리스트 없이 법인 리스트 스키마 하나로 끝난다. 대신 합산 금지 규칙을 지킨다 | 월 비용 리스트 추가: 리스트 · 권한 관리가 늘어난다 |
| **입력은 적용 시작 월 행** | 값이 바뀐 달에만 행을 더하면 되고 이력이 남는다 | 매달 1행: 입력 부담 · 빠진 달 처리 |
| **테넌트 전체 값 리스트를 두지 않음** | 법인마다 Azure 구독이 따로 있다 → 법인 비용은 법인 리스트의 `SubscriptionName` · `P3CoveredCost` · `P3UnusedCost` · `PaygCost` 로 충분하고, 본사 합계는 그 값으로 계산한 `FinOps_AllOrg` 에 있다 | 테넌트 리스트 (서비스 전체 사용량 · 자금원별 크레딧 · 선불 잔액): 법인별로 나눌 수 없는 테넌트 합계라 법인 화면에 쓸 수 없고 리스트 · 수집 API 만 늘린다 |
| **월 · 날짜는 텍스트** | 사이트 시간대로 날짜가 밀리는 문제를 피하고 `Month eq '2026-11'` 필터가 단순하다 | DateTime 열 |
| **Setup 은 구조만 · 멱등 · 삭제 없음 · 권한 안 바꿈** | 실제 데이터로 운영 · 테스트하므로 Setup 이 데이터 행을 만들거나 지우면 안 된다. 담당자 · 그룹은 테넌트마다 달라 자동 부여는 잘못된 접근을 만들 수 있다 | 자동 상속 끊기 · 그룹 생성 · 이전 리스트 정리 |
| **보기 범위 = 리스트 권한 (Viewer 행 없음)** | 통제 지점이 하나라 앱 설정과 SharePoint 권한이 어긋날 일이 없다 | 앱 안 `Viewer` 행: 화면 범위와 실제 권한이 따로 놀 수 있다 |
| **전사 리스트 = 요약만** | 본사가 법인 리스트를 매번 합치지 않고 한 리스트에서 전사 합계를 읽는다. 사용자별 상세는 법인 리스트에만 둔다 (개인정보 격리 유지) | 사용자 행까지 모은 통합 리스트: 개인정보가 한 리스트에 모이고 행 · 쓰기가 크게 늘어난다 |
| **전사 합계 행 저장** (`YYYY-MM\|ALL`) | 리스트만 봐도 합계가 보이고, 그 달 법인 행에서 계산하므로 언제나 법인 행의 합과 같다 | 앱이 법인 행을 합산: 합계 행이 아직 없을 때의 대체 경로로만 쓴다 |
| **전사 할인율 없음** | 종량제(PAYG) 할인율은 법인마다 다르다 → `FinOps_Inputs_<code>` 에만 둔다 | 전사 공통 할인율 |
| **본사 = `FinOps_AllOrg` 읽기 권한** | 고객사마다 본사 메일 도메인이 다르고, 권한 하나로 본사 화면과 본사 데이터가 같이 정해진다 | 메일 도메인 · 주소 표 (이전): 고객사마다 코드 수정이 필요하고 화면과 권한이 따로 논다 |

## 13. 전사 리스트 (본사 전용, **확장**) — `FinOps_AllOrg` · `FinOps_Inputs_AllOrg`

**이유**: 본사가 조직 전체 숫자를 한 곳에서 보고, 전사 예산 · 공동 P3 계획을 입력할 곳이 필요하다 (요약만). 두 리스트 모두 **확장**이다. 법인 리스트는 바뀌지 않는다.

### 13.1 `FinOps_AllOrg` — 월 × 법인 + 전사 합계

PK = `RowKey` · IDX = `Month`. 열 14개 + 기본 열 `Title` (= `RowKey`). 수집기만 쓴다. `Corp` 는 텍스트 열이다 (선택 열이 아니므로 법인을 추가해도 열을 고치지 않는다).

| 열 | 형식 | 소수 자릿수 | 인덱스 · 고유 | 필수 | 설명 |
| --- | --- | --- | --- | --- | --- |
| `RowKey` | Text (최대 20자) | — | 인덱스 · **고유** | 예 | 행 키. `YYYY-MM\|<code>` (법인 월 행) · `YYYY-MM\|ALL` (전사 합계 행) |
| `Month` | Text (최대 7자) | — | 인덱스 | 예 | 기준 월 YYYY-MM. 앱은 이 열로 한 달씩 읽는다 |
| `Corp` | Text (최대 10자) | — | — | 예 | 법인 코드 (`FinOps_Entities`) 또는 ALL (전사 합계 행) |
| `DailyCredits` | Note (여러 줄 일반 텍스트) | — | — | — | 일별 크레딧 합계 JSON {"1":300,"2":500} — 법인 행: 그 달 사용자 행의 일별 합, ALL 행: 법인 행의 일별 합 |
| `ActiveUsers` | Number | 0 | — | — | 그 달 크레딧 > 0 인 사용자 수 (ALL 행: 법인 행의 합 — 사용자는 한 법인에만 속한다) |
| `ConfiguredUsers` | Number | 0 | — | — | **확장**: 정책 대상 인원 (§7.1) — 법인 행: 그 법인 리스트 법인 요약 행의 값, ALL 행: 값이 있는 법인 행의 합. 이 열 이전 달은 비움 |
| `SubscriptionName` | Text (최대 100자) | — | — | — | 법인 Azure 구독 이름 (ALL 행: 비움) |
| `P3Tier` | Number | 0 | — | — | P3 Tier 번호 (0 = 없음, ALL 행: 비움) |
| `P3Expiry` | Text (최대 10자) | — | — | — | P3 만료일 YYYY-MM-DD (ALL 행: 비움) |
| `UnitPrice` | Number | 6 → 자동 | — | — | 크레딧당 정가 (USD). ALL 행: 모든 법인 행이 같을 때만 그 값, 다르면 비움 |
| `P3CoveredCost` | Number | 2 | — | — | 월 P3 로 충당된 금액 (USD). ALL 행: 법인 행의 합 |
| `P3UnusedCost` | Number | 2 | — | — | 월 P3 미사용 금액 (USD). ALL 행: 법인 행의 합 |
| `PaygCost` | Number | 2 | — | — | 월 PAYG 금액 (USD). ALL 행: 법인 행의 합 |
| `P3Utilization` | Number | 1 | — | — | 월 P3 사용률(%) (ALL 행: 비움) |

**법인 행** `YYYY-MM|<code>` — 그 법인 리스트(`FinOps_<code>`)의 **이번 실행 뒤 최종 상태**(기존 행 + 이번 쓰기)에서 계산한다. 수집기는 최근 2일만 다시 읽으므로 이번 수집 결과만으로 계산하면 앞선 날이 빠진다.

- `DailyCredits` = 그 달 사용자 행의 일별 합. `ActiveUsers` = 그 달 크레딧 > 0 인 서로 다른 `UserId` 수 (정책을 옮겨 행이 2개여도 1명).
- 월 값 8개(`SubscriptionName` · `P3Tier` · `P3Expiry` · `P3Utilization` · `UnitPrice` · `P3CoveredCost` · `P3UnusedCost` · `PaygCost`) = 그 법인 리스트에서 그 달 그 값이 있는 행 중 가장 최근 `Modified` 행의 값 (§5.3 — 앱과 같은 규칙, 합산 금지).
- 수집 범위의 달 중 그 법인 리스트에 행이 있는 달만 만든다.
- 이번 실행에서 법인 리스트를 읽지 못했거나 쓰기가 실패한 법인은 그 법인 행을 **바꾸지 않고**(이전 행 유지) 경고로 알린다. 다음 실행에서 따라잡는다.

**전사 합계 행** `YYYY-MM|ALL` (`Corp` = `ALL`, `ORG_TOTAL`) — 그 달 `FinOps_AllOrg` 법인 행의 **최종 상태**(이번에 쓴 행 + 남긴 행)에서 계산한다 → 리스트 안에서 언제나 합계 = 법인 행의 합. 이전 버전이 쓴 `YYYY-MM|EMEA` 행은 Setup 이 이 키로 고친다.

- 더함: `DailyCredits`(일별) · `ActiveUsers` · `P3CoveredCost` · `P3UnusedCost` · `PaygCost` · `ConfiguredUsers`(값이 있는 법인 행만, 하나도 없으면 비움).
- `UnitPrice`: 값이 있는 법인 행이 모두 같으면 그 값, 다르면 비우고 경고.
- 비움: `SubscriptionName` · `P3Tier` · `P3Expiry` · `P3Utilization`.
- 법인 행이 있는 달만 만들고, 법인 행이 바뀌면 같은 실행에서 다시 계산한다.

**멱등**: 합계는 소수 6자리로 반올림하고 바뀐 열만 쓴다 → 같은 데이터로 다시 실행하면 아무것도 쓰지 않는다.

**앱 (본사)**: All Org 합계는 그 달 ALL 행에서 읽는다 (아직 없으면 법인 행의 합). 법인별 값 · 법인 합에는 ALL 행을 넣지 않는다 (이중 계산 없음). 사용자별 상세는 법인 리스트에서 읽는다.

### 13.2 `FinOps_Inputs_AllOrg` — 전사 입력 (본사가 편집)

PK = `Month` (적용 시작 월). 열 3개 + 기본 열 `Title` (= `Month`). 본사가 앱에서 고친다. 수집기는 쓰지 않는다.

| 열 | 형식 | 소수 자릿수 | 인덱스 · 고유 | 필수 | 설명 |
| --- | --- | --- | --- | --- | --- |
| `Month` | Text (최대 7자) | — | 인덱스 · **고유** | 예 | 적용 시작 월 YYYY-MM (그 달부터 다음 행 전까지 유효). 행 키 |
| `MonthlyBudget` | Number | 0 | — | — | 조직 전체 월 예산 (크레딧) |
| `P3PlanTier` | Number | 0 | — | — | 조직 전체 공동 P3 계획 Tier (0 = 없음). "One shared P3 for the whole organization" 시나리오에 쓴다 |

- 종량제(PAYG) 할인율(`DiscountRate`)은 없다 — 법인마다 다르므로 `FinOps_Inputs_<code>` 에 둔다.
- 읽기 · 쓰기 규칙은 법인 입력과 같다 (§6.1): 열마다 `Month ≤ M` 인 행 중 그 열이 채워진 가장 늦은 행 (같은 달이면 가장 최근 `Modified`). 앱은 이번 달 행만 쓴다 — 지난 달 행은 바꾸지 않는다.
- 앱: Budgets 탭의 *All Org* 패널(본사)에 전사 예산 vs 이번 달 전사 사용량을 보여 주고, 편집 권한이 있으면 예산을 고칠 수 있다.
