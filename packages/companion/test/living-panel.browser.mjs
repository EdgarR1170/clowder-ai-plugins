import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createPreviewServer } from '../scripts/preview.mjs';

// livingBody: the Host's body window draws him. The panel page must not draw a second cat, while its menu, chat, settings,
// decisions badge and layout requests keep working; only when he stays away it shows a still of him that calls him again.
let browser;
let origin;
let server;

before(async () => {
  server = createPreviewServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true });
});

after(async () => {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

async function openPanel(cat = 'living') {
  const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${origin}/index.html?cat=${cat}&pending=1&autoTranscript=0&appAssist=0`);
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => {
    window.__requests = [];
    const bridge = window.clowderCompanion;
    const original = bridge.request.bind(bridge);
    bridge.request = command => { window.__requests.push(structuredClone(command)); return original(command); };
  });
  return { page, errors };
}

/** What a person sees of the panel's own cat. */
const panelCat = page => page.evaluate(() => {
  const pet = document.getElementById('pet');
  const box = pet.getBoundingClientRect();
  const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const style = getComputedStyle(pet);
  return {
    cat: pet.dataset.cat,
    shown: style.visibility !== 'hidden' && style.display !== 'none',
    clickable: hit === pet || pet.contains(hit),
    drawn: style.backgroundImage !== 'none',
  };
});

/** The Host's answer to body.menu (a context click on the living cat in the body window). */
const hostOpensMenu = page => page.evaluate(() => window.__previewEmit({ kind: 'view-open', panel: 'menu' }));
const menuLayouts = page => page.evaluate(() => window.__requests.filter(command => command.kind === 'view.layout'
  && command.panel === 'menu').length);

test('a cat who does not come leaves a still of him in his place, which opens the card and calls him again', async () => {
  const { page, errors } = await openPanel('absent');
  try {
    assert.deepEqual(await panelCat(page), { cat: 'waiting', shown: true, clickable: true, drawn: false },
      'his window is opening: no other cat flashes by, and the place already answers');
    await page.waitForFunction(() => document.getElementById('pet').dataset.cat === 'still', undefined, { timeout: 10_000 });
    assert.equal((await panelCat(page)).drawn, true);
    await page.click('#pet');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    await page.click('#menu-recall');
    await page.waitForFunction(() => document.getElementById('pet').dataset.cat === 'living');
    assert.ok((await page.evaluate(() => window.__requests)).some(command => command.kind === 'settings.update'
      && command.field === 'skin' && command.value === 'xianxian-living'), 'the choice the Host opens his window on');
    assert.equal(await page.locator('#menu-recall').isHidden(), true);
    assert.equal((await panelCat(page)).shown, false, 'the still leaves as he comes');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('with him on screen the panel draws no cat, and menu, settings, chat and the badge keep working', async () => {
  const { page, errors } = await openPanel();
  try {
    assert.deepEqual(await panelCat(page), { cat: 'living', shown: false, clickable: false, drawn: false },
      'one cat on screen: the Host\'s body window draws him');
    await hostOpensMenu(page);
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    assert.equal(await page.locator('#menu-recall').isHidden(), true, 'nobody to call');
    await page.click('#menu-settings');
    await page.waitForFunction(() => !document.getElementById('settings').hidden);
    assert.equal(await page.locator('#settings').getByText('外观').count(), 0, 'he has one look');
    assert.equal(await page.locator('#settings-size').isVisible(), true, 'his size is on the first page');
    await page.click('#settings-back');
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    await page.locator('#menu [data-action="write"]:visible').click();
    await page.waitForFunction(() => !document.getElementById('chat').hidden && !document.getElementById('compose').hidden);
    await page.fill('#message', '活猫在桌面上');
    assert.equal(await page.locator('#message').inputValue(), '活猫在桌面上', 'chat is usable');
    const layouts = (await page.evaluate(() => window.__requests)).filter(command => command.kind === 'view.layout').map(command => command.panel);
    assert.ok(layouts.includes('menu') && layouts.includes('chat'), `panels still ask the Host for their layout: ${layouts.join(', ')}`);

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('chat').hidden);
    const badge = await page.evaluate(() => {
      const node = document.getElementById('pending-badge');
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { visible: !node.hidden && box.width > 0, hit: hit === node || node.contains(hit) };
    });
    assert.deepEqual(badge, { visible: true, hit: true }, 'the pending badge stays visible and clickable without the ball');
    await page.click('#pending-badge');
    await page.waitForFunction(() => !document.getElementById('decisions').hidden);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a context click on the living cat opens the panel\'s own menu where the Host places it, and another panel gives way', async () => {
  const { page, errors } = await openPanel();
  try {
    await hostOpensMenu(page);
    await page.click('#menu-settings');
    await page.waitForFunction(() => !document.getElementById('settings').hidden);
    await page.evaluate(() => {
      // the Host places the menu beside the body's last anchor (placePanelForBody), not where the panel would put it
      const bridge = window.clowderCompanion;
      const request = bridge.request.bind(bridge);
      bridge.request = async command => {
        const reply = await request(command);
        return command.kind === 'view.layout' && command.panel === 'menu'
          ? { ...reply, panel: { ...reply.panel, x: 40, y: 24 } } : reply;
      };
      window.__requests = [];
    });
    assert.equal(await page.locator('#settings').isVisible(), true, 'settings is still open when the cat is right-clicked');

    await hostOpensMenu(page);
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    assert.equal(await page.locator('#settings').isHidden(), true, 'the open panel gives way to the menu, as for a context click');
    assert.equal(await menuLayouts(page), 1, 'the menu asks the Host for its layout through the ordinary view.layout path');
    assert.deepEqual(await page.evaluate(() => {
      const menu = document.getElementById('menu');
      return { left: menu.style.left, top: menu.style.top };
    }), { left: '40px', top: '24px' }, 'the menu stands where the Host placed it, beside the cat');

    await hostOpensMenu(page);
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#menu').isVisible(), true, 'a second context click keeps the menu open, it does not toggle');

    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.getElementById('menu').hidden);
    await hostOpensMenu(page);
    await page.waitForFunction(() => !document.getElementById('menu').hidden);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

// F336 名片逗宪宪 (the owner 12-22: 「以及这里咋没有逗宪宪啊！」). The Host says in its state reply that the living cat on
// screen takes toys (`bodyGift: true`); then the card offers the four toys of his right-click menu, and a click asks the
// Host to hand that toy to his body (`living.gift`), which this window cannot reach itself.
/** Opens the card. `skin` is what the Host says it draws; `bodyGift` whether it says he takes toys. */
async function openCard({ skin, bodyGift, giftReply = { kind: 'ok' } }) {
  const { page, errors } = await openPanel();
  await page.evaluate(({ skin, bodyGift, giftReply }) => {
    const bridge = window.clowderCompanion;
    const request = bridge.request.bind(bridge);
    window.__giftReply = giftReply;
    bridge.request = async command => {
      const reply = await request(command);
      if (command.kind === 'living.gift') return window.__giftReply;
      return command.kind === 'state' ? { ...reply, skin, ...(bodyGift === undefined ? {} : { bodyGift }) } : reply;
    };
  }, { skin, bodyGift, giftReply });
  await page.waitForTimeout(1200);   // the next state refresh carries it
  await page.evaluate(() => window.__previewEmit({ kind: 'view-open', panel: 'menu' }));
  await page.waitForFunction(() => !document.getElementById('menu').hidden);
  return { page, errors };
}
const giftsSent = page => page.evaluate(() => window.__requests.filter(command => command.kind === 'living.gift'));

test('the living cat\'s card offers the four toys of his right-click menu; each goes to the Host and the card folds away', async () => {
  const { page, errors } = await openCard({ skin: 'xianxian-living', bodyGift: true });
  try {
    assert.equal(await page.getByRole('group', { name: '逗宪宪' }).isVisible(), true);
    assert.deepEqual(await page.locator('#menu-gifts button').allTextContents(), ['草稿纸', '纸飞机', '纸团', '纸箱']);
    for (const [name, gift] of [['草稿纸', 'draft'], ['纸飞机', 'plane'], ['纸团', 'ball'], ['纸箱', 'box']]) {
      await page.evaluate(() => { window.__requests = []; });
      await page.getByRole('button', { name, exact: true }).click();
      await page.waitForFunction(() => document.getElementById('menu').hidden);
      assert.deepEqual(await giftsSent(page), [{ kind: 'living.gift', gift }]);
      await hostOpensMenu(page);
      await page.waitForFunction(() => !document.getElementById('menu').hidden);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('a toy he cannot take leaves the card open and says so', async () => {
  const { page, errors } = await openCard({ skin: 'xianxian-living', bodyGift: true, giftReply: { kind: 'error', code: 'unavailable' } });
  try {
    await page.getByRole('button', { name: '纸团', exact: true }).click();
    await page.waitForFunction(() => !document.getElementById('menu-status').hidden);
    assert.equal(await page.locator('#menu-status').textContent(), '没递到他面前，请再点一次');
    await page.waitForTimeout(1500);   // the state refresh each second does not wipe it
    assert.equal(await page.locator('#menu-status').textContent(), '没递到他面前，请再点一次');
    assert.equal(await page.locator('#menu').isVisible(), true);
    await page.waitForFunction(() => !document.getElementById('menu-status').textContent.includes('没递到'));
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('no toys on the card without the Host\'s word or while he is away', async () => {
  for (const host of [
    { skin: 'xianxian-living' },
    { skin: 'xianxian-living', bodyGift: 'true' },
    { skin: 'xianxian-codex', bodyGift: true },
  ]) {
    const { page, errors } = await openCard(host);
    try {
      assert.equal(await page.locator('#menu-gifts').isHidden(), true, JSON.stringify(host));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});
