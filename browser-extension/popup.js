const button = document.querySelector('#export');
const status = document.querySelector('#status');

function clean(value) {
  return String(value ?? '').replace(/[\t\r\n]/g, ' ');
}

button.addEventListener('click', async () => {
  button.disabled = true;
  status.textContent = '读取 YouTube Cookie…';
  try {
    const [youtubeCookies, googleCookies] = await Promise.all([
      chrome.cookies.getAll({ domain: 'youtube.com' }),
      chrome.cookies.getAll({ domain: 'google.com' }),
    ]);
    const cookies = [...new Map(
      [...youtubeCookies, ...googleCookies].map((cookie) => [
        `${cookie.storeId}\t${cookie.domain}\t${cookie.path}\t${cookie.name}`,
        cookie,
      ]),
    ).values()];
    if (!cookies.length) {
      status.textContent = '没有找到 YouTube Cookie。请先在此 Chrome 登录 youtube.com，再重试。';
      return;
    }
    const rows = [
      '# Netscape HTTP Cookie File',
      '# Exported locally by Media Grab YouTube Cookie Exporter (YouTube + Google auth cookies)',
      ...cookies.map((cookie) => {
        const rawDomain = clean(cookie.domain);
        const includeSubdomains = rawDomain.startsWith('.') ? 'TRUE' : 'FALSE';
        const domain = `${cookie.httpOnly ? '#HttpOnly_' : ''}${rawDomain}`;
        const path = clean(cookie.path || '/');
        const secure = cookie.secure ? 'TRUE' : 'FALSE';
        const expires = cookie.session ? '0' : String(Math.floor(cookie.expirationDate || 0));
        return [domain, includeSubdomains, path, secure, expires, clean(cookie.name), clean(cookie.value)].join('\t');
      }),
    ];
    const blob = new Blob([rows.join('\n') + '\n'], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    await chrome.downloads.download({
      url,
      filename: 'youtube_cookies.txt',
      saveAs: true,
      conflictAction: 'overwrite',
    });
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    const hasSession = cookies.some((cookie) => /^(SID|__Secure-1PSID|LOGIN_INFO)$/.test(cookie.name));
    status.textContent = hasSession
      ? `已导出 ${cookies.length} 条 YouTube/Google Cookie。将文件路径填入 Media Grab。`
      : `已导出 ${cookies.length} 条 Cookie，但未发现 Google 登录会话。请确认此 Chrome 已登录 YouTube。`;
  } catch (error) {
    status.textContent = `导出失败：${error.message}`;
  } finally {
    button.disabled = false;
  }
});
