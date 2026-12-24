const priority = { reasoning: 1, tool: 2, workspace_fetch: 3, workspace_dispatch: 4, screen_read: 5 };
const labels = {
  reasoning: '正在思考',
  tool: '正在处理',
  workspace_fetch: '正在处理家里的事务',
  workspace_dispatch: '正在处理家里的事务',
  screen_read: '正在查看共享画面',
};

/** What he is doing in this call, from the Host's bounded snapshot; never inferred from chat text. */
export function nativeWorkLabel(work, nativeActivity = 'none', now = Date.now()) {
  if (!Array.isArray(work?.active))
    return nativeActivity === 'reasoning' ? labels.reasoning : nativeActivity === 'tool_running' ? labels.tool : '';
  const active = work.active
    .filter(entry => entry && labels[entry.kind] && Number.isFinite(entry.expiresAt) && entry.expiresAt > now)
    .sort((left, right) => priority[right.kind] - priority[left.kind])[0];
  return labels[active?.kind] ?? '';
}
