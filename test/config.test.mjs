import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_CLIENT, readFileConfig, writeFileConfig, loadConfig, resolveYtDlp,
  findOnPath, sanitizeClient, validOutDir, validUrl, parseUrls,
  buildCopyCommand, outputTemplate, dirStatus, resolveDeno, ytDlpChildEnv,
  buildExtractorArgs, hasBgutilPlugin, sanitizeMode, outputExts, downloadArgs,
  sanitizeCookiesFile, cookiesArgs,
} from '../config.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bgm-test-'));
}

test('sanitizeClient 去掉非法字符并兜底', () => {
  assert.equal(sanitizeClient('web_embedded'), 'web_embedded');
  assert.equal(sanitizeClient('tv,web_safari'), 'tv,web_safari');
  assert.equal(sanitizeClient('bad client!@#'), 'badclient');
  assert.equal(sanitizeClient(''), DEFAULT_CLIENT);
  assert.equal(sanitizeClient(undefined), DEFAULT_CLIENT);
});

test('validUrl 只接受 http(s) 且带 host', () => {
  assert.equal(validUrl('https://www.youtube.com/watch?v=abc'), true);
  assert.equal(validUrl('http://youtu.be/abc'), true);
  assert.equal(validUrl('ftp://example.com/x'), false);
  assert.equal(validUrl('not a url'), false);
  assert.equal(validUrl('https://'), false);
  assert.equal(validUrl(null), false);
});

test('validOutDir 拒绝根目录与系统目录，接受普通绝对路径', () => {
  assert.equal(validOutDir('/Users/me/Downloads/bgm'), true);
  assert.equal(validOutDir('/tmp/x'), true);
  assert.equal(validOutDir('/'), false);
  assert.equal(validOutDir('/System'), false);
  assert.equal(validOutDir('relative/path'), false);
  assert.equal(validOutDir(null), false);
});

test('parseUrls 支持数组与多行/空格分隔文本', () => {
  assert.deepEqual(parseUrls(['a', ' b ', '']), ['a', 'b']);
  assert.deepEqual(parseUrls('https://a.com\nhttps://b.com https://c.com'),
    ['https://a.com', 'https://b.com', 'https://c.com']);
});

test('buildCopyCommand 保留原始固定参数并支持播放列表开关', () => {
  const urls = ['https://www.youtube.com/watch?v=abc'];
  const cmd = buildCopyCommand({ urls, outDir: '/tmp/bgm', client: 'web_embedded', allowPlaylist: false });
  assert.match(cmd, /--ignore-config/);
  assert.match(cmd, /--audio-quality 0/);
  assert.match(cmd, /--extractor-args 'youtube:player_client=web_embedded'/);
  assert.match(cmd, /--no-playlist/);
  assert.match(cmd, /-o '\/tmp\/bgm\/%\(title\)s\.\%\(ext\)s'/);
  assert.match(cmd, /'https:\/\/www\.youtube\.com\/watch\?v=abc'/);

  const withPlaylist = buildCopyCommand({ urls, outDir: '/tmp/bgm', allowPlaylist: true });
  assert.doesNotMatch(withPlaylist, /--no-playlist/);
});

test('outputTemplate 使用正斜杠，跨平台一致', () => {
  assert.equal(outputTemplate('/tmp/bgm'), '/tmp/bgm/%(title)s.%(ext)s');
});

test('配置分层：env > config.json > 推断', () => {
  const dir = tmpDir();
  const env = {
    HOME: dir,
    PATH: '/usr/bin:/bin',
    XDG_CONFIG_HOME: path.join(dir, 'xdg'),
  };
  writeFileConfig({ outDir: path.join(dir, 'from-file'), client: 'tv' }, env);

  const fromFile = loadConfig(env, dir);
  assert.equal(fromFile.outDir, path.join(dir, 'from-file'));
  assert.equal(fromFile.client, 'tv');

  const fromEnv = loadConfig({ ...env, BGM_OUT_DIR: path.join(dir, 'from-env'), BGM_CLIENT: 'web_safari' }, dir);
  assert.equal(fromEnv.outDir, path.join(dir, 'from-env'));
  assert.equal(fromEnv.client, 'web_safari');
});

test('loadConfig 在干净环境推断出 ~/Downloads/mediagrab 且不崩', () => {
  const dir = tmpDir();
  const cfg = loadConfig({ HOME: dir, PATH: '/usr/bin:/bin', XDG_CONFIG_HOME: path.join(dir, 'xdg') }, dir);
  assert.equal(cfg.outDir, path.join(dir, 'Downloads', 'mediagrab'));
  assert.equal(cfg.ytDlp, null);
  assert.equal(cfg.client, DEFAULT_CLIENT);
});

test('resolveYtDlp 通过 YT_DLP 环境变量找到可执行文件', () => {
  const dir = tmpDir();
  const fake = path.join(dir, 'yt-dlp');
  fs.writeFileSync(fake, '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
  const found = resolveYtDlp({ YT_DLP: fake, PATH: '/usr/bin:/bin' }, dir);
  assert.equal(found, fake);
});

test('resolveYtDlp 自动扫描 pyenv 版本目录（不写死版本号）', () => {
  const dir = tmpDir();
  const pybin = path.join(dir, '.pyenv', 'versions', '3.99.0', 'bin');
  fs.mkdirSync(pybin, { recursive: true });
  const fake = path.join(pybin, 'yt-dlp');
  fs.writeFileSync(fake, '#!/bin/sh\necho 9.9.9\n', { mode: 0o755 });
  const found = resolveYtDlp({ PATH: '/usr/bin:/bin' }, dir);
  assert.equal(found, fake);
});

test('findOnPath 从 PATH 找可执行文件', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'mybin'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(findOnPath('mybin', { PATH: dir }), path.join(dir, 'mybin'));
});

test('dirStatus 正确报告存在、可写、可用空间', () => {
  const dir = tmpDir();
  const st = dirStatus(dir, false);
  assert.equal(st.exists, true);
  assert.equal(st.writable, true);
  assert.equal(st.usable, true);
  assert.equal(st.strict, false);
});

test('dirStatus 对不存在的目录返回 exists=false', () => {
  const st = dirStatus('/tmp/definitely-not-exists-bgm-test', false);
  assert.equal(st.exists, false);
  assert.equal(st.usable, false);
});

test('writeFileConfig 合并写入而非覆盖', () => {
  const dir = tmpDir();
  const env = { HOME: dir, XDG_CONFIG_HOME: path.join(dir, 'xdg') };
  writeFileConfig({ a: 1 }, env);
  writeFileConfig({ b: 2 }, env);
  assert.deepEqual(readFileConfig(env), { a: 1, b: 2 });
});

test('resolveDeno 通过 DENO_BIN 环境变量找到可执行文件', () => {
  const dir = tmpDir();
  const fake = path.join(dir, 'deno');
  fs.writeFileSync(fake, '#!/bin/sh\n');
  fs.chmodSync(fake, 0o755);
  const found = resolveDeno({ DENO_BIN: fake, PATH: '/usr/bin:/bin' }, dir);
  assert.equal(found, fake);
});

test('resolveDeno 找不到时返回 null（不报错）', () => {
  const dir = tmpDir();
  const found = resolveDeno({ PATH: '/usr/bin:/bin', DENO_CANDIDATES: '' }, dir);
  assert.equal(found, null);
});

test('ytDlpChildEnv 把 deno 目录补进 PATH', () => {
  const dir = tmpDir();
  const denoDir = path.join(dir, 'bin');
  fs.mkdirSync(denoDir, { recursive: true });
  const fake = path.join(denoDir, 'deno');
  fs.writeFileSync(fake, '#!/bin/sh\n');
  fs.chmodSync(fake, 0o755);
  const env = { PATH: '/usr/bin:/bin', DENO_BIN: fake };
  const child = ytDlpChildEnv(env, dir);
  const parts = child.PATH.split(':');
  assert.equal(parts[0], denoDir, 'deno 目录应在 PATH 最前');
  assert.ok(parts.includes('/usr/bin'));
  assert.equal(env.PATH, '/usr/bin:/bin', '不应修改传入的 env');
});

test('ytDlpChildEnv 在无 deno 时原样返回 PATH', () => {
  const dir = tmpDir();
  const env = { PATH: '/usr/bin:/bin', DENO_CANDIDATES: '' };
  const child = ytDlpChildEnv(env, dir);
  assert.equal(child.PATH, '/usr/bin:/bin');
});

test('buildExtractorArgs：web_embedded 不带 pot_provider', () => {
  assert.equal(buildExtractorArgs('web_embedded', { BGUTIL_POT: '1' }), 'youtube:player_client=web_embedded');
});

test('buildExtractorArgs：android client 且 bgutil 可用时带 pot_provider', () => {
  assert.equal(
    buildExtractorArgs('client_android', { BGUTIL_POT: '1' }),
    'youtube:player_client=client_android;pot_provider=bgutil:script-deno'
  );
});

test('buildExtractorArgs：android client 但 bgutil 不可用时只带 player_client', () => {
  assert.equal(
    buildExtractorArgs('client_android', { BGUTIL_POT: '0' }),
    'youtube:player_client=client_android'
  );
});

test('hasBgutilPlugin 尊重 BGUTIL_POT 显式开关', () => {
  assert.equal(hasBgutilPlugin({ BGUTIL_POT: '1' }), true);
  assert.equal(hasBgutilPlugin({ BGUTIL_POT: '0' }), false);
});

test('默认 client 是 client_android', () => {
  assert.equal(DEFAULT_CLIENT, 'client_android');
});

// ---- STORY-004 视频下载模式 ----
test('sanitizeMode：只有 video 是视频，其余（含空/非法）都回落 audio', () => {
  assert.equal(sanitizeMode('video'), 'video');
  assert.equal(sanitizeMode('VIDEO'), 'video');
  assert.equal(sanitizeMode('audio'), 'audio');
  assert.equal(sanitizeMode(''), 'audio');
  assert.equal(sanitizeMode(undefined), 'audio');
  assert.equal(sanitizeMode('mp4'), 'audio');
});

test('outputExts：音频只认 mp3，视频认 mp4/mkv/webm', () => {
  assert.deepEqual(outputExts('audio'), ['mp3']);
  assert.deepEqual(outputExts('video'), ['mp4', 'mkv', 'webm']);
  assert.deepEqual(outputExts('bogus'), ['mp3']);
});

test('downloadArgs 音频模式保持历史参数不变', () => {
  const a = downloadArgs('client_android', 'audio');
  assert.ok(a.includes('-x'));
  assert.ok(a.includes('--audio-format'));
  assert.ok(a.includes('mp3'));
  assert.ok(a.includes('--audio-quality'));
  assert.ok(!a.includes('merge-output-format'));
  assert.ok(!a.includes('bv*+ba/b'));
});

test('downloadArgs 视频模式用最佳画质+音轨合并 mp4', () => {
  const v = downloadArgs('client_android', 'video');
  assert.ok(v.includes('bv*+ba/b'));
  assert.ok(v.includes('--merge-output-format'));
  assert.ok(v.includes('mp4'));
  assert.ok(!v.includes('--audio-format'));
  assert.ok(!v.includes('-x'));
  // 两模式都带 extractor-args（PO Token 相关）
  assert.ok(v.includes('--extractor-args'));
});

test('buildCopyCommand 两模式命令正确且互斥', () => {
  const base = { urls: ['https://youtube.com/watch?v=x'], outDir: '/tmp/bgm', client: 'client_android' };
  const audio = buildCopyCommand({ ...base, mode: 'audio' });
  const video = buildCopyCommand({ ...base, mode: 'video' });
  assert.ok(audio.includes('--audio-format mp3'));
  assert.ok(!audio.includes('bv*+ba/b'));
  assert.ok(video.includes("bv*+ba/b"));
  assert.ok(video.includes('merge-output-format mp4'));
  assert.ok(!video.includes('--audio-format'));
});

test('buildCopyCommand 默认（不给 mode）仍是音频，向后兼容', () => {
  const cmd = buildCopyCommand({ urls: ['https://youtube.com/watch?v=x'], outDir: '/tmp/bgm' });
  assert.ok(cmd.includes('--audio-format mp3'));
});

// ---- STORY-005 cookies.txt 支持 ----
test('sanitizeCookiesFile：接受真实普通文件，拒绝空路径/目录/不存在文件', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'youtube_cookies.txt');
  fs.writeFileSync(file, '# Netscape HTTP Cookie File\n');
  assert.equal(sanitizeCookiesFile(file), file);
  assert.equal(sanitizeCookiesFile(`  "${file}"  `), file);
  assert.equal(sanitizeCookiesFile(dir), '');
  assert.equal(sanitizeCookiesFile(path.join(dir, 'missing.txt')), '');
  assert.equal(sanitizeCookiesFile(''), '');
  assert.equal(sanitizeCookiesFile(null), '');
});

test('sanitizeCookiesFile：展开 ~ 到 home', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'youtube_cookies.txt');
  fs.writeFileSync(file, '# Netscape HTTP Cookie File\n');
  assert.equal(sanitizeCookiesFile('~/youtube_cookies.txt', dir), file);
});

test('cookiesArgs：无有效文件时返回空数组，不污染历史参数', () => {
  assert.deepEqual(cookiesArgs(''), []);
  assert.deepEqual(cookiesArgs('/definitely/missing/cookies.txt'), []);
});

test('cookiesArgs / downloadArgs：有效 cookies 文件路径传成 --cookies 参数', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'youtube_cookies.txt');
  fs.writeFileSync(file, '# Netscape HTTP Cookie File\n');
  assert.deepEqual(cookiesArgs(file), ['--cookies', file]);
  const args = downloadArgs('client_android', 'audio', file);
  assert.ok(args.includes('--cookies'));
  assert.ok(args.includes(file));
  assert.ok(args.indexOf('--cookies') < args.indexOf('--extractor-args'));
});

test('buildCopyCommand：带 cookies 时命令里有 --cookies，空路径时没有', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'youtube cookies.txt');
  fs.writeFileSync(file, '# Netscape HTTP Cookie File\n');
  const base = { urls: ['https://youtube.com/watch?v=x'], outDir: '/tmp/bgm' };
  const withCookies = buildCopyCommand({ ...base, cookiesFile: file });
  // 实现按 token 逐个加引号（'--cookies' '/path/file'），只要两个 token 都在即可
  assert.ok(withCookies.includes('--cookies'), '命令应带 --cookies 开关');
  assert.ok(withCookies.includes(`'${file}'`), '命令应带 cookies 文件路径');
  assert.ok(!buildCopyCommand(base).includes('--cookies'));
});

test('loadConfig：cookiesFile 支持 config.json 与 BGM_COOKIES 环境变量', () => {
  const dir = tmpDir();
  const fileA = path.join(dir, 'a.txt');
  const fileB = path.join(dir, 'b.txt');
  fs.writeFileSync(fileA, '# a\n');
  fs.writeFileSync(fileB, '# b\n');
  const env = {
    HOME: dir,
    PATH: '/usr/bin:/bin',
    XDG_CONFIG_HOME: path.join(dir, 'xdg'),
  };
  writeFileConfig({ cookiesFile: fileA }, env);
  assert.equal(loadConfig(env, dir).cookiesFile, fileA);
  assert.equal(loadConfig({ ...env, BGM_COOKIES: fileB }, dir).cookiesFile, fileB);
});
