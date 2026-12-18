# 用车申请Plus

**cloud-10.7** 公司自动登记版增加[自用车车牌必填和审批通过抄送](deploy/pilot/copies107.md)。升级前先对公司库执行更新的 [enrollment.sql](deploy/pilot/enrollment.sql)。管理员可在「车队管理 → 管理人员」逐人勾选，默认不选。

**cloud-10.6.4** 增加[用车入口异常与恢复提醒](deploy/pilot/alerts1064.md)。HR 可在今日调度直接查看需核对的审批单和同步异常。公司定时监测按部署单独开启，无需修改业务表结构。

**cloud-10.6.3** 优化[钉钉工作台免登](deploy/pilot/workbench105.md)。正常打开时，公开配置随首页返回，钉钉组件与主程序同时下载。每次仍核对当前账号和权限。从 10.6 更新无需改库。

从 10.2 至 10.5 升级到 **cloud-10.6.3** 时，请先在公司自动登记库执行更新后的 [enrollment.sql](deploy/pilot/enrollment.sql)，支持[线下借车](deploy/pilot/loans106.md)和[钉钉工作台免登](deploy/pilot/workbench105.md)。保留 10.4 的[打开和切页提速](deploy/pilot/perf104.md)和 10.3 的[按状态刷新与个人记录](deploy/pilot/refresh103.md)。还在使用 10.1 的团队请先阅读[网页角色与升级步骤](deploy/pilot/roles102.md)。云端版使用 Vue 3、TypeScript、Cloudflare Workers 和 D1。仓库同时保留早期 Java 扫码版及其独立数据库脚本。

首次部署请从[钉钉自动登记与团队接入](deploy/pilot/cloud10.md)开始。管理员指定开放范围，员工首次登录时自动登记。系统管理员可在车队管理中同步、停用、恢复和调整 HR 权限。

## 用车流程

- 员工申请公司车、自用车或其它用车，可填写备注，系统按出发时间识别补申请。
- 公司车由 HR 派车、改派、取消和确认收车。员工可选填停放、充电等还车信息。自用车与其它用车审批后留档。
- 员工查看车辆空闲情况，HR 处理排期、故障、保养、延期、归还提醒与统计导出。个人和 HR 视图分开。
- 信息大屏支持 7、15、31 天排期，以及按人员、车辆查看历史用车。

[cloud-9 实施记录](deploy/cloudflare/cloud9.md) · [云端配置](deploy/cloudflare/README.md) · [团队试点](deploy/pilot/README.md)

## 本地构建与验证

以下命令在仓库根目录运行，使用 Node.js 24 和 npm。先安装两组锁定依赖。云端界面使用 `dist-cloud`，手机会话测试还需要单独构建 `dist-phone`。

```sh
npm ci --prefix frontend --ignore-scripts
npm ci --prefix deploy/cloudflare --ignore-scripts
npm --prefix frontend run build:cloud
npm --prefix frontend run build -- --mode phone --outDir dist-phone --emptyOutDir
npm --prefix deploy/cloudflare run check
node qa/pilot-config6.mjs
node qa/team10.mjs
node qa/team10.mjs --release
node qa/booking-time.mjs
node qa/phone-session.mjs
node qa/worker.mjs
```

完整回归还使用 Playwright 和 Chrome。默认浏览器路径为 Windows 的 Chrome 安装路径，其它路径可通过 `CHROME_PATH` 指定。下列命令将浏览器测试依赖、截图和临时文件放在仓库的同级目录。

```sh
node -e "for (const dir of ['../.qa','../.cache']) require('node:fs').mkdirSync(dir,{recursive:true})"
npm install --prefix ../.qa --no-save --ignore-scripts playwright@1.62.1
node qa/team10.mjs --login
node qa/regression.mjs
```

## 目录

| 路径 | 内容 |
|---|---|
| `frontend/` | 员工端、HR 管理、排期日历和大屏 |
| `deploy/cloudflare/` | 云端接口、调度、审批、通知、报表及 D1 脚本 |
| `deploy/pages/` | 可选的 Pages 入口及 Worker 服务绑定 |
| `deploy/pilot/` | 团队配置示例与离线检查 |
| `backend/` | Java 扫码版、MyBatis 映射、数据库迁移与单元测试 |
| `deploy/phone/`、`deploy/windows/` | 早期手机联调与 Windows 启动程序 |
| `qa/` | 隔离测试、界面检查及回归入口 |

## 部署说明

公开仓库使用示例组织、应用、流程、域名及数据库标识。未包含真实密钥、成员清单、业务数据、私有部署记录或本机运行包。示例配置不能直接登录原测试环境。使用独立组织部署时，请按[团队配置说明](deploy/pilot/README.md)生成私有配置。原 Java 扫码版的打包脚本还需要本地运行时与数据库发行文件。
