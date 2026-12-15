# HsOJ Native Judger

A standalone Go worker for HsOJ's native C++ queue. It uses HTTPS to talk to the Cloudflare Worker API and has no PostgreSQL, MinIO, Redis, or other external service dependency.

## Supported site features

- C++11, C++14, C++17, C++20 and C++23 with `-O0` and `-O2`.
- Per-problem, per-group and per-case time/memory limits.
- Multi-case testdata, `sum`/ `min` groups and subtask dependencies (score is recomputed by HsOJ from the per-case results).
- Chunk-backed test files downloaded only through a valid active lease.
- Persistent 4 GiB default SHA-256 content-addressed cache with LRU eviction.
- Compile error, wrong answer, runtime error, time limit, memory limit and output limit verdicts. Stdout, stderr, file I/O results and expected answers are capped at 1 GiB (1,073,741,824 bytes) per stream and per case. Stdout beyond 256 KiB is spooled to an unlinked temporary file. Only a 128 KiB diagnostic prefix of stderr is retained while enforcing the full stream limit. Answer comparison uses memory mapping instead of buffering the full output in Go heap memory. Compile diagnostics remain capped at 128 KiB, and the test data total limit is unchanged.

Output-only problems continue to be evaluated by the website API. The worker is for the native C++ queue.

## Requirements

- Linux x86_64, Go 1.22+, Bubblewrap, GCC/G++.
- cgroup v2 with cpu, memory and pids controllers delegated to the worker service.
- The worker must be able to create child cgroups. Do not run it in an untrusted shared host or disable cgroup enforcement.

Bubblewrap isolates the submission process in user, PID, mount, IPC, UTS and network namespaces. During execution, the submission sees read-only compiler/runtime files, its compiled binary mounted read-only, and private tmpfs working and temporary directories. Test input is passed through stdin from a host-side staging file; expected output and the persistent cache are never mounted into the sandbox. The sandbox has no network access. cgroup v2 enforces memory and process limits and records CPU/memory usage; file size and descriptor limits are also applied.

## Build and configure

```sh
cd judger
go test ./...
go build -o hsoj-judger ./cmd/hsoj-judger
```

Set `HSOJ_BASE_URL` and `HSOJ_NODE_TOKEN` in `/etc/hsoj-judger.env`. The token must match the SHA-256 digest configured as the Cloudflare Worker secret `NATIVE_NODE_SHA256`. Never commit the raw token.

Optional settings:

- `HSOJ_WORK_DIR`: persistent state and scratch root (default `/var/lib/hsoj-judger`).
- `HSOJ_CACHE_GIB`: cache quota (default `4`).
- `HSOJ_WORKERS`: concurrent worker loops (default max(1, CPU count minus one), capped at 32 and further limited by available memory in native mode).
- `HSOJ_NODE_ID`: optional stable node identity. When unset, `.node-id` in the private work directory stores it.
- `HSOJ_IDLE_SECONDS`: idle duration before `--drain` exits. It defaults to 7200 seconds and shorter values use the same minimum. The idle timer resets after each job. `--once` and `--check` do not wait for this timeout.
- `HSOJ_POLL_INTERVAL_MS`: idle poll interval (default `2000`).
- `HSOJ_BWRAP`: Bubblewrap executable (default `bwrap`).
- `HSOJ_CGROUP_ROOT`: delegated cgroup v2 root; auto-detected if omitted.

Install prerequisites with `sudo bash judger/deploy/install-debian.sh`, edit the environment file, then build/copy the binary and enable the service:

```sh
sudo install -m 0755 hsoj-judger /usr/local/bin/hsoj-judger
sudo systemctl enable --now hsoj-judger
sudo journalctl -u hsoj-judger -f
```

The service file uses systemd cgroup delegation. Confirm the cgroup root contains the cpu, memory and pids controllers before enabling production traffic. The worker exits rather than silently running without cgroup limits.

## Protocol

The worker authenticates using `X-HsOJ-Node`, polls `POST /api/native/poll`, renews leases with `POST /api/native/heartbeat`, downloads each chunk from `GET /api/native/chunks/:uuid` with its lease headers, and submits results to `POST /api/native/finish`.

The chunk endpoint validates that the requested chunk belongs to the active submission lease and returns a SHA-256 response header. The worker independently verifies that digest before caching the bytes. The server remains authoritative for score calculation.

## Operational notes

The cache is a quota, not a reservation: it can use up to the configured capacity and will evict least-recently-used blobs. Test files are staged outside the sandbox for each active job, so provision disk for the cache quota plus up to 1 GiB of temporary test data per concurrent worker, build workspaces, and normal OS headroom. For high availability, run multiple worker hosts with separate cache directories and the same node token. Rotate the token by updating `NATIVE_NODE_SHA256` and restarting all workers.

Review host hardening and compiler package updates regularly. The judge service should be deployed on a dedicated Linux VM with cgroup v2 and Bubblewrap; Cloudflare Workers/Sites are not an execution environment for untrusted native programs.


## 临时按需会话

在当前 Debian x86_64 会话中，原生 launcher 是默认推荐方式。它需要 GCC/G++、util-linux `unshare` 和 `libseccomp.so.2`，并使用 Go 1.22+，或校验 SHA-256 后解包 Go 1.24.6。详见 [ondemand/README.md](ondemand/README.md)。QEMU VM 仍可作为显式可选通道，通过 `prepare.sh` 和 `run.sh` 启动，不会自动回退到 VM。

原生 smoke test 在已准备的原生隔离 Linux 环境中运行，不要求 Bubblewrap 或 cgroup v2。先运行 `ondemand/run-native.sh` 完成准备，再在 `judger/` 下设置私有绝对路径执行：

```sh
go build -o /absolute/private/workdir/hsoj-judger ./cmd/hsoj-judger
HSOJ_NATIVE_GUARD=/absolute/private/workdir/native-guard HSOJ_SMOKE_BINARY=/absolute/private/workdir/hsoj-judger TMPDIR=/absolute/private/workdir/tmp go test ./internal/worker -run TestNativeSmoke -count=1
```

未设置该环境变量时测试会跳过。
