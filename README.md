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

脚本将可执行文件解压、校验后原子写入 `.journey/chromium.bin`。每次打包都须重新生成，失败即中止。产物仅供服务端，不提交、不开静态访问。冒烟测试使用本机空白页，对话框可点击才通过。开发机 Chrome、指定路径与原有独立服务优先级不变。无预处理产物的旧包仍走 Chromium 默认加载。新路径将文件复制到临时目录，与图形库放在一起，每次验证照常新开、关闭独立浏览器。

开发分支的 vercel.json 仅供受保护 Preview 验收。构建先生成 .journey/chromium.bin，再构建前端。购买验证函数包含新文件及 fonts、swiftshader、al2023 三个 tar.br，排除 chromium.br。检查实际部署大小与静态资源隔离后再考虑发布。两份主文件同时打包会超限。回退使用原构建和原始压缩包，不能只删除新文件。门禁仍需双端实际 Active CPU 对账，沙箱计时只用于比较。

## CHECK-02 · Vercel 购买路径防重

api/journey.mjs 与独立 Node 服务的购买验证共用此入口。Vercel 实例共用本环境专用的 Upstash Redis，服务端设置 JOURNEY_REDIS_URL（HTTPS REST 根地址）和 JOURNEY_REDIS_TOKEN（可写）。本轮仅批准免费 Preview。不要将密钥写入代码、客户端或日志。无配置的本机开发测试只使用进程内限制。独立 Node 生产运行也要求共享锁。Vercel 缺配置、超时或响应异常时返回 503，不启动浏览器。临时库过期后也会拒绝执行。

同一环境内按规范化主机名摘要加锁，忽略 www、末尾点、商品路径和端口，不合并不同域名。单次请求的多个商品仍按原设计独立取样，整批申请或整批拒绝。并发冲突返回 429 duplicate，不排队、不重放。浏览器清理后按随机持有者释放，异常退出最多占用 90 秒，调整函数 60 秒上限前须同步复查租期。这是执行期间互斥，任务结束后允许再次手动验证。

### REL-02 · 只读降级和全局预算

只读分析不依赖下列开关。部署到同一环境的所有实例需使用相同的版本、独立库和限额。旧版本仍能绕开全局限制，切换时应先排空旧流量。

- 服务端 JOURNEY_DISABLED=1 禁止购买验证，未设置或 0 正常。Vercel 环境变量改变后需在新部署生效。紧急暂停可由获授权的维护者在对应环境 Redis 设置 journey:{preview}:paused 或 journey:{production}:paused，键存在即停用。不要用客户端参数控制。只拦截新任务，等待在途任务清理及最长 90 秒租期结束，核实无异常后再删除该环境暂停键。不要删除锁或计数器，不自动重放。
- 全局两个名额，每个单商品任务占一个，多商品整批独占两个，批内最多三个商品并行。重复与容量不足分别返回 429 duplicate / capacity，暂停返回 503 paused。锁和预算同一次 Lua 原子申请，未知结果一律拒绝并保留已分配的租期。暂停不取消正在运行的请求。
- JOURNEY_DAILY_LIMIT 接受 1 至 999999 的十进制整数。默认生产每日 10 个商品样本，其他环境 30 个，按北京时间零点切换日期桶，旧桶两天后过期。按去重后的商品 URL 计数，失败或中断也计入，整批超额不扣减。429 daily 返回到次日的 Retry-After。此限制控制获准的样本数量，无法保证实际 CPU 秒数或阻止对拒绝接口的高频调用。
- 本轮隔离验证通过 22 项 journey 测试、Redis 6 容器与 Vite 构建。另一个跨项目用例 tests/formwink-cart.test.mjs 因缺少相邻的 formwink-retro-preview/assets/formwink-cart.js 未运行成功。未改动该测试，未调整托管环境。

运行 `node --test tests/journey-*.test.mjs` 和 `npm run build`。已有 Docker 和本地 redis:6-alpine 镜像时另跑 `node scripts/check-journey-lock.mjs`，会创建断网临时容器并在结束时停止。验收需同时检查不同实例只加购一次、异店并行和五步结果。未批准生产配置前不要切换。
