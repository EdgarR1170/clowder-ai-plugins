import { createHash } from 'node:crypto';

// Empirically verified on AGY ACP 1.5.30/1.5.31:
// tool parameters remain intact iff `mcp_<server>_<tool>` <= 64 chars, i.e. server + tool <= 59.
export const AGY_MCP_MAX_COMBINED_LENGTH = 59;
// AGY appends `_<8-hex>` (9 chars) when registering a duplicate MCP server instance.
export const AGY_MCP_SUFFIX_RESERVE = 9;
export const AGY_MCP_MAX_SERVER_ALIAS_LENGTH = 17;
export const AGY_MCP_MAX_TOOL_LENGTH = AGY_MCP_MAX_COMBINED_LENGTH - AGY_MCP_MAX_SERVER_ALIAS_LENGTH;
export const AGY_MCP_MAX_TOOL_LENGTH_WITH_SUFFIX = AGY_MCP_MAX_TOOL_LENGTH - AGY_MCP_SUFFIX_RESERVE;

export function formatAgyMcpServerAlias(name, attempt = 0) {
  const digest = createHash('sha256')
    .update(attempt === 0 ? name : `${name}#${attempt}`)
    .digest('base64url');
  const contribution = name.split('__').at(-1).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 4) || 'plug';
  if (attempt === 0) return `p_${contribution}_${digest.slice(0, 10)}`;
  const tag = attempt.toString(36);
  const hashLen = Math.max(4, AGY_MCP_MAX_SERVER_ALIAS_LENGTH - 3 - contribution.length - tag.length);
  return `p_${contribution}_${digest.slice(0, hashLen)}${tag}`;
}

export function isValidAgyMcpServerName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    !/[\u0000-\u001f\u007f/\\]/.test(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('..')
  );
}

export function evaluateAgyMcpToolNameBudget(serverName, toolName) {
  const serverLength = typeof serverName === 'string' ? serverName.length : 0;
  const toolLength = typeof toolName === 'string' ? toolName.length : 0;
  const combinedLength = serverLength + toolLength;
  const reservedCombinedLength = combinedLength + AGY_MCP_SUFFIX_RESERVE;
  return {
    ok: combinedLength <= AGY_MCP_MAX_COMBINED_LENGTH,
    safeWithSuffix: reservedCombinedLength <= AGY_MCP_MAX_COMBINED_LENGTH,
    serverLength,
    toolLength,
    combinedLength,
    reservedCombinedLength,
    maxToolLength: Math.max(0, AGY_MCP_MAX_COMBINED_LENGTH - serverLength),
    maxToolLengthWithSuffix: Math.max(0, AGY_MCP_MAX_COMBINED_LENGTH - serverLength - AGY_MCP_SUFFIX_RESERVE),
  };
}

function allocateAlias(name, usedAliases, formatAlias) {
  for (let attempt = 0; attempt < 128; attempt += 1) {
    const candidate = formatAlias(name, attempt);
    if (
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      candidate.length <= AGY_MCP_MAX_SERVER_ALIAS_LENGTH &&
      /^[A-Za-z0-9_-]+$/.test(candidate) &&
      !usedAliases.has(candidate)
    ) {
      return { alias: candidate, collided: attempt > 0 };
    }
  }
  throw new Error(`Unable to allocate unique AGY MCP server alias for "${name}"`);
}

function needsAlias(server) {
  return server.hostSource === 'plugin' || server.name.length > AGY_MCP_MAX_SERVER_ALIAS_LENGTH;
}

function serverRank(server) {
  return server.hostSource === 'plugin' ? 0 : server.name.length > AGY_MCP_MAX_SERVER_ALIAS_LENGTH ? 1 : 2;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function serverConfigSignature(server) {
  const { name: _name, hostSource: _hostSource, ...transport } = server;
  return stableJson(transport);
}

export function formatAgyMcpDiagnostic(diagnostic) {
  const clamp = (value, max = 128) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
  if (!diagnostic || typeof diagnostic !== 'object') return '';
  switch (diagnostic.code) {
    case 'duplicate_server':
      return `AGY MCP 重复配置已去重：${clamp(diagnostic.canonicalName)}`;
    case 'duplicate_server_shadowed':
      return `AGY MCP 同名冲突已优先保留高优先级来源：${clamp(diagnostic.canonicalName)}`;
    case 'alias_collision_resolved':
      return `AGY MCP 别名冲突已消解：${clamp(diagnostic.canonicalName)} -> ${clamp(diagnostic.projectedName, 32)}`;
    case 'tool_name_budget':
      return `AGY MCP 工具名接近或超出长度上限：${clamp(diagnostic.canonicalName)}/${clamp(diagnostic.tool)} (${Number(diagnostic.combinedLength)}/59，含后缀 ${Number(diagnostic.reservedCombinedLength)}/59)`;
    default:
      return `AGY MCP 名称诊断（${clamp(diagnostic.code, 48)}）：${clamp(diagnostic.canonicalName)}`;
  }
}

/**
 * Project canonical ACP MCP server entries into AGY-safe server names (<= 17 chars for
 * plugin-owned or long names) while keeping exact bidirectional mappings and emitting
 * explicit diagnostics instead of silently dropping servers or colliding instances.
 */
export function projectAgyAcpMcpServers(inputServers = [], { formatAlias = formatAgyMcpServerAlias } = {}) {
  const diagnostics = [];
  const validEntries = [];

  for (let index = 0; index < inputServers.length; index += 1) {
    const server = inputServers[index];
    const canonicalName = server?.name;
    if (!isValidAgyMcpServerName(canonicalName)) {
      const code = 'invalid_server_name';
      diagnostics.push({ code, canonicalName });
      throw new Error(`Antigravity ACP MCP server name cannot be projected: ${JSON.stringify(canonicalName)}`);
    }
    validEntries.push({ server, index, rank: serverRank(server) });
  }

  // Deterministic priority independent of input order BEFORE deduplication:
  // 1) plugin-managed servers, 2) long non-plugin servers, 3) short non-plugin servers.
  const ordered = [...validEntries].sort((a, b) => a.rank - b.rank || (a.server.name < b.server.name ? -1 : a.server.name > b.server.name ? 1 : 0) || a.index - b.index);

  const chosenByCanonical = new Map();
  const deduped = [];
  for (const entry of ordered) {
    const { server, rank } = entry;
    const canonicalName = server.name;
    const existing = chosenByCanonical.get(canonicalName);
    if (existing) {
      if (existing.rank < rank) {
        diagnostics.push({ code: 'duplicate_server_shadowed', canonicalName });
        continue;
      }
      if (serverConfigSignature(existing.server) !== serverConfigSignature(server)) {
        throw new Error(`Ambiguous duplicate Antigravity ACP MCP server "${canonicalName}"`);
      }
      diagnostics.push({ code: 'duplicate_server', canonicalName });
      continue;
    }
    chosenByCanonical.set(canonicalName, entry);
    deduped.push(entry);
  }

  const canonicalToAlias = new Map();
  const aliasToCanonical = new Map();
  const usedAliases = new Set();

  for (const { server } of deduped) {
    const canonicalName = server.name;
    let projectedName = canonicalName;
    if (needsAlias(server) || usedAliases.has(canonicalName)) {
      const collisionWithShortName = !needsAlias(server) && usedAliases.has(canonicalName);
      const { alias, collided } = allocateAlias(canonicalName, usedAliases, formatAlias);
      projectedName = alias;
      if (collisionWithShortName || collided) {
        diagnostics.push({ code: 'alias_collision_resolved', canonicalName, projectedName });
      }
    }
    usedAliases.add(projectedName);
    canonicalToAlias.set(canonicalName, projectedName);
    aliasToCanonical.set(projectedName, canonicalName);
  }

  const servers = deduped
    .sort((a, b) => a.index - b.index)
    .map(({ server }) => {
      const projectedName = canonicalToAlias.get(server.name);
      return projectedName === server.name ? server : { ...server, name: projectedName };
    });

  return { servers, aliasToCanonical, canonicalToAlias, diagnostics };
}

/**
 * Restore canonical MCP server identity on outgoing ACP update frames when `_meta.mcp.server`
 * matches an active exact projection. Unknown or suffixed server names stay untouched.
 */
export function restoreAgyAcpMcpFrame(frame, aliasToCanonical) {
  if (!aliasToCanonical?.size || frame?.kind !== 'update') return frame;
  const mcpMeta = frame.update?.update?._meta?.mcp;
  const server = mcpMeta?.server;
  if (typeof server !== 'string') return frame;
  const canonical = aliasToCanonical.get(server);
  if (!canonical || canonical === server) return frame;
  const inner = frame.update.update;
  return {
    ...frame,
    update: {
      ...frame.update,
      update: {
        ...inner,
        _meta: {
          ...inner._meta,
          mcp: { ...mcpMeta, server: canonical },
        },
      },
    },
  };
}
