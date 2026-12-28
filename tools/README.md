# 도구

| 폴더 | 내용 | 상태 |
|---|---|---|
| [`viva-engage-cowork-plugin/`](viva-engage-cowork-plugin/) | Copilot Cowork에서 Viva Engage(대화·커뮤니티 검색, 게시, 답글, 좋아요)를 쓰게 해 주는 플러그인과 원격 MCP 서버 (TypeScript, Azure Container Apps) | 코드·테스트·배포 스크립트 완성. 고객 테넌트 배포는 하지 않음 |

## viva-engage-cowork-plugin

- 원본 저장소: `kimsunki12/viva-engage-cowork-plugin`의 브랜치 `kimsunki12-viva-engage-cowork-plugin` (PR #1, 커밋 `5d7f446`). main 브랜치에는 README만 있어요.
- 사내 전용 Engage 플러그인과 같은 도구 이름을 **공개 API**(Viva Engage REST API, Microsoft Graph)만으로 구현했어요.
- 인증: 사용자 토큰을 받아 서버에서 OBO로 교환해 본인 권한으로만 동작해요.
- 시작점
  - 고객 관리자용 설치: [`docs/customer-onboarding.md`](viva-engage-cowork-plugin/docs/customer-onboarding.md)
  - 고객 자체 구독에 배포: [`docs/self-host-guide.md`](viva-engage-cowork-plugin/docs/self-host-guide.md) (`scripts/setup-entra.ps1` → `scripts/deploy-azure.ps1`)
  - 로컬 시험: `server/`에서 `npm install` → `npm test`, 실제 테넌트 없이 띄우려면 `npm run start:mock`
- 검증: CDX 테넌트 + Cowork에서 로그인 → `get_communities` 실제 응답까지 확인했어요.
- `.github/workflows/release.yml`은 하위 폴더에 있어서 이 저장소에서는 실행되지 않아요. 원본 저장소에서만 동작해요.
