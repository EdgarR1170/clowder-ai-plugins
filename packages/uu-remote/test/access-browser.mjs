// Optional Chromium smoke. Requires Playwright and its Chromium browser. No LAN or provider access.
import { parse } from 'yaml';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../runtime/access/gateway.js';
import { workspaceEntry } from '../runtime/access/workspace.js';
import { accessKey } from '../runtime/access/access-key.js';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFileSync(join(root, file), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'access-ui-'));
const key = accessKey({ dir }, join(dir, 'key.json'));
const errors = [],
  calls = [];
const service = {
  async dispatchRpc(op, payload) {
    calls.push({ op, payload });
    const avatarDataUrl =
      'data:image/png;base64,' + readFileSync(join(root, 'runtime/access/public/icon-192.png')).toString('base64');
    return {
      threads: [],
      decisions: [],
      cats: [{ name: '缅因猫', catId: 'codex', avatarDataUrl }],
      activeThread: {
        id: 'demo',
        title: '手机验证',
        messages: [
          {
            id: 'msg1',
            role: 'cat',
            catId: 'codex',
            senderName: '缅因猫',
            preview: '测试已通过，下一步要继续吗？',
            avatarDataUrl,
          },
        ],
      },
    };
  },
};
const gateway = createGateway(
  { dir },
  join(root, 'runtime/access'),
  workspaceEntry(service, read('ui/remote.css'), read('ui/remote.js')),
  {
    key,
    deviceFile: join(dir, 'devices.json'),
    changed() {},
  },
);
const browser = await chromium.launch();
const shots = process.env.ACCESS_SHOTS;
const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: join(shots, name + '.png') });
};
try {
  const origin = await gateway.listen(0);
  const desktop = await browser.newPage({ viewport: { width: 900, height: 820 } });
  const phone = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  for (const page of [desktop, phone]) {
    page.setDefaultTimeout(5500);
    page.on('pageerror', (error) => errors.push(error.message));
  }
  desktop.on('dialog', (dlg) => dlg.accept());
  const status = () => ({
    active: !!gateway.origin(),
    channel: { kind: 'lan' },
    origin: gateway.origin(),
    devices: gateway.devices.list(),
    pending: gateway.devices.pendingId(),
    remaining: gateway.devices.remaining(),
    port: 48126,
  });
  const configFields = parse(read('plugin.yaml')).configuration.map((f) => ({
    ...f,
    currentValue: f.default === undefined ? null : String(f.default),
  }));
  assert.ok(configFields.every((f) => f.hidden === true));
  let lifecycleRevision = 5;
  const saved = [];
  const setting = (key) => configFields.find((f) => f.key === key);
  setting('pushChannel').currentValue = 'ntfy';
  setting('pushTarget').currentValue = 'test-channel';
  setting('pushSecret').currentValue = '*****';
  await desktop.route('**/*', async (route) => {
    const req = route.request();
    if (req.isNavigationRequest())
      return route.fulfill({
        contentType: 'text/html',
        body: '<!DOCTYPE html><button data-entry="plugin:official.uu-remote/uu-remote-guide">带猫出门</button>',
      });
    if (req.method() === 'GET')
      return route.fulfill({ json: { csrfToken: 'test', plugin: { configFields, lifecycleRevision } } });
    if (req.url().endsWith('/contributions/configuration')) {
      const { expectedRevision, updates } = req.postDataJSON();
      if (expectedRevision !== lifecycleRevision) return route.fulfill({ status: 409, json: { error: 'Conflict' } });
      saved.push(updates);
      for (const { key, value } of updates) setting(key).currentValue = key === 'pushSecret' && value ? '*****' : value;
      lifecycleRevision++;
      return route.fulfill({ json: { ok: true } });
    }
    const { op, payload } = req.postDataJSON();
    let result;
    switch (op) {
      case 'access-status':
        break;
      case 'access-lan':
        result = [{ name: 'Wi-Fi', address: '192.168.1.10' }];
        break;
      case 'access-cloud':
        result = { status: 'login' };
        break;
      case 'access-start':
        assert.equal(payload.address, '192.168.1.10');
        gateway.publish(origin);
        break;
      case 'access-pair':
        result = gateway.devices.start(origin);
        break;
      case 'access-cancel':
        gateway.devices.cancel();
        break;
      case 'access-revoke':
        gateway.devices.revoke(payload.id);
        break;
      case 'access-stop':
        gateway.publish();
        break;
      case 'onboarding-check-connection':
        result = { message: '本机巡检页运行正常。尚未检测到远程会话。' };
        break;
      case 'onboarding-status':
        result = { currentStep: 1 };
        break;
      case 'onboarding-wechat-inspect':
        result = {};
        break;
      default:
        errors.push(op);
    }
    await route.fulfill({ json: { ok: true, result: result ?? status() } });
  });
  await desktop.goto('https://clowder.invalid/');
  for (const f of ['uu-remote.css', 'uu-onboarding.css', 'remote-access.css'])
    await desktop.addStyleTag({ content: read('console/components/' + f) });
  for (const f of ['03-onboarding.js', '04-access.js', '05-uu-settings.js'])
    await desktop.addScriptTag({ content: read('console/components/' + f) });
  await desktop.locator('[data-entry]').click();
  const click = (id) => desktop.locator('[data-do="' + id + '"]').click();
  await desktop.locator('[data-do=lan]').waitFor();
  const checkToolbar = async (selector, name = '返回接入方式') => {
    const row = desktop.locator(selector);
    const back = row.getByRole('button', { name });
    const close = row.getByRole('button', { name: '关闭', exact: true });
    assert.equal(await back.innerText(), '返回');
    assert.equal(await close.innerText(), '关闭');
    const [a, b, r] = await Promise.all([back, close, row].map((el) => el.boundingBox()));
    const gap = b.x - a.x - a.width;
    assert.ok(gap >= 0 && gap <= 12 && Math.abs(a.y - b.y) < 1);
    assert.ok(Math.abs(a.height - b.height) < 1 && Math.abs(r.x + r.width - b.x - b.width) <= 22);
  };
  const checkAccessOptions = async (channel) => {
    await desktop.locator('.ca-body:not([aria-busy])').waitFor();
    assert.equal(await desktop.locator('.cc-access [data-do=wechat]').count(), 0);
    assert.equal(await desktop.locator('.cc-access summary').filter({ hasText: '服务设置' }).count(), channel ? 1 : 0);
    assert.equal(await desktop.locator('.cc-access [data-do=configure]').count(), channel ? 1 : 0);
  };
  await checkAccessOptions(false);
  await shot(desktop, 'chooser');
  await click('named');
  await checkAccessOptions(true);
  await checkToolbar('.cc-access header');
  await desktop.getByText(/cloudflared tunnel login/).waitFor();
  await click('back');
  await click('server');
  await checkAccessOptions(true);
  await desktop.locator('[data-field=command]').waitFor();
  await desktop.setViewportSize({ width: 360, height: 760 });
  await desktop.emulateMedia({ colorScheme: 'dark' });
  await checkToolbar('.cc-access header');
  await shot(desktop, 'server');
  assert.equal(await desktop.locator('.ca-body').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await click('back');
  await click('lan');
  await checkAccessOptions(true);
  await click('back');
  await click('lan');
  await checkAccessOptions(true);
  await click('start');
  await click('back');
  assert.equal(gateway.origin(), origin);
  await click('lan');
  await checkAccessOptions(true);
  await click('pair');
  const code = await desktop.locator('.ca-pair code').innerText();
  await shot(desktop, 'pair-desktop');
  let dashboardAttempts = 0;
  const sendIds = [];
  await phone.route('**/remote/api/rpc', async (route) => {
    const { op, payload } = route.request().postDataJSON();
    if (op === 'dashboard' && ++dashboardAttempts === 1) return route.abort('connectionreset');
    if (op === 'send') {
      sendIds.push(payload.clientId);
      if (sendIds.length === 1) return route.abort('connectionreset');
    }
    return route.continue();
  });
  await phone.goto(origin);
  await phone.waitForURL('**/pair');
  await phone.fill('#code', 'AAAAAAAA' === code ? 'BBBBBBBB' : 'AAAAAAAA');
  await phone.locator('button[type=submit]').click();
  await desktop.getByText(/还能尝试 4 次/).waitFor();
  await phone.fill('#code', code);
  await phone.fill('#device', '测试手机');
  await shot(phone, 'pair-phone');
  await phone.locator('button[type=submit]').click();
  await phone.getByText('手机验证', { exact: true }).waitFor();
  await phone.waitForFunction(() => document.querySelector('.msg-card img')?.naturalWidth > 0);
  await phone.getByText('刷新', { exact: true }).click();
  await phone.waitForFunction(() => document.querySelector('.msg-card img')?.naturalWidth > 0);
  await shot(phone, 'workbench');
  assert.equal(await phone.getByText('UU指南').count(), 0);
  await phone.locator('.composer-trigger').click();
  await phone.fill('#top-composer-input', '测试输入');
  assert.equal(await phone.getByText('⌨️ Win键盘').count(), 0);
  await phone.locator('.top-sheet button.primary').click();
  await phone.getByText(/发送结果未确认/).waitFor();
  assert.equal(sendIds.length, 1);
  assert.equal(await phone.locator('#top-composer-input').inputValue(), '测试输入');
  await phone.locator('.top-sheet button.primary').click();
  await desktop.locator('[data-do=revoke-0]').waitFor();
  await phone.locator('.top-sheet').waitFor({ state: 'hidden' });
  assert.equal(sendIds.length, 2);
  assert.equal(sendIds[0], sendIds[1]);
  assert.ok(dashboardAttempts >= 2);
  assert.ok(calls.some((c) => c.op === 'send' && c.payload.content === '测试输入'));
  await desktop.getByText('测试手机', { exact: true }).waitFor();
  await phone.locator('.composer-trigger').click();
  await phone.fill('#top-composer-input', '撤销时不应发送');
  await click('revoke-0');
  await phone.evaluate(() => window.dispatchEvent(new Event('online')));
  await phone.waitForURL('**/pair');
  await click('pair');
  await phone.fill('#code', await desktop.locator('.ca-pair code').innerText());
  await phone.locator('button[type=submit]').click();
  await phone.getByText('手机验证', { exact: true }).waitFor();
  await phone.emulateMedia({ colorScheme: 'dark' });
  await phone.setViewportSize({ width: 320, height: 660 });
  assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const contrast = await phone
    .locator('.quick-chip')
    .first()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      const luma = (color) =>
        color
          .match(/\d+/g)
          .slice(0, 3)
          .map(Number)
          .map((c) => c / 255)
          .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
          .reduce((v, c, i) => v + c * [0.2126, 0.7152, 0.0722][i], 0);
      const [a, b] = [luma(style.color), luma(style.backgroundColor)].sort((a, b) => a - b);
      return (b + 0.05) / (a + 0.05);
    });
  assert.ok(contrast >= 4.5, 'Unreadable dark-mode quick action');
  await shot(phone, 'workbench-dark');
  phone.once('dialog', (dlg) => dlg.accept());
  await phone.getByText('解除配对', { exact: true }).click();
  await phone.waitForURL('**/pair');
  assert.equal(gateway.devices.list().length, 0);
  await click('stop');
  await desktop.emulateMedia({ reducedMotion: 'reduce' });
  const width = async (selector = '.cc-access') => (await desktop.locator(selector).boundingBox()).width;
  const narrow = await width();
  const input = (key) => desktop.locator('[name="' + key + '"]');
  await click('uu');
  await input('autoRotateMode').waitFor();
  await checkToolbar('.cc-access header');
  assert.equal(await width(), narrow);
  await click('check-connection');
  await desktop.getByText(/尚未检测到远程会话/).waitFor();
  assert.equal(await desktop.locator('.ca-body').evaluate((el) => el.scrollWidth <= el.clientWidth), true);
  await shot(desktop, 'uu-settings');
  await desktop.setViewportSize({ width: 900, height: 840 });
  assert.equal(await width(), 570);
  await shot(desktop, 'uu-wide');
  await input('holdToApproveMs').fill('3001');
  await click('save');
  await desktop.getByText(/请输入 0 到 3000/).waitFor();
  assert.equal(saved.length, 0);
  await input('holdToApproveMs').fill('750');
  await input('autoRotateMode').selectOption('off');
  await click('save');
  await desktop.getByText('设置已保存').waitFor();
  assert.deepEqual(saved[0], [
    { key: 'autoRotateMode', value: 'off' },
    { key: 'holdToApproveMs', value: '750' },
  ]);
  await desktop.locator('summary').filter({ hasText: '手机通知' }).click();
  assert.equal(await input('pushSecret').inputValue(), '');
  await input('pushTarget').fill('new-channel');
  await click('save');
  await desktop.getByText(/目标已更改/).waitFor();
  await input('clearSecret').check();
  await click('save');
  await desktop.getByText('设置已保存').waitFor();
  assert.deepEqual(saved[1], [
    { key: 'pushTarget', value: 'new-channel' },
    { key: 'pushSecret', value: null },
  ]);
  await input('quickPhrases').fill('测试');
  lifecycleRevision++;
  await click('save');
  await desktop.getByText(/配置已在其他地方更改/).waitFor();
  assert.equal(saved.length, 2);
  await click('retry');
  await desktop.locator('[data-do=save]:enabled').waitFor();
  await click('back');
  await click('uu');
  await input('autoRotateMode').waitFor();
  assert.equal(await input('autoRotateMode').inputValue(), 'off');
  await click('guide');
  await desktop.locator('.uu-setup-overlay').waitFor();
  assert.equal(await desktop.evaluate(() => window.__CLOWDER_UU_SETUP__.getState().step), 1);
  assert.equal(await width('.uu-setup-card'), 570);
  await desktop.setViewportSize({ width: 360, height: 760 });
  assert.equal(await width('.uu-setup-card'), narrow);
  await checkToolbar('.uu-setup-toolbar', '返回网易 UU 设置');
  await shot(desktop, 'uu-toolbar');
  await desktop.getByRole('button', { name: '返回网易 UU 设置' }).click();
  await input('autoRotateMode').waitFor();
  await desktop.locator('summary').filter({ hasText: '手机通知' }).click();
  await input('pushChannel').selectOption('wechat-personal');
  await click('wechat');
  await desktop.locator('.uu-setup-overlay').waitFor();
  assert.equal(await desktop.evaluate(() => window.__CLOWDER_UU_SETUP__.getState().step), 3);
  await desktop.getByRole('button', { name: '返回网易 UU 设置' }).click();
  await input('autoRotateMode').waitFor();
  await click('back');
  await checkAccessOptions(false);
  await desktop.getByText('选择接入方式', { exact: true }).waitFor();
  assert.equal(await desktop.locator('[data-do=back]').isVisible(), false);
  // Exercise the two HTTPS installation paths without contacting a provider.
  for (const [platform, locale] of [
    ['iPhone', 'zh-CN'],
    ['Android', 'en-US'],
  ]) {
    const page = await browser.newPage({
      locale,
      userAgent: 'Mozilla/5.0 (' + platform + ')',
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(4000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/pair')
        return route.fulfill({
          contentType: 'text/html',
          body: read('runtime/access/public/pair.html').replace('KEY_REQUIRED', 'true'),
        });
      const mime = {
        '/pair.js': 'text/javascript',
        '/access.css': 'text/css',
        '/apple-touch-icon.png': 'image/png',
        '/manifest.webmanifest': 'application/manifest+json',
        '/favicon.svg': 'image/svg+xml',
      }[path];
      if (!mime) return route.abort();
      return route.fulfill({
        contentType: mime,
        body: readFileSync(join(root, 'runtime/access/public', path.slice(1))),
      });
    });
    await page.goto('https://mobile.invalid/pair#private');
    await page.locator('#install').waitFor();
    assert.equal(page.url(), 'https://mobile.invalid/pair');
    assert.ok(await page.locator(platform === 'iPhone' ? '#ios-steps' : '#android-steps').isVisible());
    assert.ok(await page.locator('#redeem').isHidden());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#browser').click();
    assert.ok(await page.locator('#code').isEditable());
    assert.ok(await page.locator('#key').isVisible());
    assert.equal(await page.locator('#key').evaluate((input) => input.required), true);
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    'Chromium: chooser, Cloudflare/SSH setup, LAN pairing, chat, revoke, UU, WeChat and iOS/Android installation guidance passed',
  );
} finally {
  await browser.close();
  await gateway.close();
  rmSync(dir, { recursive: true, force: true });
}
