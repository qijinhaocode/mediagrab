import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// 前端引用的每个 /api/xxx 都必须在后端注册，避免换 UI 后出现按钮 404。
const ROOT = path.resolve(import.meta.dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const server = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');

function frontendApis() {
  const out = new Set();
  for (const m of html.matchAll(/['"](\/api\/[a-z0-9-]+)['"]/g)) out.add(m[1]);
  return [...out].sort();
}

function backendApis() {
  const out = new Set();
  for (const m of server.matchAll(/p === '(\/api\/[a-z0-9-]+)'/g)) out.add(m[1]);
  return [...out].sort();
}

test('前端引用的所有 API 都在后端注册', () => {
  const used = frontendApis();
  const registered = new Set(backendApis());
  const missing = used.filter((p) => !registered.has(p));
  assert.deepEqual(missing, [], '前端引用了不存在的后端 API: ' + missing.join(', '));
  assert.ok(used.length >= 10, '应能解析到足够多的前端 API 引用，防止正则失效造成假通过');
});

test('输出目录与 Cookies 都有原生选择器入口', () => {
  assert.match(html, /id="btnPickFolder"[\s\S]*?选择文件夹/);
  assert.match(html, /\/api\/pick-folder/);
  assert.match(html, /id="btnPickCookies"[\s\S]*?选择文件/);
  assert.match(html, /\/api\/pick-cookies/);
});

test('新 UI 的关键控件齐全', () => {
  for (const id of [
    'btnUpdateYtdlp', 'btnRefresh', 'chips', 'updateNote', 'urls',
    'modeAudio', 'modeVideo', 'videoQualityLabel', 'videoQuality', 'allowPlaylist',
    'btnProbe', 'btnCopy', 'btnDownload', 'btnDownloadLabel',
    'probeCard', 'probeList', 'jobCard', 'progressBar', 'jobStatus', 'btnCancel', 'log', 'files', 'summary',
    'outDir', 'btnCheckDir', 'btnOpenDir', 'clientCfg', 'cookiesBrowser', 'cookiesFile', 'cookiesHint',
    'strictVolume', 'btnSaveConfig', 'configHint', 'toast',
  ]) {
    assert.ok(html.includes(`id="${id}"`), `缺少控件 #${id}`);
  }
});

test('新 UI 保留深浅色主题与响应式断点', () => {
  assert.match(html, /color-scheme:\s*light dark/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(html, /@media \(max-width: 720px\)/);
  assert.match(html, /@media \(max-width: 520px\)/);
});
