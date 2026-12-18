# Monkeytype

Monkeytype 将极简、顺滑且高度可定制的打字测速与练习体验带到 Nimi Desktop 与 Hosted Web。无需注册或登录即可在本地完整使用多语种词库、名言模式、主题切换、按键音效、WPM/稳定性图表与自定义文本模式；连接 Nimi PC 后，还可随时打开可折叠的 **Nimi AI 打字教练**，将刚完成测试中的易错键位与薄弱双字母组合转化为专属可练习段落，或显式同步你的本地最佳纪录、练习历史与 AI 自定义段落到 Nimi PC。

## 快速开始

1. 打开应用后直接敲击键盘即可开始测试——计时模式、词数模式、名言、自定义文本、主题、按键音效与 WPM 图表在访客预览模式下立即可用，无需登录或连接 Nimi PC。
2. 按 `Tab` + `Enter` 快速重开测试，或按 `Esc` / `Ctrl+Shift+P` 打开命令面板快速切换主题、语言与音效。
3. 点击顶部导航栏的 **AI 教练** 图标（或在测试结果页点击 **AI 弱项训练**）打开可折叠的 Nimi AI 打字教练抽屉：
   - **弱项专项训练：** 自动读取最近一次测试的错字、高频误按替换对、薄弱双字母组合与慢速字符，通过 Nimi Runtime 流式生成精简指法建议与针对性练习段落，一键载入 Monkeytype 自定义文本模式开练。
   - **主题 / 代码段落生成：** 输入任意主题或编程语言（如 TypeScript、Rust、Python 或中英双语名言），即时生成适合打字练习的干净文本段落。
   - **Nimi PC 历史同步：** 通过显式操作将本地最佳成绩（PB）、近期测试统计与收藏的 AI 练习段落保存至 Nimi PC 或从中恢复。

## 模型与槽位说明

所有 AI 模型路由与凭据均由本地 Nimi PC 的 Nimi Center 统一托管，Monkeytype 不会向你索取或保存任何第三方模型 API Key。

- **AI 打字教练与段落生成（`coach`，AI 功能必需）：** 用于流式生成错字弱项专项练习、主题/代码自定义段落以及简明人体工学与准确率建议。

## 数据处理与存储

- **访客预览模式（未连接 Nimi）：** 偏好配置、主题、本地最佳成绩（PB）、近期历史记录与访客 AI 段落仅保存在当前浏览器本地（`localStorage`），**不会**自动上传或同步到 Nimi PC。
- **Nimi PC 显式同步：** 在 AI 打字教练抽屉的「PC 同步」页签中，通过显式点击「保存到 Nimi PC」或「从 Nimi PC 恢复」，将最佳成绩、练习统计与 AI 段落写入 Nimi Runtime 托管存储（`monkeytype/v1/history.json`）。
- **账号严格隔离：** 访客本地历史与登录账号的 Nimi PC 缓存严格隔离；连接账号时若存在非空访客历史或段落，应用会显式询问是否导入，绝不静默合并。退出登录或撤销授权后会立即中止进行中的 AI 流并清空已认证的内存缓存。

## 已知限制

- **本地离线模式：** 为避免离线环境下的云端登录与排行榜报错，本适配版已关闭原版 Monkeytype 的 Firebase 云账号、全球在线排行榜与云端防作弊提交功能，所有本地测速与统计保持完整可用。
- **紧凑词库打包：** 为满足 Nimi Desktop 64 MiB 解包体积限制，部分超大 10 万至 65 万词级词库在打包时裁剪为高频代表子集，所有语言选项仍可正常加载使用。
- **端存储分区独立：** Nimi Desktop（`managed-web`）与 Hosted Web（`web`）使用独立的 Nimi Runtime 应用存储分区。

## 帮助与源码

- Nimi 适配仓库：https://github.com/nimiplatform/monkeytype
- 问题反馈与支持：https://github.com/nimiplatform/monkeytype/issues
- 上游开源项目（GPL-3.0）：https://github.com/monkeytypegame/monkeytype
