# Agents Anywhere 懒猫适配器

上游：[anywhere-labs/Agents-Anywhere](https://github.com/anywhere-labs/Agents-Anywhere)。应用包名为 `cloud.lazycat.app.agentsanywhere`，采用反向域名格式，应用标识不含中横线。

本适配器由 Cloner 生成，跟踪上游 **2.x 正式标签**。应用版本可能因适配修订高于上游版本；准确的上游提交、转存镜像与 LPK SHA-256 记录在 `.lazycat-action.lock.yml`。

## 构建与打包

上游没有官方预构建镜像。GitHub Actions 先执行适配器校验，再由共享 `lazycat-action` 检出选定的上游提交，以 `image/Dockerfile` 和完整上游目录构建镜像。镜像推送到 `ghcr.io/lazycat-adapter/agents-anywhere-adapter:{version}-{fingerprint}`，确认可匿名拉取后转存到懒猫永久仓库，写入 Manifest 后构建 LPK。

`scripts/build_image.py` 先导出本地镜像归档，再用独立的 `crane push` 上传镜像层。构建限时 30 分钟；每次上传限时 10 分钟，最多尝试 3 次，重试复用同一份归档。每 15 秒输出当前阶段与耗时，上传失败时停止打包。工作流通过 `enable-image-staging` 安装固定版本的 `crane`。

GHCR 登录使用 Actions 自动提供的 `GITHUB_TOKEN`，仅更新 job 获得 `packages: write` 权限，不需要额外配置长期 PAT。镜像带有适配器仓库链接、上游提交和构建指纹标签；重跑时只复用这三项元数据及目标平台均匹配的已有镜像，同名标签的元数据不符时拒绝覆盖。

首次发布到 GHCR 后，包默认是私有的。若 `Verify anonymous GHCR pull` 提示无法匿名读取，打开 [GHCR 包设置](https://github.com/orgs/lazycat-adapter/packages/container/agents-anywhere-adapter/settings)，在 `Change package visibility` 中设为 `Public`。组织也需要允许此仓库创建容器包。随后在 main 重跑工作流，默认关闭 `force-rebuild`；已上传且元数据匹配的镜像可直接复用。匿名检查使用独立的空 Docker 凭据配置，避免 Runner 的登录状态掩盖懒猫无法读取的问题；检查失败时不会继续转存或送审。

本适配器使用 `update.strategy: publish`，成功后直接提交打包状态并进入送审；共享工作流中的 `Create source update pull request` 只用于 `pull` 策略，会被跳过。

本地打包使用 Manifest 已记录的永久镜像，与 Actions 共用 `lzc-build.yml`：

```sh
python3 -m pip install -r tests/requirements.txt
python3 -B -m unittest discover -s tests -p 'test_*.py'
node --test tests/*.test.mjs
lzc-cli project build -f lzc-build.yml
```

本地打包不需要重建源码镜像。要更新程序，请通过工作流选择上游版本；适配配方变更需要手动选择 `force-rebuild`。`dry-run` 默认开启；定时送审受 `LAZYCAT_AUTO_PUBLISH` 控制。

## 运行与升级验收

`web` 服务提供页面与 API，依赖 PostgreSQL、Redis；入口为 `agentsanywhere` 子域名。持久化目录分别为 `/lzcapp/var/postgres`、`/lzcapp/var/redis`、`/lzcapp/var/files`。同包名升级采用原位安装，并核对原有用户和文件仍然存在。

旧包的发布锁保存在 `history/`。新包拥有独立的商店记录、运行实例与发布锁；仓库中的版本基线继续递增，避免与旧的 GitHub Release 标签冲突。`icon.png` 是 512×512 PNG，由 `lzc-build.yml` 的 `icon` 字段携带进 LPK。PC 截图包括完整加载的工作台和用户提供的设备页。

网页由懒猫登录保护；`/api/v2` 支持外部客户端与 Connector 直连，业务认证仍由上游负责。首次初始化只向微服管理员填充 Setup Token；三阶段登录注入按微服用户保存凭据，改密页不会自动提交。

在 peterlc **staging** 测试机安装候选 LPK 后执行：

```sh
python3 scripts/smoke.py --origin https://agentsanywhere.peterlc.heiyu.space
```

该检查验证健康、数据库、Redis、实时协调与认证配置；登录、初始化及免密重登需要额外执行 Cloner 的应用专属功能验收。保存候选包 SHA-256 和验收记录，区分最初的 Cloner 包与 Actions 后续构建的包。

`tests/staging-browser.cjs` 可在具备 Playwright / Chromium 的验收环境运行，通过 `AA_TEST_ORIGIN`、`AA_TEST_EMAIL`、`AA_TEST_PASSWORD` 提供测试入口和专用测试账号。它检查真实页面登录、刷新后的会话保留并截图；网关初始化权限、凭据保存与改密行为由注入回归测试覆盖。
