# Vela 离线提醒接口调研与兼容性结论

本次基线：LR-C11/SparkBox `f56f72dc417dad387669e2c91258760a19a4a731`，与工作区远端 lucaswenbo/SparkBox 的基线相同。工具链为锁定的 aiot-toolkit 2.0.5、QuickJS 字节码及 `optimizeCssAttr: false`。结论基于下列官方网页与源码检查；没有连接到真实穿戴设备，不能将编译通过视为固件支持或熄屏提醒验收。

## 官方资料与边界

| 官方资料 | 核对结果 | 实现决策 |
| --- | --- | --- |
| [闹钟 alarm](https://iot.mi.com/vela/quickapp/zh/features/system/alarm.html) | `setAlarm` 每次弹系统确认框；必填 `hour` 0–23、`minute` 0–59；可选 `message`、`vibrate`、`days`、`ringtone`。`getProvider()` 无服务时返回空串。 | 惰性、受异常保护的模块解析，先查 provider 与方法，再在用户点击提交后调用原生接口。始终传 `vibrate: true`，不传自定义铃声。 |
| 同上：日期 | 没有年月日、时间戳、时区、延迟启动、截止日期参数。省略 `days` 表示一次。 | 不传虚构的 `date`/`timestamp`，不把远期日期降成今天/明天。一次提醒必须与本地时区下“下一次到达该时刻”的日期完全一致才允许提交。 |
| 同上：重复 | `[0..6]`，**0 是周一，6 是周日**，不是 JS `Date.getDay()` 的编号。 | 支持每天、工作日、每周指定一天。提前提醒跨午夜时，将原生星期向前平移。周期立即生效，不支持未来开始／截止。 |
| 同上：编辑与取消 | 文档仅有 `setAlarm`、`getProvider`；没有返回 ID 的约定，没有查询、取消或编辑方法。 | 只实现新增系统闹钟。编辑、完成、删除是本地事项操作，必须提示旧闹钟仍可能存在；由用户在设备系统闹钟中删除。 |
| 同上：错误 | 201 用户拒绝，202 参数错误，300 I/O 错误。 | 201/202 记录明确失败；300、未知错误、桥接异常、无回调、结果写入失败均保守处理为结果不明，要求人工核对后才允许再次提交。 |
| [后台运行](https://iot.mi.com/vela/quickapp/zh/guide/framework/other/background-running.html) | 普通应用切到后台会停止；后台特例只列音频、上传下载、定位，需要已声明且正在运行的对应功能。 | 不加保活音频、伪定位或后台循环。无需 `config.background`。系统接受后的闹钟交由系统管理，不靠 JS 继续运行。 |
| [当前接口目录](https://iot.mi.com/vela/quickapp/zh/features/) | 当前侧栏没有列出 alarm，也没有公开的日期调度器、WorkManager 或日历提醒管理接口。alarm 文档 URL 本身仍可访问。 | 文档存在和构建器接受声明都不等于具体固件可用；运行时检测及真机确认是必须的。 |
| [APILevel2](https://iot.mi.com/vela/quickapp/zh/guide/version/APILevel2.html)、[APILevel3](https://iot.mi.com/vela/quickapp/zh/guide/version/APILevel3.html)、[APILevel4](https://iot.mi.com/vela/quickapp/zh/guide/version/APILevel4.html) | 更新页未提供完整日程调度 CRUD。APILevel3 新增能力查询，APILevel4 新增 event。 | 不因 APILevel 数字较大就启用未证实的闹钟管理功能；保留项目原平台门槛。 |
| [事件 event](https://iot.mi.com/vela/quickapp/zh/features/system/event.html) | 发布／订阅事件，系统事件列表为电量及充放电，无定时唤醒或闹钟触发事件。并且旧设备不支持。 | 不用 event 来伪装日程调度器；无闹钟触发回调，因此不自动标记事项完成。 |

还检查了官方站点的 `features/system/calendar.html`、`notification.html`、`resident.html`：这些 URL 返回“概述”兜底页面，而不是对应的 Vela API 合约。工具链 `FeatureConfig.js` 虽然列有 calendar、resident、notification 等通用特性名，也不足以证明量产 Vela 穿戴固件提供它们。不能套用 Android、HarmonyOS 或手机快应用同名 API。当前没有找到可优于 alarm 且有公开 Vela 穿戴支持证据的完整接口。

## 一次提醒为什么限制日期

假设当前为 12 月 25 日 10:00。提交 12 月 25 日 11:00 可以交给 `hour:11, minute:0`。12 月 26 日 09:00 是该时刻下一次到达，也可提交；12 月 26 日 11:00 却不能提交，因为原生 API 不接收日期，可能在今天 11:00 就响。更远日期仅保存事项，并显示未安排。

先扣除提前量，再核对日期。例如 1 月 1 日 00:10 提前 30 分钟，实际闹钟为 12 月 31 日 23:40。只有这个实际时刻是系统下一次到达的时刻时才提交。保存过程跨过提醒时刻会中止调用。原生确认框若长时间停留并跨过指定分钟，固件如何处理没有公开保证；用户应及时确认，并在系统闹钟中核对实际结果。

重复提醒按本地墙钟时刻和星期设置，不支持旅行时区自动修正、节假日调休、月末／农历、重复截止。设备改时、时区及夏令时规则变动后应重新核对系统闹钟。一次提醒按实际本地日期比较，无法安全映射时拒绝提交。

## 架构与故障恢复

- `common/engines/reminders.js`：纯函数校验、日期映射、提前量及原生参数规划。
- `common/engines/reminder-service-core.js`：可注入的存储和 native 适配器，负责防重复、预写凭据、回调归档、人工核对状态。
- `common/utils/reminder-service.js`：仅在受保护函数内解析 `@system.alarm`，避免不支持的固件在模块顶层报错。
- `common/engines/agenda-store-core.js`：app.ux 持有的共享队列、记录修订号与草稿三方字段合并；序列化日程、待办、AI、插件与待办还原的读取-修改-写入。
- `common/utils/agenda-store.js`：各页面VM显式绑定同一应用队列；未绑定不允许写入；读取失败或损坏时禁止覆盖数据。
- `pages/agenda/agenda.ux`：复用全局输入法、header、base.css；新日程使用 `sb_v1_agenda_items`，待办继续使用原 `sb_v1_todos`。
- 独立的 `sb_v1_agenda_alarm_log` 保存提交时的标题、原生短名、系统时刻、周期及状态；本地事项删除、AI 修改、插件同步不会删除这份凭据。凭据不表示系统当前状态。

提交顺序：本地事项落盘 → 凭据 `pending` 落盘 → 原生系统确认 → 成功回调后 `accepted` 落盘。若任一步存储读写失败，在尚未调用原生前就中止；原生已调用时则保留保守的不明状态。每个事项存在 pending/accepted 时阻止再次创建；不使用 JS 超时判定原生调用失败，不在 onShow／启动／恢复备份时自动补建。

系统无回调时可停止等待并返回本地管理，保留pending凭据；迟到结果按ID更新最新日志。确认跨过提醒分钟、时区变化或人工清除后收到迟到成功或未知结果时，重新标记时间待核对，不自动补建。应用持有唯一提醒服务，避免各页面VM有独立日志写队列。

最多 40 个活动待核对凭据。已人工核对为cleared的请求不再占活动容量，即使原生始终无回调；只保留近期已处理记录。明确拒绝（201、202）不会重新激活已清理凭据。已处理历史被裁剪后若又收到迟到成功或未知结果，会从原提交快照恢复一条待核对凭据，保留其他活动记录，不再次创建闹钟。系统实际闹钟数量上限取决于固件，不承诺应用上限等于系统容量。不存在自动重试或卸载时自动取消。全量清除存储会丢失凭据但不会取消系统闹钟，清除页已显式提示。

目标设备为 **REDMI Watch 6**，尚未连接真机；event支持明细不能用来推断alarm支持。

## 设备与验证矩阵

| 层级 | 已检查／设计覆盖 | 尚需实机验证 |
| --- | --- | --- |
| UI | 原有 OLED 卡片、标准完整 CSS 属性、原生 scroll、统一玻璃输入法；圆形、矩形、胶囊屏复用现有 media 样式；字体与资源检查 | 各屏幕真实布局、触控、长标题换行、输入法往返 |
| 旧 Vela／APILevel2 | 模块缺失、缺方法、空 provider、异常都降级为仅本地事项；不提高 minPlatformVersion | 带 alarm feature 声明的安装、固件桥接行为 |
| APILevel3/4 | 不假定版本等于 alarm 可用；不引入 event 依赖 | provider、系统确认、数量限制 |
| 小米手环 8 Pro、9／9 Pro、10；Watch S3／S4；Redmi Watch 4／5／6 等 | 保留项目既有设备与样式配置；本次未新增机型白名单 | **均未连接真机，alarm 支持状态未知**，不能填“通过” |
| 离线后台 | 纯原生 handoff，无提醒 JS timer、无提醒网络／蓝牙依赖 | 飞行模式、熄屏、退出、关机重启、勿扰模式、震动设置及提醒文案 |

如果具体固件不提供 alarm，页面会显示“仅保存事项，不会后台提醒”。如果该固件在安装阶段就拒绝 alarm 特性声明，应使用原版本并保留本地数据，等待该型号验证或厂商接口支持；不能把前台计时器作为替代后台提醒。

自动化覆盖与安装验收步骤见 [使用说明](offline-reminders.md)。自动测试验证参数与状态机，字节码检查验证打包、字体、标准 CSS 和体积；它们不证明系统后台振动。
