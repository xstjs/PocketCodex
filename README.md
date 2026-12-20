# PocketCodex

在手机浏览器里继续 Mac 上的 Codex 对话。Node.js 服务在 Mac 上运行，通过本机的 Codex App Server 读取会话、发送消息并显示任务进度。

- 搜索已加载的会话，按手机会话和进行中的任务筛选。
- 继续已有对话，查看流式回复、命令进度和文件变更提示。
- 调整每个会话的思考强度，排队发送、插话、停止任务或处理审批。
- 上传图片和文件，每个文件最大 25 MB。部分图片格式转换使用 macOS 的 sips。
- 可选连接独立用量页。

## 先在 Mac 上运行

准备 Node.js 22.9 或更高版本、npm，以及已配置好模型和登录方式的 Codex CLI。确认终端能运行 `codex app-server --help`。客户端使用了部分实验性接口，功能取决于本机 Codex 版本。

```sh
git clone https://github.com/xstjs/PocketCodex.git
cd PocketCodex
cp .env.example .env
npm test
npm start
```

无需安装第三方运行时依赖。打开 [本机页面](http://127.0.0.1:8877/) 检查会话列表。建议先把 `POCKET_WORKDIR` 设为实际项目的绝对路径再新建对话。

## 在 iPhone 上使用

1. 让 Mac 和手机加入同一个可信私网，例如 Tailscale。
2. 编辑 Mac 上的 `.env`，把 `POCKET_HOST` 设为 Mac 的私网 IPv4，把 `POCKET_PHONE` 设为手机的私网 IPv4。
3. 重启 `npm start`，在手机 Safari 里打开终端显示的地址。可通过分享菜单添加到主屏幕。

**仅供个人可信网络使用。** 该服务使用 HTTP 和设备地址白名单，没有独立登录界面。能访问服务的设备可以操作本机 Codex。请使用加密的私网连接，不要通过公网端口转发或公共隧道开放服务。Mac 需保持开机和联网。

## 本地设置

| 变量 | 用途 | 默认值 |
| --- | --- | --- |
| `POCKET_HOST` | 绑定到指定的 Mac IPv4 地址 | `127.0.0.1` |
| `POCKET_PHONE` | 额外允许的手机 IPv4 地址 | 留空，仅本机 |
| `POCKET_PORT` | HTTP 端口 | `8877` |
| `POCKET_CODEX` | Codex 可执行文件名或绝对路径 | `codex` |
| `POCKET_WORKDIR` | 新会话工作目录，相对路径从本仓库计算 | `.` |
| `POCKET_USAGE_URL` | 可选的独立用量页面地址，会发送到浏览器，请勿包含密钥 | 留空，隐藏入口 |

模型、供应商凭据、沙箱和审批策略由本机 Codex 管理。Pocket 默认请求 Fast 档，需模型和供应商支持。桌面端占用会话时，消息会尝试交给桌面队列，沿用桌面设置。

`.env`、`uploads/`、`mobile.ids` 和 `efforts.json` 仅留在本机。附件会保存在磁盘上，清理前请确认任务已结束。发送给模型的内容受本机 Codex 的供应商配置影响。

图标脚本使用 Lucide，许可见 [LICENSE-LUCIDE](LICENSE-LUCIDE)。

## 手机端扩展

会话页支持实时更新、队列提到首位、Goal 管理和项目输出文件下载。Goal 操作依赖 CLI 版本。下载仅适用于可识别的项目文件，链接会过期。只允许受信任的设备接入，避免在项目目录放置私密文件。

可在本地 .env 中设置 POCKET_TRAINING_URL 和 POCKET_USAGE_URL。POCKET_WINDOWS_ORIGIN 指向独立部署且允许此来源的兼容 Windows 后端，POCKET_RELAY_ORIGIN 用于可选中继。两个来源只填写协议、主机及端口。所有链接会发给浏览器，不要包含凭据。更改后重启服务。

## Windows 与手机问询

Windows 后端同样使用 Node.js 与本机 Codex CLI。可在 PowerShell 中复制配置文件后执行 npm start。若同时使用 Mac 首页，在 Mac 的 .env 中填写 POCKET_WINDOWS_ORIGIN，在 Windows 的 .env 中填写 POCKET_UI_ORIGIN（Mac 首页来源）。两端都需配置相同的 POCKET_PHONE，且服务地址各自对应所在设备。配置只填写协议、主机、端口，不能带路径和密钥。Windows 的 HEIC 转换依赖外部工具，建议上传 PNG 或 JPEG。

- 支持 RPK、ABP、Shortcut 等项目产物，原链接失效时会提示。下载链接有效期 24 小时，服务重启后请刷新。
- 需要等待的工具问询直接提交选项或文字。异步问询通过普通消息或当前轮插话发送回答。桌面端独占的阻塞请求仍需在所属客户端处理。
- 插话绑定原轮次。桌面端拒绝时保留草稿，可手动插队。请求停止和插队暂停 Goal 会发送队首请求，实际生效时间取决于桌面端。
