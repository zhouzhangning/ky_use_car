"""Local release only. No database, profile, application secret or simulated transports."""
from pathlib import Path
import filecmp, shutil, zipfile
project=Path(__file__).resolve().parents[1]
root=project.parent
out=root/'outputs'/'钉钉扫码测试-ZZ测试'
src=root/'outputs'/'用车调度V5.1-钉钉模拟'/'模拟程序'
ready=root/'.cache/java5/rcscan'
out.mkdir(parents=True,exist_ok=True)
assert not (out/'simulation.jar').exists()
for folder in ['runtime','mysql','licenses']:
    if not (out/folder).exists():
        shutil.copytree(src/folder,out/folder)
for source,name in [('fleetdesk.jar','fleetdesk.jar'),('launcher.jar','ding-launcher.jar')]:
    if not (out/name).exists() or not filecmp.cmp(ready/source,out/name,shallow=False):
        shutil.copy2(ready/source,out/name)
with zipfile.ZipFile(out/'fleetdesk.jar') as z:
    assert not z.testzip()
    assert any(p.endswith('/identity/LocalScan.class') for p in z.namelist())
    assert not any('SimulatedDing' in p or 'SimulationInbox.class' in p for p in z.namelist())
with zipfile.ZipFile(out/'ding-launcher.jar') as z:
    assert 'ReviewLauncher$1.class' in z.namelist()
    assert '公务用车调度'.encode() in z.read('ReviewLauncher.class')
for source,name in [('start.cmd','启动扫码测试.cmd'),('stop.cmd','停止扫码测试.cmd')]:
    (out/name).write_text((project/'deploy/windows'/source).read_text('utf8'),encoding='ascii')
shutil.copy2(project/'deploy/windows/open.url',out/'钉钉打开公务用车调度.url')
(out/'本机直达公务用车调度.url').write_text('[InternetShortcut]\nURL=http://127.0.0.1:18853/\n',encoding='ascii')
(out/'使用说明.txt').write_text(r"""公务用车 · ZZ测试 · 本人扫码
本入口限当前电脑和本人测试。只对接钉钉官方授权和个人资料接口，不向外发送工作通知。
电脑钉钉打开「工作台」，切换到「ZZ测试」，查找「公务用车调度」。版本 1.0.1 仅本人可见。
也可双击同目录「钉钉打开公务用车调度.url」，浏览器如有提示，选择「打开 DingTalkScheme」。
保持本机测试程序运行。钉钉会在浏览器打开「公务用车」，也可双击「本机直达公务用车调度.url」。
本人账号默认显示「今日调度」。点顶部「个人用车」，可以看到用车时间、事由和右侧车队排期。
如果看到「返回日期」「明细1」，请关闭旧表单，改用上面的新版入口。
如果需要重新登录，点「钉钉扫码登录」，选择本人账号授权「ZZ测试」。备用入口 http://127.0.0.1:18853/ 。
首次需要在这台电脑的确认窗口中核对昵称。只在你刚扫码、昵称为本人时点「确认是我本人」。
以后仅第一次绑定的账号可以进入。用「个人用车」申请，在「今日调度」派车与验收。
按真实时间取车、交还。独立库内准备了 3 辆样例车，不要录入真实用车事由。

停止时双击「停止扫码测试.cmd」。需再次启动时双击「启动扫码测试.cmd」，保留窗口。
应用密钥只在本次进程使用。每次重新启动，请在钉钉开发者后台进入 ZZ测试 → 公务用车调度 →
凭证与基础信息，复制 Client Secret 粘贴到本机凭证窗口，点击「连接钉钉」。请勿发送密钥。
本机只使用 127.0.0.1 的 18853、33553，数据在 %LOCALAPPDATA%\FleetDeskScan\zz-owner 。
回调地址 http://127.0.0.1:18853/ding/callback 。结束测试后可在钉钉安全设置中移除。
""",encoding='utf-8-sig')
print('verified',out)
