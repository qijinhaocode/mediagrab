# bgm-grab

> Clipboard-to-MP3/MP4 local workbench for yt-dlp. 给剪辑人的素材入库台。

把 YouTube 链接变成 mp3（音频）或 mp4（视频），直接落到你的素材盘。不是又一个万能下载器 —— 只管本机、只解决「把听到的曲子/看到的画面准确放进素材盘」这一件事。

## 为什么存在

做纪录片剪 BGM 时，真正的痛点不是「下载」，是这三件小事：

1. **预检防下错曲子** —— 粘贴后先显示标题和时长，确认无误再下。
2. **素材盘没接就拦截** —— 外置卷未挂载时直接拒绝下载，避免静默写进系统盘、素材散落。
3. **命令可审计** —— 一键复制等效的 yt-dlp 命令，可回终端手动跑、可改参数。

## 快速开始

前置依赖：**Node.js >= 18**、**yt-dlp**、**ffmpeg**（后两者需在本机可用）。

```bash
# 方式一：npx（推荐，零安装）
npx bgm-grab

# 方式二：clone
git clone https://github.com/qijinhaocode/bgm-grab.git
cd bgm-grab
node server.mjs
```

启动后浏览器自动打开 `http://127.0.0.1:<PORT>/`（默认 8765）。服务只监听本机，不对外暴露。

## 配置

配置按优先级从高到低读取：

1. **环境变量**：`YT_DLP`（yt-dlp 路径）、`BGM_OUT_DIR`（输出目录）、`BGM_PORT`（端口）、`BGM_CLIENT`（player_client）、`BGM_COOKIES`（可选的 youtube cookies.txt 绝对路径）
2. **配置文件**：`~/.config/bgm-grab/config.json`
3. **自动推断**：yt-dlp 从 PATH、pyenv、常见 venv 位置自动发现；输出目录默认 `~/Downloads/bgm`

页面上也提供设置入口，改完即写入配置文件。

环境检查区提供「检查并更新 yt-dlp」按钮。它调用 yt-dlp 自带的 `--update` 更新器；独立发布版可直接检查并更新。若 yt-dlp 是通过 pip 或系统包管理器安装，页面会提示按原安装方式更新。旁边的「yt-dlp 支持的网站」链接指向上游维护的站点列表。

### YouTube bot 验证

如果视频本身正常、但报 `Sign in to confirm you're not a bot`，YouTube 可能要求登录验证。可在设置里选择「直接读取浏览器」并保存，yt-dlp 会通过 `--cookies-from-browser` 读取 Safari、Chrome、Firefox、Edge、Brave 或 Chromium 的登录态；macOS 可能会要求授权访问浏览器数据。

如果浏览器直读不可用，可用项目自带的 Chrome 扩展导出 cookies：

1. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」。
2. 点击「加载已解压的扩展程序」，选择 `browser-extension` 文件夹。
3. 确认 Chrome 已登录 YouTube，在扩展弹窗点击「导出 youtube_cookies.txt」。
4. 在 BGM Grab 的「Cookies 文件」中点击「选择文件…」选中导出的文件，点击「保存设置」，再预检或下载；也可以手动粘贴文件路径。

扩展由用户手动触发，只在本机生成 Netscape 格式文件，不会上传 Cookie。导出文件包含可复用的登录凭据，请勿分享、上传或提交到 Git。若同时设置浏览器来源和 cookies 文件，优先使用 cookies 文件。

## 功能

- **两种模式**：音频 MP3（`-x --audio-format mp3 --audio-quality 0`）或视频 MP4（可选最高画质、1080p、720p、480p、360p，上限内取最佳视频流并合并音轨）
- 粘贴链接（支持多行批量）→ 自动预检标题 / 时长
- 串行队列下载，实时日志 + 进度条
- 产物自动落到输出目录，可在 Finder / 文件管理器中显示
- 播放列表默认关闭，避免误拖整张歌单
- `player_client` 可切换，应对 YouTube 反爬策略变化（SABR 下用 `client_android` + PO Token）
- 可选 `cookies.txt`：bot 验证时传入浏览器登录态，不展示 cookie 内容
- 一键复制等效 yt-dlp 命令

> 视频合并依赖 ffmpeg；分辨率选项表示最高高度上限，若视频没有该高度会自动取更低的可用画质。默认取最高画质，4K 文件可能较大。

## 测试

```bash
npm test        # 确定性单测：mock yt-dlp，不依赖网络
npm run test:live  # 真实下载自测（需 yt-dlp + ffmpeg + 网络，手动触发）
```

CI（GitHub Actions）在 push / PR 时跑 `npm test`。

## 开发流程

本项目采用 STORY 驱动的 issue-driven 流程，详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

- 看板：https://github.com/users/qijinhaocode/projects/8
- 所有改动先建 `STORY-NNN` Issue，commit 首行绑号，由 git hook 强制。
- AI 绝不自动 commit/push，需用户明确放行。

## License

MIT
