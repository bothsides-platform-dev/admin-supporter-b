#!/usr/bin/env bash
# Bootstrap the existing Lightsail admin account. The scheduler only polls the
# CI-promoted ref; installing it does not restart the running console.
set -euo pipefail
umask 077
root="$HOME/admin-production"
mkdir -p "$root/shared"
if [[ ! -L "$root/legacy" ]]; then
  active=$(pm2 jlist | node -e 'const apps = JSON.parse(require("node:fs").readFileSync(0, "utf8")).filter(p => p.name === "admin-supporter-b");
    if (apps.length !== 1 || apps[0].pm2_env.status !== "online") process.exit(1);
    process.stdout.write(apps[0].pm2_env.pm_cwd);')
  [[ -f "$active/.env.production" && -f "$active/ecosystem.config.cjs" ]]
  for name in .env .env.production .env.local .env.production.local; do
    if [[ -f "$active/$name" && ! -e "$root/shared/$name" ]]; then
      install -m 600 "$active/$name" "$root/shared/$name"
    fi
  done
  node --input-type=module - "$root" <<'NODE'
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
const root = process.argv[2];
const dir = join(root, 'shared');
const files = ['.env', '.env.production', '.env.local', '.env.production.local'].map(f => join(dir, f));
const read = file => existsSync(file) ? readFileSync(file, 'utf8') : '';
const config = Object.assign({}, ...files.map(f => parseEnv(read(f))));
// The data directory is what turns the marketing workspace on.
if (!config.MARKETING_DATA_DIR) {
  const local = files.at(-1);
  const line = 'MARKETING_DATA_DIR=' + JSON.stringify(join(dir, 'marketing-data'));
  writeFileSync(local + '.new', read(local) + '\n' + line + '\n', { mode: 0o600 });
  renameSync(local + '.new', local);
}
NODE
  ln -s "$active" "$root/legacy"
fi

install -m 700 "$(dirname "$0")/auto_deploy.py" "$root/bootstrap.new"
mv "$root/bootstrap.new" "$root/bootstrap.py"
cron=$(mktemp)
trap 'rm -f "$cron" "$cron.err"' EXIT
if ! LC_ALL=C crontab -l > "$cron" 2>"$cron.err"; then
  grep -qi 'no crontab for' "$cron.err" || { cat "$cron.err" >&2; exit 1; }
fi
entry="*/3 * * * * PATH=/usr/local/bin:/usr/bin:/bin /usr/bin/python3 '$root/bootstrap.py' 2>&1 | /usr/bin/logger -t admin-autodeploy # admin-supporter-b:auto-deploy"
if ! grep -Fqx "$entry" "$cron"; then
  printf '\n%s\n' "$entry" >> "$cron"
  crontab "$cron"
fi
echo "Installed. The CI-promoted main revision is checked every three minutes."
