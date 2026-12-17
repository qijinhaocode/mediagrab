/**
 * Media Grab - 本地单用户音视频素材下载服务
 * 零依赖（Node >= 18）：node server.mjs
 * 只监听 127.0.0.1；URL 走 spawn 参数数组 + `--`，不拼 shell。
 * 配置见 config.mjs（env > config.json > 自动推断）。
 */
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CLIENT, loadConfig, writeFileConfig, dirStatus, validOutDir, validUrl,
  parseUrls, buildCopyCommand, sanitizeClient, sanitizeMode, sanitizeResolution, outputExts,
  fileManagerBin, fileManagerArgs, outputTemplate, ytDlpChildEnv, buildExtractorArgs,
  downloadArgs, sanitizeCookiesFile, sanitizeCookiesFromBrowser, browserCookiesArgs,
} from './config.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOST = '127.0.0.1';

let CFG = loadConfig();
let PORT = CFG.port;
let TOKEN = crypto.randomBytes(24).toString('hex');

function ytDlp() { return CFG.ytDlp; }
function versionOf(bin) {
  if (!bin) return null;
  try {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 8000 });
    return (r.stdout || '').trim() || null;
  } catch {
    return null;
  }
}
let VERSION = versionOf(ytDlp());

/**
 * 请求体里显式传了 cookiesFile 就以请求体为准（空串表示临时不用 cookies）；
 * 没传才回落到服务启动配置。这样可以在页面临时清空而无需改配置文件。
 */
function cookiesFromBody(body) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, 'cookiesFile')) {
    return { ok: true, value: CFG.cookiesFile || '' };
  }
  const raw = String(body.cookiesFile ?? '').trim();
  if (!raw) return { ok: true, value: '' };
  const valid = sanitizeCookiesFile(raw);
  return valid
    ? { ok: true, value: valid }
    : { ok: false, error: 'cookies 文件不存在或不是普通文件' };
}
function browserCookiesFromBody(body) {
  const source = body?.cookiesFromBrowser === undefined
    ? CFG.cookiesFromBrowser
    : sanitizeCookiesFromBrowser(body.cookiesFromBrowser);
  return source ? browserCookiesArgs(source) : [];
}

/* ---------------- 进程运行 ---------------- */

function runProcess(bin, args, { timeoutMs, onLine, onStderrLine }) {
  return new Promise((resolve) => {
    let child;
    try {
      // 注入 deno 所在目录到 PATH：web/web_embedded 客户端解 JS challenge 必需。
      // 从 launchd/启动台拉起时父进程 PATH 精简，不注入会稳定报
      // "Requested format is not available"（见 STORY-002）。
      child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: ytDlpChildEnv() });
    } catch (e) {
      resolve({ code: -1, error: e.message });
      return;
    }
    let bufOut = '', bufErr = '', timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } }, 3000);
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      bufOut += chunk;
      const lines = bufOut.split('\n');
      bufOut = lines.pop();
      for (const l of lines) if (l.trim()) onLine?.(l);
    });
    child.stderr.on('data', (chunk) => {
      bufErr += chunk;
      const lines = bufErr.split('\n');
      bufErr = lines.pop();
      for (const l of lines) if (l.trim()) onStderrLine?.(l);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, error: e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (bufOut.trim()) onLine?.(bufOut);
      if (bufErr.trim()) onStderrLine?.(bufErr);
      resolve({ code, error: timedOut ? `超时（>${Math.round(timeoutMs / 1000)}s）` : null });
    });
  });
}

/* ---------------- 预检 ---------------- */

async function probeOne(bin, url, client, allowPlaylist, cookiesFile = '', browserCookieArgs = []) {
  const args = [
    '--ignore-config',
    ...(cookiesFile ? ['--cookies', cookiesFile] : []),
    ...(!cookiesFile ? browserCookieArgs : []),
    '--extractor-args', buildExtractorArgs(client),
    '--skip-download',
    '--no-warnings',
    '--print', '%(title)s\t%(duration_string)s\t%(id)s',
  ];
  if (!allowPlaylist) args.push('--no-playlist');
  args.push('--', url);

  let printed = '';
  let errTail = '';
  const r = await runProcess(bin, args, {
    timeoutMs: 45000,
    onLine: (l) => { if (!printed) printed = l; },
    onStderrLine: (l) => { errTail = l; },
  });
  if (r.code !== 0 || !printed) {
    return { url, ok: false, error: friendlyError(r.error || errTail || '无法读取视频信息') };
  }
  const [title, duration, id] = printed.split('\t');
  return { url, ok: true, title, duration, id };
}

/* ---------------- 下载任务 ---------------- */

const jobs = new Map();
let jobSeq = 0;

function emit(job, event) {
  job.history.push(event);
  if (job.history.length > 3000) job.history.shift();
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  for (const res of job.clients) {
    try { res.write(payload); } catch { /* client gone */ }
  }
}

function snapshotFiles(outDir, mode = 'audio') {
  const exts = new Set(outputExts(mode));
  const map = new Map();
  try {
    for (const name of fs.readdirSync(outDir)) {
      const dot = name.lastIndexOf('.');
      if (dot < 0 || !exts.has(name.slice(dot + 1).toLowerCase())) continue;
      const full = path.join(outDir, name);
      const st = fs.statSync(full);
      map.set(name, { path: full, size: st.size, mtimeMs: st.mtimeMs });
    }
  } catch { /* ignore */ }
  return map;
}

function diffFiles(before, after) {
  const out = [];
  for (const [name, info] of after) {
    const prev = before.get(name);
    if (!prev || prev.size !== info.size || prev.mtimeMs !== info.mtimeMs) {
      out.push({ name, ...info });
    }
  }
  return out;
}

async function runJob(job) {
  const { urls, outDir, client, allowPlaylist, mode, cookiesFile, cookiesFromBrowser, resolution } = job;
  emit(job, { type: 'job_start', total: urls.length, outDir, mode });
  let okCount = 0, failCount = 0;

  for (let i = 0; i < urls.length; i++) {
    if (job.cancelled) break;
    const url = urls[i];
    emit(job, { type: 'item_start', index: i, total: urls.length, url, mode });
    const before = snapshotFiles(outDir, mode);

    const args = [...downloadArgs(client, mode, cookiesFile, cookiesFromBrowser, resolution), '-o', outputTemplate(outDir)];
    if (!allowPlaylist) args.push('--no-playlist');
    args.push('--', url);

    const r = await runProcess(ytDlp(), args, {
      timeoutMs: 15 * 60 * 1000,
      onLine: (l) => {
        emit(job, { type: 'log', index: i, line: l });
        const m = l.match(/\[download\][^\d]*(\d{1,3}(?:\.\d)?)%/);
        if (m) emit(job, { type: 'progress', index: i, percent: Number(m[1]) });
      },
      onStderrLine: (l) => emit(job, { type: 'log', index: i, line: l }),
    });

    const files = diffFiles(before, snapshotFiles(outDir, mode));
    const ok = r.code === 0 && !job.cancelled;
    if (ok) okCount++; else failCount++;
    emit(job, {
      type: 'item_done', index: i, url, ok,
      code: r.code,
      error: friendlyError(r.error || (!ok && !job.cancelled ? `yt-dlp 退出码 ${r.code}` : null)),
      files, cancelled: job.cancelled,
    });
  }

  job.status = 'done';
  emit(job, { type: 'job_done', total: urls.length, ok: okCount, failed: failCount, cancelled: job.cancelled, mode });
}

/** 把 yt-dlp 的误导性错误翻成人话，避免用户以为是链接/格式坏了。 */
function friendlyError(err) {
  if (!err) return err;
  if (/Requested format is not available/i.test(err)) {
    return 'YouTube 未返回可下载的媒体流（SABR/PO Token 或网络抖动），请重试；若持续失败，确认 yt-dlp 已升级且 bgutil PO Token 插件可用';
  }
  if (/Sign in to confirm you['’]?re not a bot|LOGIN_REQUIRED/i.test(err)) {
    return 'YouTube 要求登录验证。请在“直接读取浏览器”中选择已登录 YouTube 的浏览器并保存，或配置有效的 cookies.txt 后重试';
  }
  if (/could not find .*cookies database|could not find .*cookie database/i.test(err)) {
    return 'yt-dlp 找不到所选浏览器的 Cookie 数据库。请确认选择的是实际使用的浏览器，并完全退出后重启 Media Grab；仍失败时请改用导出的 Netscape cookies.txt';
  }
  if (/could not find.*cookie(?:s)? (?:database|file)|cookie(?:s)? (?:file|database).*(?:invalid|expired|not found)|failed to decrypt.*cookie/i.test(err)) {
    return 'cookies 文件无效或已过期，请重新导出 Netscape 格式的 youtube cookies.txt';
  }
  return err;
}

/* ---------------- HTTP  helpers ---------------- */

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 128 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try { resolve(data ? JSON.parse(data) : {}); }
      catch { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

// 所有 POST 都要带 token；GET 只提供页面 / 只读状态 / SSE，不需要。
function authorized(req) {
  return req.headers['x-bgm-token'] === TOKEN;
}

function statusPayload() {
  return {
    ytdlp: ytDlp() ? { path: ytDlp(), version: VERSION } : null,
    ffmpeg: !!CFG.ffmpeg,
    ffmpegPath: CFG.ffmpeg,
    outDir: CFG.outDir,
    dir: dirStatus(CFG.outDir, CFG.strictVolume),
    defaultClient: CFG.client,
    cookiesFile: CFG.cookiesFile || '',
    cookiesFromBrowser: CFG.cookiesFromBrowser || '',
    port: PORT,
    configPath: CFG.configPath,
    token: TOKEN,
  };
}

function launchDetached(bin, args) {
  try {
    spawn(bin, args, { detached: true, stdio: 'ignore' }).unref();
  } catch { /* ignore */ }
}

function pickCookiesFile() {
  if (process.platform === 'darwin') {
    const script = 'try\nPOSIX path of (choose file with prompt "Select a YouTube cookies.txt file")\non error number -128\n"__BGM_PICK_CANCELLED__"\nend try';
    const r = spawnSync('/usr/bin/osascript', ['-e', script], { encoding: 'utf8', timeout: 120000 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error((r.stderr || '系统文件选择器无法启动').trim());
    const selected = (r.stdout || '').trim();
    return selected === '__BGM_PICK_CANCELLED__' ? '' : selected;
  }
  if (process.platform === 'win32') {
    const script = '[void][Reflection.Assembly]::LoadWithPartialName("System.Windows.Forms"); $d = New-Object System.Windows.Forms.OpenFileDialog; $d.Filter = "Netscape cookies (*.txt)|*.txt|All files (*.*)|*.*"; if ($d.ShowDialog() -eq "OK") { [Console]::Write($d.FileName) }';
    const r = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8', timeout: 120000 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error((r.stderr || '系统文件选择器无法启动').trim());
    return (r.stdout || '').trim();
  }
  for (const [bin, args] of [
    ['zenity', ['--file-selection', '--title=Select a YouTube cookies.txt file', '--file-filter=Netscape cookies | *.txt']],
    ['kdialog', ['--getopenfilename', '', '*.txt|Netscape cookies (*.txt)']],
  ]) {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 120000 });
    if (r.error?.code === 'ENOENT') continue;
    if (r.error) throw r.error;
    if (r.status !== 0) return '';
    return (r.stdout || '').trim();
  }
  throw new Error('未找到系统文件选择器（请安装 zenity 或 kdialog）');
}

/** 系统原生「选择文件夹」对话框，选完返回绝对路径；取消返回空串。 */
function pickFolder() {
  if (process.platform === 'darwin') {
    const script = 'try\nPOSIX path of (choose folder with prompt "Select the output folder for media files")\non error number -128\n"__BGM_PICK_CANCELLED__"\nend try';
    const r = spawnSync('/usr/bin/osascript', ['-e', script], { encoding: 'utf8', timeout: 120000 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error((r.stderr || '系统文件夹选择器无法启动').trim());
    const selected = (r.stdout || '').trim();
    return selected === '__BGM_PICK_CANCELLED__' ? '' : selected;
  }
  if (process.platform === 'win32') {
    const script = '[void][Reflection.Assembly]::LoadWithPartialName("System.Windows.Forms"); $d = New-Object System.Windows.Forms.FolderBrowserDialog; if ($d.ShowDialog() -eq "OK") { [Console]::Write($d.SelectedPath) }';
    const r = spawnSync('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { encoding: 'utf8', timeout: 120000 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error((r.stderr || '系统文件夹选择器无法启动').trim());
    return (r.stdout || '').trim();
  }
  for (const [bin, args] of [
    ['zenity', ['--select-folder', '--title=Select the output folder']],
    ['kdialog', ['--getexistingdirectory', '']],
  ]) {
    const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 120000 });
    if (r.error?.code === 'ENOENT') continue;
    if (r.error) throw r.error;
    if (r.status !== 0) return '';
    return (r.stdout || '').trim();
  }
  throw new Error('未找到系统文件夹选择器（请安装 zenity 或 kdialog）');
}

/* ---------------- HTTP 路由 ---------------- */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;

  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
      html = html.replace('</head>', `<meta name="bgm-token" content="${TOKEN}"></head>`);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    if (req.method === 'GET' && p === '/logo.png') {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
      res.end(fs.readFileSync(path.join(ROOT, 'logo.png')));
      return;
    }

    if (req.method === 'GET' && p === '/api/status') {
      return json(res, 200, statusPayload());
    }

    if (req.method === 'POST' && !authorized(req)) {
      return json(res, 401, { error: '未授权：缺少有效的 x-bgm-token' });
    }

    if (req.method === 'POST' && p === '/api/status') {
      const body = await readBody(req);
      const outDir = body.outDir || CFG.outDir;
      return json(res, 200, { dir: dirStatus(outDir, CFG.strictVolume), valid: validOutDir(outDir) });
    }

    if (req.method === 'POST' && p === '/api/pick-cookies') {
      await readBody(req);
      const selected = pickCookiesFile();
      if (!selected) return json(res, 200, { cancelled: true });
      const file = sanitizeCookiesFile(selected);
      if (!file) return json(res, 400, { error: '选择的路径不是普通文件' });
      return json(res, 200, { path: file });
    }

    if (req.method === 'POST' && p === '/api/pick-folder') {
      await readBody(req);
      const selected = pickFolder();
      if (!selected) return json(res, 200, { cancelled: true });
      const resolved = path.resolve(selected);
      if (!validOutDir(resolved)) return json(res, 400, { error: '所选目录不合法（系统根目录不可作为输出目录）' });
      return json(res, 200, { path: resolved });
    }

    if (req.method === 'POST' && p === '/api/config') {
      const body = await readBody(req);
      const patch = {};
      if (body.outDir && validOutDir(body.outDir)) patch.outDir = path.resolve(body.outDir);
      if (body.client) patch.client = sanitizeClient(body.client);
      if (body.cookiesFile !== undefined) {
        const raw = String(body.cookiesFile ?? '').trim();
        if (!raw) {
          patch.cookiesFile = '';
        } else {
          const valid = sanitizeCookiesFile(raw);
          if (!valid) return json(res, 400, { error: 'cookies 文件不存在或不是普通文件' });
          patch.cookiesFile = valid;
        }
      }
      if (body.cookiesFromBrowser !== undefined) {
        const source = sanitizeCookiesFromBrowser(body.cookiesFromBrowser);
        if (String(body.cookiesFromBrowser).trim() && !source) return json(res, 400, { error: '不支持的浏览器 Cookie 来源' });
        patch.cookiesFromBrowser = source;
      }
      if (body.port !== undefined) {
        const n = Number(body.port);
        if (n >= 1 && n <= 65535) patch.port = n;
      }
      if (body.strictVolume !== undefined) patch.strictVolume = !!body.strictVolume;
      // 保存内置输出目录时顺手建好，避免界面红条"目录不存在"
      if (patch.outDir && !/^\/Volumes\//.test(patch.outDir) && !fs.existsSync(patch.outDir)) {
        try { fs.mkdirSync(patch.outDir, { recursive: true }); } catch { /* 保存仍继续 */ }
      }
      const saved = writeFileConfig(patch);
      CFG = loadConfig();
      VERSION = versionOf(ytDlp());
      return json(res, 200, { configPath: CFG.configPath, saved, note: '端口变更需重启服务生效' });
    }

    if (req.method === 'POST' && p === '/api/update-ytdlp') {
      await readBody(req);
      const bin = ytDlp();
      if (!bin) return json(res, 200, { ok: false, message: '未找到 yt-dlp，无法检查更新。' });
      const lines = [];
      const r = await runProcess(bin, ['--update'], {
        timeoutMs: 180000,
        onLine: (line) => lines.push(line),
        onStderrLine: (line) => lines.push(line),
      });
      const output = lines.join('\n').trim();
      const reportedVersion = output.match(/\b20\d{2}\.\d{2}\.\d{2}\b/g)?.at(-1);
      VERSION = reportedVersion || versionOf(bin);
      if (r.error) {
        return json(res, 200, { ok: false, message: r.error, output, version: VERSION });
      }
      if (/installed with pip|use pip to update|package manager/i.test(output)) {
        return json(res, 200, {
          ok: false,
          message: '此 yt-dlp 由 pip 或系统包管理器安装，内置更新器不能替它升级。请使用原安装方式更新。',
          output,
          version: VERSION,
        });
      }
      const ok = r.code === 0;
      return json(res, 200, {
        ok,
        message: ok ? 'yt-dlp 更新检查完成。' : `更新器退出码 ${r.code}`,
        output,
        version: VERSION,
      });
    }

    if (req.method === 'POST' && p === '/api/probe') {
      if (!ytDlp()) return json(res, 500, { error: '未找到 yt-dlp，请设置 YT_DLP 或在页面配置' });
      const body = await readBody(req);
      const urls = parseUrls(body.urls).filter(validUrl);
      if (!urls.length) return json(res, 400, { error: '没有有效的 http(s) 链接' });
      const client = sanitizeClient(body.client || CFG.client);
      const allowPlaylist = !!body.allowPlaylist;
      const ck = cookiesFromBody(body);
      if (!ck.ok) return json(res, 400, { error: ck.error });

      const items = new Array(urls.length);
      let cursor = 0;
      const worker = async () => {
        while (cursor < urls.length) {
          const idx = cursor++;
          items[idx] = await probeOne(ytDlp(), urls[idx], client, allowPlaylist, ck.value, browserCookiesFromBody(body));
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      return json(res, 200, { items });
    }

    if (req.method === 'POST' && p === '/api/command') {
      const body = await readBody(req);
      const urls = parseUrls(body.urls).filter(validUrl);
      const outDir = validOutDir(body.outDir) ? body.outDir : CFG.outDir;
      const ck = cookiesFromBody(body);
      if (!ck.ok) return json(res, 400, { error: ck.error });
      return json(res, 200, {
        command: buildCopyCommand({
          urls, outDir,
          client: sanitizeClient(body.client || CFG.client),
          allowPlaylist: !!body.allowPlaylist,
          mode: sanitizeMode(body.mode),
          resolution: sanitizeResolution(body.resolution),
          cookiesFile: ck.value,
          cookiesFromBrowser: sanitizeCookiesFromBrowser(body.cookiesFromBrowser ?? CFG.cookiesFromBrowser),
        }),
      });
    }

    if (req.method === 'POST' && p === '/api/download') {
      if (!ytDlp()) return json(res, 500, { error: '未找到 yt-dlp' });
      const body = await readBody(req);
      const urls = parseUrls(body.urls).filter(validUrl);
      const outDir = validOutDir(body.outDir) ? path.resolve(body.outDir) : CFG.outDir;
      const ck = cookiesFromBody(body);
      if (!ck.ok) return json(res, 400, { error: ck.error });
      if (!urls.length) return json(res, 400, { error: '没有有效的 http(s) 链接' });
      // 内置路径不存在时自动创建（外置卷 /Volumes/ 不自动建，避免误写）
      if (!/^\/Volumes\//.test(outDir) && !fs.existsSync(outDir)) {
        try { fs.mkdirSync(outDir, { recursive: true }); } catch { /* 交给 dirStatus 报错 */ }
      }
      const st = dirStatus(outDir, CFG.strictVolume);
      if (!st.usable) {
        return json(res, 409, { error: `输出目录不可用：${st.reason || '不可写/未挂载'}`, dir: st });
      }

      const jobId = `j${++jobSeq}`;
      const job = {
        id: jobId, urls, outDir,
        client: sanitizeClient(body.client || CFG.client),
        allowPlaylist: !!body.allowPlaylist,
        mode: sanitizeMode(body.mode),
        resolution: sanitizeResolution(body.resolution),
        cookiesFile: ck.value,
        clients: new Set(), history: [], status: 'running',
        cancelled: false, createdAt: Date.now(),
      };
      jobs.set(jobId, job);
      json(res, 200, { jobId });
      runJob(job).catch((e) => {
        job.status = 'done';
        emit(job, { type: 'job_done', error: e.message });
      });
      return;
    }

    if (req.method === 'GET' && p === '/api/events') {
      const job = jobs.get(url.searchParams.get('jobId'));
      if (!job) return json(res, 404, { error: '任务不存在' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': connected\n\n');
      job.clients.add(res);
      for (const e of job.history) {
        try { res.write(`data: ${JSON.stringify(e)}\n\n`); } catch { /* ignore */ }
      }
      const keepAlive = setInterval(() => {
        try { res.write(': ping\n\n'); } catch { /* ignore */ }
      }, 15000);
      req.on('close', () => {
        clearInterval(keepAlive);
        job.clients.delete(res);
      });
      return;
    }

    if (req.method === 'POST' && p === '/api/cancel') {
      const body = await readBody(req);
      const job = jobs.get(body.jobId);
      if (job) { job.cancelled = true; emit(job, { type: 'log', line: '已请求取消当前任务' }); }
      return json(res, 200, { ok: !!job });
    }

    if (req.method === 'POST' && p === '/api/open') {
      const body = await readBody(req);
      const target = body.path || CFG.outDir;
      if (!validOutDir(target)) return json(res, 400, { error: '路径不合法' });
      const root = (body.outDir && validOutDir(body.outDir)) ? path.resolve(body.outDir) : CFG.outDir;
      const resolved = path.resolve(target);
      if (resolved !== root && !resolved.startsWith(root + path.sep)) {
        return json(res, 400, { error: '只能打开输出目录及其子目录' });
      }
      const isFile = fs.existsSync(resolved) && fs.statSync(resolved).isFile();
      launchDetached(fileManagerBin(), fileManagerArgs(resolved, !!body.reveal && isFile));
      return json(res, 200, { ok: true });
    }

    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: e.message || String(e) });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    const next = PORT + 1;
    console.log(`端口 ${PORT} 已被占用，尝试 ${next}…`);
    PORT = next;
    server.listen(PORT, HOST);
    return;
  }
  console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`Media Grab 已启动: http://${HOST}:${PORT}/`);
  console.log(`yt-dlp: ${ytDlp() || '未找到（请设置 YT_DLP 或在页面配置）'} ${VERSION || ''}`);
  console.log(`ffmpeg: ${CFG.ffmpeg || '未找到'}`);
  console.log(`输出目录: ${CFG.outDir}`);
  console.log(`配置文件: ${CFG.configPath}`);
  console.log('按 Ctrl+C 停止。');
  if (!process.env.NO_OPEN) {
    launchDetached(process.platform === 'win32' ? 'explorer' : 'open', [`http://${HOST}:${PORT}/`]);
  }
});
