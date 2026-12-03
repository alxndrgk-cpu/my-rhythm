export interface RecoveryLink { token?: string }

export const recoveryRequestNotice = 'Если для этого адреса есть аккаунт, на него придёт письмо со ссылкой. Проверьте также папку «Спам».'
export const invalidRecoveryLink = 'Ссылка недействительна, устарела или уже использована. Запросите новое письмо.'

export function readRecoveryLink(url: URL): RecoveryLink | null {
  const fragment = url.hash.slice(1)
  if (fragment === 'recovery' || fragment.startsWith('recovery?')) {
    const tokens = new URLSearchParams(fragment.slice('recovery?'.length)).getAll('token_hash')
    return tokens.length === 1 && /^[A-Za-z0-9_-]{16,256}$/.test(tokens[0]) ? { token: tokens[0] } : {}
  }
  // Legacy recovery callbacks must never change the app's persisted login.
  if (new URLSearchParams(fragment).getAll('type').includes('recovery') || url.searchParams.getAll('type').includes('recovery')) return {}
  return null
}

export function cleanRecoveryUrl(url: URL) {
  const clean = new URL(url)
  clean.search = ''
  clean.hash = 'settings'
  return clean
}

export function passwordIssue(password: string, confirmation: string) {
  if (Array.from(password).length < 8 || /^\s*$/.test(password)) return 'Введите не менее 8 символов.'
  if (new TextEncoder().encode(password).length > 72) return 'Слишком длинный пароль. Сократите его.'
  if (password !== confirmation) return 'Пароли не совпадают.'
  return ''
}
