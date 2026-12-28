// 로그인 유지: 디바이스 코드 로그인 한 번으로 받은 refresh token 을 이 PC 의 사용자 계정으로만 풀 수 있게 보호해 저장하고,
// 다음 실행부터는 재로그인 없이 refresh 한다. (비밀번호는 저장하지 않는다 — refresh token 만.)
//  - Windows: DPAPI (PowerShell ConvertFrom-SecureString) — 같은 Windows 사용자 · 같은 PC 에서만 복호화된다.
//  - 그 밖: 파일 권한 0600 (평문) — 경고를 출력한다.
// 지우려면 `npm run collect -- --logout`.
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export interface CachedLogin {
  refreshToken: string
  tenant: string
  clientId: string
  savedAt: string
}

export interface Protector {
  name: string
  protect(plain: string): string
  unprotect(protectedText: string): string
}

const PS = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command']

/** Windows DPAPI: 현재 사용자 + 이 PC 에 묶인 암호화 */
export const dpapiProtector: Protector = {
  name: 'Windows DPAPI (current user, this PC)',
  protect: (plain) => execFileSync('powershell', [...PS, '$t=[Console]::In.ReadToEnd(); ConvertTo-SecureString $t -AsPlainText -Force | ConvertFrom-SecureString'], { input: plain, encoding: 'utf8' }).trim(),
  unprotect: (text) =>
    execFileSync(
      'powershell',
      [...PS, '$s=[Console]::In.ReadToEnd().Trim(); $ss=ConvertTo-SecureString $s; [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($ss))'],
      { input: text, encoding: 'utf8' },
    ).trim(),
}

export const plainProtector: Protector = { name: 'plain file (mode 0600)', protect: (p) => p, unprotect: (p) => p }

export const defaultProtector = (): Protector => (process.platform === 'win32' ? dpapiProtector : plainProtector)

export function cachePath(clientId: string, home = homedir()): string {
  return join(home, '.finops-collector', `${clientId}.login`)
}

export function saveLogin(path: string, login: CachedLogin, protector: Protector = defaultProtector()): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, protector.protect(JSON.stringify(login)), { mode: 0o600 })
  try {
    chmodSync(path, 0o600)
  } catch {
    /* Windows 에서는 ACL 이 사용자 프로필로 이미 제한된다 */
  }
}

export function loadLogin(path: string, protector: Protector = defaultProtector()): CachedLogin | undefined {
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(protector.unprotect(readFileSync(path, 'utf8'))) as CachedLogin
    return parsed.refreshToken ? parsed : undefined
  } catch {
    return undefined
  }
}

export function clearLogin(path: string): boolean {
  if (!existsSync(path)) return false
  rmSync(path, { force: true })
  return true
}
