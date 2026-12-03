import { describe, expect, it } from 'vitest'
import { cleanRecoveryUrl, passwordIssue, readRecoveryLink } from '../src/domain/recovery'

const base = 'https://rhythm.example.test/my-rhythm/'
const token = 'a'.repeat(64)

describe('Ссылки восстановления пароля', () => {
  it('принимает единственный токен восстановления и очищает адрес без перехода на другой домен', () => {
    const url = new URL(`${base}?untrusted=1#recovery?token_hash=${token}&redirect_to=https://untrusted.test`)
    expect(readRecoveryLink(url)).toEqual({ token })
    expect(cleanRecoveryUrl(url).href).toBe(base + '#settings')
  })

  it('помечает старые, неполные и двусмысленные ссылки недействительными', () => {
    for (const suffix of ['#recovery', '#recovery?token_hash=short', `#recovery?token_hash=${token}&token_hash=${token}`,
      '#access_token=do-not-use&type=recovery', '?error_code=otp_expired&type=recovery', '#recovery?token_hash=%0A' + token]) {
      expect(readRecoveryLink(new URL(base + suffix))).toEqual({})
    }
  })

  it('сохраняет обычную обработку подтверждения электронной почты и навигации', () => {
    expect(readRecoveryLink(new URL(base + '#type=signup&access_token=existing-callback'))).toBeNull()
    expect(readRecoveryLink(new URL(base + '?code=signup-confirmation'))).toBeNull()
    expect(readRecoveryLink(new URL(base + '#calendar'))).toBeNull()
  })

  it('проверяет повтор, минимальную длину и байтовый предел без нормализации пароля', () => {
    expect(passwordIssue('коротко', 'коротко')).toMatch(/8 символов/)
    expect(passwordIssue('xxxxxxxx', 'different')).toMatch(/не совпадают/)
    expect(passwordIssue('я'.repeat(37), 'я'.repeat(37))).toMatch(/длинный/)
    expect(passwordIssue(' много слов ', ' много слов ')).toBe('')
  })
})
