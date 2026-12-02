param([Parameter(Mandatory)][ValidatePattern('^[a-z0-9]{20}$')][string]$Project)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security.Cryptography.ProtectedData

$query = @'
select jsonb_build_object(
  'captured_at', clock_timestamp(),
  'server_version', current_setting('server_version'),
  'auth_users', coalesce((select jsonb_agg(to_jsonb(u)) from auth.users u), '[]'::jsonb),
  'auth_identities', coalesce((select jsonb_agg(to_jsonb(i)) from auth.identities i), '[]'::jsonb),
  'rhythm_records', coalesce((select jsonb_agg(to_jsonb(r)) from public.rhythm_records r), '[]'::jsonb),
  'rhythm_subscriptions', coalesce((select jsonb_agg(to_jsonb(s)) from public.rhythm_subscriptions s), '[]'::jsonb),
  'rhythm_notifications', coalesce((select jsonb_agg(to_jsonb(n)) from public.rhythm_notifications n), '[]'::jsonb),
  'sync_function', (select pg_get_functiondef('public.merge_rhythm_records(uuid,jsonb)'::regprocedure)),
  'subscription_function', (select pg_get_functiondef('public.save_rhythm_subscription(uuid,jsonb)'::regprocedure)),
  'notification_constraint', (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.rhythm_notifications'::regclass and conname = 'rhythm_notifications_kind_check')
) as snapshot;
'@

# Capture CLI output in memory. The result can contain account and journal data.
$response = npx.cmd --yes supabase db query "--remote=$Project" --read-only --output-format json (($query -split '\r?\n') -join ' ')
if ($LASTEXITCODE -ne 0) {
  $failure = ($response -join "`n") | ConvertFrom-Json -ErrorAction SilentlyContinue
  $reason = $failure.error.code
  if ($reason -notmatch '^[A-Za-z0-9_-]{1,80}$') { $reason = 'unclassified' }
  throw "Supabase refused the read-only backup query ($reason)."
}
$parsed = ($response -join "`n") | ConvertFrom-Json -Depth 100
$snapshot = $parsed.rows[0].snapshot
if (!$snapshot.captured_at -or $null -eq $snapshot.auth_users -or $null -eq $snapshot.rhythm_records -or !$snapshot.sync_function) {
  throw 'The backup result is incomplete.'
}

$directory = Join-Path $env:LOCALAPPDATA 'MyRhythm\Backups'
[IO.Directory]::CreateDirectory($directory) | Out-Null
$path = Join-Path $directory ("before-closed-access-$Project-{0}.dpapi" -f [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$bytes = [Text.Encoding]::UTF8.GetBytes(($snapshot | ConvertTo-Json -Compress -Depth 100))
$protected = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope)
$handle = [IO.File]::Open($path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try { $handle.Write($protected, 0, $protected.Length) } finally { $handle.Dispose() }
$restored = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path), $null, $scope)
if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($restored)) -cne [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))) {
  throw 'Encrypted backup did not pass round-trip verification.'
}
Write-Output "Verified DPAPI backup: $path"
Write-Output ('Accounts: {0}; journal rows: {1}; push subscriptions: {2}' -f $snapshot.auth_users.Count, $snapshot.rhythm_records.Count, $snapshot.rhythm_subscriptions.Count)
[Array]::Clear($bytes)
[Array]::Clear($restored)
