function unified(page) {
  return page?.version === 1 && Array.isArray(page.items);
}

function knownRows(page) {
  if (unified(page)) return page.items.length;
  return (page?.approvals?.length ?? 0) + (page?.otherNeedsMe?.length ?? 0);
}

function authenticationRequired(page) {
  if (!unified(page)) return false;
  const sources = Object.values(page.sources ?? {});
  return sources.length > 0 && sources.every(source => source.status === 'unauthenticated');
}

/** Exact totals exist only on a complete, consistent unified read. Legacy pages never invent a sum. */
export function decisionBadge(page) {
  if (!page) return { visible: true, label: '?', title: '待办暂不可读', state: 'unavailable' };
  if (unified(page)) {
    if (page.status === 'partial') {
      return { visible: true, label: page.items.length > 0 ? '•' : '!', title: '仅部分读取', state: 'partial' };
    }
    if (page.status === 'unavailable') {
      return authenticationRequired(page)
        ? { visible: true, label: '!', title: '需要登录', state: 'authentication' }
        : { visible: true, label: '!', title: '待办暂不可读', state: 'unavailable' };
    }
    if (Number.isInteger(page.totalCount)) {
      return page.totalCount === 0
        ? { visible: false, label: '0', title: '暂无待办', state: 'empty' }
        : { visible: true, label: String(page.totalCount), title: `待办 · ${page.totalCount} 件`, state: 'available' };
    }
    return { visible: true, label: page.items.length > 0 ? '•' : '!', title: '数量未确认', state: 'uncertain' };
  }
  if (page.status !== 'available')
    return { visible: true, label: '?', title: '待办暂不可读', state: 'unavailable' };
  const hasKnownRows = knownRows(page) > 0
    || page.approvalCount > 0 || page.needsMeCount > 0 || page.otherNeedsMeCount > 0;
  if (hasKnownRows) return { visible: true, label: '有待办', title: '有待办', state: 'available' };
  return { visible: false, label: '0', title: '现在没有待办', state: 'empty' };
}

/** Whether something waits for the owner; null when the read does not say. */
export function decisionPending(page) {
  if (unified(page)) {
    if (page.status === 'unavailable') return null;
    if (page.items.length > 0) return true;
    return page.status !== 'partial' && Number.isInteger(page.totalCount) ? page.totalCount > 0 : null;
  }
  if (page?.status !== 'available') return null;
  return decisionBadge(page).visible;
}
