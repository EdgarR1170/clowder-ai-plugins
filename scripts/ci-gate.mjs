// Every check behind the required "Typecheck + Conformance" status, artifact
// toolchain first. `pnpm gate:ci` runs them all, one after the other.
// Contract CI runs the same steps as lanes on separate machines
// (`pnpm gate:ci --lane <name>`), so this script is the single source of
// truth — local runs and CI cannot drift apart.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

export function loadArtifactToolchainEnv(workflowText) {
  const env = {};
  for (const match of workflowText.matchAll(
    /^  (ARTIFACT_(?:NODE|NPM|ZLIB)_VERSION): '([^']+)'$/gm,
  )) {
    env[match[1]] = match[2];
  }
  for (const name of [
    'ARTIFACT_NODE_VERSION',
    'ARTIFACT_NPM_VERSION',
    'ARTIFACT_ZLIB_VERSION',
  ]) {
    if (typeof env[name] !== 'string' || env[name].length === 0) {
      throw new Error(
        `${name} missing from .github/workflows/contract-ci.yml env; ` +
          'the local gate reads expected toolchain versions only from the workflow',
      );
    }
  }
  return env;
}

const CONNECTORS = [
  '@clowder-ai/connector-telegram',
  '@clowder-ai/connector-dingtalk',
  '@clowder-ai/connector-feishu',
  '@clowder-ai/connector-wecom-agent',
  '@clowder-ai/connector-wecom-bot',
  '@clowder-ai/connector-weixin',
  '@clowder-ai/connector-xiaoyi',
];

function chain(pkg, scripts) {
  return scripts.map((script) => `pnpm --filter ${pkg} ${script}`).join(' && ');
}

const deadlinePreload = "'" + new URL('./test-file-deadline.mjs', import.meta.url).href.replaceAll("'", "'\\''") + "'";

// One machine of Contract CI each. Together they run every step; the time a PR
// waits is the slowest lane, so a new step belongs where there is room.
// A lane starts from a clean checkout: it runs the SETUP steps, then `prepare`,
// which makes what its steps read but, in the full gate, find already built.
const GENOFFICE_RENDERER = 'pnpm --filter @clowder-ai/genoffice-docx build:renderer';
export const LANES = {
  contract: {},
  'plugins-1': {},
  'plugins-2': {},
  mobile: {},
  collective: {},
  inventory: { prepare: `pnpm --filter './packages/*' build && ${GENOFFICE_RENDERER}` },
  'fresh-consumer': {},
  catalog: { prepare: "pnpm --filter './packages/agent-*' --filter @clowder-ai/feishu-meeting-intake build" },
  pack: { prepare: GENOFFICE_RENDERER },
};

const SETUP = 'setup';

/** The steps one lane runs, in the order of the full gate. */
export function laneSteps(lane) {
  if (!Object.hasOwn(LANES, lane)) {
    throw new Error(`unknown lane "${lane}"; lanes: ${Object.keys(LANES).join(', ')}`);
  }
  const steps = buildGateSteps();
  const { prepare } = LANES[lane];
  return [
    ...steps.filter((step) => step.lane === SETUP),
    ...(prepare ? [{ name: 'Build what this lane reads', command: prepare, lane }] : []),
    ...steps.filter((step) => step.lane === lane),
  ];
}

export function buildGateSteps() {
  return [
    {
      name: 'Verify artifact toolchain',
      lane: SETUP,
      command: 'node packages/plugin-contract/scripts/verify-artifact-toolchain.mjs',
      env: 'artifact-toolchain',
    },
    { name: 'Install dependencies', lane: SETUP, command: 'pnpm install --frozen-lockfile' },
    {
      name: 'Generated contract freshness',
      lane: 'contract',
      command: 'pnpm --filter @clowder-ai/plugin-contract generate:check',
    },
    { name: 'Typecheck', lane: 'contract', command: 'pnpm --filter @clowder-ai/plugin-contract typecheck' },
    {
      // The artifact-consistency test packs packages/plugin-contract and
      // compares it against the published pin, so the contract build must
      // complete before any test step: a clean checkout has no dist yet and
      // packing the unbuilt package would produce bytes that can never match
      // the pin.
      name: 'Build',
      lane: SETUP,
      command: 'pnpm --filter @clowder-ai/plugin-contract build',
    },
    { name: 'Unit tests', lane: 'contract', command: 'pnpm --filter @clowder-ai/plugin-contract test' },
    { name: 'SDK typecheck', lane: 'contract', command: 'pnpm --filter @clowder-ai/plugin-sdk typecheck' },
    { name: 'SDK unit tests', lane: 'contract', command: 'pnpm --filter @clowder-ai/plugin-sdk test' },
    { name: 'SDK build', lane: SETUP, command: 'pnpm --filter @clowder-ai/plugin-sdk build' },
    { name: 'Memory plugin gates', lane: 'inventory', command: chain('@clowder-ai/memory-plugin', ['test', 'typecheck']) },
    { name: 'Superagent package gates', lane: 'plugins-2', command: chain('@clowder-ai/superagent', ['typecheck', 'test', 'build']) },
    {
      name: 'Agent adapter packages',
      lane: 'plugins-1',
      command: "pnpm --filter './packages/agent-*' test && node --test scripts/agent-adapter-packages.test.mjs",
    },
    { name: 'Feedback package', lane: 'plugins-1', command: chain('@clowder-ai/feedback', ['typecheck', 'build', 'test', 'lint']) },
    { name: 'Quick phrases package', lane: 'plugins-1', command: chain('@clowder-ai/quick-phrases', ['typecheck', 'build', 'test']) },
    { name: 'RSI Lab Portal package', lane: 'plugins-2', command: chain('@clowder-ai/rsi-lab-portal', ['typecheck', 'lint', 'build', 'test']) },
    { name: 'PaaS campaign package', lane: 'plugins-1', command: chain('@clowder-ai/paas-easter-egg', ['typecheck', 'build', 'test']) },
    { name: 'Storage Governance package', lane: 'plugins-1', command: chain('@clowder-ai/storage-governance', ['typecheck', 'build', 'test']) },
    { name: 'Usage Lens package', lane: 'plugins-1', command: chain('@clowder-ai/usage-lens', ['typecheck', 'build', 'test']) },
    { name: 'Cat friends package', lane: 'plugins-1', command: chain('@clowder-ai/cat-friends', ['typecheck', 'build', 'test']) },
    { name: 'Mobile gateway package', lane: 'mobile', command: chain('@clowder-ai/mobile-gateway', ['typecheck', 'build', 'test']) },
    {
      name: 'Music module and installed native entrypoint',
      lane: 'plugins-1',
      command: chain('@clowder-ai/music-generation', ['build', 'typecheck', 'test', 'test:installed']),
    },
    {
      name: 'Connector package gates',
      lane: 'contract',
      command:
        'set -e; for package in ' +
        CONNECTORS.join(' ') +
        '; do pnpm --filter "$package" typecheck; NODE_OPTIONS="${NODE_OPTIONS:-} --import="' +
        deadlinePreload +
        ' pnpm --filter "$package" test; pnpm --filter "$package" build; done',
    },
    {
      name: 'Enterprise workflow package gates',
      lane: 'plugins-1',
      command: chain('@clowder-ai/enterprise-workflow', ['typecheck', 'test', 'lint', 'build']),
    },
    { name: 'Dot plugin gates', lane: 'plugins-2', command: chain('@clowder-ai/chatgpt-dot', ['typecheck', 'test', 'lint', 'build']) },
    { name: 'Connector command entrypoint parity', lane: 'contract', command: 'node --import tsx --test scripts/connector-command-entrypoints.test.mjs' },
    { name: 'Script test coverage', lane: 'contract', command: 'node scripts/assert-script-tests-covered.mjs' },
    { name: 'Script-only unit tests', lane: 'contract', command: 'pnpm test:scripts' },
    {
      name: 'Desktop window packed consumer',
      lane: 'pack',
      command: 'node --test scripts/desktop-window-consumer.test.mjs',
    },
    {
      name: 'Companion package consumer',
      lane: 'plugins-2',
      command: chain('@clowder-ai/companion', ['build', 'test', 'lint']),
    },
    {
      name: 'Personal Chrome companion gates',
      lane: 'plugins-2',
      command: chain('@clowder-ai/personal-chrome-companion', ['typecheck', 'test', 'lint', 'build']),
    },
    {
      name: 'Feishu intake gates',
      lane: 'plugins-2',
      command: chain('@clowder-ai/feishu-meeting-intake', ['typecheck', 'test', 'lint', 'build']),
    },
    {
      name: 'Feishu packed installed journey',
      lane: 'plugins-2',
      command: 'node --test packages/feishu-meeting-intake/test/installed-directory.test.mjs',
    },
    {
      name: 'Tripo standalone package and locked consumer',
      lane: 'plugins-2',
      command: chain('@clowder-ai/tripo-studio', ['build', 'test', 'lint']) + ' && pnpm --filter @clowder-ai/companion exec playwright install chromium && node packages/tripo-studio/test/workspace.browser.mjs && node packages/tripo-studio/test/authorization.browser.mjs',
    },
    {
      name: 'Video analysis gates',
      lane: 'plugins-2',
      command: chain('@clowder-ai/video-analysis', ['typecheck', 'test', 'lint', 'build']),
    },
    {
      name: 'Video generation gates',
      lane: 'plugins-2',
      command: chain('@clowder-ai/video-generation', ['typecheck', 'test', 'lint', 'build']),
    },
    {
      name: 'Weixin MP gates',
      lane: 'plugins-2',
      command: chain('@clowder-ai/weixin-mp', ['typecheck', 'test', 'lint', 'build']),
    },
    {
      name: 'WeChat visible reader gates',
      lane: 'plugins-2',
      command: chain('@clowder-ai/wechat-visible-reader', ['typecheck', 'test', 'lint', 'build']),
    },
    {
      name: 'GenOffice typecheck and tests',
      lane: 'plugins-2',
      command: chain('@clowder-ai/genoffice-docx', ['typecheck', 'test']),
    },
    {
      name: 'GitHub operations gates',
      lane: 'plugins-1',
      command: chain('@clowder-ai/github-operations', ['typecheck', 'build', 'test', 'lint']),
    },
    {
      name: 'Xiangqi package gates',
      lane: 'plugins-1',
      command: chain('@clowder-ai/xiangqi', ['test', 'lint', 'build']),
    },
    {
      name: 'Loopback fixture gates',
      lane: 'fresh-consumer',
      command: chain('@clowder-ai/loopback-fixture-plugin', ['typecheck', 'test', 'lint', 'build']),
    },
    { name: 'Conformance runner', lane: 'contract', command: 'pnpm --filter @clowder-ai/plugin-contract conformance' },
    { name: 'Git guards', lane: 'contract', command: 'pnpm test:guards' },
    { name: 'Fresh consumer install', lane: 'fresh-consumer', command: 'pnpm test:fresh-consumer' },
    {
      name: 'Collective connector gates',
      lane: 'collective',
      command: chain('@clowder-ai/collective-connector', ['build', 'typecheck', 'test', 'test:source', 'test:installed']),
    },
    {
      name: 'Package inventory',
      lane: 'inventory',
      command: "pnpm --filter './packages/agent-*' build && pnpm test:package-inventory",
    },
    { name: 'Live catalog availability', lane: 'contract', command: 'pnpm catalog:live-check' },
    { name: 'Machine catalog', lane: 'catalog', command: 'pnpm catalog:check' },
    { name: 'Immutable registry compatibility', lane: 'catalog', command: 'pnpm registry:check' },
    { name: 'Pack gate (prepack must pass with lifecycle scripts)', lane: 'pack', command: 'pnpm pack:gate' },
  ];
}

function main() {
  const workflowText = readFileSync(
    new URL('../.github/workflows/contract-ci.yml', import.meta.url),
    'utf8',
  );
  const artifactEnv = loadArtifactToolchainEnv(workflowText);
  const { lane } = parseArgs({ options: { lane: { type: 'string' } } }).values;
  const steps = lane === undefined ? buildGateSteps() : laneSteps(lane);
  const tag = lane === undefined ? '[gate:ci]' : `[gate:ci ${lane}]`;
  const startedAt = Date.now();

  for (const [index, step] of steps.entries()) {
    const label = `${tag} ${index + 1}/${steps.length} ${step.name}`;
    process.stdout.write(`${label}\n`);
    const result = spawnSync(step.command, [], {
      cwd: repoRoot,
      shell: true,
      stdio: 'inherit',
      env:
        step.env === 'artifact-toolchain'
          ? { ...process.env, ...artifactEnv }
          : process.env,
    });
    const status = result.status ?? 1;
    if (status !== 0) {
      process.stderr.write(`${label} FAILED (exit ${status})\n`);
      process.exit(status);
    }
  }

  process.stdout.write(
    `${tag} all ${steps.length} steps passed in ${Math.round((Date.now() - startedAt) / 1000)}s\n`,
  );
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main();
}
