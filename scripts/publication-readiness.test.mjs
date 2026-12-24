import assert from 'node:assert/strict';
import test from 'node:test';
import { assertPublicationReadiness, assertVersionRepositories } from './publication-readiness.mjs';

const directory = 'packages/example';
const manifest = { name: '@clowder-ai/example', version: '0.1.0-alpha.1' };
const record = { directory, packageName: manifest.name, owner: 'codex61-sol',
  firstPublication: { version: manifest.version, integrity: 'sha512-exact',
    evidenceRef: 'https://github.com/zts212653/cat-cafe-plugins/actions/runs/123' },
  trustedPublisher: { repository: 'zts212653/cat-cafe-plugins', workflow: 'contract-ci.yml', environment: null,
    permissions: ['createPackage'], evidenceRef: 'https://github.com/zts212653/cat-cafe-plugins/actions/runs/124' },
};
const options = { currentDirectories: [directory], baseDirectories: [], records: [],
  readManifest: async () => manifest, registryIntegrity: async () => 'sha512-exact' };

test('a newly added publisher cannot reach main without first-publication and package-trust evidence', async () => {
  await assert.rejects(assertPublicationReadiness(options), /first publication and package-level trust/u);
  const missingTrust = structuredClone(record); delete missingTrust.trustedPublisher;
  await assert.rejects(assertPublicationReadiness({ ...options, records: [missingTrust] }), /package-level trust/u);
});

test('the exact published bootstrap identity and reviewed workflow trust admit a new package', async () => {
  assert.deepEqual(await assertPublicationReadiness({ ...options, records: [record] }), [directory]);
  await assert.rejects(assertPublicationReadiness({ ...options, records: [record], registryIntegrity: async () => undefined }), /first publication is not verified/u);
  await assert.rejects(assertPublicationReadiness({ ...options, records: [record], registryIntegrity: async () => 'sha512-other' }), /first publication is not verified/u);
});

test('another workflow, environment or package cannot stand in for the required trust', async () => {
  for (const patch of [{ workflow: 'another.yml' }, { environment: 'production' },
    { repository: 'someone/else' }, { permissions: ['manageDistTags'] }]) {
    const changed = structuredClone(record); Object.assign(changed.trustedPublisher, patch);
    await assert.rejects(assertPublicationReadiness({ ...options, records: [changed] }), /Trusted Publisher/u);
  }
  await assert.rejects(assertPublicationReadiness({ ...options, records: [{ ...record, packageName: '@clowder-ai/other' }] }), /package identity/u);
});

test('a new public package needs readiness even when the publisher step was forgotten', async () => {
  await assert.rejects(assertPublicationReadiness({ ...options, currentDirectories: [], newPublicDirectories: [directory] }), /before merge/u);
});

test('existing publications do not demand fresh account authorization', async () => {
  assert.deepEqual(await assertPublicationReadiness({ ...options, baseDirectories: [directory] }), []);
  assert.deepEqual(await assertPublicationReadiness({ ...options, currentDirectories: [] }), []);
});

test('a first publication recorded before the repository was renamed stays valid evidence', async () => {
  const earlier = structuredClone(record);
  earlier.firstPublication.evidenceRef = 'https://github.com/zts212653/clowder-ai-plugins/actions/runs/123';
  assert.deepEqual(await assertPublicationReadiness({ ...options, records: [earlier] }), [directory]);
  const formerTrust = structuredClone(record);
  formerTrust.trustedPublisher.repository = 'zts212653/clowder-ai-plugins';
  await assert.rejects(assertPublicationReadiness({ ...options, records: [formerTrust] }), /Trusted Publisher repository/u);
});

test('a version bump has to carry the current repository; unchanged versions are left alone', async () => {
  const former = { ...manifest, repository: { url: 'https://github.com/zts212653/clowder-ai-plugins.git' } };
  const check = (next, base) => assertVersionRepositories({ directories: [directory],
    readManifest: async () => next, readBaseManifest: async () => base });
  assert.deepEqual(await check(former, former), []);
  await assert.rejects(check({ ...former, version: '0.1.0-alpha.2' }, former), /cat-cafe-plugins\.git/u);
  await assert.rejects(check(former, undefined), /cat-cafe-plugins\.git/u);
  const moved = { ...former, version: '0.1.0-alpha.2', repository: { url: 'https://github.com/zts212653/cat-cafe-plugins.git' } };
  assert.deepEqual(await check(moved, former), [directory]);
});
