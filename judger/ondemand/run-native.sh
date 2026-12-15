#!/usr/bin/env bash
set -euo pipefail
umask 077
usage() { echo "usage: $0 PRIVATE_WORKDIR --check|--once|--drain" >&2; exit 2; }
[[ $# -eq 2 ]] || usage
work=$1
work=${work%/}
[[ -n "$work" ]] || work=/
mode=$2
case "$mode" in --check|--once|--drain) ;; *) usage ;; esac
[[ "$work" = /* && -d "$work" && ! -L "$work" ]] || { echo "workdir must be an existing absolute, non-symlink directory" >&2; exit 1; }
[[ "$(stat -c '%u' -- "$work")" = "$(id -u)" ]] || { echo "workdir must be owned by the current uid" >&2; exit 1; }
[[ "$(stat -c '%a' -- "$work")" = 700 ]] || { echo "workdir must have mode 700" >&2; exit 1; }
scriptdir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
judger=$(cd -- "$scriptdir/.." && pwd -P)
exec 9>"$work/.native-launch.lock"
flock -n 9 || { echo "another native launcher is active" >&2; exit 1; }
[[ ! -L "$work/tmp" ]] || { echo "unsafe temporary directory" >&2; exit 1; }
mkdir -p -- "$work/tmp"
[[ ! -L "$work/tmp" && "$(stat -c '%u' -- "$work/tmp")" = "$(id -u)" ]] || { echo "unsafe temporary directory" >&2; exit 1; }
chmod 700 -- "$work/tmp"
tmp=$(cd -- "$work/tmp" && pwd -P)
[[ "$tmp" == "$work/"* && ! -L "$work/tmp" ]] || { echo "unsafe temporary directory" >&2; exit 1; }
export TMPDIR="$tmp" GOCACHE="$work/gocache" GOPATH="$work/gopath" GOTOOLCHAIN=local
mkdir -p -- "$GOCACHE" "$GOPATH"
go_bin=
if [[ -n "${GOROOT:-}" && -x "$GOROOT/bin/go" ]]; then
  candidate="$GOROOT/bin/go"
  if "$candidate" version | grep -Eq 'go1\.(2[2-9]|[3-9][0-9])'; then go_bin="$candidate"; fi
fi
if [[ -z "$go_bin" ]] && command -v go >/dev/null 2>&1; then
  candidate=$(command -v go)
  if "$candidate" version | grep -Eq 'go1\.(2[2-9]|[3-9][0-9])'; then go_bin="$candidate"; fi
fi
if [[ -z "$go_bin" ]]; then
  archive="$work/go1.24.6.linux-amd64.tar.gz"
  expected=bbca37cc395c974ffa4893ee35819ad23ebb27426df87af92e93a9ec66ef8712
  if [[ ! -f "$archive" ]]; then
    command -v curl >/dev/null 2>&1 || { echo "curl required to bootstrap Go" >&2; exit 1; }
    curl -fsSL --retry 2 https://go.dev/dl/go1.24.6.linux-amd64.tar.gz -o "$archive.part"
    mv -- "$archive.part" "$archive"
  fi
  [[ "$(sha256sum "$archive" | awk '{print $1}')" = "$expected" ]] || { echo "Go archive checksum mismatch" >&2; exit 1; }
  mkdir -p -- "$work/toolchain"
  if [[ ! -x "$work/toolchain/go/bin/go" ]]; then tar -xzf "$archive" -C "$work/toolchain"; fi
  go_bin="$work/toolchain/go/bin/go"
fi
command -v gcc >/dev/null 2>&1 || { echo "gcc not found" >&2; exit 1; }
(
  cd -- "$judger"
  CGO_ENABLED=0 "$go_bin" build -buildvcs=false -o "$work/hsoj-judger" ./cmd/hsoj-judger
  gcc -std=gnu11 -O2 -Wall -Wextra -o "$work/native-guard" "$scriptdir/native/guard.c" -l:libseccomp.so.2
)
export TMPDIR="$tmp" HSOJ_WORK_DIR="$work" HSOJ_CACHE_GIB=4 HSOJ_NATIVE_GUARD="$work/native-guard"
cd -- "$work"
exec python3 -B "$scriptdir/relay.py" --native "$mode" -- "$work/hsoj-judger" --stdio-channel "$mode"
