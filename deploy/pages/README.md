# Pages 入口

`site/_worker.js` 通过 `FLEET` 服务绑定把原始请求转交给用车 Worker，并检查入口域名。静态资源由用车 Worker 提供。公开示例使用 `.invalid` 域名。

配置时核对 Pages 项目、`FLEET` 绑定、Worker 允许的主机、钉钉回调地址与实际访问入口。团队环境使用独立的 `APP_HOST`，可通过[团队试点配置](../pilot/README.md)离线生成。

在仓库根目录执行 `node qa/pilot-config6.mjs`，可验证配置隔离与主机限制。
