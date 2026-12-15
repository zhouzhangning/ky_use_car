# 用车申请Plus · 云端版配置

cloud-10.1 新团队请先读[自动登记与团队接入](../pilot/cloud10.md)。手工名单与自动登记请分别在独立的团队数据库中使用。

[返回仓库首页](../../README.md) · [cloud-9 功能与验证](cloud9.md) · [Pages 入口](../pages/README.md)

## 配置与验证

`wrangler.jsonc` 中的服务名和 D1 标识为示例。执行 `npm --prefix deploy/cloudflare run check` 可在本地检查打包结果。该命令使用 Wrangler 干运行。运行前先按仓库首页说明构建云端前端。

单账号示例的应用标识位于 `identity.mjs`，允许访问的示例主机位于 `worker.mjs`，默认使用保留的 `.invalid` 域名。单账号方式需要独立应用和授权账号。请通过私有配置管理实际组织、应用、模板、主机及数据库绑定。密钥、会话签名、账号摘要和审批人不得写入公开仓库。

团队方式参阅[试点配置](../pilot/README.md)，使用独立服务、域名和人员目录。请在接入前逐项确认个人与 HR 的数据范围、审批路径及通知收件人。

## 数据库

新建隔离库按顺序应用 `schema.sql`、`approval.sql`、`upgrade4.sql`、`upgrade7.sql`。新库已有 cloud-9 字段，不重复运行 `upgrade9.sql`。

从 cloud-8.2 迁移时先备份并暂停写入，在核对旧库结构后执行一次 `upgrade9.sql`。cloud-9.3 升至 cloud-9.4 无需数据库迁移。切换后核对 `/ready`、未结用车、审批、通知队列及权限。

## 历史说明

[cloud-7 调度规则](cloud7.md)和 [cloud-8 交接与提醒](cloud8.md)记录此前阶段的实现。当前业务以 [cloud-9](cloud9.md) 和对应源码为准。
