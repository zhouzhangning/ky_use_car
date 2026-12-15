# 用车申请Plus · cloud-10.2 团队接入指南

## 10.2 网页角色管理

已有的自动登记团队发布前先按[角色升级说明](roles102.md)给原库增加一个字段。不要重跑初始化。新建团队用本版生成的建表文件。网页角色与钉钉审批节点分别管理。

**新公司首次部署选自动登记。** 只需指定系统管理员、用车开放范围和审批方式。普通员工首次用公司钉钉授权时自动登记。无需收集每人的 OpenId，也无需提前导入全公司名单。

本指南用于全新、独立的公司数据库。已有单账号环境和手工名单团队可继续用原配置。请勿对这些库运行新库初始化，也不要直接切换身份模式。老名单如要迁移，需先另库备份、逐人核实绑定和历史归属。

## 10.1 升级和异常处理

- 从 10.0 升级时保留原数据库、人员配置、应用标识和密钥，不需要新 SQL。备份当前版本和数据库，重新构建前端并发布同一份 Worker 及静态资源。不要重跑新库初始化。升级后请用户重新打开应用，避免旧页面继续使用旧代码。
- 自动登记模式下，公司 OA 申请提交前、失败重试前会再次核对钉钉通讯录。主管或部门已变更时停止本次发送。按提示重新连接，核对草稿和新资料后再提交。切换账号后清除上一人的草稿。同一账号重新授权可恢复仍有效的草稿。
- 已有 OA 的单据若出现审批人、身份或审批信息不匹配，HR 先在「今日调度 → 审批与通知」选择「重新查询」。仍有异常时，核对原审批和实际车辆交接。如果已派车或已交车，不要执行本地关闭。钉钉流程仍在审批时先在钉钉处理。
- 确认无车辆交接且应终止本地申请后，选择「核实后关闭」，填写原因，勾选核对确认。系统保留原审批实例、审批人和关闭记录，释放本地占位。此操作不会同意或撤销钉钉审批。需要继续用车时请员工重新申请。暂时网络故障不开放此操作。
- 更换系统管理员时，建议先把新管理员加入配置并完成登录，确认其能打开 HR 页面后再移除旧管理员。在没有有效 HR 时将阻止新申请。移出配置的旧管理员不能继续接收 HR 任务。配置变更后的「待同步」人员可通过管理页同步，也可重新登录。
- 本地专项复测可在安装项目依赖、Playwright 并构建云端前端后运行 `node qa/team10.mjs --release` 和 `node qa/team10.mjs --login`。前者检查权限、审批、通知和并发，后者检查真实网页操作与模拟钉钉的登录、切换账号和异常单关闭。

## 1　先准备钉钉

1. 企业管理员在钉钉开放平台选择工作组织的内部应用。名称填 **用车申请Plus**。沿用原应用改名时只改展示名称，保留应用标识、授权回调、首页和审批模板。工作台显示名需另在钉钉后台保存并按后台要求发布。
2. 先选一个试点部门或少数同事。应用可见范围、通讯录读取范围、系统准入范围要一起核对。给员工开了工作台入口，还需让应用能读取这些人的资料。
3. 开通网页登录、组织身份、个人基本信息、企业成员信息读取。先在钉钉接口调试页用试点账号检查 [个人信息](https://open.dingtalk.com/document/development/dingtalk-retrieve-user-information)、[由 UnionId 查询 UserId](https://open.dingtalk.com/document/development/query-a-user-by-the-union-id)、[查询用户详情](https://open.dingtalk.com/document/development/query-user-details)。应用侧要能读到企业姓名、部门列表、激活状态和身份标识。默认 OA 方式还要能读到直属主管，或明确配置审批人。
4. 钉钉手机端和电脑端首页都填正式 HTTPS 站点根地址，授权回调填同一站点的 `/ding/callback`。授权时选择该应用所属组织。系统会核对企业、应用、个人授权和企业通讯录身份。姓名和手机号都不用于合并账号。
5. 默认保留钉钉人工审批，申请工作流发起与查询权限。发布审批模板，保持「用车时间」「用车事由」「申请单号」三个文本字段。页面上叫「用车方式」，已有模板字段名保持原样。模板节点必须能让系统预期的审批人手动同意。开启工作通知前另开对应权限，先用两个测试收件人核对。

## 2　配置一次开放范围

安装 Node.js 24，在项目根目录执行。仅在首次配置时复制示例，已有本地配置请先单独保存。

```powershell
npm.cmd ci --prefix frontend --ignore-scripts
npm.cmd ci --prefix deploy/cloudflare --ignore-scripts
npm.cmd --prefix frontend run build:cloud
if (Test-Path -LiteralPath deploy/pilot/config.local) { throw '本地配置已存在，请先备份并核对' }
Copy-Item -LiteralPath deploy/pilot/config.auto.example.json -Destination deploy/pilot/config.local -ErrorAction Stop
```

打开 `deploy/pilot/config.local`。先填独立的 Worker 名、Pages 项目名、入口主机名 `host`、D1 数据库名和 UUID。`host` 只写域名。接着填组织 `corpId`、应用 `clientId`、数字 `agentId`。不要在这个文件里写密钥。首次试点先关闭两个通知开关。

下面是 `enrollment` 的试点示例，标识均为虚构。管理员和人事使用企业内 UserId，部门用数字编号。

```json
{
  "admins": ["admin_a", "admin_b"],
  "hr": ["hr_a"],
  "allStaff": false,
  "departments": [101, 102],
  "users": [],
  "departmentByUser": {},
  "reviewerByUser": {},
  "fixedReviewer": ""
}
```

| 配置项 | 实际效果 |
| --- | --- |
| admins | 至少一名初始管理员，建议有备用人员。初始管理员单独准入并拥有 HR 权限，可在网页指定其他管理员。初始管理员名单仍通过部署配置维护。 |
| departments、users | 试点阶段保留 allStaff 为 false，至少填一个部门或人员。按钉钉实际返回的部门编号匹配，不自动展开子部门。users 可额外放行指定员工。 |
| allStaff | 获批全员开放时改为 true，并将 departments 和 users 都清空。仍需通过同企业内部员工核验。 |
| hr | 可留空。只给首次登记且已获准入的人员授予初始 HR 权限，后续由管理员在网页维护。撤权后再次登录不会重新授予。 |
| departmentByUser | 有多个符合条件的部门时填写，例如 `{"employee_a":101}`。只能使用该员工实际所属且允许的部门。系统不猜部门。 |
| reviewerByUser、fixedReviewer | 默认均留空，使用直属主管。审批人优先取个人例外，其次取统一指定人，最后取直属主管。例外可写 `{"employee_a":"chief_a"}`。这些配置用于核验回执，钉钉模板负责实际流转。 |

**审批方式只选一种。**

- `approvalMode` 填 `oa` 时填写员工模板 `processCode`。主管缺失或指向自己时可以登录查记录，系统阻止发送新申请。HR 需要独立本人手签流程时配置另一份 `hrSelfProcessCode`，并关闭自动通过。旧单按提交时的审批人核验。
- 公司明确采用系统内 HR 审批时，`approvalMode` 填 `hr`，新库两个模板编码都可留空。无需虚构主管。按下一节追加 HR 专用脚本。公司车审批派车，自用车和其它审批留档。

## 3　生成配置并部署

```powershell
node qa/pilot-config6.mjs
node qa/team10.mjs
node deploy/pilot/prepare.mjs
```

生成器在 `deploy/pilot/private` 创建 Worker 和 Pages 两份配置，以及 `members.sql`。自动登记模式下 SQL 只创建核验表、索引和身份保护触发器，无需导入人员。生成器遇到已有 private 目录会停止。更新配置时先安全备份已有文件，再重新生成。不要提交 config.local 或 private 目录。

1. 在 Cloudflare 控制台逐一核对目标。仅在新 D1 上依次运行 `deploy/cloudflare/schema.sql`、`approval.sql`、`upgrade4.sql`、`upgrade7.sql`、`deploy/pilot/private/members.sql`。仅 HR 直接审批再运行 `deploy/pilot/hr-dispatch.sql`。新库有三辆测试车，试点结束后通过车辆管理移除，录入公司实际车辆。
2. 先检查打包。以下命令不发布业务服务。

```powershell
$wrangler = (Resolve-Path -LiteralPath ".\deploy\cloudflare\node_modules\.bin\wrangler.cmd").Path
$worker = "deploy/pilot/private/worker/wrangler.jsonc"
$pages = (Get-Content -Raw -LiteralPath "deploy/pilot/private/pages/wrangler.jsonc" | ConvertFrom-Json).name
& $wrangler deploy --dry-run --config $worker
```

3. 核对 Worker 名称、DB 绑定、站点和 `TEAM_ACCESS`。以下命令会更改公司云端，只在确认组织和资源后执行。密钥交互输入，`DING_SECRET` 是公司应用密钥，`SESSION_KEY` 使用独立随机的 64 位小写十六进制字符串。不要复制单账号版配置。

```powershell
& $wrangler deploy --config $worker
& $wrangler secret put DING_SECRET --config $worker
& $wrangler secret put SESSION_KEY --config $worker
Push-Location -LiteralPath deploy/pilot/private/pages
try {
  & $wrangler pages deploy --project-name $pages --branch main
} finally {
  Pop-Location
}
```

4. 核实 Pages 的 FLEET 服务绑定指向刚创建的 Worker，Worker 每分钟执行一次定时任务。首次进入前打开站点 `/ready`，应看到 `version=cloud-10.2`、`mode=team`、`enrollment=auto`。`ready=true` 代表基础服务已备好。`bootstrap=true` 表示尚无已登记的可用 HR，此时可登录，不能提交新申请。管理员登录后检查 `directoryReady=true`。就绪检查无法代替真实钉钉登录、审批和收件人验证。

## 4　同事和 HR 怎么用

- 员工从钉钉工作台打开「用车申请Plus」，首次授权自动登记，以后登录自动核对。用车方式默认申请公司车。员工可选填还车信息，最终收车由 HR 确认。
- 管理员进入「HR 管理 → 车队管理 → 人员与权限 → 管理人员」。可按姓名、用车号或部门编号查已登记同事。同名时让同事查看「我的用车」里的用车号，核对后再授权。
- 普通 HR 只能办理调度等业务。仅系统管理员可以设为 HR、撤销 HR、停用、恢复和手工同步。撤权、停用或人员资料更新会让旧登录失效。在途车辆仍由 HR 完成交接，历史订单和原始审批记录保留。
- 调岗、离职时建议当场执行同步或停用。后台每分钟最多复核 4 名到期人员，正常核验后约一小时再次排队。超过 240 人或接口拥堵时会更久。核验超时、限流或权限错误会提示并稍后重试，不会据此批量停号。已有会话在未核实变更时仍可能有效，最长 8 小时。
- 明确停用、查无此人、身份不一致、部门不再符合准入等情况会停止使用。恢复必须重新核验。普通员工跨部门调动或恢复后须重新授权 HR。离职后原企业 UserId 被复用时，禁止把原记录转给新同事。
- 上线前用两个员工、一名主管、一名管理员分别走完手机登录、审批、派车、改派、还车、停用和恢复。再核对消息收件人、主管变更前的旧单和报表。先通过试点，再决定是否扩大范围。
