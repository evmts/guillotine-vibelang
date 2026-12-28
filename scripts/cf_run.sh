#!/usr/bin/env bash
# Run VibeLang / pure-TS (voltaire-effect, NO FFI!) checks, EEST, and benchmarks inside a 4-vCPU Cloudflare Container (cfbox).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CFBOX="$HOME/.vibe-orch/bin/cfbox"

NEED_EEST="${NEED_EEST:-0}"
NEED_BENCH="${NEED_BENCH:-0}"
CMD="${*:-bun --version && node --version}"

VIBE_URL=$("$CFBOX" sign --hours 24 cache/guillotine-vibelang-toolchain.tzst)
EEST_URL=$("$CFBOX" sign --hours 24 cache/guillotine-eest-v21.0.3.tzst)
GUIL_URL=$("$CFBOX" sign --hours 24 cache/evm2-turbo-guillotine-bins.tzst)
W45_URL=$("$CFBOX" sign --hours 24 cache/evm2-turbo-workloads-45.tzst)

"$CFBOX" run --cpu 4 --r2 \
  --env "VIBE_URL=$VIBE_URL" \
  --env "EEST_URL=$EEST_URL" \
  --env "GUIL_URL=$GUIL_URL" \
  --env "W45_URL=$W45_URL" \
  --env "NEED_EEST=$NEED_EEST" \
  --env "NEED_BENCH=$NEED_BENCH" \
  --env "CMD=$CMD" \
  "$REPO_ROOT" -- bash -euo pipefail -c '
export DEBIAN_FRONTEND=noninteractive
if ! command -v zstd >/dev/null 2>&1; then
  apt-get update -qq && apt-get install -y -qq zstd python3 > /dev/null
fi
mkdir -p /opt /tmp/bins /tmp/workloads /tmp/eest
PIDS=()
(
  archive=/tmp/vibelang-toolchain.tzst
  status=$(curl --retry 2 -sS -o "$archive" -w "%{http_code}" "$VIBE_URL")
  case "$status" in
    200) tar --zstd --warning=no-unknown-keyword -xf "$archive" -C / ;;
    404)
      echo "Missing toolchain archive. Installing project dependencies in the container." >&2
      mkdir -p /opt/vibelang/pkg
      cp /work/package.json /opt/vibelang/pkg/
      cd /opt/vibelang/pkg
      bun install --ignore-scripts
      ;;
    *) echo "Cannot fetch toolchain archive (HTTP $status)" >&2; exit 1 ;;
  esac
) &
PIDS+=($!)
if [[ "$NEED_EEST" == "1" ]]; then
  curl -fsS "$EEST_URL" | zstd -dcq | tar --warning=no-unknown-keyword -xf - -C /tmp/eest &
  PIDS+=($!)
fi
if [[ "$NEED_BENCH" == "1" ]]; then
  curl -fsS "$GUIL_URL" | zstd -dcq | tar --warning=no-unknown-keyword -xf - -C /tmp/bins &
  PIDS+=($!)
  curl -fsS "$W45_URL" | zstd -dcq | tar --warning=no-unknown-keyword -xf - -C /tmp &
  PIDS+=($!)
fi
for p in "${PIDS[@]}"; do wait "$p"; done

export PATH="/opt/vibelang/bun/bin:/opt/vibelang/pkg/node_modules/.bin:$PATH"
export NODE_PATH="/opt/vibelang/pkg/node_modules:${NODE_PATH:-}"
export EEST_DIR=/tmp/eest/fixtures/state_tests
cd /work
# Expose only project dependencies. The cache also contains unrelated Effect 3 platform adapters.
mkdir -p node_modules/@tevm
for pkg in effect vibelang-runtime vibelang voltaire-effect @tevm/voltaire; do
  ln -s "/opt/vibelang/pkg/node_modules/$pkg" "node_modules/$pkg"
done
eval "$CMD"
'
