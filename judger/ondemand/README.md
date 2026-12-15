# 按需 C++ 评测（临时会话）

HsOJ 站点仍由 Cloudflare Worker 提供服务。本机默认使用原生 launcher，在当前已授权会话中按需启动，不要求个人服务器，也不会自动启动或跨会话持久运行。使用 Debian x86_64、GCC/G++、util-linux `unshare` 和 `libseccomp.so.2`。Go 1.22+ 可直接使用，否则 launcher 下载 Go 1.24.6 并在解包前验证 SHA-256。创建私有工作目录时使用绝对路径和 700 权限，例如 `mkdir -m 700 /path/to/private-work`；不需要在 `/tmp` 准备目录。

默认 worker 数为 max(1, CPU 数减一)，最多 32；原生模式还会按可用内存进一步限制。可用 `HSOJ_WORKERS` 覆盖。`HSOJ_NODE_ID` 可指定节点身份；未设置时，私有工作目录中的 `.node-id` 会持久保存稳定身份。`HSOJ_IDLE_SECONDS` 控制 `--drain` 空闲退出时间，默认且最少 7200 秒。每完成任务后空闲计时重新开始。`--once` 和 `--check` 不会等待空闲超时。每个节点的 4 GiB LRU 缓存由该节点的 worker 共享。`X-HsOJ-Node-Id` 是节点身份标识，不是秘密。认证仍使用共享节点认证配置。多个节点必须使用不同工作目录。

原生隔离使用 PID、网络和挂载 user namespaces、seccomp 与资源限制。CPU 时间由 `wait4` 统计，并配有 wall time 安全限制。`RLIMIT_AS` 限制虚拟地址空间，不等同于 cgroup RSS；对异常的 GCC `std::bad_alloc`，MLE 判定属于尽力处理。

## 准备和运行

在受信任的终端中为当前会话选择一个私有工作目录（绝对路径、目录归当前用户所有且权限为 700）。默认运行原生模式：

```sh
bash judger/ondemand/run-native.sh /absolute/private/workdir --check
bash judger/ondemand/run-native.sh /absolute/private/workdir --once
bash judger/ondemand/run-native.sh /absolute/private/workdir --drain
```

- `--check` 发送 heartbeat 并检查 worker。
- `--once` 最多领取并处理一个任务。
- `--drain` 连续处理，直到队列为空后退出。通常启动评测使用此模式，后续任务到达后需要再次启动。

QEMU VM 通道仍可显式选择，不会自动回退：先运行 `prepare.sh`，再使用 `run.sh`。

```sh
bash judger/ondemand/prepare.sh /absolute/private/workdir
bash judger/ondemand/run.sh /absolute/private/workdir --check
bash judger/ondemand/run.sh /absolute/private/workdir --once
bash judger/ondemand/run.sh /absolute/private/workdir --drain
```

各模式互斥。标准输出、标准错误、文件 IO 结果和每个测试点的参考答案均限制为每个流、每个测试点 1 GiB（1,073,741,824 字节）。标准输出超过 256 KiB 后写入已解除链接的临时文件。标准错误仅保留 128 KiB 诊断前缀，同时仍执行完整流上限。答案比较使用内存映射，不会把完整输出缓存在 Go 堆内存中。编译诊断上限仍为 128 KiB，测试数据总量限制不变。评测任务需要通过站点管理配置的原生节点与上传清单才能进入队列；对应的 chunk 清单必须由同一个站点项目配对提供，才能复用数据块。

编程题可在编辑器“基本信息”中启用文件 IO，并设置输入、输出文件名。文件名区分大小写，只允许 1–128 个 ASCII 字符 `A-Z`、`a-z`、`0-9`、`_`、`.`、`-`。名称必须以字母、数字或下划线开头，不能包含路径或 `..`，输入与输出名必须不同。批量测试别名也必须各不相同。批量别名只匹配提交的源文件，不会覆盖配置的输入或输出文件名。启用后程序必须读取指定输入文件并写入指定输出文件。评测只检查输出文件，不回退到标准输出。未创建输出文件判 WA。显式创建的空输出文件会照常与标准答案比较。仅输出题不能启用文件 IO。原生节点需声明 `file-io-v1` 功能。输入文件只读挂载，输出写入私有临时 tmpfs，单文件最多 1 GiB（1,073,741,824 字节）。题目设置的时间与内存限制仍然生效。

## 会话凭据

凭据由站点所有者维护。当前操作需有权访问这个固定站点项目，并通过 `get_site` 取回该项目**已有**的私有服务 token。仅在 runner 输出 `READY: input hidden` 后，使用受信任工具在内存中将一行 JSON 写入其隐藏 stdin，格式如下：

```json
{"url":"https://hsoj-cyril44.hardsoft-cyr-6409.chatgpt.site","siteToken":"<从该项目安全读取的现有 token>"}
```

不要把 token 粘贴到聊天、日志、命令行参数、环境变量、脚本或文件中，也不要打印或回显它。不要在 runner 尚未就绪时写入。若无法通过受信任工具安全读取现有 token，请停止，不要改用手动复制或猜测凭据。runner 通过隔离 relay 使用 token，不把它交给 guest 中的编译器、提交代码或日志输出。

## 隔离与资源

原生模式不使用 QEMU、Bubblewrap 或 cgroup。提交代码通过 PID、网络和挂载 user namespaces 及 seccomp 隔离。CPU 时间由 `wait4` 统计并配有 wall time 安全限制。`RLIMIT_AS` 限制虚拟地址空间，不代表 RSS；对异常的 GCC `std::bad_alloc`，MLE 判定是尽力处理。QEMU TCG VM 仍可作为显式可选通道，其运行时间不可与原生评测直接比较。

原生 smoke test 可在原生隔离环境中运行，不需要 Bubblewrap 或 cgroup v2。先运行 `run-native.sh` 完成准备，然后在 `judger/` 下构建 runner 并设置私有绝对路径：

```sh
go build -o /absolute/private/workdir/hsoj-judger ./cmd/hsoj-judger
HSOJ_NATIVE_GUARD=/absolute/private/workdir/native-guard HSOJ_SMOKE_BINARY=/absolute/private/workdir/hsoj-judger TMPDIR=/absolute/private/workdir/tmp go test ./internal/worker -run TestNativeSmoke -count=1
```

未设置 `HSOJ_SMOKE_BINARY` 时测试会跳过。此测试不是线上任务检查，也不会代替 `--check` 的 heartbeat。

文件 IO 原生测试需先准备工作目录并编译 guard，然后设置其绝对路径运行 judge 测试：

```sh
cd judger
gcc -O2 -Wall -Wextra -Werror -o /absolute/private/workdir/native-guard ondemand/native/guard.c -l:libseccomp.so.2
HSOJ_NATIVE_GUARD=/absolute/private/workdir/native-guard go test ./internal/judge -run TestFileIO -count=1
```
