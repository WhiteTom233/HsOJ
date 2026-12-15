#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $# -ne 2 || -z "${1:-}" || "$1" != /* ]]; then
  echo 'usage: bash run.sh /absolute/workdir --check|--once|--drain' >&2
  exit 2
fi
[[ "$1" != / && ! -L "$1" && -d "$1" ]] || { echo 'workdir must be an existing, non-symlink directory other than /' >&2; exit 2; }
work=$(cd -- "$1" && pwd -P)
[[ "$work" != / && -f "$work/.packages-ready" && -x "$work/kit/usr/bin/busybox" ]] || { echo 'workdir is not prepared; run prepare.sh first' >&2; exit 2; }
mode=$2
case "$mode" in --check|--once|--drain) ;; *) echo "invalid mode: $mode" >&2; exit 2;; esac
scriptdir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
lock="$work/.session.lock"
exec 9>"$lock"
flock -n 9 || { echo "session already running for $work" >&2; exit 1; }

root="$work/root"
kit="$work/kit"
mkdir -p "$root" "$work/data" "$work/tmp" "$work/gocache" "$work/gopath"
go_bin="$work/toolchain/go/bin/go"
[[ -x "$go_bin" ]] || go_bin=$(command -v go)
(
  cd "$scriptdir/.."
  export CGO_ENABLED=0 GOCACHE="$work/gocache" GOPATH="$work/gopath" TMPDIR="$work/tmp" GOTOOLCHAIN=local
  "$go_bin" build -buildvcs=false -o "$root/hsoj-judger" ./cmd/hsoj-judger
)
chmod 0755 "$root/hsoj-judger"
install -m 0755 "$scriptdir/init" "$root/init"
install -m 0755 "$scriptdir/boot-session" "$root/boot-session"
if [[ ! -f "$work/data/session.ext2" ]]; then
  image=$(mktemp "$work/data/session.ext2.XXXXXX")
  truncate -s 7G "$image"
  "$kit/usr/bin/busybox" mke2fs -F -m 0 -b 4096 "$image"
  mv "$image" "$work/data/session.ext2"
fi
( cd "$root" && find . -print0 | "$kit/usr/bin/cpio" --null --quiet --owner=0:0 -o -H newc ) > "$work/session.cpio"

cd "$work"
exec python3 -B "$scriptdir/relay.py" "$mode" -- env LD_LIBRARY_PATH="$PWD/kit/usr/lib/x86_64-linux-gnu" "$PWD/kit/usr/bin/qemu-system-x86_64" \
  -nodefaults -no-reboot -accel tcg -cpu max -m 2560 -smp 2 \
  -L "$PWD/kit/usr/share/qemu" -bios "$PWD/kit/usr/share/seabios/bios-256k.bin" \
  -nic none -display none -serial file:@CONSOLE@ \
  -kernel "$PWD"/kit/boot/vmlinuz-* -initrd session.cpio \
  -append 'console=ttyS0 panic=-1 quiet loglevel=3 rdinit=/init hsoj=@MODE@' \
  -device virtio-serial-pci,id=hsoj -chardev stdio,id=relay,signal=off \
  -device virtserialport,bus=hsoj.0,nr=1,chardev=relay,name=hsoj-native \
  -drive if=virtio,file=data/session.ext2,format=raw
