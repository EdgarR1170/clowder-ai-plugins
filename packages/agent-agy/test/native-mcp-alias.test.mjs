import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { streamAgyAcpTurn } from '../src/acp-turn.mjs';
import {
  AGY_MCP_MAX_SERVER_ALIAS_LENGTH,
  evaluateAgyMcpToolNameBudget,
  formatAgyMcpDiagnostic,
  formatAgyMcpServerAlias,
  projectAgyAcpMcpServers,
  restoreAgyAcpMcpFrame,
} from '../src/native-mcp-alias.mjs';

test('59/60 combined length boundary and 9-char suffix margin', () => {
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(39), 't'.repeat(20)).ok, true);
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(39), 't'.repeat(21)).ok, false);
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(37), 't'.repeat(22)).ok, true);
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(37), 't'.repeat(23)).ok, false);
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(17), 't'.repeat(42)).ok, true);
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(17), 't'.repeat(43)).ok, false);
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(17), 't'.repeat(33)).safeWithSuffix, true);
  assert.equal(evaluateAgyMcpToolNameBudget('s'.repeat(17), 't'.repeat(34)).safeWithSuffix, false);
});

test('projects plugin and long server names deterministically regardless of input order', () => {
  const ensemble = 'plugin__official_ensemble__ensemble_mcp';
  const longCustom = 'external_custom_mcp_server_name_exceeding_39_chars';
  const shortCustom = 'github';
  const input = [
    { name: ensemble, command: 'node', args: ['a'], env: [], hostSource: 'plugin' },
    { name: longCustom, command: 'node', args: ['b'], env: [] },
    { name: shortCustom, command: 'node', args: ['c'], env: [] },
  ];
  const forward = projectAgyAcpMcpServers(input);
  const reverse = projectAgyAcpMcpServers([...input].reverse());

  const ensembleAlias = formatAgyMcpServerAlias(ensemble);
  const longAlias = formatAgyMcpServerAlias(longCustom);
  assert.ok(ensembleAlias.length <= AGY_MCP_MAX_SERVER_ALIAS_LENGTH);
  assert.ok(longAlias.length <= AGY_MCP_MAX_SERVER_ALIAS_LENGTH);
  assert.equal(forward.canonicalToAlias.get(ensemble), ensembleAlias);
  assert.equal(forward.canonicalToAlias.get(longCustom), longAlias);
  assert.equal(forward.canonicalToAlias.get(shortCustom), shortCustom);
  assert.deepEqual([...forward.canonicalToAlias.entries()].sort(), [...reverse.canonicalToAlias.entries()].sort());
  assert.equal(forward.aliasToCanonical.get(ensembleAlias), ensemble);
  assert.equal(forward.aliasToCanonical.get(longAlias), longCustom);
  assert.equal(forward.diagnostics.length, 0);
});

test('handles duplicate canonical names by priority regardless of order, rejects ambiguous same-rank duplicates, and resolves alias collisions', () => {
  const ensemble = 'plugin__official_ensemble__ensemble_mcp';
  const ensembleAlias = formatAgyMcpServerAlias(ensemble);

  // P1-1: plugin server must beat plain server with the same canonical name in either order.
  const pluginEntry = { name: ensemble, command: 'A', args: ['plugin'], env: [], hostSource: 'plugin' };
  const plainEntry = { name: ensemble, command: 'B', args: ['plain'], env: [] };
  const collisionEntry = { name: ensembleAlias, command: 'C', args: ['literal-collision'], env: [] };
  for (const input of [
    [pluginEntry, plainEntry, collisionEntry],
    [collisionEntry, plainEntry, pluginEntry],
  ]) {
    const projected = projectAgyAcpMcpServers(input);
    assert.equal(projected.servers.length, 2);
    const kept = projected.servers.find((s) => s.name === ensembleAlias);
    assert.equal(kept.command, 'A');
    assert.equal(projected.canonicalToAlias.get(ensemble), ensembleAlias);
    assert.notEqual(projected.canonicalToAlias.get(ensembleAlias), ensembleAlias);
    assert.ok(projected.canonicalToAlias.get(ensembleAlias).length <= AGY_MCP_MAX_SERVER_ALIAS_LENGTH);
    assert.deepEqual(projected.diagnostics.map((d) => d.code).sort(), ['alias_collision_resolved', 'duplicate_server_shadowed']);
  }

  // Same-rank identical config deduplicates with diagnostic.
  const identical = projectAgyAcpMcpServers([pluginEntry, { ...pluginEntry }]);
  assert.equal(identical.servers.length, 1);
  assert.deepEqual(identical.diagnostics.map((d) => d.code), ['duplicate_server']);

  // Same-rank conflicting config fails closed instead of silently picking one instance.
  assert.throws(
    () => projectAgyAcpMcpServers([pluginEntry, { ...pluginEntry, command: 'B' }]),
    /Ambiguous duplicate/,
  );
  assert.throws(
    () => projectAgyAcpMcpServers([plainEntry, { ...plainEntry, command: 'D' }]),
    /Ambiguous duplicate/,
  );

  const forced = projectAgyAcpMcpServers(
    [
      { name: 'plugin__one__alpha', command: 'node', args: ['1'], env: [], hostSource: 'plugin' },
      { name: 'plugin__two__beta', command: 'node', args: ['2'], env: [], hostSource: 'plugin' },
    ],
    { formatAlias: (_name, attempt) => (attempt === 0 ? 'p_same_0123456789' : `p_same_0123456${attempt}`) },
  );
  assert.equal(forced.servers.length, 2);
  assert.equal(new Set(forced.servers.map((s) => s.name)).size, 2);
  assert.ok(forced.servers.every((s) => s.name.length <= AGY_MCP_MAX_SERVER_ALIAS_LENGTH));
  assert.equal(forced.diagnostics.length, 1);
  assert.equal(forced.diagnostics[0].code, 'alias_collision_resolved');
});

test('fails closed on invalid/unprojectable server names', () => {
  for (const bad of ['', 'bad/name', 'bad\\name', 'bad..name', 'bad\nname', undefined]) {
    assert.throws(() => projectAgyAcpMcpServers([{ name: bad, command: 'node', args: [], env: [] }]));
  }
});

test('restoreAgyAcpMcpFrame restores exact active aliases and leaves suffixed or unknown servers untouched', () => {
  const canonical = 'plugin__official_ensemble__ensemble_mcp';
  const alias = formatAgyMcpServerAlias(canonical);
  const map = new Map([[alias, canonical]]);
  const makeFrame = (server) => ({
    kind: 'update',
    update: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'c1', _meta: { mcp: { server, tool: 'create_plan' } } } },
  });
  assert.equal(restoreAgyAcpMcpFrame(makeFrame(alias), map).update.update._meta.mcp.server, canonical);
  assert.equal(restoreAgyAcpMcpFrame(makeFrame(`${alias}_12345678`), map).update.update._meta.mcp.server, `${alias}_12345678`);
  assert.equal(restoreAgyAcpMcpFrame(makeFrame('foreign'), map).update.update._meta.mcp.server, 'foreign');
});

test('streamAgyAcpTurn emits canonical mcp:<server>/<tool> for tool_call, first-seen tool_call_update, and surfaces diagnostics', async () => {
  const canonical = 'plugin__official_ensemble__ensemble_mcp';
  const alias = formatAgyMcpServerAlias(canonical);
  const map = new Map([[alias, canonical]]);
  const rawFrames = [
    { kind: 'diagnostic', detail: formatAgyMcpDiagnostic({ code: 'alias_collision_resolved', canonicalName: canonical, projectedName: alias }) },
    restoreAgyAcpMcpFrame({
      kind: 'update',
      update: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'call', _meta: { mcp: { server: alias, tool: 'create_plan' } } } },
    }, map),
    restoreAgyAcpMcpFrame({
      kind: 'update',
      update: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'c2', title: `mcp_${alias}_create_plan`, _meta: { mcp: { server: alias, tool: 'create_plan' } } } },
    }, map),
    restoreAgyAcpMcpFrame({
      kind: 'update',
      update: { sessionId: 's1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'c3', title: 'call', status: 'completed', _meta: { mcp: { server: alias, tool: 'submit_review' } } } },
    }, map),
    restoreAgyAcpMcpFrame({
      kind: 'update',
      update: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'c4', title: `mcp_${alias}_unmapped`, _meta: { mcp: { server: `${alias}_12345678`, tool: 'create_plan' } } } },
    }, map),
    { kind: 'update', update: { sessionId: 's1', update: { sessionUpdate: 'tool_call', toolCallId: 'c5', title: `plain text mentioning ${alias}` } } },
    { kind: 'update', update: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } },
    { kind: 'terminal', finalResponse: true, stopReason: 'end_turn' },
  ];
  const acp = { async *prompt() { for (const f of rawFrames) yield f; } };
  const events = await Array.fromAsync(streamAgyAcpTurn(acp, { sessionId: 'h1', prompt: 'hi' }, 's1', AbortSignal.timeout(5_000)));
  const statusEvents = events.filter((e) => e.type === 'status');
  assert.equal(statusEvents.length, 1);
  assert.match(statusEvents[0].detail, /别名冲突已消解/);
  const toolCalls = events.filter((e) => e.type === 'tool_call').map(({ callId, name }) => ({ callId, name }));
  assert.deepEqual(toolCalls, [
    { callId: 'c1', name: `mcp:${canonical}/create_plan` },
    { callId: 'c2', name: `mcp:${canonical}/create_plan` },
    { callId: 'c3', name: `mcp:${canonical}/submit_review` },
    { callId: 'c4', name: `mcp:${alias}_12345678/create_plan` },
    { callId: 'c5', name: `plain text mentioning ${alias}` },
  ]);
  assert.equal(events.at(-1).outcome, 'completed');
});

test('native-acp-helper projects long MCP names, enforces exact alias permission checks, and restores canonical frame identity', { timeout: 15_000 }, async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'agy-acp-mcp-alias-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  const profileHome = join(root, 'profile');
  await mkdir(workspace, { recursive: true, mode: 0o700 });
  await mkdir(profileHome, { recursive: true, mode: 0o700 });
  const canonical = 'plugin__official_ensemble__ensemble_mcp';
  const alias = formatAgyMcpServerAlias(canonical);
  const filteredHttp = 'plugin__filtered_http__http_mcp_server_name';
  const filteredAlias = formatAgyMcpServerAlias(filteredHttp);
  const fixture = join(root, 'acp-fixture.mjs');
  await writeFile(fixture, [
    'import { createInterface } from "node:readline";',
    'const pending = new Map();',
    'let seq = 0;',
    'const ask = (id, server, tool) => new Promise((resolve) => {',
    '  pending.set(id, resolve);',
    '  console.log(JSON.stringify({ jsonrpc:"2.0", id, method:"session/request_permission", params:{ sessionId:"s-alias", options:[{ kind:"allow_once", optionId:"allow" }], toolCall:{ toolCallId:"tc-"+id, title:tool, rawInput:{ ok:true }, _meta:{ mcp:{ server, tool } } } } }));',
    '});',
    'const rl = createInterface(process.stdin);',
    'rl.on("line", async (line) => {',
    '  const frame = JSON.parse(line);',
    '  if (frame.id && pending.has(frame.id)) { pending.get(frame.id)(frame.result?.outcome?.outcome); pending.delete(frame.id); return; }',
    '  if (frame.method === "initialize") console.log(JSON.stringify({ jsonrpc:"2.0", id:frame.id, result:{ agentCapabilities:{ mcpCapabilities:{ http:false }, _meta:{ antigravity:{ systemPrompt:{ append:true } } } } } }));',
    '  if (frame.method === "session/new") {',
    `    const names = frame.params.mcpServers.map((s) => s.name);`,
    `    if (names.length !== 1 || names[0] !== ${JSON.stringify(alias)}) process.exit(10);`,
    '    console.log(JSON.stringify({ jsonrpc:"2.0", id:frame.id, result:{ sessionId:"s-alias", models:{ currentModelId:"m1" } } }));',
    '  }',
    '  if (frame.method === "session/prompt") {',
    `    const allowedAlias = await ask(++seq, ${JSON.stringify(alias)}, "t21__________________");`,
    `    const deniedOld = await ask(++seq, ${JSON.stringify(canonical)}, "t21__________________");`,
    `    const deniedSuffix = await ask(++seq, ${JSON.stringify(alias + '_12345678')}, "t21__________________");`,
    `    const deniedFiltered = await ask(++seq, ${JSON.stringify(filteredAlias)}, "t21__________________");`,
    `    console.log(JSON.stringify({ jsonrpc:"2.0", method:"session/update", params:{ sessionId:"s-alias", update:{ sessionUpdate:"tool_call", toolCallId:"tc-emit", title:"call", _meta:{ mcp:{ server:${JSON.stringify(alias)}, tool:"t21__________________" } } } } }));`,
    '    console.log(JSON.stringify({ jsonrpc:"2.0", method:"session/update", params:{ sessionId:"s-alias", update:{ sessionUpdate:"agent_message_chunk", content:{ type:"text", text:JSON.stringify({ allowedAlias, deniedOld, deniedSuffix, deniedFiltered }) } } } }));',
    '    console.log(JSON.stringify({ jsonrpc:"2.0", id:frame.id, result:{ stopReason:"end_turn" } }));',
    '  }',
    '});',
  ].join('\n'));

  const inputPath = join(root, 'input.json');
  await writeFile(inputPath, JSON.stringify({
    profileHome, workspace, runHome: root, hostHome: root, hostRuntimeRoot: root, skillMounts: [],
    command: process.execPath, args: [fixture], role: 'tester', model: 'm1', instructions: '# L0',
    effectGuard: fixture, readOnly: false,
    acpMcpServers: [
      { name: canonical, command: 'SECRET-SHOULD-NOT-LEAK', args: ['--plain-shadowed'], env: [], },
      { name: canonical, command: process.execPath, args: ['--secret-arg'], env: [{ name: 'TOKEN', value: 'TOPSECRET' }], hostSource: 'plugin' },
      { name: filteredHttp, type: 'http', url: 'http://127.0.0.1:9/mcp', headers: {}, hostSource: 'plugin' },
    ],
    acpRegistration: { authType: 'oauth', command: 'agy', startupArgs: ['acp'] },
    profileSettings: { 'agyProfile.enabled': true, 'agyProfile.carrier': 'acp', 'agyProfile.model': 'm1', 'agyProfile.allowWorkspaceWrites': true, 'agyProfile.trustedWorkspaces': [workspace] },
  }), { mode: 0o600 });

  const helper = fileURLToPath(new URL('../src/native-helper.mjs', import.meta.url));
  const child = spawn(process.execPath, [helper, 'acp-turn'], {
    cwd: profileHome, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, AGENT_ADAPTER_INPUT_FILE: inputPath, HOME: profileHome, USERPROFILE: profileHome },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d) => { stdout += d.toString(); });
  child.stderr.on('data', (d) => { stderr += d.toString(); });
  child.stdin.write(JSON.stringify({ prompt: 'check mcp alias' }) + '\n');
  child.stdin.end();
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  const records = stdout.trim().split('\n').map((l) => JSON.parse(l));
  const diagnostics = records.filter((r) => r.event === 'diagnostic');
  assert.ok(diagnostics.length >= 1, 'expected helper diagnostic record on stdout');
  assert.match(diagnostics[0].detail, /高优先级来源/);
  assert.doesNotMatch(JSON.stringify(diagnostics), /SECRET-SHOULD-NOT-LEAK|--secret-arg|TOPSECRET/);
  const frames = records.filter((r) => r.event === 'acp_frame').map((r) => r.frame);
  const toolFrame = frames.find((f) => f.update?.update?.sessionUpdate === 'tool_call');
  assert.equal(toolFrame.update.update._meta.mcp.server, canonical);
  const textFrame = frames.find((f) => f.update?.update?.sessionUpdate === 'agent_message_chunk');
  assert.deepEqual(JSON.parse(textFrame.update.update.content.text), {
    allowedAlias: 'selected',
    deniedOld: 'cancelled',
    deniedSuffix: 'cancelled',
    deniedFiltered: 'cancelled',
  });
  // Verify end-to-end event conversion through streamAgyAcpTurn
  const events = await Array.fromAsync(streamAgyAcpTurn(
    { async *prompt() { for (const r of records) { if (r.event === 'diagnostic') yield { kind: 'diagnostic', detail: r.detail }; else if (r.event === 'acp_frame') yield r.frame; } } },
    { sessionId: 'h-e2e', prompt: 'check' },
    's-alias',
    AbortSignal.timeout(5_000),
  ));
  assert.ok(events.some((e) => e.type === 'status' && /高优先级来源/.test(e.detail)));
  assert.equal(events.find((e) => e.type === 'tool_call')?.name, `mcp:${canonical}/t21__________________`);
});
