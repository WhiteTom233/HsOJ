# 按需 C++ 评测（临时会话）

HsOJ 站点仍由 Cloudflare Worker 提供服务；本模式只在当前已授权的计算会话里临时启动原生 C++ 评测器。用户无需准备或维护个人服务器。评测器不会自动启动，也不会在会话结束后持久运行；当前工作目录、缓存和 7 GiB 稀疏工作卷会在计算会话重置时消失。缓存最多使用 4 GiB。

## 准备和运行

在受信任的终端中为当前会话选择一个私有工作目录（路径须为绝对路径、目录归当前用户所有且权限为 700 或更严格）。准备步骤会验证 Debian 签名的包索引及所下载包的校验和，并准备 Go 工具链和隔离用的 QEMU guest：

```sh
bash judger/ondemand/prepare.sh /absolute/private/workdir
```

然后在该目录上执行一种模式：

```sh
bash judger/ondemand/run.sh /absolute/private/workdir --check
bash judger/ondemand/run.sh /absolute/private/workdir --once
bash judger/ondemand/run.sh /absolute/private/workdir --drain
```

- `--check` 检查真实 Bubblewrap/cgroup 沙箱并发送已认证 heartbeat，不领取任务。
- `--once` 作为单个 worker 最多领取并处理一个任务。
- `--drain` 使用单个 worker 连续处理，直到第一次发现队列为空。通常用户提出启动评测时应使用此模式。队列为空后进程会退出，之后到达的任务需要再次启动。普通 Go 可执行文件在未指定有限模式时默认持续运行。

各模式互斥。每个测试点的标准输出和参考答案上限均为 64 MiB。评测任务需要通过站点管理配置的原生节点与上传清单才能进入队列；对应的 chunk 清单必须由同一个站点项目配对提供，才能复用数据块。

## 会话凭据

凭据由站点所有者维护。当前操作需有权访问这个固定站点项目，并通过 `get_site` 取回该项目**已有**的私有服务 token。仅在 runner 输出 `READY: input hidden` 后，使用受信任工具在内存中将一行 JSON 写入其隐藏 stdin，格式如下：

```json
{"url":"https://hsoj-cyril44.hardsoft-cyr-6409.chatgpt.site","siteToken":"<从该项目安全读取的现有 token>"}
```

不要把 token 粘贴到聊天、日志、命令行参数、环境变量、脚本或文件中，也不要打印或回显它。不要在 runner 尚未就绪时写入。若无法通过受信任工具安全读取现有 token，请停止，不要改用手动复制或猜测凭据。runner 通过隔离 relay 使用 token，不把它交给 guest 中的编译器、提交代码或日志输出。

## 隔离与资源

计算会话使用 Debian 13 x86_64 和 GCC 14。每个提交在无网络的 Bubblewrap 沙箱中评测，并受 cgroup v2 限制；guest 通过 QEMU TCG 运行，不接入 guest 网卡。提交代码是不可信输入，必须保持这些隔离和资源限制开启。TCG 仿真的运行时间与原生 CPU 评测不可直接比较。

可选的 smoke test 只应在已准备且启用 Bubblewrap 与 cgroup v2 限制的隔离 Linux guest 中运行。先在 `judger/` 下构建 runner，再将环境变量指向绝对路径：

```sh
go build -o /absolute/private/workdir/hsoj-judger ./cmd/hsoj-judger
HSOJ_SMOKE_BINARY=/absolute/private/workdir/hsoj-judger go test ./internal/worker -run TestNativeSmoke -count=1
```

未设置 `HSOJ_SMOKE_BINARY` 时测试会跳过。此测试不是线上任务检查，也不会代替 `--check` 的 heartbeat。
