// Session-only layout metadata: no URLs, titles of pages, or browsing history.
export const UNDO_KEY = 'groupUndo';

export async function captureLayout(api) {
  const windows = await api.windows.getAll({ windowTypes: ['normal'] });
  const layouts = [];
  for (const window of windows) {
    if (window.incognito) continue;
    const tabs = await api.tabs.query({ windowId: window.id });
    const groups = await api.tabGroups.query({ windowId: window.id });
    layouts.push({ windowId: window.id,
      tabs: tabs.map(({ id, index, groupId, pinned }) => ({ id, index, groupId, pinned })),
      groups: groups.map(({ id, title, color, collapsed }) => ({ id, title, color, collapsed })) });
  }
  return layouts;
}

export async function restoreLayout(api, snapshot) {
  let restored = 0, skipped = 0;
  const released = [];
  for (const before of snapshot.before) {
    const after = snapshot.after.find(w => w.windowId === before.windowId);
    if (!after) continue;
    const current = await api.tabs.query({ windowId: before.windowId }).catch(() => []);
    const live = new Map(current.map(t => [t.id, t]));
    const expected = new Map(after.tabs.map(t => [t.id, t]));
    const surviving = before.tabs.filter(t => live.has(t.id));
    // Respect subsequent manual moves, pinning and group edits. Closed tabs are
    // skipped; new tabs are never closed or pulled out of a group.
    const groups = await api.tabGroups.query({ windowId: before.windowId }).catch(() => []);
    const changed = surviving.some(t => {
      const a = expected.get(t.id), c = live.get(t.id);
      return !a || a.groupId !== c.groupId || a.pinned !== c.pinned;
    }) || before.tabs.some(t => !live.has(t.id) && snapshot.currentIds.includes(t.id)) ||
      groups.some(g => {
        const a = after.groups.find(x => x.id === g.id);
        return a && (a.title !== g.title || a.color !== g.color || a.collapsed !== g.collapsed);
      }) || current.some(t => !expected.has(t.id) && after.groups.some(g => g.id === t.groupId)) ||
      current.filter(t => expected.has(t.id)).map(t => t.id).join() !==
        after.tabs.filter(t => live.has(t.id)).map(t => t.id).join();
    if (changed) { skipped += before.tabs.length; continue; }
    skipped += before.tabs.length - surviving.length;
    if (!surviving.length) continue;
    const grouped = surviving.filter(t => live.get(t.id).groupId !== -1).map(t => t.id);
    if (grouped.length) await api.tabs.ungroup(grouped);
    // Restore original order among surviving tabs. New tabs remain open after them.
    for (const tab of [...surviving].sort((a,b) => a.index - b.index)) {
      await api.tabs.move(tab.id, { windowId: before.windowId, index: tab.index });
    }
    for (const group of before.groups) {
      const ids = surviving.filter(t => t.groupId === group.id).map(t => t.id);
      if (!ids.length) continue;
      const id = await api.tabs.group({ tabIds: ids });
      await api.tabGroups.update(id, { title: group.title, color: group.color, collapsed: group.collapsed });
    }
    released.push(...surviving.filter(t => t.groupId === -1).map(t => t.id));
    restored += surviving.length;
  }
  return { restored, skipped, released };
}
