# HsOJ

HsOJ 是一个由 Vue 前端与 Cloudflare Worker API 组成的在线练习站点。此代码库不会自动同步或部署到线上。

## 访问与权限

- 未登录访客可浏览公开内容。登录用户可创建题目、提交练习、发起批量评测、创建讨论和回复。
- 题目创建者可以编辑自己的题目并维护测试数据；站点所有者可以编辑所有题目，且仅站点所有者可以删除题目。讨论和回复的编辑或删除仍由站点所有者管理。
- 批量评测详情、数据和选手源码仅创建者与站点所有者可查看；所有者可管理任意批次。
- 批量导入支持 `选手/别名.cpp` 和 `选手/别名/别名.cpp` 两种路径。别名须对应已选题目的别名，只在该批次中使用，不会改变原题标题。
- 批量评测限制：每题测试数据最多 1 GiB；每个程序 UTF-8 源码最多 100 KiB；规范化后的参赛者最多 1,000,000 人；本批所有已提交程序的测试点数总和最多 10,000,000,000。上传采用分页处理。

平台登录依赖平台可信地提供的用户身份，以及服务端配置的所有者设置。标准 Wrangler 本地环境不提供登录。公开部署必须在服务端验证可信身份，绝不能信任客户端自行提交的身份信息。

## 评测状态

C++ 原生评测由独立 Linux Go Worker 执行。Worker 通过受认证的 HTTPS 租约协议领取任务；仅输出题仍由站点服务端直接评测。Worker 部署前，C++ 提交会保留在队列中。

## 本地运行

推荐使用 Node.js 24 和 npm 11。首次准备本地 D1 数据库时，先构建以生成迁移目录，再应用迁移。

```sh
npm ci
npm run build
npx wrangler d1 migrations apply DB --local --config wrangler.jsonc
npm run dev -- --host 127.0.0.1
```

本地服务默认在 `http://127.0.0.1:8787`。`drizzle/` 中的 SQL 文件是数据库结构迁移，不包含线上实时数据。生产环境密钥不得提交到 Git。

## 检查

```sh
npm run typecheck
npm run typecheck:server
npm test
npm run test:frontend
```

## Native C++ Judger

The native Go worker in `judger/` handles C++11/14/17/20/23 profiles, grouped scoring, leased chunk downloads, and a per-node 4 GiB LRU cache. Output-only problems remain server-judged. On the current Debian x86_64 machine, use the native on-demand launcher by default. It needs GCC/G++, util-linux `unshare`, and `libseccomp.so.2`; it uses Go 1.22+ when available or bootstraps a checksum-verified Go 1.24.6 archive.

See [judger/README.md](judger/README.md) for production service deployment and [judger/ondemand/README.md](judger/ondemand/README.md) for temporary native operation. Worker count defaults to max(1, CPU count minus one), capped at 32 and further limited by available memory in native mode. `HSOJ_NODE_ID` sets the node identity; otherwise a stable identity is stored in `.node-id` under the private work directory. `HSOJ_IDLE_SECONDS` defaults to 7200 seconds for `--drain`. Shorter values use the same two-hour minimum. Go unit tests can be run with:

```sh
cd judger
go test ./...
go vet ./...
```

生产 Worker 可部署在专用 Linux 主机。当前计算会话默认使用原生 launcher，按需启动且不跨会话持久运行。凭据仅能从固定站点项目安全取得并经隐藏 stdin 输入。Cloudflare Workers/Sites 本身不能执行不可信原生程序。
