import { expect, it } from 'vitest'
import { authEmailTemplates } from '../supabase/emails/templates.mjs'

it('создаёт только четыре темы и HTML-шаблона на русском языке', () => {
  const patch = authEmailTemplates()
  const kinds = ['confirmation', 'recovery', 'email_change', 'magic_link']
  expect(Object.keys(patch)).toHaveLength(8)
  for (const type of kinds) {
    expect(patch[`mailer_subjects_${type}`]).toMatch(/^Мой ритм/)
    const body = patch[`mailer_templates_${type}_content`]
    expect(body).toContain('<html lang="ru">')
    expect(body).toContain('mailto:agk.projects@yandex.ru')
    expect(body).toContain('#ff8a35')
    expect(body).toContain('name="viewport"')
    expect(body).toContain(type === 'recovery'
      ? '{{ .SiteURL }}#recovery?token_hash={{ .TokenHash }}' : '{{ .ConfirmationURL }}')
    expect(body).not.toMatch(/<script|tracking|\{\{ \.Email \}\}/i)
  }
})
