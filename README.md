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

## CHECK-02 · Vercel 购买路径防重

仅适用于 api/journey.mjs。Vercel 实例共用本环境专用的 Upstash Redis，服务端设置 JOURNEY_REDIS_URL（HTTPS REST 根地址）和 JOURNEY_REDIS_TOKEN（可写）。本轮仅批准免费 Preview。不要将密钥写入代码、客户端或日志。无配置的本机测试只使用进程内限制。Vercel 缺配置、超时或响应异常时返回 503，不启动浏览器。临时库过期后也会拒绝执行。

同一环境内按规范化主机名摘要加锁，忽略 www、末尾点、商品路径和端口，不合并不同域名。单次请求的多个商品仍按原设计独立取样，整批申请或整批拒绝。并发冲突返回 429 duplicate，不排队、不重放。浏览器清理后按随机持有者释放，异常退出最多占用 90 秒，调整函数 60 秒上限前须同步复查租期。这是执行期间互斥，任务结束后允许再次手动验证。

运行 `node --test tests/journey-*.test.mjs` 和 `npm run build`。已有 Docker 和本地 redis:6-alpine 镜像时另跑 `node scripts/check-journey-lock.mjs`，会创建断网临时容器并在结束时停止。验收需同时检查不同实例只加购一次、异店并行和五步结果。未批准生产配置前不要切换。
