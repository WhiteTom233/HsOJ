#!/usr/bin/env bash
set -euo pipefail
dst=${dst:-"$PWD/root"}
cd /
for f in usr/libexec/gcc/x86_64-linux-gnu/14/{cc1plus,collect2,liblto_plugin.so,lto-wrapper} usr/lib/gcc/x86_64-linux-gnu/14/{libgcc.a,libgcc_s.so,libstdc++.so,crt*.o,liblto_plugin.so} usr/lib/x86_64-linux-gnu/{*crt*.o,libc.so,libc.so.6,libc_nonshared.a,libm.so,libm.so.6,libmvec.so.1,libstdc++.so.6,libgcc_s.so.1}; do if [ -f "$f" ];then cp -L --parents "$f" "$dst"; fi; done
cp -LR --parents usr/include/c++/14 usr/include/x86_64-linux-gnu/{c++,bits,sys,asm,gnu} usr/include/{linux,asm-generic} usr/include/*.h usr/lib/gcc/x86_64-linux-gnu/14/include "$dst"
for f in "$dst"/usr/bin/* "$dst"/usr/libexec/gcc/*/14/*; do ldd "$f" 2>/dev/null || true; done | awk '/=> \//{print $3}' | sort -u | while read -r file; do cp -L --parents "${file#/}" "$dst"; done
