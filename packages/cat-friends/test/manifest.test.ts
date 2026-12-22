import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { validateManifest } from '@clowder-ai/plugin-contract';
import { parse } from 'yaml';
import { createCatFriendsPlugin } from '../src/index.ts';
import { openHome } from './fake-home.ts';

test('the manifest is valid and every declared action has a handler', async () => {
  const manifest = parse(await readFile(new URL('../plugin.yaml', import.meta.url), 'utf8'));
  const checked = validateManifest(manifest);
  assert.ok(checked.valid, JSON.stringify(checked));
  const home = await openHome('', '', '');
  const handlers = new Set([...Object.keys(home.actions), ...Object.keys(home.settings)]);
  const declared = [...JSON.stringify(manifest).matchAll(/"method":"([^"]+)"/g)].map((m) => m[1] ?? '');
  assert.deepEqual([...new Set(declared)].sort(), [...handlers].sort());
  assert.ok(createCatFriendsPlugin().create());
  assert.match((await home.actions['catFriends.list']({})).problem ?? '', /先填好/);
});
