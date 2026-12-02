-- Выполните в SQL Editor после добавления rhythm_project_url и rhythm_cron_token в Vault.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'my-rhythm-reminders', '* * * * *',
  $job$
    select net.http_post(
      url := (select rtrim(decrypted_secret, '/') from vault.decrypted_secrets where name = 'rhythm_project_url') || '/functions/v1/rhythm-push',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'X-Rhythm-Cron', (select decrypted_secret from vault.decrypted_secrets where name = 'rhythm_cron_token')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000
    )
    where (select count(*) from vault.decrypted_secrets where name in ('rhythm_project_url', 'rhythm_cron_token')) = 2;
  $job$
);
