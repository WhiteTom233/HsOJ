#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $# -ne 1 || "$1" != /* ]]; then echo 'usage: bash prepare.sh /absolute/workdir' >&2; exit 2; fi
scriptdir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
[[ ! -L "$1" ]] || { echo "workdir must not be a symlink" >&2; exit 2; }
mkdir -p -- "$1"
workdir=$(cd -- "$1" && pwd -P)
[[ "$workdir" != / ]] || { echo "workdir cannot be /" >&2; exit 2; }
owner=$(stat -c %u "$workdir")
mode=$(stat -c %a "$workdir")
[[ "$owner" == "$(id -u)" ]] || { echo "workdir must be owned by current uid" >&2; exit 2; }
(( (8#$mode & 077) == 0 )) || { echo "workdir must be private (mode 700 or stricter)" >&2; exit 2; }
if [[ -e "$workdir/.hsoj-guest" && ! -f "$workdir/.hsoj-guest" ]]; then echo "invalid workdir marker" >&2; exit 2; fi
if [[ ! -f "$workdir/.hsoj-guest" ]] && [[ -n "$(find "$workdir" -mindepth 1 -maxdepth 1 -print -quit)" ]]; then echo "workdir must be empty or contain .hsoj-guest" >&2; exit 2; fi
touch "$workdir/.hsoj-guest"
cd "$workdir"
exec 9>"$workdir/.session.lock"
flock 9
mkdir -p "$workdir/tmp"
export TMPDIR="$workdir/tmp"
kit="$workdir/kit"
root="$workdir/root"
mkdir -p "$kit" "$root"
if [[ ! -f "$workdir/.packages-ready" ]]; then
  python3 -B "$scriptdir/packages.py"
  touch "$workdir/.packages-ready"
fi
if ! go version 2>/dev/null | grep -Eq 'go1\.(2[4-9]|[3-9][0-9])'; then
  archive="$workdir/go.tar.gz"
  expected=bbca37cc395c974ffa4893ee35819ad23ebb27426df87af92e93a9ec66ef8712
  if [[ ! -f "$archive" ]]; then curl -fsSL --retry 2 https://go.dev/dl/go1.24.6.linux-amd64.tar.gz -o "$archive.part"; mv "$archive.part" "$archive"; fi
  actual=$(sha256sum "$archive" | awk '{print $1}')
  [[ "$actual" == "$expected" ]] || { echo 'Go archive checksum mismatch' >&2; exit 1; }
  mkdir -p "$workdir/toolchain"
  if [[ ! -x "$workdir/toolchain/go/bin/go" ]]; then tar -xzf "$archive" -C "$workdir/toolchain"; fi
fi
umask 022
for dir in usr/bin usr/sbin usr/lib usr/lib64 dev etc work sys proc tmp run; do mkdir -p "$root/$dir"; done
for link in bin:usr/bin lib:usr/lib lib64:usr/lib64 sbin:usr/sbin; do name=${link%%:*}; ln -sfn "${link#*:}" "$root/$name"; done
cp -L "$kit/usr/bin/busybox" "$root/usr/bin/busybox"
ln -sfn busybox "$root/bin/sh"
for exe in true bwrap g++ gcc as ld setpriv; do cp -L "/usr/bin/$exe" "$root/usr/bin/$exe"; done
cp -L /lib64/ld-linux-x86-64.so.2 "$root/lib64/ld-linux-x86-64.so.2"
printf 'root:x:0:0:root:/:/bin/sh\njudge:x:1000:1000:judge:/work:/bin/sh\n' > "$root/etc/passwd"
printf 'root:x:0:\njudge:x:1000:\n' > "$root/etc/group"
dst="$root" bash "$scriptdir/packtools.sh"
module=$(find "$kit/usr/lib/modules" -path '*/kernel/drivers/block/virtio_blk.ko.xz' -print -quit)
[[ -n "$module" ]] || { echo 'virtio_blk.ko.xz missing from kit' >&2; exit 1; }
xz -dc "$module" > "$root/work/virtio_blk.ko"
echo "Prepared guest root at $root"
