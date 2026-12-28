# 운영 배포 체크리스트 — Consumption Central App (내 환경에 배포)

이 문서는 Consumption Central App 앱과 FinOps 수집기를 **고객 자신의 테넌트 · 환경에 배포할 때** 할 일을 순서대로 적은 것이다. 모든 단계는 고객 IT 가 직접 한다. 코드 설명은 [수집기 문서](collector.md)와 [스키마 문서](sharepoint-list-schema.md)에 있다.

- 기준: 이 저장소의 코드와 Microsoft Learn 문서. Learn 근거는 문장 옆에 링크로 단다.
- **확인 필요**: 저장소나 Learn 에서 확인하지 못한 것. 무엇을 봤는지 같이 적었다.
- 테넌트 ID · 구독 ID · 사이트 URL · 앱 ID 는 환경마다 다르므로 `<테넌트 ID>` 처럼 자리표시로 적는다. 저장소에는 특정 환경의 ID 를 넣지 않는다.

```
① 사전 결정 (§1) → ② 수집기 앱 등록 · 권한 (§2) → ③ 앱 배포 (§3) → ④ 사이트 · 리스트 · 법인 (§4)
→ ⑤ 리스트 권한 · 공유 (§5) → ⑥ 수집기 첫 실행 · 스케줄 (§6) → ⑦ 확인 (§7)
```

## 0. 구성 한눈에

| 항목 | 어디서 정하나 | 비고 |
| --- | --- | --- |
| 법인 (코드 · 이름 · 메일 도메인 · 구독) | SharePoint 리스트 `FinOps_Entities` — 앱 **Setup** 탭에서 편집하거나 SharePoint 에서 직접 | 코드에 법인 목록이 없다. 수집기 · Office Script 도 이 리스트를 읽는다 |
| SharePoint 사이트 URL | 빌드 설정 `VITE_FINOPS_SP_SITE`(`.env`) → 앱 주소의 `?site=<url>` → Setup 탭이 이 브라우저에 저장한 값 | `src/data/siteConfig.ts` `getSiteUrl`. 기본 사이트는 없다 |
| 수집기 사이트 | `--site-url` → 환경 변수 `FINOPS_SITE_URL` | 없으면 수집기가 멈추고 안내를 출력한다 |
| 수집기 테넌트 · client id | `--tenant` · `--client-id` 또는 `COLLECTOR_TENANT` · `COLLECTOR_CLIENT_ID` | 코드에 없다 |
| 앱 · 환경 ID | `ms.config.json` (`appId` · `environmentId` · `repositoryId` · `connectionReferences`) | `ms app init` / `ms app create` 가 내 환경 값으로 만든다 (§3) |
| 본사(HQ) | `FinOps_AllOrg` 를 읽을 수 있는 사용자 | 권한 기반. 도메인 목록이 없다 (`src/config/viewers.ts`) |

리스트 수 = **법인 수 × 2 + 3**: `FinOps_<코드>`(수집 데이터) · `FinOps_Inputs_<코드>`(법인 입력)가 법인마다, 그리고 `FinOps_AllOrg`(전사 요약: 월 × 법인 행 + `YYYY-MM|ALL` 합계 행) · `FinOps_Inputs_AllOrg`(HQ 입력: 전사 예산 · 공동 P3 계획. EUR 환율 `EurPerUsd` 는 각 `FinOps_Inputs_<코드>` 에 저장) · `FinOps_Entities`(법인 표). 예전 버전의 전사 리스트 두 개(이름이 `_EMEA` 로 끝나는 것)를 쓰던 사이트는 Setup 을 다시 실행하면 데이터를 유지한 채 새 이름으로 바뀌고, 합계 행 코드 `EMEA` 는 `ALL` 로 읽힌다.

## 1. 배포 전에 정할 것

| # | 항목 | 정할 곳 | 누가 |
| --- | --- | --- | --- |
| 1 | 법인 목록 — 코드(대문자 · 숫자 2~10자, 예약어 `ALL` · `ALLORG` · `EMEA` · `ENTITIES` · `INPUTS` 제외) · 표시 이름 | `FinOps_Entities` (§4.2) | HQ |
| 2 | 법인별 메일 도메인. 도메인으로 나눌 수 없는 사용자는 개별 주소(`user@…`)를 넣는다 — 주소가 도메인보다 우선한다 | `FinOps_Entities.EmailDomains` (`;` 구분) | HQ + 법인 담당자 |
| 3 | 법인별 Azure 구독 ID (Copilot 크레딧이 청구되는 구독) | `FinOps_Entities.SubscriptionIds` (`;` 구분) | Azure · 청구 담당 |
| 4 | 운영 SharePoint 사이트 URL | `VITE_FINOPS_SP_SITE` 또는 Setup (§3 · §4) | SharePoint 관리자 |
| 5 | Azure 계약 종류 (EA · MCA 등) | 비용 보기 설정 (§2.3) | 청구 담당 |
| 6 | Copilot P3 예약을 고르는 기준 | `--reservation-pattern` (기본 `copilot`) (§6) | Azure 담당 |
| 7 | 수집기 실행 계정 · 실행 PC | §2 · §6 | IT |
| 8 | 법인 담당자 · HQ 명단 (그룹 권장) | 리스트 권한 (§5) | HQ |
| 9 | 앱을 올릴 Power Platform 환경 | `ms app init -e <환경 ID>` (§3) | Power Platform 관리자 |
| 10 | 앱 실행 라이선스 | Power Apps Premium 또는 Copilot Managed Runtime 을 포함한 지출 정책 (§3.1) | M365 관리자 |
| 11 | 사용자 이름 표시 승인 (법인마다) | 앱 "Show names" = `FinOps_Inputs_<코드>.ShowUserNames` (월마다). 기본은 꺼짐(이름 가림) | 각 법인 담당자 (개인정보 · 노사 확인) |

- 한 법인 = 하나 이상의 구독. 비용은 그 구독의 **Copilot 크레딧 비용만** 센다(`MeterCategory` = `Microsoft Copilot Studio`) — 같은 구독의 다른 Azure 비용은 빠진다.
- 종량제(PAYG) 할인율 = 법인별 `FinOps_Inputs_<코드>.DiscountRate` (종량제 크레딧 단가에만 적용, P3 Tier 금액에는 미적용). 단가 = 수집기가 모은 종량제 정가(retail list price).
- 이력은 **첫 실행부터 쌓인다.** 매 실행은 최근 2일 + 최근 2개월의 월 값만 다시 모으므로 운영 시작일에 맞춰 첫 실행을 한다.

## 2. 수집기 Entra 앱 등록과 권한

수집기는 **위임(사용자) 토큰**으로만 돈다. Copilot 비용 API 가 위임 권한만 지원하기 때문이다 ([userUsageRecords 목록](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/cost-management/costmanagementuserusagerecord-list) — "Application: Not supported"). 위임 접근은 **앱과 로그인한 사용자 둘 다** 권한이 있어야 한다 ([권한 · 동의 개요](https://learn.microsoft.com/en-us/entra/identity-platform/permissions-consent-overview)). 그래서 §2.2(앱 등록의 권한)와 §2.3(실행 계정의 역할)을 둘 다 갖춘다.

Power Automate 워크플로 + Office Script 로 수집한다면 이 절 대신 [워크플로 문서](en/collector-workflow.md)의 연결 · 권한을 따른다.

### 2.1 앱 등록 (한 번, 관리자)

- [ ] 내 테넌트에 **단일 테넌트** 앱을 등록한다 (이름 예: "FinOps Collector").
- [ ] Authentication → **Allow public client flows = Yes**. 디바이스 코드 흐름은 공용 클라이언트 설정이 필요하다 ([데스크톱 앱 구성](https://learn.microsoft.com/en-us/entra/identity-platform/scenario-desktop-app-configuration#enable-public-client-flow)).
- [ ] 비밀 · 인증서는 만들지 않는다. 수집기는 client id 와 디바이스 코드 로그인만 쓴다 (`collector/auth.ts`).

### 2.2 위임 권한 — `collector/auth.ts` 가 요청하는 그대로

| 리소스 | 범위 (auth.ts 의 문자열) | 언제 | 관리자 동의 |
| --- | --- | --- | --- |
| Microsoft Graph | `https://graph.microsoft.com/CopilotCostManagement-UserData.Read.All` | 매 수집 (사용자별 하루 크레딧) | **확인 필요** ¹ |
| 〃 | `https://graph.microsoft.com/CopilotCostManagement-Policy.Read.All` | 매 수집 (지출 정책) | **확인 필요** ¹ |
| 〃 | `https://graph.microsoft.com/CopilotCostManagement-Assignment.Read.All` | 매 수집 (정책에 할당된 그룹) | **확인 필요** ¹ |
| 〃 | `https://graph.microsoft.com/User.Read.All` | 매 수집 (사용자 목록: id · 이름 · 메일 · UPN · 부서) | 필요 ² |
| 〃 | `https://graph.microsoft.com/GroupMember.Read.All` | 매 수집 (그룹 전이 구성원) | 필요 ² |
| 〃 | `https://graph.microsoft.com/Sites.ReadWrite.All` | `FinOps_Entities` 읽기 · `--execute` (리스트 행 쓰기) | 불필요 ² |
| Azure Resource Manager | `https://management.azure.com/user_impersonation` | Azure 단계 (구독 · 비용 · 예약). `--no-azure` 면 건너뜀 | **확인 필요** ³ |
| SharePoint | `https://<tenant>.sharepoint.com/AllSites.Manage` | `--setup` 만 (리스트 · 열 만들기) | **확인 필요** ⁴ |
| — | `offline_access` | 로그인 저장 (refresh token) | — |

1. Copilot 비용 권한 3개는 [Graph 권한 참조](https://learn.microsoft.com/en-us/graph/permissions-reference)에 없어서 "관리자 동의 필요" 값을 확인하지 못했다. [Copilot 비용 관리 개요](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/cost-management/overview)는 이 권한들이 Entra 권한 선택 화면에 **안 보일 수 있고**, 그때는 범위 이름으로 [테넌트 관리자 동의 요청](https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent#request-the-permissions-from-a-directory-admin)을 하라고 적는다. 테스트 테넌트에서는 관리자 동의 전에는 403 이었고, 동의 뒤에는 사용량 · 정책이 수집됐다. **관리자 동의를 주는 것으로 진행한다.**
2. [Graph 권한 참조](https://learn.microsoft.com/en-us/graph/permissions-reference)의 위임 권한 `AdminConsentRequired` 값: `User.Read.All` = Yes (`User.ReadBasic.All` = No 지만 `department` 를 못 읽는다), `GroupMember.Read.All` = Yes, `Sites.ReadWrite.All` = No.
3. ARM `user_impersonation` 의 동의 요구는 Learn 에서 찾지 못했다.
4. SharePoint 리소스의 `AllSites.Manage` 동의 요구는 Learn 에서 찾지 못했다. 코드(`collector/run.ts` 도움말)는 "admin consent on your app registration" 이라고 적는다. **앱 Setup 탭으로 리스트를 만들면 이 권한은 필요 없다** (§4.1).

동의를 줄 때:

- [ ] Entra 포털 앱 등록 → API permissions → **Grant admin consent**, 또는 `POST /v1.0/oauth2PermissionGrants`.
- [ ] ⚠️ `az ad app permission admin-consent` 는 쓰지 않는다 — 기존 동의를 지운다(AADSTS65001, `docs/collector.md`).
- [ ] Copilot 비용 권한이 선택 화면에 없으면 위 각주 1 의 관리자 동의 요청 URL 로 준다.

줄일 수 있는지 검토할 것 (**확인 필요**, 코드 변경 필요):

- 사용자 목록은 `User.Read.All` 이다 — `Department` 열(부서) 때문이다. 부서가 필요 없으면 `User.ReadBasic.All` 로 줄일 수 있다 (그때 `department` 는 `null` 로 와서 열이 비고, 법인 판정은 메일 주소 · 도메인이라 영향 없음).
- `Sites.ReadWrite.All` → `Sites.Selected`: `run.ts` 계획 출력은 대안으로 적지만 `auth.ts` 는 `Sites.ReadWrite.All` 만 요청한다.

### 2.3 실행 계정의 역할

수집기를 돌리는 사용자 계정에 아래 역할을 준다. 호출 목록은 `collector/api.ts` 기준이다.

| 호출 | 필요한 역할 · 설정 | 범위 | 근거 |
| --- | --- | --- | --- |
| `GET /beta/copilot/costManagement/usageReports/userUsageRecords` · `GET …/spendingPolicies` · `GET …/spendingPolicies/{id}/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups` | **확인 필요** ⁵ | 테넌트 (디렉터리 역할) | [개요](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/cost-management/overview) |
| `GET /v1.0/users` · `GET /v1.0/groups/{id}/transitiveMembers/microsoft.graph.user` | §2.2 위임 권한. 추가 디렉터리 역할이 필요한지는 **확인 필요** (디렉터리 읽기를 제한했는지) | 테넌트 | — |
| `GET /subscriptions?api-version=2022-12-01` | 구독마다 역할 하나 이상. 아래 Cost Management Reader 에 `Microsoft.Resources/subscriptions/read` 가 들어 있다 | `FinOps_Entities` 의 모든 구독 | [기본 제공 역할](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/management-and-governance) |
| `POST /subscriptions/{id}/providers/Microsoft.CostManagement/query?api-version=2026-06-01` | **Cost Management Reader**(또는 Reader · Contributor · Owner). EA 면 "AO view charges", MCA 면 청구 프로필의 "Azure charges" 설정도 켜져 있어야 한다 | `FinOps_Entities` 의 모든 구독 | [Cost Management 데이터 접근](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/assign-access-acm-data) · [범위와 역할](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/understand-work-scopes) |
| `GET /providers/Microsoft.Capacity/reservations?api-version=2022-11-01` | **Reservations Reader** (테넌트의 모든 예약 읽기, 할당 범위 `/providers/Microsoft.Capacity`) | 테넌트 | [예약 권한](https://learn.microsoft.com/en-us/azure/cost-management-billing/reservations/view-reservations) · [기본 제공 역할](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/management-and-governance) |
| `GET /providers/Microsoft.Capacity/reservationorders/{orderId}/reservations/{id}/providers/Microsoft.Consumption/reservationSummaries?grain=monthly&api-version=2026-06-01` | Reservations Reader 로 본다 — [예약 사용률](https://learn.microsoft.com/en-us/azure/cost-management-billing/reservations/reservation-utilization)은 "예약에 대한 RBAC 접근"이 필요하다고 적는다. [REST 참조](https://learn.microsoft.com/en-us/rest/api/consumption/reservations-summaries/list-by-reservation-order-and-reservation)에는 역할이 없다 → 첫 `--dry-run` 으로 **확인 필요** | 테넌트 / 예약 | 왼쪽 |
| `GET https://prices.azure.com/api/retail/prices?currencyCode='USD'&$filter=meterName eq 'Pay As You Go Copilot Credit'` | 없음 — 인증 없는 공개 API | — | [Retail Prices API](https://learn.microsoft.com/en-us/rest/api/cost-management/retail-prices/azure-retail-prices) |
| SharePoint 리스트 읽기 · 쓰기 (Graph `/sites/…`, 리스트 항목 POST/PATCH, `$batch`) | `FinOps_Entities` **읽기**, 쓰는 리스트의 **편집** 권한 | §5 | `collector/sink.ts` · `setup.ts` `PERMISSION_GUIDE` |

5. [개요](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/api/admin-settings/cost-management/overview)는 읽기 사용자로 Global Reader · Billing Administrator(FinOps), 정책 관리자로 AI Administrator · License Administrator 를 들고, 403 `Authorization_RequestDenied` 를 "권한 또는 자격 있는 디렉터리 역할이 없음"으로 설명한다. 하지만 **API 별 필수 디렉터리 역할은 적혀 있지 않다.** `docs/collector.md` 는 Billing Administrator · Global Reader · AI Administrator 중 하나로 적었다. 수집기는 로그인 뒤 `Signed in as … — directory roles: …` 로 토큰의 역할을 출력하므로 첫 `--dry-run` 에서 확인한다. 또 이 API 는 `/beta` 이고 "production 에서 지원되지 않는다"고 적혀 있다 (개요).

- Reservations Reader 를 테넌트 범위로 주려면 그 사람에게 User Access Administrator 권한이 있어야 하고, 전역 관리자는 [액세스 권한 상승](https://learn.microsoft.com/en-us/azure/role-based-access-control/elevate-access-global-admin)으로 얻는다 ([예약 권한](https://learn.microsoft.com/en-us/azure/cost-management-billing/reservations/view-reservations)).
- 구독에 Cost Management Reader 를 주려면 그 구독의 User Access Administrator(또는 Owner)가 필요하다 ([Cost Management 데이터 접근](https://learn.microsoft.com/en-us/azure/cost-management-billing/costs/assign-access-acm-data)).

### 2.4 로그인 저장과 수명

- 첫 실행에 디바이스 코드로 로그인하면 refresh token 을 `~/.finops-collector/<client id>.login` 에 저장한다. Windows 에서는 **DPAPI(현재 사용자 · 이 PC)** 로 암호화하므로 **같은 Windows 사용자 · 같은 PC** 에서만 쓸 수 있다 (`collector/tokenCache.ts`).
- refresh token 기본 수명은 90일이고 쓸 때마다 새 토큰으로 바뀐다. 수집기는 새 토큰을 다시 저장한다 (`auth.ts`). 사용자의 비밀번호 변경 · 관리자의 토큰 취소 등이면 무효가 된다 ([refresh token](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens)).
- 저장된 로그인을 갱신하지 못하면 수집기는 `The saved sign-in could not be refreshed … — signing in again.` 을 출력하고 디바이스 코드 로그인을 다시 시작한다. 스케줄 실행에서는 사람이 다시 로그인해야 한다.
- 조건부 액세스(로그인 빈도 · MFA 등)가 저장된 로그인을 얼마나 유지하게 두는지는 **확인 필요**.

## 3. 앱 배포 (Copilot Managed Runtime)

이 앱은 Copilot Managed Runtime(미리 보기) 앱이고 CLI `@microsoft/managed-apps-cli`(명령 `ms`)로 관리한다 ([CLI 참조](https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/developer/apps/ms-cli-command-reference)). 아래 명령은 Learn 참조와 `ms … --help`(0.32.x)로 확인한 것만 적었다. CLI 대신 **Copilot Code** 에 이 저장소의 zip 을 올려 앱으로 만들 수도 있다 — 그 뒤 사이트 · 법인 설정(§4)은 같다.

### 3.1 사전 조건

- [ ] **CLI 로 앱 만들기 허용**: 기본값은 꺼짐. Global Administrator 또는 Power Platform Administrator 가 환경 설정 · 환경 그룹 규칙으로 켠다 ([관리자 개요](https://learn.microsoft.com/en-us/microsoft-365/admin/manage/apps/)).
- [ ] **실행 라이선스**: 앱을 여는 사람마다 Power Apps Premium 라이선스가 있거나, Copilot Managed Runtime 을 포함한 지출 정책(Copilot Credits)에 들어 있어야 한다. 공유만으로는 실행 비용이 해결되지 않는다 ([관리자 개요](https://learn.microsoft.com/en-us/microsoft-365/admin/manage/apps/)).
- [ ] **환경**: `--environment-id` 를 생략하면 개인 개발자 환경을 쓴다 ([CLI 참조](https://learn.microsoft.com/en-us/microsoft-365/copilot-managed-runtime/developer/apps/ms-cli-command-reference)). 운영용 환경을 정해 그 ID 를 쓴다.
- [ ] **DLP**: SharePoint 커넥터가 그 환경의 DLP · 커넥터 정책에서 허용되는지 `ms connector list --search sharepoint` 로 본다 (출력에 DLP · ACP 상태가 나온다).

### 3.2 배포 순서

```powershell
ms auth login                                       # 브라우저 로그인 (배포 담당 계정)
ms auth status                                      # 활성 계정 확인

# (선택) 모든 사용자의 사이트를 빌드에 고정 — 비워 두면 각 관리자가 Setup 탭에서 정한다
#   .env:  VITE_FINOPS_SP_SITE=https://<tenant>.sharepoint.com/sites/<site>

# 이 폴더를 내 환경의 앱으로 바꾼다 — ms.config.json 에 내 appId · environmentId 가 써진다
ms app init --display-name "Consumption Central App" --environment-id <환경 ID>

ms app build                                        # 빌드 (끝날 때까지 기다린다)
ms app build-status --commit <sha>                  # (선택) 빌드 상태 · --show-log 로 로그
ms app deploy --commit <sha>                        # 성공한 빌드를 live 로 (기본 HEAD)
ms app info                                         # 앱 구성 · 연결된 환경 확인
ms app play --no-browser                            # live URL 출력
```

1. **앱 등록**: 저장소에 다른 환경의 `ms.config.json` 이 들어 있으면 `ms app init` 이 "이미 앱인 폴더"로 보고 실패한다. 그때는 `ms.config.json` 을 지우고(또는 빈 폴더에 `ms app create` 로 새 앱을 만든 뒤 이 코드를 옮기고) 다시 한다. `--repo native` 는 플랫폼 관리 저장소, `--repo none` 은 로컬에서 빌드해 올리는 방식이다 (`ms app init --help`).
2. **SharePoint 데이터 원본**: `generated/` 는 `ms app add data-source --connector sharepointonline --as action --use-sso` 로 만든 것이다. 새 환경에서 연결 참조(`connectionReferences`)가 없다고 나오면 이 명령을 다시 실행한다 — **확인 필요**. `generated/` 는 손으로 고치지 않는다.
3. **Git 기반 앱**(`repoType: native`)은 커밋을 플랫폼 저장소에 push 하면 빌드되고, `ms app deploy --commit <sha>` 로 그 커밋을 올린다. `repoType: none` 이면 `ms app deploy` 가 로컬에서 빌드 · 업로드한다 (`ms app deploy --help`).
4. 앱 소유자가 앱을 열어 **Setup 탭**에서 사이트와 법인을 설정한다 (§4).
5. **공유**: `ms app share <이메일 또는 Entra 개체 ID, 쉼표 구분> --access play`. 사용자 · 그룹 모두 된다. 법인 담당자 · HQ 를 담은 보안 그룹으로 공유하면 관리가 쉽다. `ms app share list --access play` 로 확인한다. 테넌트 전체 링크(`ms app share link create`)는 필요할 때만 쓴다.

- **앱 공유 ≠ 데이터 권한.** 공유는 앱을 열 수 있게만 한다. 어떤 법인 데이터를 보는지는 §5 의 리스트 권한으로 정해진다.
- 코드를 고치면 빌드 → `ms app deploy --commit <sha>` 를 다시 한다. `ms app play --mode preview` 로 live 전에 볼 수 있다 (`ms app play --help`).

## 4. SharePoint 사이트 · 리스트 · 법인

### 4.1 사이트 · 리스트 만들기 (Setup)

두 방법 모두 같은 코드(`src/data/sharepoint/setup.ts` 의 `runSetup`)를 쓴다.

| 방법 | 권한 | 비고 |
| --- | --- | --- |
| **앱 Setup 탭 → Run setup** (권장) | 사이트 소유자 권한 + 앱의 SharePoint 커넥터 연결 (SSO). Graph 관리자 동의 필요 없음 | Setup 탭은 모든 사용자에게 보이지만 쓰기는 사이트 소유자만 된다. "Check" 는 읽기만 한다 |
| 수집기 `npm run collect -- --setup` | SharePoint `AllSites.Manage` (§2.2) | `--check-only` 는 읽기만 한다. 법인은 `--entities` 또는 기존 `FinOps_Entities` 에서 읽는다 |

Setup 이 **하는 것**:

1. 사이트를 연다. 없으면 `_api/SPSiteManager/create` 로 만든다 — 웹 템플릿 `STS#3`(그룹 없는 팀 사이트, [사이트 만들기 REST](https://learn.microsoft.com/en-us/sharepoint/dev/apis/site-creation-rest)), 제목 "FinOps". 몇 분까지 기다리고, 그래도 안 열리면 "잠시 뒤 다시 실행" 경고를 낸다.
2. (앱 Setup 만) 입력한 이메일을 사이트 소유자 그룹에 넣는다. 실패해도 경고만 하고 계속한다.
3. `FinOps_Entities` 와 법인마다 리스트 2개, `FinOps_AllOrg` · `FinOps_Inputs_AllOrg` 를 만들고(일반 목록, `BaseTemplate` 100) 열 · 인덱스 · 고유 제약을 만든다. 예전 이름의 전사 리스트가 있으면 데이터를 유지한 채 새 이름으로 바꾼다 (§0).
4. 권한 단계는 **건너뛴다**(`skipped`). 결과 화면에 §5 의 안내(`PERMISSION_GUIDE`)를 보여 준다.

Setup 이 **하지 않는 것**: 권한 변경(모든 리스트가 사이트 권한을 상속한다) · 수집 행 넣기 · 무엇이든 지우기 · 이미 있는 열의 형식 고치기(경고만). 다시 실행하면 빠진 것만 만든다(멱등). 법인을 추가하면 Setup 을 다시 실행해 그 법인의 리스트 2개를 만든다.

- [ ] 셀프 서비스 사이트 생성이 막혀 있으면 SharePoint 관리자가 사이트를 먼저 만들고, 그 URL 을 Setup 에 넣는다.
- [ ] 모든 사용자에게 같은 사이트를 쓰게 하려면 `.env` 의 `VITE_FINOPS_SP_SITE` 에 넣고 다시 배포하거나(§3.2), 사용자에게 `?site=<url>` 이 붙은 앱 링크를 준다. Setup 이 저장한 값은 그 브라우저에만 적용된다.

### 4.2 법인 표 — `FinOps_Entities`

| 열 | 내용 | 예 (픽스처) |
| --- | --- | --- |
| `Title` | 법인 코드 (리스트 이름 `FinOps_<코드>` 에 쓰인다) | `ENT05` |
| `EntityName` | 화면 이름 (비면 "Entity N") | `Contoso Sales` |
| `EmailDomains` | `;` 구분 메일 도메인. `@` 가 들어간 값은 그 주소 하나 — 도메인보다 우선한다 | `ent05.example.com;siteowner@contoso.onmicrosoft.com` |
| `SubscriptionIds` | `;` 구분 Azure 구독 ID | `00000000-0000-4000-8000-000000000002` |

- 같은 도메인 · 주소 · 구독을 두 법인에 넣으면 오류다. 메일 도메인 하나를 두 법인이 같이 쓰면 사용자 주소를 하나씩 넣어 나눈다.
- 어느 법인에도 맞지 않는 사용자는 "unclassified" 로 세고 사용량을 쓰지 않는다. 첫 `--dry-run` 에서 그 수를 확인하고 표를 보완한다.
- 구독이 없는 법인은 비용 · P3 가 비고 사용량만 나온다.

## 5. 리스트별 권한과 공유 (사이트 소유자가 SharePoint 에서 직접)

앱의 보기 범위 = **로그인한 사용자가 읽을 수 있는 리스트**이고, 수정은 `FinOps_Inputs_*` 에 편집 권한이 있을 때만이다 (`src/config/viewers.ts`). 별도 사용자 명단은 없다. `FinOps_AllOrg` 를 읽을 수 있으면 HQ 로 본다. 그래서 법인끼리 데이터를 나누려면 리스트 권한 상속을 끊어야 한다. SharePoint 는 일반적으로 상속을 끊지 말라고 권하지만([권한 상속](https://learn.microsoft.com/en-us/sharepoint/what-is-permissions-inheritance)), 이 앱은 리스트 권한이 곧 앱 권한이라 리스트 단위로 끊는다.

| 누구 | 읽기 | 편집 |
| --- | --- | --- |
| 법인 담당자 (예: ENT05) | `FinOps_ENT05` · `FinOps_Entities` | `FinOps_Inputs_ENT05` |
| HQ | `FinOps_AllOrg` · 모든 `FinOps_<코드>` · `FinOps_Entities` | `FinOps_Inputs_AllOrg` (+ 필요하면 법인 입력) |
| 수집기 실행 계정 | `FinOps_Entities` | 모든 `FinOps_<코드>` + `FinOps_AllOrg` |
| 사이트 소유자 | 전부 | 전부 (`FinOps_Entities` 편집 포함) |

순서 (법인마다, `setup.ts` `PERMISSION_GUIDE`):

- [ ] `FinOps_<코드>` · `FinOps_Inputs_<코드>` → List settings → Permissions for this list → **Stop inheriting permissions**.
- [ ] 이 법인 데이터를 보면 안 되는 사이트 그룹을 두 리스트에서 뺀다.
- [ ] 법인 담당자에게 `FinOps_<코드>` **읽기**(수집 데이터는 읽기 전용), `FinOps_Inputs_<코드>` **편집**.
- [ ] 수집기 실행 계정에 `FinOps_<코드>` **편집** (상속을 끊은 모든 법인 리스트).
- [ ] `FinOps_AllOrg` · `FinOps_Inputs_AllOrg` 도 같은 방식으로 HQ · 수집기 계정만 남긴다.
- 사람을 직접 넣기보다 법인별 SharePoint 그룹이나 보안 그룹을 만들어 넣으면 담당자 변경이 쉽다 (권장).
- HQ 화면은 `FinOps_AllOrg`(전사 합계 · 법인별 월 요약)와 법인 리스트(법인별 상세 · 사용자 행)를 **둘 다 읽는다**.

## 6. 수집기 첫 실행과 정기 실행

### 6.1 실행할 곳

- 고객이 관리하는 **Windows PC 또는 VM** 하나. 저장된 로그인이 DPAPI(현재 사용자 · 이 PC)로 묶이므로 첫 로그인 · 스케줄 실행을 **같은 Windows 사용자**로 한다 (§2.4).
- 저장소를 clone 하고 Node 로 `collector/run.ts` 를 바로 실행한다(`npm run collect` = `node --no-warnings collector/run.ts`). TypeScript 를 바로 실행하므로 이를 지원하는 Node 가 필요하다 — 최소 버전 **확인 필요**.
- 클라우드에서 무인 실행하려면 Power Automate 워크플로 + Office Script 를 쓴다 ([워크플로 문서](en/collector-workflow.md), [Office Script 문서](collector-office-script.md)).

### 6.2 첫 실행

```powershell
$T = '<테넌트 ID>'
$C = '<수집기 앱 등록 client id>'
$env:FINOPS_SITE_URL = 'https://<tenant>.sharepoint.com/sites/<site>'

# 1) 계획 (로그인 없음) — 기간 · 호출할 API · 필요한 권한 (예시 법인으로 보여 준다)
npm run collect

# 2) (선택) 리스트가 다 있는지 읽기만 — AllSites.Manage 가 필요하다. 앱 Setup 탭의 "Check" 로 대신할 수 있다
npm run collect -- --setup --check-only --tenant $T --client-id $C

# 3) 읽기만 — API 를 호출하고 collector/out/<시각>/ 에 JSON 을 남긴다. FinOps_Entities 만 읽고 리스트에 쓰지 않는다
npm run collect -- --dry-run --tenant $T --client-id $C

# 4) 첫 적재 — 리스트에 합쳐 쓴다. 다시 실행해도 안전하다
npm run collect -- --execute --tenant $T --client-id $C
```

- 첫 로그인은 화면의 코드를 `https://microsoft.com/devicelogin` 에 입력한다. 출력에 코드가 나오므로 파이프로 감싸지 않는다.
- 3) 의 출력에서 확인할 것: `Signed in as … — directory roles: …` · `Granted Graph scopes: …` (§2.2 범위가 다 있는지), 실패한 단계(`N step(s) failed: …`), 법인 판정이 안 된(unclassified) 사용자 수, `collector/out/<시각>/raw-samples.json`(엔드포인트별 실제 응답 표본).
- `Reservations` 단계에서 `--reservation-pattern`(기본 `copilot`)이 실제 Copilot P3 예약을 고르는지 본다 (`docs/collector.md`).
- **백필 없음**: 첫 `--execute` 도 기본값이면 최근 2일 + 최근 2개월의 월 값만 쓴다. API 가 주는 범위 안에서는 `--days` · `--months` 를 늘려 더 받을 수 있지만, 그 이전 이력은 채울 수 없다.

### 6.3 정기 실행

- **매일 06:00 UTC** `--execute` — 전날 UTC 데이터가 확정된 뒤다 (`docs/collector.md`). 현지 시간대에 맞게 바꿔 등록한다. Windows 작업 스케줄러에 §6.1 의 그 사용자로 등록하고, 출력을 날짜별 로그 파일로 남긴다.
- 매 실행이 최근 2개월을 다시 쓰므로 월 마감 보정은 매일 실행에 들어간다. `docs/collector.md` 는 추가로 "매월 2일 `--months 3`" 을 권한다.
- 종료 코드로 감시한다 (`collector/run.ts`):

| 코드 | 뜻 |
| --- | --- |
| `0` | 성공 |
| `1` | 설정 · 인증 오류 (사이트 없음 · 유효한 법인 없음 포함) |
| `2` | 일부 단계 또는 쓰기 실패. 성공한 부분은 이미 적재되어 있다. 실패한 날 · 달은 0 으로 쓰지 않고 기존 값을 둔다 (`docs/collector.md`) |

- 로그에 `signing in again` 이 나오면 저장된 로그인이 끝난 것이다 → 그 PC 에서 그 사용자로 수동 실행해 다시 로그인한다.
- 완전 무인 실행(전용 서비스 계정 · 조건부 액세스 예외 등)은 보안 정책에 따라 정한다 — **확인 필요**.

## 7. 배포 후 확인 체크리스트

**설정**

- [ ] `FinOps_Entities` 에 모든 법인의 코드 · 이름 · 메일 도메인(또는 주소) · 구독 ID 가 있고, Setup 탭 "Check" 에 법인 표 오류가 없다.
- [ ] 사이트 URL 이 `VITE_FINOPS_SP_SITE` · `?site=` 링크 · Setup 중 하나로 정해져 있다.
- [ ] `ms.config.json` 의 앱 · 환경 ID 가 내 환경 값이다 (`ms app info`).

**수집기 권한**

- [ ] 단일 테넌트 앱 등록, 공용 클라이언트 흐름 = 예.
- [ ] §2.2 위임 권한이 추가되고 관리자 동의 상태가 "Granted".
- [ ] 실행 계정: Copilot 비용 API 읽기 역할 · 법인 구독마다 Cost Management Reader · 테넌트 Reservations Reader.
- [ ] (EA) AO view charges / (MCA) Azure charges 설정이 켜져 있다.

**SharePoint**

- [ ] Setup "Check" 가 모두 초록 — 리스트 (법인 수 × 2 + 3) · 열 · 인덱스.
- [ ] 법인 리스트 · AllOrg 리스트의 상속이 끊겨 있고 §5 표대로 권한이 있다.
- [ ] 수집기 실행 계정이 모든 `FinOps_<코드>` + `FinOps_AllOrg` 에 편집, `FinOps_Entities` 에 읽기 권한이 있다.

**앱**

- [ ] `ms app info` 의 환경이 운영 환경이고, `ms app play --no-browser` 의 live URL 이 열린다.
- [ ] 사용자에게 실행 라이선스(Power Apps Premium 또는 지출 정책)가 있다.
- [ ] `ms app share list --access play` 에 법인 담당자 · HQ 그룹이 있다.
- [ ] 법인 담당자로 열면 자기 법인만 보이고 `FinOps_Inputs_<코드>` 만 수정된다.
- [ ] HQ 로 열면 `FinOps_AllOrg` 기반 전사 합계 화면과 모든 법인이 보이고 `FinOps_Inputs_AllOrg` 를 수정할 수 있다.

**수집**

- [ ] `--dry-run` 에 403 · 실패 단계가 없고, unclassified 사용자가 예상한 수 이하다.
- [ ] P3 가 있는 법인의 `--dry-run` `costQuery` 표본에 P3 충당(Reservation/Usage) · 미사용(UnusedReservation) 행이 있다 — 비용은 `MeterCategory = Microsoft Copilot Studio` 만 세는데, P3 행이 이 분류로 나오는지는 실제 P3 가 있는 환경에서 처음 확인한다. 빠지면 조건을 고친다.
- [ ] 첫 `--execute` 종료 코드 0, `FinOps_<코드>` 와 `FinOps_AllOrg` 에 행이 생겼다. `FinOps_AllOrg` 에 `YYYY-MM|ALL` 합계 행이 있다.
- [ ] 앱 *Refresh* 뒤 각 탭에 값이 보인다 (빈 리스트면 "데이터 없음 — 수집 대기").
- [ ] 작업 스케줄러(또는 워크플로)가 매일 정해진 시각에 돌고, 다음 날 로그 · 종료 코드를 확인했다.
- [ ] 단가가 종량제 정가(retail)로 들어오고 법인별 종량제 할인율 `DiscountRate` 가 화면 계산에 반영된다.

## Upgrading from the EMEA list names

Upgrading from an older version: Setup renames `FinOps_EMEA` / `FinOps_Inputs_EMEA` to `FinOps_AllOrg` / `FinOps_Inputs_AllOrg` (data kept); in the same run it changes old total rows `YYYY-MM|EMEA` to `YYYY-MM|ALL` (same items). Do not add an entity with the code `EMEA`.

## Changing an entity code

In **Setup**, click **Load from site**, type the new code over the old one (the row shows `was OLD`), then **Run setup**. Setup renames `FinOps_OLD` / `FinOps_Inputs_OLD` to `FinOps_NEW` / `FinOps_Inputs_NEW` (rows and columns kept; the list web address keeps the old code), changes `FinOps_AllOrg` rows `YYYY-MM|OLD` to `YYYY-MM|NEW`, rewrites the code inside each entity summary row's `PolicyBilling`, and changes the code on the same `FinOps_Entities` item (order and "Entity N" number kept). If `FinOps_NEW` already exists, nothing is changed. Afterwards, update any workflow input that names the old code (for example `tables` overrides), and spending-policy names that use the old code as a word.
