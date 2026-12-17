# Media Grab YouTube Cookie Exporter

一个仅在本机运行、由用户点击触发的 Chrome 扩展。它读取当前 Chrome 登录态中的 YouTube 与 Google cookies，生成 yt-dlp 支持的 Netscape `cookies.txt` 并通过 Chrome 下载到本机；扩展没有网络请求或上传逻辑。

## 安装（本地未打包扩展）

1. 在 Chrome 地址栏打开 `chrome://extensions`。
2. 打开右上角「开发者模式」，点「加载已解压的扩展程序」。
3. 选择本目录：`media-grab/browser-extension`。
4. 确认 Chrome 已登录 YouTube，点击扩展图标，再点「导出 youtube_cookies.txt」。
5. 在 Media Grab 的「Cookies 文件」填入下载文件的完整路径并保存。

导出的文件包含可复用的登录凭据。仅在本机使用，不要分享、提交到 Git 或上传；用完可删除。Cookie 过期后需要重新导出。
