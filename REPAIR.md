# 2026-12-11 修复与 staging 验收记录

## 业务与构建差异

| 适配器 | 镜像准备 | 运行依赖 |
| --- | --- | --- |
| Memos | 转存上游正式版本镜像 | 单服务 |
| Happy Coder | 定制源码构建，经 ttl.sh 转存 | 定制服务 |
| Agents Anywhere | Cloner 首次用嵌入镜像验收；导出后由 Actions 从选定上游提交重建并转存 | Web、PostgreSQL、Redis |

Cloner 流程为 `generate → test → repository`，随后由适配器接入共享 `lazycat-action`。原始 Cloner 真机验收记录对应 2.2.0；后续 Actions 产物需要独立核对身份与运行结果。

## 已确认问题与修复

- 原始失败运行 `48690867400` 的镜像地址包含两个 tag 分隔符。远端已由 `703ee74` 修正；本次以最新提交 `02783f5` 为基线，保留该修复。
- Cloner 导出的 `runtime-source.tar.gz` 只有 Dockerfile、build.sh，脚本却将归档目录作为完整源码上下文，无法满足 Dockerfile 的 `COPY server` / `COPY web-next`。
- 本地与 Actions 统一使用 `lzc-build.yml`。源码镜像仍由 Actions 的 `build.prepare` 从选定上游提交构建；本地打包使用 Manifest 记录的永久仓库镜像。删除失效的源码归档和重复元数据配置。
- 按本应用专属生成规则跟踪上游 2.x 正式标签。
- 工作流增加前置构建、持久化及认证注入测试；增加只读运行就绪检查和专用账号浏览器验收脚本。

## 本次实际验证

- 4 项 Python 回归测试、3 项 Node 注入测试通过。
- 共享执行器 `run --operation check --dry-run` 通过，选择上游 v2.2.0 / `aa12e7a2c181df29c0cf0a88959dccbefef45a92`，应用版本 2.2.1。
- `lzc-cli project build -f lzc-build.yml` 成功。
- 在 peterlc staging 原位升级 2.2.0 → 2.2.1；候选包与实际安装包 SHA-256 均为 `5798bc5a2c8e25550ce16c66c910e30be04d4ff50277d4a37b6f21d61e1d0202`。
- 升级前后 1 个用户、1 个 Connector 保留，用户完整记录摘要一致；数据卷测试文件保留，验收后已清理测试标记。
- 实例 `Status_Running`，Web / PostgreSQL / Redis / 网关容器全部健康。
- `/api/v2/health` 为 ok；readiness 的 database / redis / realtime 均为 ok，数据库 schemaVersion 为 2.55；已有实例 needsBootstrap=false。
- 在应用网络内使用 Cloner 运行镜像的 Chromium 访问真实页面，测试账号登录 HTTP 200，刷新后会话保留，Connector 和项目接口均返回 200，工作区完成加载，页面标题为 Agents Anywhere。该浏览器检查覆盖上游 Web 登录；懒猫网关注入行为由独立回归测试覆盖。现有 Connector 离线，本次未执行真实 Agent 会话。

## 备份与交付位置

- 原本地目录完整备份：`/home/www/agents-anywhere-adapter.before-20261211`。
- staging 旧包、PostgreSQL 备份、数据摘要与截图：`/root/agents-anywhere-repair-20261211/`，位于 peterlc。
- 本次候选包：`lazycat.cloud.app.agents-anywhere-v2.2.1.lpk`。

## 当前边界

远端最新运行 `48691178698` 已构建并发布下载包，但 `Submit LazyCat official review` 失败。用户补充日志后已确认共享执行器 v1.11.1 的首次送审问题：`runPublish → reconcileReviews → FindReview` 在自动建档前查询历史审核，而目标商店尚无此包名时，审核列表接口返回 `record not found`，SDK 将该业务错误呈现为 HTTP 400，阻断了后续 `create_if_missing: true` 建档流程。微服安装应用与商店建档是两个独立步骤。

已在 `/home/www/lazycat-action/internal/store/official/review.go` 修复：按版本恢复可能丢失的审核回执前，先查询应用是否存在；不存在则交由正常发布流程按配置建档。已有审核 ID 的查询、已有应用的查询失败、权限与服务错误继续按原规则处理。

新增跨 Action 与发布器的回归测试，修复前复现出与用户日志相同的错误，修复后完整走通建档、待审检查、上传、提审与回执落锁；`go test -race ./...`、`go vet ./...` 全部通过。

共享执行器修复已发布为 [v1.11.2](https://github.com/lazycat-adapter/lazycat-action/releases/tag/v1.11.2)，提交为 `741dd0b7624821c28463e62f69229ac55cbc22ee`。[CI](https://github.com/lazycat-adapter/lazycat-action/actions/runs/48706863228) 与 [发布工作流](https://github.com/lazycat-adapter/lazycat-action/actions/runs/48706909053) 均通过。其共享工作流内的构建、送审与 Release 工具引用均已更新为 `v1.11.2`；远端 `v1`、`v1.11.2` 与 `main` 已核实均指向该提交。本适配器继续使用共享工作流 `@v1`；当前 packaged 锁文件可用于后续恢复发布。

远端发布包 SHA-256 为 `4af2a6c124d478235a213efa17fa02d9a06726f713e717ef5307e3d2311dfb03`，与本次本地候选包分别记录；`.lazycat-action.lock.yml` 保留远端的 packaged 状态。

## 后续运行与命名、素材更新

- 手动运行 `48707466626` 的构建和商店提审成功，旧包审核单为 25200、状态待审核。该次重建仍使用应用版本 2.2.1，但 LPK 摘要变为 `85317234c3e6379544ab61baf1dd9bcb75f41bd2651582c5fdd66c1371585a46`，与既有 v2.2.1 下载包不同，GitHub 发布器因此拒绝移动旧标签。
- 共享执行器 v1.11.3 修复重新构建 packaged 源码时的版本分配：先分配新 patch，再准备镜像与 LPK。直接使用 `publish-official` 重试同一份已打包文件时仍保留原版本和摘要。
- 按用户要求，当前包名统一为 `cloud.lazycat.app.agentsanywhere`，应用标识去除中横线；子域名为 `agentsanywhere`。旧包真实发布锁已移至 `history/lazycat.cloud.app.agents-anywhere.lock.yml`，新包首次运行生成独立发布锁，旧审核单不归入新包。
- `icon.png` 使用上游终端标记制作深色底 512×512 PNG，已实际打包检查，LPK 中图标字节与源文件一致。
- `screenshots/pc-1.png` 为完整加载的工作台截图；`screenshots/pc-2.png` 为用户提供的设备页截图，文件与 `/home/peter/下载/agents_pc_1.png` 一致。

## 镜像上传停滞（运行 48723485800）

用户提供的 BuildKit 日志已完成层导出、manifest 和 config 导出，停在 `pushing layers`。当前准备命令把构建与向 `ttl.sh` 上传合在一次 `docker buildx --push` 中，没有单独的上传超时；共享执行器的懒猫转存超时尚未生效，因为执行还没有进入转存阶段。

调查时新镜像的 manifest 返回 404；已知 config blob 的 HEAD 请求 25 秒无响应。另用仅 8.5 KB 的镜像归档实际上传 `ttl.sh`，30 秒没有完成。上述证据指向镜像仓库上传路径停滞，不能仅凭客户端观测确定是仓库服务还是具体网络链路故障。

适配器现改为 `scripts/build_image.py`：先由 BuildKit 导出 Docker 镜像归档，再独立执行 `crane push`；构建限时 30 分钟，上传每次限时 10 分钟，最多 3 次，每 15 秒报告阶段和耗时。重试复用同一份归档，失败时终止并清理进程组和临时文件。工作流使用共享执行器现有的 `enable-image-staging` 安装 crane v0.20.6。实际兼容性检查已纠正该版本 `push` 子命令不支持 `--jobs` 的问题；上传使用该版本支持的参数。

验证：8 项 Python 测试、3 项 Node 注入测试通过；真实 BuildKit 导出的小镜像通过 crane v0.20.6 成功上传到临时本地内存 registry。该检查验证归档格式与真实工具兼容性；外部 `ttl.sh` 的可用性仍需由新的正式运行确认。Cloner 初始验收采用嵌入镜像，导出的 Actions 配置则使用 ttl.sh 中转，两条路径不同。

`Create source update pull request` 仅在 `update.strategy: pull` 时执行。本适配器使用 `publish`，正常流程会跳过该步骤，直接提交打包状态并进入送审。本次只修改适配器，无需发布新的 lazycat-action 或移动 v1 标签。

## 改用 GHCR 承接源码镜像

按用户确认，当前构建镜像改为 `ghcr.io/lazycat-adapter/agents-anywhere-adapter:{version}-{fingerprint}`，由共享工作流现有 `login-ghcr` 能力使用短期 GITHUB_TOKEN 登录。只有更新 job 增加 `packages: write`，懒猫最终运行镜像仍由官方转存生成。

构建脚本保留限时、心跳和重试；新增适配器仓库、上游 revision、完整构建指纹标签。在重跑时，先读取已有标签的配置，只复用来源、revision、构建指纹及平台全部匹配的镜像；元数据冲突时拒绝覆盖。上传成功后，用空 Docker 配置实际检查匿名读取。GHCR 首次创建的包默认私有；检查失败会输出包设置链接，并在转存和送审前停止。将包设为 Public 后可以重跑并复用已上传镜像。

验证覆盖 GHCR 登录与权限配置、上游源码上下文和标签、上传重试、上传超时、匿名凭据隔离、私有包阻断、已有镜像复用以及元数据冲突拒绝覆盖。11 项 Python 测试与 3 项 Node 注入测试通过；真实 BuildKit 导出的小镜像通过 crane v0.20.6 完成本地仓库上传、元数据复用检查及匿名读取检查。正式 GHCR 发布与匿名可用性需要在 Actions 中使用仓库 GITHUB_TOKEN 验证。
