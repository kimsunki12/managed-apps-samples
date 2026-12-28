// 테스트 법인 표: 모든 테스트 파일이 가장 먼저 불러온다 (앱 · 수집기는 FinOps_Entities 를 읽어 setEntities 를 부른다)
import { FIXTURE_ENTITIES } from '../../collector/fixtures.ts'
import { setEntities } from '../../src/config/countries.ts'

setEntities(FIXTURE_ENTITIES)
