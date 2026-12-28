# 셀프 호스팅 가이드 (고객 IT 관리자용)

이 가이드는 고객이 **자기 테넌트/구독 안에** Viva Engage MCP 서버를 직접 배포하고, Copilot Cowork 플러그인을 조직에 배포하는 방법을 설명합니다 (단일 테넌트 모델).
공급자가 호스팅하는 서버를 사용하는 경우에는 [고객 온보딩 가이드](customer-onboarding.md)를 보세요.

```mermaid
flowchart LR
  A[1. setup-entra.ps1] --> B[2. Teams Developer Portal<br/>OAuth 등록]
  A --> C[3. deploy-azure.ps1]
  C --> B
  B --> D[4. npm run build:plugin]
  D --> E[5. M365 관리 센터 업로드]
  E --> F[6. Cowork에서 테스트]
```

## 0. 사전 요구 사항

| 항목 | 내용 |
|---|---|
| Azure 구독 | 리소스 그룹에 대한 **Owner** 또는 Contributor + User Access Administrator (AcrPull 역할 할당 때문) |
| Entra 역할 | 앱 등록: **애플리케이션 관리자**. 관리자 동의: **애플리케이션 관리자 / 클라우드 애플리케이션 관리자** 이상 (위임 권한만 사용하므로 전역 관리자 불필요) |
| Viva Engage | **네이티브 모드** 네트워크 (레거시/외부 네트워크 불가) |
| Copilot Cowork | 테넌트에서 사용 가능 + 사용자에게 Microsoft 365 Copilot 라이선스. 필요한 경우 Copilot 크레딧/지출(billing) 정책 활성화 |
| 로컬 도구 | PowerShell 7+, [Azure CLI](https://aka.ms/azcli) 2.60+, Node.js 20+ (플러그인 zip 빌드용), Git |

> Docker는 필요하지 않습니다. 이미지는 `az acr build`로 Azure에서 빌드됩니다.

```powershell
git clone <이 저장소 또는 전달받은 소스> viva-engage-mcp
cd viva-engage-mcp
az login --tenant <your-tenant-id>
az account set --subscription <subscription-id>
```

## 1. Entra 앱 등록 — `scripts/setup-entra.ps1`

```powershell
./scripts/setup-entra.ps1                               # 기본: 단일 테넌트, 비밀은 클립보드로
./scripts/setup-entra.ps1 -KeyVaultName contoso-kv      # 비밀을 Key Vault에 저장
```

스크립트가 수행하는 작업 (여러 번 실행해도 안전 — 같은 표시 이름의 앱을 재사용):

- 앱 등록 생성 (`AzureADMyOrg`), 리디렉션 URI `https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect`
- API 노출: `api://<appId>/access_as_user`, v2 액세스 토큰
- 위임 권한: Viva Engage(Yammer) `user_impersonation`, Microsoft Graph `Community.Read.All`, `openid`, `profile`, `offline_access`
- 서비스 주체 생성 + **관리자 동의** (실패 시 동의 URL 출력)
- 클라이언트 비밀 생성 — 화면에 출력하지 않고 Key Vault 저장 또는 클립보드 복사

마지막에 **ClientId / TenantId** 와 Teams Developer Portal 입력값, 다음에 실행할 명령이 출력됩니다.

> 관리자 동의를 나중에 따로 하려면 `-SkipAdminConsent` 후 애플리케이션 관리자 / 클라우드 애플리케이션 관리자 이상 계정으로
> 스크립트가 출력한 **Admin consent URL** 을 엽니다. 형식:
> `https://login.microsoftonline.com/<tenantId>/adminconsent?client_id=<appId>&redirect_uri=https%3A%2F%2F<server>%2Fconsent-complete`
> (`redirect_uri`는 2단계 배포 후 `-ServerUrl`로 재실행해야 포함됩니다.)

## 2. Azure 배포 — `scripts/deploy-azure.ps1`

```powershell
./scripts/deploy-azure.ps1 -ResourceGroup rg-viva-engage-mcp -Location koreacentral `
  -ClientId <appId> -TenantId <tenantId>                # 비밀은 프롬프트로 입력(SecureString)
# 또는 -KeyVaultName contoso-kv  (1단계에서 Key Vault에 저장한 경우)
# 쓰기 도구(게시/답글/반응/첨부)까지 허용하려면 -EnableWriteTools
```

수행 작업:

1. 리소스 그룹 생성
2. Azure Container Registry 생성(없을 때) → `az acr build` 로 `server/` 이미지 빌드
3. 사용자 할당 관리 ID 생성 + ACR **AcrPull** 역할 부여
4. `infra/main.bicep` 배포 (Log Analytics, Container Apps 환경, 컨테이너 앱). `ENTRA_ALLOWED_TENANT_IDS` = 우리 테넌트로 제한
5. `/healthz` 확인 후 **MCP_SERVER_URL** (`https://<app>.<region>.azurecontainerapps.io/mcp`) 출력

배포 후 관리자 동의 완료 페이지(`/consent-complete`)를 앱의 리디렉션 URI로 등록합니다 (새 비밀은 만들지 않음):

```powershell
./scripts/setup-entra.ps1 -ServerUrl https://<app>.<region>.azurecontainerapps.io -SkipSecret
```

이후 출력되는 동의 URL은 동의 후 Teams 페이지(`Code is null or empty` 오류) 대신 서버의 **"관리자 동의가 완료되었습니다"** 페이지로 돌아옵니다.

## 3. Teams Developer Portal — OAuth 클라이언트 등록

[Teams Developer Portal](https://dev.teams.microsoft.com) → **Tools → OAuth client registration → Register client**. 1단계 출력값을 그대로 사용합니다.

| 필드 | 값 |
|---|---|
| Registration name | 예: `Viva Engage MCP` |
| Base URL | 2단계의 서버 주소 (`/mcp` 제외) |
| Restrict usage by org | **My organization only** |
| Restrict usage by app | Any Teams app (기본) |
| Client ID / Client secret | 1단계의 ClientId / 비밀 |
| Authorization endpoint | `https://login.microsoftonline.com/<tenantId>/oauth2/v2.0/authorize` |
| Token / Refresh endpoint | `https://login.microsoftonline.com/<tenantId>/oauth2/v2.0/token` |
| Scope | `api://<appId>/access_as_user,offline_access` ← **쉼표로 구분** |

저장 후 표시되는 **OAuth client registration ID** 를 복사합니다 (= 매니페스트의 `referenceId`).

## 4. 플러그인 패키지 빌드

```powershell
npm ci --prefix server
npm run build:plugin -- --mcp-url https://<app>.<region>.azurecontainerapps.io/mcp --reference-id <registration ID> `
  --out dist/viva-engage-plugin.zip
```

기본값은 **manifest v1.29** (URL-only 커넥터, `tools/` 폴더 없음)이며 Cowork 업로드가 검증된 형식입니다. `--tool-description` 옵션은 사용하지 마세요 (아래 문제 해결 참고).

## 5. 조직에 배포

- **관리자 (권장)**: [Microsoft 365 관리 센터](https://admin.microsoft.com) → **설정 → 통합 앱 → 사용자 지정 앱 업로드** → zip 선택 → 대상 사용자/그룹 지정
- **개인 테스트**: Cowork → **Customize → Upload plugin** → zip 선택

## 6. 테스트

1. Cowork에서 플러그인을 켜고 "내가 속한 Viva Engage 커뮤니티 보여줘" 같은 요청을 합니다.
2. 처음 한 번 **Sign in** 카드가 나타나면 로그인합니다 (회사 계정).
3. 커뮤니티 목록이 반환되면 완료입니다. 사용 가능한 기능 목록은 [고객 온보딩 가이드](customer-onboarding.md#5-사용-가능한-기능과-사용-불가능한-기능)를 참고하세요.

서버 로그: Azure Portal → 컨테이너 앱 → **Log stream**, 또는
`az containerapp logs show -g rg-viva-engage-mcp -n viva-engage-mcp --follow`

## 업데이트

| 변경 | 해야 할 일 |
|---|---|
| 서버 코드 (도구 동작, 버그 수정) | `git pull` 후 `deploy-azure.ps1` 재실행 (새 `-ImageTag`). 사용자 측 조치 없음 |
| 쓰기 도구 켜기/끄기 | `deploy-azure.ps1 ... -EnableWriteTools` (또는 제외) 재실행 |
| 매니페스트 / 스킬 변경 | `build:plugin` 으로 zip 재빌드 → 관리 센터에서 **업데이트**(재업로드). `version` 을 올리세요 (`PLUGIN_VERSION`) |
| 클라이언트 비밀 만료 | `setup-entra.ps1` 재실행(새 비밀 추가) → `deploy-azure.ps1` 재실행 + Developer Portal OAuth 등록의 비밀도 교체 |

## 문제 해결

| 증상 | 원인 / 해결 |
|---|---|
| 업로드 시 `InvalidAgentConnector ... mcp tool description file ./tools/viva-engage-tools.json not found` | v1.28 + `mcpToolDescription` 패키지입니다. `--tool-description` 없이 기본(v1.29)으로 다시 빌드하세요 |
| 로그인 후 `AADSTS65001` (동의 필요) | 관리자 동의 누락. 1단계 동의 URL을 애플리케이션 관리자 / 클라우드 애플리케이션 관리자 이상 계정으로 열어 승인 |
| 동의 후 Teams 페이지에 `Code is null or empty` | `redirect_uri` 없는 동의 URL을 사용함. 동의 자체는 완료된 것(주소창 `admin_consent=True`). 다음부터는 `-ServerUrl`로 재실행해 출력된 URL 사용 |
| 동의 URL에서 `AADSTS50011` (redirect URI 불일치) | `<server>/consent-complete` 가 앱 리디렉션 URI에 없음. `setup-entra.ps1 -ServerUrl <서버> -SkipSecret` 재실행 |
| `AADSTS70011` / invalid scope | Developer Portal Scope를 **쉼표**로 구분했는지 확인: `api://<appId>/access_as_user,offline_access` |
| `AADSTS50020` / 다른 테넌트 사용자 | 단일 테넌트 앱입니다. 이 테넌트 사용자만 사용 가능 (의도된 동작) |
| 도구 호출이 401/403 | 서버의 `ENTRA_CLIENT_ID` 와 OAuth 등록의 Client ID 일치 여부, `ENTRA_ALLOWED_TENANT_IDS` 확인 |
| Engage API 오류 (`403`/`network not in native mode`) | Engage 네트워크가 네이티브 모드인지, 사용자에게 Viva Engage 라이선스가 있는지 확인 |
| Cowork에 플러그인이 보이지 않거나 실행되지 않음 | Cowork 사용 가능 여부, Copilot 라이선스, 크레딧/지출 정책 활성화, 관리 센터 배포 대상 확인 |
| `deploy-azure.ps1` 이 AcrPull 단계에서 실패 | 리소스 그룹에 대한 Owner / User Access Administrator 권한 필요 |
| 컨테이너가 이미지 pull 실패 | 역할 전파 지연. 몇 분 후 `deploy-azure.ps1` 재실행 |
