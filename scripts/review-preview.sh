#!/usr/bin/env bash
# Build the current checkout and serve it behind Cloudflare Access while it runs, for review on a
# phone. The URL is posted to a Discord webhook. Stop with Ctrl-C (or close the terminal).
#
#   scripts/review-preview.sh         build and serve (asks for the webhook URL the first time)
#   scripts/review-preview.sh setup   save another Discord webhook URL
#
# The URL is a fixed hostname on a domain of your own. Once, on Cloudflare:
#   1. Create a remotely managed tunnel whose ingress sends the hostname to http://127.0.0.1:4190,
#      and point a proxied CNAME at <tunnel id>.cfargotunnel.com.
#   2. In Zero Trust, add GitHub as a login method, and a self-hosted Access application for the
#      hostname that allows only your GitHub account's email.
#   3. In the tunnel's ingress rule, require Access (originRequest.access with the team name and the
#      application's audience tag), so that the tunnel rejects requests if the application is gone.
# Then save these two files:
#   ~/.config/ready-by-daylight/review-host    the hostname
#   ~/.config/ready-by-daylight/tunnel-token   the tunnel's token (a secret)
#
# The script stops if the hostname does not ask for an Access login. REVIEW_PUBLIC=1 uses a temporary
# URL from trycloudflare.com instead, which anyone who has it can open.
#
# The Worker (API and built site) runs locally, on data of its own in apps/api/.wrangler/review,
# with the sample league published. Turnstile uses Cloudflare's test keys. Discord login works at the
# fixed hostname if apps/api/.dev.vars holds the Discord app's ID and secret, and the app lists
# https://<hostname>/api/auth/discord/callback as a redirect. REVIEW_DEV_LOGIN=1 turns on the
# development login; then anyone who can open the URL can sign in, as any role.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-4190}"
# Outside the repository: the webhook URL is a secret, and every worktree shares it.
config_home="${XDG_CONFIG_HOME:-$HOME/.config}"
webhook_file="$config_home/ready-by-daylight/discord-webhook"
host_file="$config_home/ready-by-daylight/review-host"
token_file="$config_home/ready-by-daylight/tunnel-token"

die() { echo "$*" >&2; exit 1; }

save_webhook() {
  local webhook other="$config_home/draft-by-daylight/discord-webhook" hint=""
  [[ -s "$other" ]] && hint="。空のまま Enter で draft-by-daylight と同じものを使います"
  read -rsp "Discord の Webhook URL を貼り付けて Enter(画面には表示されません$hint): " webhook
  echo
  [[ -z "$webhook" && -n "$hint" ]] && webhook="$(<"$other")"
  # The input is hidden, so a second paste or a half-erased one goes unnoticed. Accept one URL only,
  # and one that Discord knows.
  [[ "$webhook" =~ ^https://discord\.com/api/webhooks/[0-9]+/[A-Za-z0-9_-]+$ ]] ||
    die "Discord の Webhook URL ではありません。1回だけ貼り付けて Enter を押してください。"
  printf 'url = "%s"\n' "$webhook" | curl -fsS -m 10 -o /dev/null -K - ||
    die "この Webhook URL を Discord で確認できませんでした。URL をコピーし直してください。"
  mkdir -p "$(dirname "$webhook_file")"
  (umask 077 && printf '%s\n' "$webhook" >"$webhook_file")
  echo "保存しました: $webhook_file"
}

if [[ "${1:-}" == setup ]]; then
  save_webhook
  exit 0
fi

cloudflared="$(command -v cloudflared || true)"
if [[ -z "$cloudflared" ]]; then
  # T3 Code ships its own copy.
  cloudflared="$(ls -1 "$HOME"/.t3/tools/cloudflared/*/*/cloudflared 2>/dev/null | sort -V | tail -n1 || true)"
fi
[[ -x "$cloudflared" ]] || die "cloudflared が見つかりません。インストールしてください。"

host=""
if [[ "${REVIEW_PUBLIC:-}" != 1 ]]; then
  [[ -s "$host_file" && -s "$token_file" ]] ||
    die "Cloudflare Access を通す固定URLが未設定です(設定方法はこのスクリプトの先頭)。誰でも開ける一時URLを使う場合は REVIEW_PUBLIC=1 を指定してください。"
  host="$(<"$host_file")"
  # The tunnel's ingress names the port.
  [[ "$PORT" == 4190 ]] || die "固定URL($host)を使う場合、PORT は変更できません。"
fi

if (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; then
  die "ポート $PORT は使用中です。起動中のレビューを止めるか、PORT=... を指定してください。"
fi

# Ask before the long build, while the person is still looking at the terminal.
if [[ ! -s "$webhook_file" ]]; then
  if [[ -t 0 ]]; then save_webhook; else echo "Webhook が未設定のため、通知しません。"; fi
fi

# A fresh worktree has no dependencies, and a branch switch may change them.
if [[ ! -f node_modules/.modules.yaml || pnpm-lock.yaml -nt node_modules/.modules.yaml ]]; then
  pnpm install --frozen-lockfile
fi

# Game icons are not in git, so a fresh worktree borrows the main checkout's.
icons=apps/web/public/game-icons
main_icons="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/$icons"
if [[ ! -d "$icons" ]]; then
  if [[ -d "$main_icons" ]]; then
    cp -r "$main_icons" "$icons"
  else
    echo "ゲームアイコンがないため代替アイコンで表示します(取得: pnpm assets:sync)。"
  fi
fi

log="$(mktemp)"
pids=()
cleanup() {
  # A second signal, as when a terminal closes, must not end the script before the servers are stopped.
  trap - EXIT
  trap '' INT TERM HUP
  for pid in "${pids[@]}"; do kill -- "-$pid" 2>/dev/null || true; done
  rm -f "$log"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

# The tunnel comes first: the Worker needs to know its public address, and a failure shows up
# before the long build. Job control gives each server its own process group, so cleanup also
# stops their children.
url=""
if [[ -n "$host" ]]; then
  set -m
  # Through the environment, so that the token does not show in the process list.
  TUNNEL_TOKEN="$(<"$token_file")" "$cloudflared" tunnel --no-autoupdate run >"$log" 2>&1 &
  pids=($!)
  set +m
  for _ in $(seq 60); do
    grep -q 'Registered tunnel connection' "$log" && { url="https://$host"; break; }
    kill -0 "${pids[0]}" 2>/dev/null || break
    sleep 1
  done
  [[ -n "$url" ]] || { cat "$log" >&2; die "トンネル($host)に接続できませんでした。"; }
  # Access answers at Cloudflare's edge, before the Worker is up: without a login it must redirect.
  login="$(curl -sS -m 10 -o /dev/null -w '%{redirect_url}' --doh-url https://1.1.1.1/dns-query "$url/api/health" || true)"
  [[ "$login" =~ ^https://[a-z0-9-]+\.cloudflareaccess\.com/ ]] ||
    die "$host が Cloudflare Access で保護されていることを確認できないため、中止します。"
else
  for attempt in 1 2 3; do
    set -m
    "$cloudflared" tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >"$log" 2>&1 &
    pids=($!)
    set +m
    for _ in $(seq 60); do
      # cloudflared's error messages name the API's own address, which is not a tunnel.
      url="$(grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' "$log" | grep -vm1 '//api\.' || true)"
      [[ -n "$url" ]] && grep -q 'Registered tunnel connection' "$log" && break 2
      kill -0 "${pids[0]}" 2>/dev/null || break
      sleep 1
    done
    url=""
    kill -- "-${pids[0]}" 2>/dev/null || true
    cat "$log" >&2
    # Asking again while limited does not help, and may keep the limit in place.
    if grep -qE 'status 429|error code: 1015' "$log"; then
      die "Cloudflare が一時URLの発行を制限しています(短時間に何度も起動した場合など)。1時間ほど待ってから実行してください。"
    fi
    [[ "$attempt" == 3 ]] && die "トンネルが起動しませんでした。しばらく待ってから実行してください。"
    echo "トンネルの作成に失敗しました。再試行します($attempt/2)。" >&2
    sleep $((attempt * 10))
  done
fi

revision="$(git branch --show-current) $(git rev-parse --short HEAD)"
[[ -z "$(git status --porcelain)" ]] || revision+=" + 未コミットの変更"
echo "== Building $revision"
pnpm --filter @rbd/web exec vite build
pnpm --filter @rbd/docs build
pnpm copy:docs # after the web build, which empties its output directory

# The local explorer can read and write the D1 and R2 data, and the server is reachable from outside.
export WRANGLER_SEND_METRICS=false CI=true X_LOCAL_EXPLORER=false
state=.wrangler/review
pnpm --filter @rbd/api exec wrangler d1 migrations apply ready-by-daylight-db --local --persist-to "$state"

dev_login=false
[[ "${REVIEW_DEV_LOGIN:-}" == 1 ]] && dev_login=true
secret="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64url"))')"

# --var wins over apps/api/.dev.vars: the sample secret there is public, and must not sign logins.
set -m
pnpm --filter @rbd/api exec wrangler dev \
  --ip 127.0.0.1 --port "$PORT" --inspector-port 0 --persist-to "$state" \
  --show-interactive-dev-session=false \
  --var APP_ENV:development \
  --var "DEV_AUTH_BYPASS:$dev_login" \
  --var "PUBLIC_BASE_URL:$url" \
  --var "DISCORD_REDIRECT_URI:$url/api/auth/discord/callback" \
  --var "SESSION_SECRET:$secret" \
  --var TURNSTILE_SITE_KEY:1x00000000000000000000AA \
  --var TURNSTILE_SECRET_KEY:1x0000000000000000000000000000000AA &
pids+=($!)
set +m

# Don't hand out a URL for a server that failed to start.
ready=""
for _ in $(seq 90); do
  kill -0 "${pids[1]}" 2>/dev/null || break
  curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$PORT/api/health" 2>/dev/null && { ready=1; break; }
  sleep 1
done
[[ -n "$ready" ]] || die "プレビューサーバーが起動しませんでした(上のエラーを確認してください)。"

curl -fsS -m 30 -o /dev/null -X POST -H "Origin: $url" "http://127.0.0.1:$PORT/api/dev/seed" ||
  echo "サンプルリーグを登録できませんでした。公開一覧は空になります。" >&2

printf '\n\n  レビュー用URL(%s):\n\n  %s\n\n' "$revision" "$url"
if [[ -n "$host" ]]; then
  echo "  開くには GitHub でのログインが必要です(Cloudflare Access)。終わったら Ctrl-C で停止してください。"
else
  echo "  URLを知っていれば誰でもアクセスできます。終わったら Ctrl-C で停止してください。"
fi
[[ "$dev_login" == false ]] || echo "  開発ログインが有効です。URLを開ける人は、どの役割でもログインできます。"

# Post the URL to Discord, so it can be opened from the phone's notification.
if [[ -s "$webhook_file" ]]; then
  # A new hostname takes a while to resolve, and a phone that asks too early may cache the failure.
  # DNS over HTTPS keeps this machine's own resolver from doing the same while we wait.
  # Behind Access this gets the login redirect, which also shows that the hostname resolves.
  for _ in $(seq 30); do
    curl -fsS -m 5 -o /dev/null --doh-url https://1.1.1.1/dns-query "$url/api/health" 2>/dev/null && break
    sleep 2
  done
  body="$(node -e 'console.log(JSON.stringify({ content: process.argv[1], allowed_mentions: { parse: [] } }))' \
    "レビュー用URL($revision)"$'\n'"$url")"
  # The webhook URL goes through stdin, so that it does not show in the process list.
  if printf 'url = "%s"\n' "$(<"$webhook_file")" |
    curl -fsS -m 10 -o /dev/null -K - -H 'Content-Type: application/json' --data "$body"; then
    echo "  Discord に通知しました。"
  else
    echo "  Discord への通知に失敗しました。上の URL を使ってください。" >&2
  fi
fi

wait -n
