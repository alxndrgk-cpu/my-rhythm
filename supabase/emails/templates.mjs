const support = 'agk.projects@yandex.ru'
const logo = 'https://alxndrgk-cpu.github.io/my-rhythm/icons/icon-192.png'

function email({ title, description, action, link = '{{ .ConfirmationURL }}', note }) {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="dark">
  <meta name="supported-color-schemes" content="dark">
  <title>${title} · Мой ритм</title>
</head>
<body style="margin:0;padding:0;background:#101216;color:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;-webkit-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#101216" style="width:100%;background:#101216;">
    <tr><td align="center" style="padding:20px 12px;">
      <!--[if mso]><table role="presentation" width="540" cellspacing="0" cellpadding="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="#1b1f26" style="width:100%;max-width:540px;background:#1b1f26;border:1px solid #353b45;border-radius:16px;">
        <tr><td style="padding:24px;">
          <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
            <td style="padding-right:12px;"><img src="${logo}" width="42" height="42" alt="" style="display:block;width:42px;height:42px;border:0;border-radius:10px;"></td>
            <td style="color:#ff8a35;font-size:18px;font-weight:700;line-height:24px;">Мой ритм</td>
          </tr></table>
          <h1 style="margin:24px 0 10px;color:#f5f5f7;font-size:25px;line-height:32px;font-weight:700;">${title}</h1>
          <p style="margin:0 0 20px;color:#d6d9de;font-size:16px;line-height:24px;">${description}</p>
          <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td bgcolor="#ff8a35" style="background:#ff8a35;border-radius:10px;mso-padding-alt:12px 18px;">
            <a href="${link}" style="display:inline-block;padding:12px 18px;color:#101216;font-size:16px;line-height:22px;font-weight:700;text-decoration:none;border-radius:10px;mso-padding-alt:0;">${action}</a>
          </td></tr></table>
          <p style="margin:20px 0 0;color:#b8bec8;font-size:14px;line-height:21px;">${note}</p>
          <p style="margin:20px 0 0;padding-top:16px;border-top:1px solid #353b45;color:#b8bec8;font-size:14px;line-height:21px;">Поддержка<br><a href="mailto:${support}" style="color:#ff8a35;text-decoration:underline;overflow-wrap:anywhere;">${support}</a></p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`
}

export const authEmails = {
  confirmation: {
    subject: 'Мой ритм — подтверждение электронной почты', title: 'Подтвердите адрес почты', action: 'Подтвердить почту',
    description: 'Подтвердите свою электронную почту, чтобы завершить регистрацию в приложении «Мой ритм».',
    note: 'Если вы не регистрировались, это письмо можно проигнорировать.',
  },
  recovery: {
    subject: 'Мой ритм — восстановление пароля', title: 'Восстановление пароля', action: 'Задать новый пароль',
    description: 'Откройте защищённую страницу приложения и введите новый пароль. Ссылка одноразовая.',
    note: 'Если вы не запрашивали новый пароль, просто проигнорируйте это письмо. Ваш пароль останется прежним.',
    link: '{{ .SiteURL }}#recovery?token_hash={{ .TokenHash }}',
  },
  email_change: {
    subject: 'Мой ритм — подтверждение нового адреса', title: 'Подтвердите смену почты', action: 'Подтвердить изменение',
    description: 'Для вашего аккаунта запрошена смена электронной почты. Подтвердите действие по ссылке. Если подтверждение требуется на обоих адресах, откройте письмо на каждом из них.',
    note: 'Если вы не запрашивали это изменение, не переходите по ссылке. При необходимости напишите в поддержку.',
  },
  magic_link: {
    subject: 'Мой ритм — ссылка для входа', title: 'Вход в «Мой ритм»', action: 'Войти в приложение',
    description: 'Нажмите кнопку, чтобы войти в свой аккаунт. Ссылка одноразовая.',
    note: 'Если вы не запрашивали вход, это письмо можно проигнорировать.',
  },
}

export function authEmailTemplates() {
  return Object.fromEntries(Object.entries(authEmails).flatMap(([kind, copy]) => [
    [`mailer_subjects_${kind}`, copy.subject], [`mailer_templates_${kind}_content`, email(copy)],
  ]))
}
