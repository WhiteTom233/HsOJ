#!/usr/bin/env python3
"""Fetch and verify Debian trixie packages into a private kit directory."""
import hashlib
import concurrent.futures
import lzma
import pathlib
import re
import subprocess
import sys
import urllib.request

BASE = "https://deb.debian.org/debian/dists/trixie"
KEYRING = "/usr/share/keyrings/debian-archive-keyring.gpg"
ROOT = pathlib.Path.cwd()
KIT = ROOT / "kit"


def fetch(url: str, destination: pathlib.Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "HsOJ-bootstrap/1"})
    with urllib.request.urlopen(request, timeout=90) as response, destination.open("wb") as out:
        while chunk := response.read(1024 * 1024):
            out.write(chunk)


def fields(paragraph: str) -> dict[str, str]:
    result: dict[str, str] = {}
    for line in paragraph.splitlines():
        if line and not line[0].isspace() and ": " in line:
            key, value = line.split(": ", 1)
            result[key] = value
    return result


def main() -> None:
    ROOT.mkdir(parents=True, exist_ok=True)
    KIT.mkdir(parents=True, exist_ok=True)
    inrelease = ROOT / "InRelease"
    checked = ROOT / "checked"
    index_xz = ROOT / "Packages.xz"
    fetch(BASE + "/InRelease", inrelease)
    checked.unlink(missing_ok=True)
    subprocess.run(["sqv", "--keyring", KEYRING, "--cleartext", str(inrelease), "--output", str(checked)], check=True)
    fetch(BASE + "/main/binary-amd64/Packages.xz", index_xz)
    release = checked.read_text()
    match = re.search(r"^ ([0-9a-fA-F]{64})\s+\d+\s+main/binary-amd64/Packages\.xz$", release, re.M)
    if not match:
        raise SystemExit("Packages.xz hash not found in verified InRelease")
    actual = hashlib.file_digest(index_xz.open("rb"), "sha256").hexdigest()
    if actual.lower() != match.group(1).lower():
        raise SystemExit("Packages.xz SHA-256 mismatch")
    (ROOT / "Packages").write_bytes(lzma.decompress(index_xz.read_bytes()))
    records = {f.get("Package", ""): f for f in map(fields, (ROOT / "Packages").read_text().split("\n\n")) if f.get("Package")}
    requested = sys.argv[1:] or "busybox-static cpio libaio1t64 libbpf1 libbrlapi0.8 libcacard0 libcapstone5 libdaxctl1 libfdt1 libfuse3-4 libibverbs1 libndctl6 libpmem1 librdmacm1t64 libslirp0 liburing2 libusbredirparser1t64 libvdeplug2t64 linux-image-cloud-amd64 qemu-system-common qemu-system-data qemu-system-x86 seabios".split()
    # Resolve the cloud kernel metapackage and its current exact-version kernel image.
    pending = list(requested)
    selected: set[str] = set()
    while pending:
        name = pending.pop()
        if name in selected:
            continue
        meta = records.get(name)
        if not meta:
            raise SystemExit(f"Package absent from verified index: {name}")
        selected.add(name)
        if name == "linux-image-cloud-amd64":
            pending.extend(re.findall(r"linux-image-[^ ,|()]+", meta.get("Depends", "")))
    selected.discard("linux-image-cloud-amd64")

    def obtain(name: str) -> tuple[str, pathlib.Path]:
        meta = records[name]
        deb = ROOT / (name + ".deb")
        expected = meta["SHA256"].lower()
        if not deb.is_file() or hashlib.file_digest(deb.open("rb"), "sha256").hexdigest().lower() != expected:
            fetch("https://deb.debian.org/debian/" + meta["Filename"], deb)
        digest = hashlib.file_digest(deb.open("rb"), "sha256").hexdigest().lower()
        if digest != expected:
            raise RuntimeError(f"SHA-256 mismatch: {name}")
        return name, deb

    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        verified = list(pool.map(obtain, sorted(selected)))
    for name, deb in verified:
        subprocess.run(["dpkg-deb", "-x", str(deb), str(KIT)], check=True)
        print(name, "OK", flush=True)


if __name__ == "__main__":
    main()
