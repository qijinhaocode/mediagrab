/**
 * 配置分层与平台适配 —— 纯函数为主，便于确定性单测。
 * 优先级：环境变量 > ~/.config/mediagrab/config.json > 自动推断。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

// YouTube 已对多数会话启用 SABR-only：需要 JS challenge 的 web 系 client
// 拿不到媒体流（只剩 storyboard）。client_android + PO Token 是当前最稳的组合。
export const DEFAULT_CLIENT = 'client_android';
export const DEFAULT_PORT = 8765;

/* ---------------- 配置文件 ---------------- */

export function configDir(env = process.env) {
  if (env.XDG_CONFIG_HOME) return path.join(env.XDG_CONFIG_HOME, 'mediagrab');
  if (process.platform === 'win32') {
    return path.join(env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'mediagrab');
  }
  return path.join(os.homedir(), '.config', 'mediagrab');
}

function legacyConfigDirs(env = process.env) {
  const names = ['media-grab', 'bgm-grab'];
  if (env.XDG_CONFIG_HOME) return names.map((name) => path.join(env.XDG_CONFIG_HOME, name));
  let base;
  if (process.platform === 'win32') {
    base = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  } else {
    base = path.join(os.homedir(), '.config');
  }
  return names.map((name) => path.join(base, name));
}

/** 首次启动时迁移旧配置；已有的新配置始终优先，不覆盖用户设置。 */
function migrateLegacyConfig(env = process.env) {
  const currentDir = configDir(env);
  const currentFile = path.join(currentDir, 'config.json');
  if (fs.existsSync(currentFile)) return;

  for (const oldDir of legacyConfigDirs(env)) {
    const oldFile = path.join(oldDir, 'config.json');
    if (!fs.existsSync(oldFile)) continue;

    // 目录同级时直接改名，完整保留目录内容；若目标目录已存在则只迁移配置文件。
    if (!fs.existsSync(currentDir)) {
      try {
        fs.renameSync(oldDir, currentDir);
        return;
      } catch { /* 回退为只复制配置文件 */ }
    }
    fs.mkdirSync(currentDir, { recursive: true });
    try {
      fs.copyFileSync(oldFile, currentFile, fs.constants.COPYFILE_EXCL);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    return;
  }
}

export function configPath(env = process.env) {
  return path.join(configDir(env), 'config.json');
}

export function readFileConfig(env = process.env) {
  try {
    migrateLegacyConfig(env);
    const obj = JSON.parse(fs.readFileSync(configPath(env), 'utf8'));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  } catch {
    return {};
  }
}

export function writeFileConfig(patch, env = process.env) {
  const next = { ...readFileConfig(env), ...patch };
  fs.mkdirSync(configDir(env), { recursive: true });
  fs.writeFileSync(configPath(env), JSON.stringify(next, null, 2) + '\n');
  return next;
}

/* ---------------- 可执行文件发现 ---------------- */

export function findOnPath(bin, env = process.env) {
  const sep = process.platform === 'win32' ? ';' : ':';
  const exts = process.platform === 'win32'
    ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';')
    : [''];
  for (const dir of String(env.PATH || '').split(sep)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      try {
        const st = fs.statSync(candidate);
        if (st.isFile() && (process.platform === 'win32' || (st.mode & 0o111))) return candidate;
      } catch { /* ignore */ }
    }
  }
  return null;
}

function isExecutable(p) {
  try {
    const st = fs.statSync(p);
    return st.isFile() && (process.platform === 'win32' || (st.mode & 0o111));
  } catch {
    return false;
  }
}

export function resolveYtDlp(env = process.env, home = os.homedir()) {
  if (env.YT_DLP) {
    const fromEnv = path.isAbsolute(env.YT_DLP) ? env.YT_DLP : findOnPath(env.YT_DLP, env);
    if (fromEnv && isExecutable(fromEnv)) return fromEnv;
  }
  const fromPath = findOnPath('yt-dlp', env);
  if (fromPath) return fromPath;

  const pyenvBase = path.join(home, '.pyenv', 'versions');
  const pyenvCandidates = [];
  try {
    for (const v of fs.readdirSync(pyenvBase)) {
      pyenvCandidates.push(path.join(pyenvBase, v, 'bin', 'yt-dlp'));
    }
  } catch { /* no pyenv */ }

  const candidates = [
    ...pyenvCandidates,
    path.join(home, '.local', 'bin', 'yt-dlp'),
    path.join(home, 'bin', 'yt-dlp'),
    '/opt/homebrew/bin/yt-dlp',
    '/usr/local/bin/yt-dlp',
    'C:\\Program Files\\yt-dlp\\yt-dlp.exe',
  ];
  return candidates.find(isExecutable) || null;
}

export function resolveFfmpeg(env = process.env) {
  if (env.FFMPEG) return isExecutable(env.FFMPEG) ? env.FFMPEG : null;
  return findOnPath('ffmpeg', env)
    || (fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : null)
    || (fs.existsSync('/usr/local/bin/ffmpeg') ? '/usr/local/bin/ffmpeg' : null);
}

/**
 * 找 deno。yt-dlp 的 web/web_embedded 客户端需要 deno 解 YouTube JS challenge；
 * 从 launchd/启动台拉起时 PATH 精简（无 /opt/homebrew/bin），必须显式发现。
 */
export function resolveDeno(env = process.env, home = os.homedir()) {
  if (env.DENO_BIN) {
    const p = path.isAbsolute(env.DENO_BIN) ? env.DENO_BIN : findOnPath(env.DENO_BIN, env);
    if (p && isExecutable(p)) return p;
  }
  const fromPath = findOnPath('deno', env);
  if (fromPath) return fromPath;
  // DENO_CANDIDATES='' 可关闭默认路径探测（供测试隔离环境用）
  if (env.DENO_CANDIDATES === '') return null;
  return [
    '/opt/homebrew/bin/deno',
    '/usr/local/bin/deno',
    path.join(home, '.deno', 'bin', 'deno'),
    path.join(home, '.local', 'bin', 'deno'),
  ].find(isExecutable) || null;
}

/**
 * 检测 bgutil-ytdlp-pot-provider 插件是否可用（PO Token provider）。
 * 正常安装在 yt-dlp 的 site-packages/yt_dlp_plugins 下，yt-dlp 会自动加载。
 * 这里只判断目录/文件存在，供是否追加 pot_provider 参数用。
 */
export function hasBgutilPlugin(env = process.env, home = os.homedir()) {
  if (env.BGUTIL_POT === '0') return false;
  if (env.BGUTIL_POT === '1') return true;
  const candidates = [
    path.join(home, '.pyenv', 'versions'),
    path.join(home, 'bgutil-ytdlp-pot-provider', 'plugin', 'yt_dlp_plugins'),
  ];
  // pyenv 各版本 site-packages 下找 yt_dlp_plugins/extractor/getpot_bgutil*.py
  try {
    for (const v of fs.readdirSync(candidates[0])) {
      const p = path.join(candidates[0], v, 'lib');
      const found = findGetpotRecursive(p);
      if (found) return true;
    }
  } catch { /* no pyenv */ }
  return fs.existsSync(candidates[1]);
}

function findGetpotRecursive(base) {
  try {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const full = path.join(base, entry.name);
      if (entry.name === 'yt_dlp_plugins') {
        const ext = path.join(full, 'extractor');
        if (fs.existsSync(ext) && fs.readdirSync(ext).some((f) => /^getpot_bgutil.*\.py$/.test(f))) {
          return true;
        }
      }
      if (entry.name === 'site-packages' || entry.name === 'lib') {
        if (findGetpotRecursive(full)) return true;
      }
    }
  } catch { /* ignore */ }
  return false;
}

/**
 * 生成 --extractor-args 的值。需要 PO Token 的 client 且 bgutil 可用时，
 * 追加 pot_provider=bgutil:script-deno，否则只带 player_client。
 */
export function buildExtractorArgs(client = DEFAULT_CLIENT, env = process.env, home = os.homedir()) {
  const c = sanitizeClient(client);
  const base = `youtube:player_client=${c}`;
  // 这些 client 的媒体流需要 PO Token（SABR）
  const needsPot = /android|ios|safari|mweb|tvembedded/i.test(c);
  if (needsPot && hasBgutilPlugin(env, home)) {
    return `${base};pot_provider=bgutil:script-deno`;
  }
  return base;
}

/**
 * 构造 yt-dlp 子进程的环境：把 deno 所在目录补进 PATH。
 * 关键：不是改全局 process.env，只影响 spawn 出去的 yt-dlp 进程。
 */
export function ytDlpChildEnv(env = process.env, home = os.homedir()) {
  const child = { ...env };
  const deno = resolveDeno(env, home);
  if (!deno) return child;
  const dir = path.dirname(deno);
  const sep = process.platform === 'win32' ? ';' : ':';
  const parts = String(child.PATH || '').split(sep).filter(Boolean);
  if (!parts.includes(dir)) child.PATH = [dir, ...parts].join(sep);
  return child;
}

/* ---------------- 配置加载 ---------------- */

export function loadConfig(env = process.env, home = os.homedir()) {
  const file = readFileConfig(env);
  const outDir = env.BGM_OUT_DIR || file.outDir || path.join(home, 'Downloads', 'mediagrab');
  const rawPort = env.BGM_PORT || env.PORT || file.port || DEFAULT_PORT;
  const port = Number(rawPort) || DEFAULT_PORT;
  const client = env.BGM_CLIENT || file.client || DEFAULT_CLIENT;
  const strictRaw = env.BGM_STRICT_VOLUME ?? file.strictVolume;
  const strictVolume = strictRaw === undefined ? null : ['1', 'true', 'yes'].includes(String(strictRaw).toLowerCase());
  const cookiesRaw = env.BGM_COOKIES || env.BGM_COOKIES_FILE || file.cookiesFile || '';
  const cookiesFromBrowser = sanitizeCookiesFromBrowser(env.BGM_COOKIES_FROM_BROWSER || file.cookiesFromBrowser || '');

  return {
    outDir: path.resolve(outDir),
    port,
    client: sanitizeClient(client),
    strictVolume,
    cookiesFile: sanitizeCookiesFile(cookiesRaw, home),
    cookiesFromBrowser,
    ytDlp: resolveYtDlp(env, home),
    ffmpeg: resolveFfmpeg(env),
    configPath: configPath(env),
  };
}

/**
 * 可选的 Netscape cookies.txt。只接受已存在的普通文件，避免把目录或乱码路径传给 yt-dlp。
 * 支持 ~ 展开与两端引号（从 Finder "拷贝路径" 时常见）。
 */
export function sanitizeCookiesFile(p, home = os.homedir()) {
  if (p === null || p === undefined) return '';
  let s = String(p).trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (s === '~') s = home;
  else if (s.startsWith('~/')) s = path.join(home, s.slice(2));
  s = path.resolve(s);
  try {
    return fs.statSync(s).isFile() ? s : '';
  } catch {
    return '';
  }
}

/** 生成 yt-dlp 的 cookies 参数；空路径返回空数组，保持历史调用零影响。 */
export function cookiesArgs(file, home = os.homedir()) {
  const valid = sanitizeCookiesFile(file, home);
  return valid ? ['--cookies', valid] : [];
}

/** yt-dlp browser cookie source, optionally with profile: chrome:Profile 1 */
export function sanitizeCookiesFromBrowser(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  const [browser, ...profile] = s.split(':');
  const supported = new Set(['chrome', 'chromium', 'firefox', 'safari', 'edge', 'opera', 'brave', 'vivaldi', 'whale']);
  if (!supported.has(browser.toLowerCase())) return '';
  return browser.toLowerCase() + (profile.length ? `:${profile.join(':').trim()}` : '');
}

export function browserCookiesArgs(value) {
  const valid = sanitizeCookiesFromBrowser(value);
  return valid ? ['--cookies-from-browser', valid] : [];
}

export function sanitizeClient(client) {
  const s = String(client || DEFAULT_CLIENT).replace(/[^a-zA-Z0-9_,:-]/g, '');
  return s || DEFAULT_CLIENT;
}

/** 下载模式：video 是新增，audio 是历史默认（不改其行为）。 */
export function sanitizeMode(mode) {
  return String(mode || 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
}

/** Video height cap. "best" preserves the original best-quality behavior. */
export function sanitizeResolution(resolution) {
  const value = String(resolution || 'best').toLowerCase();
  return ['best', '1080', '720', '480', '360'].includes(value) ? value : 'best';
}

export function videoFormatSelector(resolution = 'best') {
  const height = sanitizeResolution(resolution);
  return height === 'best' ? 'bv*+ba/b' : `bv*[height<=${height}]+ba/b[height<=${height}]`;
}

/** 各模式认的产物扩展名（用于 diff 捕获新文件）。 */
export function outputExts(mode) {
  return sanitizeMode(mode) === 'video'
    ? ['mp4', 'mkv', 'webm']
    : ['mp3'];
}

/* ---------------- 路径 / URL 校验 ---------------- */

const BLOCKED_ROOTS = ['/', '/System', '/Library', '/private', '/Applications', '/usr', '/bin', '/sbin'];

export function validOutDir(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return false;
  const normalized = path.resolve(p);
  const root = path.parse(normalized).root;
  return normalized !== root && !BLOCKED_ROOTS.some((b) => normalized === b || normalized.startsWith(b + path.sep));
}

export function validUrl(u) {
  if (typeof u !== 'string' || !/^https?:\/\//i.test(u)) return false;
  try {
    return !!new URL(u).hostname;
  } catch {
    return false;
  }
}

export function parseUrls(raw) {
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw || '')
    .split(/[\n\r]+/)
    .flatMap((line) => line.trim().split(/\s+/))
    .filter(Boolean);
}

/* ---------------- 目录状态 ---------------- */

export function dirStatus(outDir, strictVolume = null) {
  const result = {
    outDir, exists: false, writable: false,
    mounted: true, mountCheck: false, freeBytes: null,
    device: null, strict: false, usable: false, reason: '',
  };
  try {
    const st = fs.statSync(outDir);
    if (!st.isDirectory()) {
      result.reason = '路径存在但不是目录';
      return result;
    }
    result.exists = true;
    fs.accessSync(outDir, fs.constants.W_OK);
    result.writable = true;
  } catch (e) {
    result.reason = e.code === 'ENOENT' ? '目录不存在' : e.message;
    return result;
  }

  // 只有看起来像 macOS 外置卷（/Volumes/xxx）时才强校验挂载；
  // 内置路径不拦截，避免把正常目录误判成未挂载。
  const looksExternal = process.platform === 'darwin' && /^\/Volumes\/[^/]+/.test(outDir);
  result.strict = strictVolume === true || (strictVolume === null && looksExternal);

  if (process.platform !== 'win32') {
    try {
      const r = spawnSync('df', ['-k', outDir], { encoding: 'utf8', timeout: 8000 });
      const lines = (r.stdout || '').trim().split('\n');
      const cols = (lines[lines.length - 1] || '').trim().split(/\s+/);
      if (cols.length >= 6) {
        result.device = cols[0];
        result.freeBytes = Number(cols[3]) * 1024;
        result.mounted = cols[0].startsWith('/dev/');
        result.mountCheck = true;
        if (!result.mounted) result.reason = '外置卷未挂载（df 未报告磁盘设备）';
      }
    } catch (e) {
      result.reason = `无法确认挂载状态：${e.message}`;
    }
  }

  result.usable = result.exists && result.writable && (!result.strict || result.mounted);
  return result;
}

/* ---------------- 命令生成 ---------------- */

export function outputTemplate(outDir) {
  return path.join(outDir, '%(title)s.%(ext)s').replace(/\\/g, '/');
}

/**
 * yt-dlp 下载参数（两模式共用前导，主体按模式分）。
 * audio：原样保留历史参数，确保已验证行为不变。
 * video：最佳画质视频流 + 最佳音轨，自动合并成 mp4。
 */
export function downloadArgs(client = DEFAULT_CLIENT, mode = 'audio', cookiesFile = '', cookiesFromBrowser = '', resolution = 'best') {
  const head = ['--ignore-config'];
  if (sanitizeMode(mode) === 'video') {
    head.push('-f', videoFormatSelector(resolution), '--merge-output-format', 'mp4');
  } else {
    head.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
  }
  head.push(...(cookiesFile ? cookiesArgs(cookiesFile) : browserCookiesArgs(cookiesFromBrowser)));
  head.push('--extractor-args', buildExtractorArgs(client), '--newline', '--no-warnings');
  return head;
}

export function buildCopyCommand({ urls, outDir, client = DEFAULT_CLIENT, allowPlaylist = false, mode = 'audio', cookiesFile = '', cookiesFromBrowser = '', resolution = 'best' }) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const isVideo = sanitizeMode(mode) === 'video';
  const cookieArgs = cookiesFile ? cookiesArgs(cookiesFile) : browserCookiesArgs(cookiesFromBrowser);
  const head = [
    'yt-dlp --ignore-config \\',
    ...(isVideo
      ? [`  -f ${q(videoFormatSelector(resolution))} --merge-output-format mp4 \\`]
      : ['  -x --audio-format mp3 --audio-quality 0 \\']),
    ...(cookieArgs.length ? [`  ${cookieArgs.map(q).join(' ')} \\`] : []),
    `  --extractor-args ${q(buildExtractorArgs(client))} \\`,
  ];
  if (!allowPlaylist) head.push('  --no-playlist \\');
  head.push(`  -o ${q(outputTemplate(outDir))} \\`);
  const tail = urls.map((u, i) => `  ${q(u)}${i < urls.length - 1 ? ' \\' : ''}`);
  return [...head, ...tail].join('\n');
}

/* ---------------- 平台适配 ---------------- */

export function fileManagerBin() {
  if (process.platform === 'darwin') return 'open';
  if (process.platform === 'win32') return 'explorer';
  return 'xdg-open';
}

export function fileManagerArgs(target, reveal = false) {
  if (process.platform === 'darwin' && reveal) return ['-R', target];
  if (process.platform === 'win32' && reveal) return ['/select,', target];
  return [target];
}

export function openBrowserArgs(url) {
  return process.platform === 'win32' ? [url] : [url];
}
