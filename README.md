# 加购猫

面向 Shopify 独立站卖家的客单价策略诊断工具。

## 本地运行

```bash
npm install
npm run dev
```

生产构建：

```bash
npm run build
```

项目会读取公开可访问的 Shopify 店铺或商品页面，输出客单价策略线索、证据出处和可执行的增长建议。

## REL-02 · 购买验证冷启动（开发候选）

在 Linux x64 的独立构建目录里运行。使用锁文件已有的 Chromium，无需下载另一版浏览器。

```bash
node scripts/prepare-journey.mjs
VERCEL=1 node --test tests/journey-runtime.test.mjs
```

构建时将 Chromium 主程序、SwiftShader 图形库、字体和 AL2023 库解压到独立临时目录。校验 ELF 与关键文件后才替换 `.journey/runtime/`。每次部署须重建，失败即中止。该目录只进入购买函数，不提交或放入前端。开发分支的 vercel.json 在 Vite 前执行准备脚本，排除 Chromium 原始 br 文件。回退应使用此前整份已验证部署，不能单独删文件。

启动时保留原字体路径与系统库位置，直接运行与图形库同目录的程序。若打包丢失执行权限，则先在私有临时目录准备一份可执行副本。启动前完成选择，不重放购物操作。仅共享文件准备结果，仍然每笔新建并关闭浏览器。支持只预解压主程序的旧包及原始依赖加载器，开发机 Chrome、指定路径与独立服务优先级不变。

Linux 测试覆盖只读产物、执行位丢失、缺文件和真实浏览器弹窗点击。未构建时 Linux 冒烟会跳过，验收须核对跳过数为 0。双 Preview 另核对静态路径不可见、40 项报告、抽屉与门槛证据、五步结果、两端实际 Active CPU，不能用单机进程 CPU 代替。未经批准不发布生产。

## CHECK-02 · Vercel 购买路径防重

api/journey.mjs 与独立 Node 服务的购买验证共用此入口。Vercel 实例共用本环境专用的 Upstash Redis，Preview 服务端设置 JOURNEY_REDIS_URL（HTTPS REST 根地址）和 JOURNEY_REDIS_TOKEN（可写）。本轮仅批准免费 Preview。不要将密钥写入代码、客户端或日志。无配置的本机开发测试只使用进程内限制。独立 Node 生产运行也要求共享锁。Vercel 缺配置、超时或响应异常时返回 503，不启动浏览器。临时库过期后也会拒绝执行。

同一环境内按规范化主机名摘要加锁，忽略 www、末尾点、商品路径和端口，不合并不同域名。单次请求的多个商品仍按原设计独立取样，整批申请或整批拒绝。并发冲突返回 429 duplicate，不排队、不重放。浏览器清理后按随机持有者释放，异常退出最多占用 90 秒，调整函数 60 秒上限前须同步复查租期。这是执行期间互斥，任务结束后允许再次手动验证。

### REL-02 · 生产锁库准入

生产和 Preview 必须使用物理独立的 Redis、独立凭据和单环境作用域。生产只识别 JOURNEY_PRODUCTION_REDIS_URL、JOURNEY_PRODUCTION_REDIS_TOKEN，且必须显式设置 JOURNEY_DAILY_LIMIT。生产若存在通用凭据，或非生产出现生产专用凭据，直接暂停。现有 Preview 保留原配置。生产未授权，默认不开放。

获批后先在独立生产库暂停购买并验证双向认证拒绝、数据库标识及作用域。授权人员核对后才可在该库写入持久键 `journey:{production}:approved-host`，值为本库 REST URL 的小写 hostname，不含协议、路径或尾斜杠。应用绝不初始化这个键。每次生产准入在同一 Lua 脚本内核对，缺失、带有效期或指向其他主机均不分配名额。撤销授权不妨碍已持有的锁释放。暂停时只读接口保持独立。

在独立生产库长期保留无过期时间的 `journey:{preview}:paused`，只拦截误连此库的 Preview 申请。恢复生产服务时也保留它。真正的 Preview 库不得初始化生产主机标记。反向演练只用本地假凭据，禁止把生产凭据传到 Preview 做测试。

标记用于阻挡误接入，不能替代云端权限隔离。严禁将生产凭据改名填入 Preview。切换前须人工检查两库及访问权限，避免将任何密钥、实例地址或环境文件提交到仓库。

### REL-02 · 只读降级和全局预算

只读分析不依赖下列开关。部署到同一环境的所有实例需使用相同的版本、独立库和限额。旧版本仍能绕开全局限制，切换时应先排空旧流量。

- 服务端 JOURNEY_DISABLED=1 禁止购买验证，未设置或 0 正常。Vercel 环境变量改变后需在新部署生效。紧急暂停可由获授权的维护者在对应环境 Redis 设置 journey:{preview}:paused 或 journey:{production}:paused，键存在即停用。不要用客户端参数控制。只拦截新任务，等待在途任务清理及最长 90 秒租期结束，核实无异常后再删除该环境暂停键。不要删除锁或计数器，不自动重放。
- 全局两个名额，每个单商品任务占一个，多商品整批独占两个，批内最多三个商品并行。重复与容量不足分别返回 429 duplicate / capacity，暂停返回 503 paused。锁和预算同一次 Lua 原子申请，未知结果一律拒绝并保留已分配的租期。暂停不取消正在运行的请求。
- JOURNEY_DAILY_LIMIT 接受 1 至 999999 的十进制整数。生产无默认授权额度，其他环境默认 30 个商品样本，按北京时间零点切换日期桶，旧桶两天后过期。按去重后的商品 URL 计数，失败或中断也计入，整批超额不扣减。429 daily 返回到次日的 Retry-After。此限制控制获准的样本数量，无法保证实际 CPU 秒数或阻止对拒绝接口的高频调用。
- 本轮隔离验证通过 22 项 journey 测试、Redis 6 容器与 Vite 构建。另一个跨项目用例 tests/formwink-cart.test.mjs 因缺少相邻的 formwink-retro-preview/assets/formwink-cart.js 未运行成功。未改动该测试，未调整托管环境。

运行 `node --test tests/journey-*.test.mjs` 和 `npm run build`。已有 Docker 和本地 redis:6-alpine 镜像时另跑 `node scripts/check-journey-lock.mjs`，会创建断网临时容器并在结束时停止。验收需同时检查不同实例只加购一次、异店并行和五步结果。未批准生产配置前不要切换。

### REL-02 · 单次 Redis 命令核算

在已有 redis:6-alpine 缓存的 Docker 环境运行 `node scripts/check-journey-cost.mjs`。仅在断网临时容器观察模拟店请求。按 [Upstash Lua 计费说明](https://upstash.com/docs/redis/overall/billing)，外层 EVAL 和内部调用分别计数。单店单商品正常申请 12、释放 6，合计 18 条。Preview 同场景 16 条。重复、暂停、日限额拒绝分别为 5、4、6 条，按触发的实际路径计费。仅统计锁层，不覆盖多商品批次、存储和浏览器 CPU。2026-12-29 本地对照，去掉并发名额扫描中对主机标记的重复查询，独立主机校验保留。无生产配置变更。

### REL-02 · 只读回退包

增长漏斗向新版购买接口只传单个 guardedUrl，不能与 url 或 urls 混用。老版依赖 url，在请求缺失时会先返回 400，不会调度 Worker。原生加购猫仍支持原有单店和批量参数，二者与新参数都必须经过同一准入逻辑。

使用 `bash scripts/export-readonly.sh` 从当前已审核的 HEAD 在本机临时目录生成独立的只读源码。此命令不读取本地环境文件，不改原树，不联网或部署。沿用分析接口和站点，购买处理文件仅返回 503 paused，不包含 Worker 入口和购买执行库。只用于 Vercel Web 应用，不是 Worker 发布包。生产变更需单独批准。

安全顺序为先暂停、排空并保持只读。如必须撤回上游，优先使用已验证的只读包，禁止直接恢复旧 Worker 版本。切换前在入口外层阻断 /api/journey 和 /jiagoumao/api/journey（含尾斜杠），覆盖各域名与仍可访问的旧部署。单独测试直连、改写路径和网关均无法启动购买，同时 /api/analyze 仍可用。不能确认入口保护时保持新版暂停。部署回退不能替代独立数据库或撤销在途任务。
