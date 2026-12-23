import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const hooks = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.githooks');
const ZERO = '0'.repeat(40);

// Keep the developer's own git configuration out of the fixtures, and give
// the fixture commits an identity that does not depend on the machine.
const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'guard-test',
  GIT_AUTHOR_EMAIL: 'guard-test@example.invalid',
  GIT_COMMITTER_NAME: 'guard-test',
  GIT_COMMITTER_EMAIL: 'guard-test@example.invalid',
};

// Made-up entries: the real list is kept outside the repository. Entry
// "Alice Example" is on list line 3 and "李四" on list line 4.
const LIST = ['# comments and blank lines are ignored', '', '  Alice Example  ', '李四', ''].join('\n');
const ENTRIES = [/alice example/i, /李四/u];

function assertNoEntryShown(stderr) {
  for (const entry of ENTRIES) assert.doesNotMatch(stderr, entry);
}

function makeRepo(t, { list = LIST } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-guard-names-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, 'repo');
  fs.mkdirSync(cwd);
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), text);
  };
  const hook = (name, args, input) => {
    const result = spawnSync('bash', [path.join(hooks, name), ...args], { cwd, env: gitEnv, input, encoding: 'utf8' });
    return { status: result.status, stderr: result.stderr };
  };
  git('init', '--quiet', '--initial-branch', 'feat');
  write('README.md', 'fixture\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'initial');
  git('config', 'clowder.guard.pushRepo', 'github.com/alice/plugins');
  const listPath = path.join(root, 'private-names.txt');
  if (list !== null) {
    fs.writeFileSync(listPath, list);
    git('config', 'clowder.guard.privateNamesFile', listPath);
  }
  return {
    git,
    write,
    commit(message) {
      git('add', '-A');
      git('commit', '--quiet', '--no-verify', '-m', message);
      return git('rev-parse', 'HEAD');
    },
    preCommit: () => hook('pre-commit', [], ''),
    prePush: (lines, url = 'https://github.com/alice/plugins.git') => hook('pre-push', ['origin', url], `${lines.join('\n')}\n`),
  };
}

test('without a list the commit goes through and says NOT CHECKED, never clean', t => {
  const repo = makeRepo(t, { list: null });
  repo.write('notes.md', 'Alice Example\n');
  repo.git('add', '-A');
  const result = repo.preCommit();
  assert.equal(result.status, 0);
  assert.match(result.stderr, /NOT CHECKED: this clone has no list/);
  assert.doesNotMatch(result.stderr, /clean/);
});

test('a configured list that cannot be read, or has no entries, is NOT CHECKED rather than clean', t => {
  const repo = makeRepo(t);
  repo.write('notes.md', 'Alice Example\n');
  repo.git('add', '-A');
  repo.git('config', 'clowder.guard.privateNamesFile', path.join(os.tmpdir(), 'no-such-dir', 'private-names.txt'));
  const missing = repo.preCommit();
  assert.equal(missing.status, 0);
  assert.match(missing.stderr, /NOT CHECKED: cannot read the configured list/);

  const emptyList = makeRepo(t, { list: '# only a comment\n\n' });
  emptyList.write('notes.md', 'Alice Example\n');
  emptyList.git('add', '-A');
  const empty = emptyList.preCommit();
  assert.equal(empty.status, 0);
  assert.match(empty.stderr, /NOT CHECKED: .* has no entries/);
  assert.doesNotMatch(empty.stderr, /clean/);
});

test('a commit adding a listed name is refused, in any letter case, showing only where and which list line', t => {
  const repo = makeRepo(t);
  repo.write('notes.md', 'line one\nReviewed by ALICE example\n交给李四验收\n');
  repo.git('add', '-A');
  const result = repo.preCommit();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /notes\.md:2: list line 3\n/);
  assert.match(result.stderr, /notes\.md:3: list line 4\n/);
  assert.match(result.stderr, /git commit --no-verify/);
  assertNoEntryShown(result.stderr);
});

test('a new file whose path carries a listed name is refused, the name masked, even when the file is empty', t => {
  const repo = makeRepo(t);
  repo.write('docs/李四-notes.md', 'nothing private inside\n');
  repo.write('docs/alice example.txt', '');
  repo.git('add', '-A');
  const result = repo.preCommit();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /file path docs\/\*{6}-notes\.md: list line 4/);
  assert.match(result.stderr, /file path docs\/\*{13}\.txt: list line 3/);
  assertNoEntryShown(result.stderr);
});

test('removing a name, deleting such a file or renaming it to a clean path is never refused', t => {
  const repo = makeRepo(t);
  repo.write('notes.md', 'keep\nAlice Example\n');
  repo.write('docs/李四.md', 'ok\n');
  repo.write('docs/李四-old.md', 'ok too\n');
  repo.commit('fixture with names');
  repo.write('notes.md', 'keep\n');
  repo.git('rm', '--quiet', 'docs/李四.md');
  repo.git('mv', 'docs/李四-old.md', 'docs/owner.md');
  repo.git('add', '-A');
  const result = repo.preCommit();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /pre-commit: private-name check clean\./);
});

test('a push is refused for a name added by any commit it publishes, even when a later commit removes it', t => {
  const repo = makeRepo(t);
  repo.write('notes.md', 'Alice Example\n');
  const adds = repo.commit('add notes');
  repo.write('notes.md', 'the owner\n');
  const removes = repo.commit('use the role instead');
  const result = repo.prePush([`refs/heads/feat ${removes} refs/heads/feat ${ZERO}`]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`commit ${adds.slice(0, 12)} notes\\.md:1: list line 3`));
  assert.match(result.stderr, /rewrite the commits that add them/);
  assertNoEntryShown(result.stderr);
});

test('a push is refused for a name in a commit message', t => {
  const repo = makeRepo(t);
  repo.write('notes.md', 'ok\n');
  const sha = repo.commit('fix(notes): tidy\n\nAs 李四 asked.');
  const result = repo.prePush([`refs/heads/feat ${sha} refs/heads/feat ${ZERO}`]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`commit ${sha.slice(0, 12)} message line 3: list line 4`));
  assertNoEntryShown(result.stderr);
});

test('commits already on a remote-tracking ref are published already and not checked again', t => {
  const repo = makeRepo(t);
  repo.write('notes.md', 'Alice Example\n');
  const published = repo.commit('older work');
  repo.git('update-ref', 'refs/remotes/origin/feat', published);
  repo.write('other.md', 'clean\n');
  const fresh = repo.commit('new work');
  const result = repo.prePush([`refs/heads/feat ${fresh} refs/heads/feat ${published}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /pre-push: private-name check clean\./);
});

test('deleting a remote branch publishes nothing and is not checked', t => {
  const repo = makeRepo(t);
  const head = repo.git('rev-parse', 'HEAD');
  const result = repo.prePush([`(delete) ${ZERO} refs/heads/old ${head}`]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
});

test('a push to the wrong destination is refused before anything is read', t => {
  const repo = makeRepo(t);
  repo.write('notes.md', 'Alice Example\n');
  const sha = repo.commit('add notes');
  const result = repo.prePush([`refs/heads/feat ${sha} refs/heads/feat ${ZERO}`], 'https://github.com/zts212653/clowder-ai-plugins.git');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pre-push: refusing to push to 'origin'/);
  assert.doesNotMatch(result.stderr, /private/);
});
