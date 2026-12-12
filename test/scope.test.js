'use strict';
// Runs main.js against a small in-memory vault and File Explorer: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

class TAbstractFile {
  constructor(name, parent) {
    this.name = name;
    this.parent = parent;
  }
  get path() {
    if (!this.parent) return '/';
    return this.parent.parent ? `${this.parent.path}/${this.name}` : this.name;
  }
}
class TFolder extends TAbstractFile {
  constructor(name, parent) {
    super(name, parent);
    this.children = [];
  }
  isRoot() { return !this.parent; }
}
class TFile extends TAbstractFile {
  get extension() { return this.name.split('.').pop(); }
}
const loadedPlugins = new Set();
class Plugin {
  constructor(app) {
    loadedPlugins.add(this);
    this.app = app;
    this.cleanups = [];
    this.events = [];
    this.commands = [];
  }
  register(fn) { this.cleanups.push(fn); }
  registerEvent(ev) { this.events.push(ev); }
  addCommand(cmd) { this.commands.push(cmd); }
  addSettingTab() {}
  async loadData() { return this.data; }
  async saveData(data) { this.data = structuredClone(data); }
  /** Same order as Obsidian: registered cleanups (last first), then onunload. */
  unload() {
    if (!loadedPlugins.delete(this)) return;
    while (this.cleanups.length) this.cleanups.pop()();
    this.onunload();
  }
}
// FolderItem is shared, so a plugin left loaded would keep its patches on the next test's folders
test.afterEach(() => { for (const plugin of [...loadedPlugins]) plugin.unload(); });

const notices = [];
const menuTitles = [];
class Menu {
  addItem(build) {
    const item = { setTitle(title) { menuTitles.push(title); return item; } };
    for (const name of ['setIcon', 'setChecked', 'onClick']) item[name] = () => item;
    build(item);
  }
  addSeparator() {}
  showAtMouseEvent() {}
}

const obsidian = {
  TFile, TFolder, Plugin,
  PluginSettingTab: class {}, FuzzySuggestModal: class {}, Setting: class {}, Menu,
  Notice: class { constructor(message) { notices.push(message); } }, setIcon() {}
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'obsidian' ? obsidian : load.call(this, id, ...rest);
};
const ActiveFolderScope = require('../main.js');
Module._load = load;

const element = () => {
  const classes = new Set();
  const el = {
    classes,
    toggleCalls: 0,
    toggleClass(cls, force) {
      this.toggleCalls++;
      if (force) classes.add(cls);
      else classes.delete(cls);
    },
    appendChild() {},
    createSpan() { return element(); },
    remove() {},
    empty() {},
    setAttr() {},
    removeAttribute() {}
  };
  return el;
};
globalThis.createSpan = element;

class FolderItem {
  constructor(view, file) {
    Object.assign(this, { view, file, collapsed: true, selfEl: element() });
  }
  setCollapsed(collapsed) { this.collapsed = collapsed; }
  onSelfClick() { this.setCollapsed(!this.collapsed); }
}

const STATE_KEY = 'active-folder-scope-state';

/** Library/Reference, Projects/Atlas and Projects/Harbor, like the demo vault. */
async function setup(settings = {}, { storage = new Map(), explorerId = 'explorer', folds = [] } = {}) {
  const root = new TFolder('', null);
  const handlers = {};
  const createExplorer = id => {
    const scrolls = [];
    const view = { fileItems: {}, searchQuery: null, fileBeingRenamed: null, ready: true };
    view.tree = {
      filter: null,
      isAllCollapsed: false,
      setSearchFilter(fn) { this.filter = fn; },
      applySearchFilter() {},
      setCollapseAll(collapsed) { this.isAllCollapsed = collapsed; },
      infinityScroll: { invalidateAll() {}, scrollIntoView: item => scrolls.push(item.file.path) }
    };
    const leaf = { id, view };
    view.leaf = leaf;
    return { leaf, view, scrolls };
  };
  const primary = createExplorer(explorerId);
  const leaves = [primary.leaf];
  const { view, scrolls } = primary;
  let active = null;

  const all = (folder = root) => [folder, ...folder.children.flatMap(c => c instanceof TFolder ? all(c) : [c])];
  const find = path => all().find(f => f.path === path) || null;
  const populateView = targetView => {
    for (const file of all()) {
      targetView.fileItems[file.path] = file instanceof TFolder
        ? new FolderItem(targetView, file)
        : { file, selfEl: element(), shouldDisplay: () => true };
    }
  };
  const addItem = file => {
    for (const leaf of leaves) {
      leaf.view.fileItems[file.path] = file instanceof TFolder
        ? new FolderItem(leaf.view, file)
        : { file, selfEl: element(), shouldDisplay: () => true };
    }
  };
  const make = path => {
    const parts = path.split('/');
    const name = parts.pop();
    const parent = parts.length ? find(parts.join('/')) : root;
    const file = name.endsWith('.md') ? new TFile(name, parent) : new TFolder(name, parent);
    parent.children.push(file);
    addItem(file);
    return file;
  };
  const on = (name, fn) => { handlers[name] = fn; return { name, fn }; };
  const app = {
    loadLocalStorage: key => storage.get(key) ?? null,
    saveLocalStorage: (key, value) => { if (value === null) storage.delete(key); else storage.set(key, value); },
    vault: { on, getRoot: () => root, getAbstractFileByPath: find, getAllLoadedFiles: () => all() },
    workspace: {
      on,
      layoutReady: true,
      onLayoutReady: fn => fn(),
      getActiveFile: () => active,
      getLeavesOfType: () => leaves,
      iterateAllLeaves() {}
    }
  };
  for (const path of [
    'Library', 'Library/Reference', 'Library/Reference/Field guide.md', 'Library/Reading list.md',
    'Projects', 'Projects/Atlas', 'Projects/Atlas/Atlas plan.md', 'Projects/Atlas/Field notes.md',
    'Projects/Harbor', 'Projects/Harbor/Harbor brief.md', 'Inbox', 'Inbox/Idea.md'
  ]) make(path);

  for (const path of folds) view.fileItems[path].setCollapsed(false);

  const plugin = new ActiveFolderScope(app);
  plugin.data = { showExplorerButton: false, ...settings };
  await plugin.onload();

  // Run the debounced sync immediately so each step is deterministic
  const sync = () => {
    plugin.debouncedSync.cancel();
    plugin.requestResync.cancel();
    plugin.syncScope(false);
  };
  const ctx = {
    plugin, app, view, scrolls, find, sync, handlers, leaves, storage,
    deviceState: () => storage.get(STATE_KEY),
    item: path => view.fileItems[path],
    openFolders: () => Object.values(view.fileItems)
      .filter(item => item instanceof FolderItem && item.file.parent && !item.collapsed)
      .map(item => item.file.path),
    /** Disables the plugin and enables it again with the data it left on disk. */
    async reload(whileDisabled = () => {}) {
      ctx.plugin.unload();
      const data = structuredClone(ctx.plugin.data);
      whileDisabled();
      ctx.plugin = new ActiveFolderScope(app);
      ctx.plugin.data = data;
      await ctx.plugin.onload();
      ctx.plugin.debouncedSync.cancel();
      ctx.plugin.requestResync.cancel();
      ctx.plugin.syncScope(true);
    },
    /** Opens a note without running the debounced sync yet. */
    switchNote(path) {
      active = find(path);
      handlers['file-open'](active);
    },
    menuTitles() {
      menuTitles.length = 0;
      ctx.plugin.showButtonMenu({});
      return [...menuTitles];
    },
    open(path) {
      active = path ? find(path) : null;
      handlers['file-open'](active);
      sync();
    },
    addExplorer(id) {
      const exp = createExplorer(id);
      populateView(exp.view);
      leaves.push(exp.leaf);
      handlers['layout-change']();
      sync();
      return exp;
    },
    removeExplorer(leaf) {
      const idx = leaves.indexOf(leaf);
      if (idx >= 0) leaves.splice(idx, 1);
      handlers['layout-change']();
    },
    create(path) {
      const file = make(path);
      handlers.create(file);
      sync();
      return file;
    },
    remove(path) {
      const file = find(path);
      for (const leaf of leaves) {
        for (const f of file instanceof TFolder ? all(file) : [file]) delete leaf.view.fileItems[f.path];
      }
      file.parent.children.splice(file.parent.children.indexOf(file), 1);
      handlers.delete(file);
      sync();
    },
    move(path, parentPath, name) {
      const file = find(path);
      const moved = file instanceof TFolder ? all(file) : [file];
      const byLeaf = leaves.map(leaf => ({
        leaf,
        items: moved.map(f => {
          const item = leaf.view.fileItems[f.path];
          delete leaf.view.fileItems[f.path];
          return item;
        })
      }));
      file.parent.children.splice(file.parent.children.indexOf(file), 1);
      file.parent = parentPath === '/' ? root : find(parentPath);
      file.name = name || file.name;
      file.parent.children.push(file);
      for (const { leaf, items } of byLeaf) {
        items.forEach(item => { if (item) leaf.view.fileItems[item.file.path] = item; });
      }
      handlers.rename(file, path);
      sync();
    }
  };
  return ctx;
}

const ATLAS = 'Projects/Atlas/Atlas plan.md';
const HARBOR = 'Projects/Harbor/Harbor brief.md';

test('restores the previous folders when scope mode is turned off', async () => {
  const t = await setup();
  t.item('Library').setCollapsed(false);
  t.open(ATLAS);
  await t.plugin.enableScope();
  assert.equal(t.item('Projects/Atlas').collapsed, false);
  await t.plugin.disableScope(true);
  assert.equal(t.item('Library').collapsed, false);
  assert.equal(t.item('Projects').collapsed, true);
  assert.equal(t.item('Projects/Atlas').collapsed, true);
});

test('follows the note back to a recent folder that was closed by hand', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.open(HARBOR);
  t.item('Projects/Atlas').setCollapsed(true);
  t.item('Projects').setCollapsed(true);
  t.item('Inbox').setCollapsed(false);
  t.scrolls.length = 0;

  t.open(ATLAS);
  assert.equal(t.item('Projects').collapsed, false);
  assert.equal(t.item('Projects/Atlas').collapsed, false);
  assert.deepEqual(t.scrolls, [ATLAS]);
  assert.equal(t.item('Inbox').collapsed, false, 'other folders keep their manual state');
});

test('follows another note in the same folder', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.item('Projects/Atlas').setCollapsed(true);
  t.scrolls.length = 0;
  t.open('Projects/Atlas/Field notes.md');
  assert.equal(t.item('Projects/Atlas').collapsed, false);
  assert.deepEqual(t.scrolls, ['Projects/Atlas/Field notes.md']);
});

test('leaves manual folds and scroll alone while the active note stays the same', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.item('Projects/Atlas').setCollapsed(true);
  t.scrolls.length = 0;
  t.sync();
  t.move(ATLAS, 'Projects/Atlas', 'Renamed plan.md');
  assert.equal(t.item('Projects/Atlas').collapsed, true);
  assert.deepEqual(t.scrolls, []);
});

test('unrelated folder changes keep manual folds, revealed files and scroll', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.item('Projects/Atlas').setCollapsed(true);
  t.item('Inbox').setCollapsed(false);
  t.plugin.revealAllHiddenFiles();
  const { revealed } = t.plugin.getTreeState(t.view.tree);
  assert.ok(revealed.has('Library'));
  t.scrolls.length = 0;

  const check = step => {
    assert.equal(t.item('Projects/Atlas').collapsed, true, step);
    assert.equal(t.item('Inbox').collapsed, false, step);
    assert.ok(revealed.has('Library'), step);
    assert.deepEqual(t.scrolls, [], step);
  };
  t.create('Archive');
  check('create');
  t.move('Archive', 'Library');
  check('move');
  t.remove('Library/Archive');
  check('delete');
});

test('keeps manual folds when a folder is created through the rename editor', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.item('Projects/Atlas').setCollapsed(true);
  t.view.fileBeingRenamed = t.find('Library');
  t.create('Untitled');
  t.view.fileBeingRenamed = null;
  t.sync();
  assert.equal(t.item('Projects/Atlas').collapsed, true);
});

test('applies a scope change that arrived during a rename afterwards', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.view.fileBeingRenamed = t.find('Library');
  await t.plugin.setExpandMode('path');
  assert.equal(t.item('Library').collapsed, false);
  t.view.fileBeingRenamed = null;
  t.sync();
  assert.equal(t.item('Library').collapsed, true);
});

test('a folder follows the expand mode when it gains or loses its only subfolder', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  assert.equal(t.item('Inbox').collapsed, true);
  t.create('Inbox/Later');
  assert.equal(t.item('Inbox').collapsed, false);
  assert.equal(t.plugin.shouldShowParentFile(t.find('Inbox/Idea.md'), null), false);
  t.remove('Inbox/Later');
  assert.equal(t.item('Inbox').collapsed, true);
  assert.equal(t.plugin.shouldShowParentFile(t.find('Inbox/Idea.md'), null), true);
});

test('reopening the same note after an empty tab expands its folder and scrolls to it', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.item('Projects/Atlas').setCollapsed(true);
  t.scrolls.length = 0;

  t.open(null);
  t.open(ATLAS);
  assert.equal(t.item('Projects/Atlas').collapsed, false);
  assert.deepEqual(t.scrolls, [ATLAS]);
});

test('renaming or deleting a revealed folder keeps revealed state accurate', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.plugin.revealAllHiddenFiles();
  assert.equal(t.view.tree.filter({ file: t.find('Library/Reading list.md') }), true);

  t.move('Library', '/', '도서관 & [자료]');
  assert.equal(t.view.tree.filter({ file: t.find('도서관 & [자료]/Reading list.md') }), true);

  // Recreating a folder at the old path must not inherit the old revealed state
  t.create('Library');
  t.create('Library/Sub');
  t.create('Library/New.md');
  assert.equal(t.view.tree.filter({ file: t.find('Library/New.md') }), false);

  // Deleting a revealed folder clears its entry too
  t.remove('도서관 & [자료]');
  t.create('도서관 & [자료]');
  t.create('도서관 & [자료]/Sub');
  t.create('도서관 & [자료]/Fresh.md');
  assert.equal(t.view.tree.filter({ file: t.find('도서관 & [자료]/Fresh.md') }), false);
});

test('renaming the active folder in place keeps manual folds, while moving it resets widened scope', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  await t.plugin.widenScopeToParent();
  assert.equal(t.plugin.widenedRoot, 'Projects');

  t.item('Inbox').setCollapsed(false);
  t.item('Library').setCollapsed(true);
  t.scrolls.length = 0;

  t.move('Projects/Atlas', 'Projects', 'Nebula');
  assert.equal(t.item('Inbox').collapsed, false);
  assert.equal(t.item('Library').collapsed, true);
  assert.deepEqual(t.scrolls, []);
  assert.equal(t.plugin.widenedRoot, 'Projects');

  // Moving the active folder outside the widened parent clears widenedRoot
  t.move('Projects/Nebula', 'Library');
  assert.equal(t.plugin.widenedRoot, null);
  assert.equal(t.item('Library').collapsed, false);
  assert.equal(t.item('Library/Nebula').collapsed, false);
});

test('unloading during initial loadData does not throw or register listeners afterward', async () => {
  const root = new TFolder('', null);
  const app = {
    vault: { on() {}, getRoot: () => root, getAbstractFileByPath: () => null, getAllLoadedFiles: () => [root] },
    workspace: { on() {}, layoutReady: true, onLayoutReady() {}, getActiveFile: () => null, getLeavesOfType: () => [], iterateAllLeaves() {} }
  };
  let resolveLoad;
  const plugin = new ActiveFolderScope(app);
  plugin.loadData = () => new Promise(r => { resolveLoad = r; });

  const loadPromise = plugin.onload();
  assert.doesNotThrow(() => plugin.unload());
  resolveLoad({ scopeEnabled: true });
  await loadPromise;
  assert.equal(plugin.events.length, 0);
  assert.equal(plugin.commands.length, 0);
});

test('closing explorers cleans up per-tree patches and onunload restores active explorer', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  const baseCleanups = t.plugin.cleanups.length;
  assert.equal(t.plugin.treePatchUninstallers.size, 1);

  for (let i = 0; i < 5; i++) {
    const exp = t.addExplorer(`extra-${i}`);
    assert.equal(t.plugin.treePatchUninstallers.size, 2);
    t.removeExplorer(exp.leaf);
    assert.equal(t.plugin.treePatchUninstallers.size, 1);
  }
  assert.equal(t.plugin.cleanups.length, baseCleanups);

  t.plugin.unload();
  assert.equal(t.view.tree.filter, null);
  assert.equal(t.plugin.treePatchUninstallers.size, 0);
});

test('unloading restores the previous folders, even during a search', async () => {
  for (const searching of [false, true]) {
    const t = await setup();
    t.item('Library').setCollapsed(false);
    t.open(ATLAS);
    await t.plugin.enableScope();
    let savedFolds = null;
    t.view.tree.saveFolds = () => { savedFolds = t.openFolders(); };
    if (searching) {
      t.view.searchQuery = { query: 'atlas' };
      t.view.tree.setSearchFilter(() => true);
    }

    t.plugin.unload();
    assert.deepEqual(t.openFolders(), ['Library']);
    assert.deepEqual(savedFolds, ['Library'], 'Obsidian stores the restored folds right away');
    assert.deepEqual(t.deviceState(), { scopeEnabled: true, foldSnapshots: {} }, 'scope mode resumes when the plugin is enabled again');
  }
});

test('unloading restores folders still waiting for a search to end', async () => {
  const t = await setup();
  t.item('Library').setCollapsed(false);
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.view.searchQuery = { query: 'atlas' };
  t.view.tree.setSearchFilter(() => true);
  await t.plugin.disableScope(true);
  assert.equal(t.item('Projects/Atlas').collapsed, false);

  t.view.searchQuery = null;
  t.view.tree.filter = null;
  await t.reload();
  assert.deepEqual(t.openFolders(), ['Library']);
  assert.deepEqual(t.deviceState().foldSnapshots, {}, 'the used snapshot cannot come back after a restart');
});

test('enabling again remembers the folders as they were left while disabled', async () => {
  const t = await setup();
  t.item('Library').setCollapsed(false);
  t.open(ATLAS);
  await t.plugin.enableScope();

  await t.reload(() => {
    t.item('Library').setCollapsed(true);
    t.item('Inbox').setCollapsed(false);
  });
  assert.equal(t.item('Projects/Atlas').collapsed, false, 'scope mode resumes');
  await t.plugin.disableScope(true);
  assert.deepEqual(t.openFolders(), ['Inbox']);
});

test('keeps the remembered folders when the app restarts', async () => {
  const t = await setup();
  t.item('Library').setCollapsed(false);
  t.open(ATLAS);
  await t.plugin.enableScope();

  // No restore happened before this load, so the tree still shows the scope's folds
  const next = new ActiveFolderScope(t.app);
  next.data = structuredClone(t.plugin.data);
  await next.onload();
  next.requestResync.cancel();
  next.syncScope(true);
  await next.disableScope(true);
  assert.deepEqual(t.openFolders(), ['Library']);
});

test('clearing explorer search restores filter without losing manual folds or revealed files', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.item('Inbox').setCollapsed(false);
  t.plugin.revealAllHiddenFiles();

  // Simulate File Explorer search starting and clearing
  t.view.searchQuery = 'atlas';
  t.view.tree.setSearchFilter(() => true);
  t.view.searchQuery = '';
  t.view.tree.setSearchFilter(null);
  t.sync();

  assert.equal(t.plugin.isFilterActive(t.view.tree), true);
  assert.equal(t.item('Inbox').collapsed, false);
  assert.equal(t.view.tree.filter({ file: t.find('Library/Reading list.md') }), true);
});

test('scheduled scroll is skipped if scope mode is disabled before animation frame', async () => {
  const queued = [];
  const prevRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = fn => queued.push(fn);
  try {
    const t = await setup();
    t.open(ATLAS);
    await t.plugin.enableScope();
    assert.ok(queued.length > 0);
    t.scrolls.length = 0;

    await t.plugin.disableScope(true);
    while (queued.length) queued.shift()();
    assert.deepEqual(t.scrolls, []);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
  }
});

test('folder click reveals hidden files, collapsing re-hides them, and singleLeafBrowse closes peer leaves', async () => {
  const t = await setup({ singleLeafBrowse: true });
  t.open(ATLAS);
  await t.plugin.enableScope();

  // Library is expanded with a hidden file: first click reveals it without collapsing
  const libraryItem = t.item('Library');
  assert.equal(libraryItem.collapsed, false);
  assert.equal(t.view.tree.filter({ file: t.find('Library/Reading list.md') }), false);
  libraryItem.onSelfClick({ button: 0 });
  assert.equal(libraryItem.collapsed, false);
  assert.equal(t.view.tree.filter({ file: t.find('Library/Reading list.md') }), true);

  // Second click collapses Library and re-hides its files
  libraryItem.onSelfClick({ button: 0 });
  assert.equal(libraryItem.collapsed, true);
  assert.equal(t.view.tree.filter({ file: t.find('Library/Reading list.md') }), false);

  // Single leaf browse: opening Harbor closes manually opened Inbox, while active Atlas stays open
  t.item('Inbox').onSelfClick({ button: 0 });
  assert.equal(t.item('Inbox').collapsed, false);
  t.item('Projects/Harbor').onSelfClick({ button: 0 });
  assert.equal(t.item('Projects/Harbor').collapsed, false);
  assert.equal(t.item('Inbox').collapsed, true);
  assert.equal(t.item('Projects/Atlas').collapsed, false);
});

test('dim mode dims parent files and hide mode skips unnecessary dim clears', async () => {
  const t = await setup({ parentFileMode: 'hide' });
  t.open(ATLAS);
  await t.plugin.enableScope();

  const readingEl = t.item('Library/Reading list.md').selfEl;
  const before = readingEl.toggleCalls;
  t.sync();
  assert.equal(readingEl.toggleCalls, before, 'hide mode should not traverse items to clear dim');

  t.plugin.settings.parentFileMode = 'dim';
  t.plugin.syncScope(true);
  assert.equal(readingEl.classes.has('afs-dimmed-file'), true);
  assert.equal(t.item(ATLAS).selfEl.classes.has('afs-dimmed-file'), false);

  await t.plugin.disableScope(true);
  assert.equal(readingEl.classes.has('afs-dimmed-file'), false);
});

test('folder rules resolve conflicts, deduplicate on rename, and reflect active-note override indicator', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();

  await t.plugin.addFolderRule('alwaysExpandFolders', 'Projects');
  await t.plugin.addFolderRule('alwaysCollapseFolders', 'Projects');
  assert.deepEqual(t.plugin.settings.alwaysExpandFolders, []);
  assert.deepEqual(t.plugin.settings.alwaysCollapseFolders, ['Projects']);

  // Projects is kept open for active note ATLAS, so its indicator should reflect the override
  assert.equal(t.plugin.getFolderIndicator('Projects').kind, 'focus-override');

  // Renaming into a path that already has a rule must not create duplicates
  t.plugin.settings.alwaysExpandFolders = ['Inbox', 'Archive'];
  t.move('Inbox', '/', 'Archive');
  assert.deepEqual(t.plugin.settings.alwaysExpandFolders, ['Archive']);
});

test('native Collapse All turns off scope mode', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.view.tree.setCollapseAll(true);
  assert.equal(t.plugin.scopeEnabled, false);
  assert.deepEqual(t.plugin.foldSnapshots, {});
});

test('a folder renamed onto the path of a deleted folder keeps its own rule', async () => {
  const t = await setup({ expandMode: 'path', recentFolderCount: 0, alwaysExpandFolders: ['Inbox'], alwaysCollapseFolders: ['Archive'] });
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.move('Inbox', '/', 'Archive');
  t.plugin.syncScope(true);
  assert.deepEqual(t.plugin.settings.alwaysExpandFolders, ['Archive']);
  assert.deepEqual(t.plugin.settings.alwaysCollapseFolders, []);
  assert.equal(t.item('Archive').collapsed, false);
  assert.equal(t.plugin.getFolderIndicator('Archive').kind, 'rule-expand');
});

test('saved rules that contradict each other are reduced to the one that decides the folds', async () => {
  const t = await setup({
    alwaysExpandFolders: ['Inbox', 'Library'],
    alwaysShowFilesFolders: ['Projects'],
    alwaysCollapseFolders: ['Inbox', 'Projects']
  });
  assert.deepEqual(t.plugin.settings.alwaysCollapseFolders, ['Inbox']);
  assert.deepEqual(t.plugin.settings.alwaysExpandFolders, ['Library']);
  assert.deepEqual(t.plugin.settings.alwaysShowFilesFolders, ['Projects']);
});

test('an always expand rule stops opening parent folders once its folder is deleted', async () => {
  const t = await setup({ expandMode: 'path', recentFolderCount: 0, alwaysExpandFolders: ['Library/Reference'] });
  t.open(ATLAS);
  await t.plugin.enableScope();
  assert.equal(t.item('Library').collapsed, false);
  t.remove('Library/Reference');
  t.plugin.syncScope(true);
  assert.equal(t.item('Library').collapsed, true);
  assert.deepEqual(t.plugin.settings.alwaysExpandFolders, ['Library/Reference'], 'the rule itself is kept');
});

test('an expand mode chosen during a search applies when the search ends', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  assert.equal(t.item('Library').collapsed, false);

  t.view.searchQuery = 'atlas';
  t.view.tree.setSearchFilter(() => true);
  await t.plugin.setExpandMode('path');
  assert.equal(t.item('Library').collapsed, false, 'the search results stay as they are');

  t.view.searchQuery = '';
  t.view.tree.setSearchFilter(null);
  t.sync();
  assert.equal(t.item('Library').collapsed, true);
});

test('renaming another folder does not swallow a note switch that is still pending', async () => {
  const t = await setup({ expandMode: 'path', recentFolderCount: 0 });
  t.open(ATLAS);
  await t.plugin.enableScope();

  t.switchNote(HARBOR);
  t.move('Inbox', '/', 'Inbox 2');
  assert.equal(t.item('Projects/Atlas').collapsed, true);
  assert.equal(t.item('Projects/Harbor').collapsed, false);
});

test('a startup retry leaves folders alone once the explorer has been synced', async () => {
  const t = await setup({ expandMode: 'path' });
  t.open(ATLAS);
  t.view.ready = false;
  await t.plugin.enableScope();
  assert.ok(t.plugin.initRetryTimer, 'a retry is scheduled');

  t.view.ready = true;
  t.sync();
  assert.equal(t.item('Projects/Atlas').collapsed, false);
  t.item('Inbox').setCollapsed(false);
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(t.item('Inbox').collapsed, false);
});

test('a startup retry applies the scope when nothing else did', async () => {
  const t = await setup({ expandMode: 'path' });
  t.open(ATLAS);
  t.view.ready = false;
  await t.plugin.enableScope();
  t.view.ready = true;
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(t.item('Projects/Atlas').collapsed, false);
});

test('falls back to Dim with one notice on versions without the tree filter API', async () => {
  const t = await setup();
  delete t.view.tree.setSearchFilter;
  delete t.view.tree.applySearchFilter;
  notices.length = 0;
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.plugin.syncScope(true);
  assert.equal(notices.filter(message => message.includes('Dim mode')).length, 1);

  const dimmed = path => t.item(path).selfEl.classes.has('afs-dimmed-file');
  assert.equal(dimmed('Library/Reading list.md'), true);
  assert.equal(dimmed(ATLAS), false);

  // Nothing is hidden, so the toolbar menu must not offer to reveal files
  assert.equal(t.menuTitles().includes('Reveal hidden files'), false);
  await t.plugin.disableScope(true);
  assert.equal(dimmed('Library/Reading list.md'), false);
});

test('the toolbar menu offers to reveal files while the filter hides them', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  assert.equal(t.menuTitles().includes('Reveal hidden files'), true);
});

test('each device keeps its own on/off state and folders, and shares only settings', async () => {
  const mac = await setup({}, { explorerId: 'mac' });
  mac.item('Library').setCollapsed(false);
  mac.open(ATLAS);
  await mac.plugin.enableScope();
  await mac.plugin.addFolderRule('alwaysExpandFolders', 'Inbox');
  assert.equal('scopeEnabled' in mac.plugin.data, false);
  assert.equal('foldSnapshot' in mac.plugin.data, false);

  const phone = await setup(structuredClone(mac.plugin.data), { explorerId: 'phone' });
  assert.equal(phone.plugin.scopeEnabled, false);
  assert.deepEqual(phone.plugin.settings.alwaysExpandFolders, ['Inbox']);
  await phone.plugin.enableScope();
  await phone.plugin.disableScope(true);

  mac.plugin.data = structuredClone(phone.plugin.data);
  await mac.plugin.onExternalSettingsChange();
  assert.equal(mac.plugin.scopeEnabled, true);
  await mac.plugin.disableScope(true);
  assert.deepEqual(mac.openFolders(), ['Library']);
});

test('settings changed on another device are applied and not overwritten', async () => {
  const t = await setup({ expandMode: 'path', recentFolderCount: 0 });
  t.open(ATLAS);
  await t.plugin.enableScope();
  const { settings } = t.plugin;
  assert.equal(t.item('Inbox').collapsed, true);

  t.plugin.data = { ...t.plugin.data, alwaysExpandFolders: ['Inbox'] };
  await t.plugin.onExternalSettingsChange();
  assert.equal(t.plugin.settings, settings, 'an open settings tab keeps editing the live settings');
  t.plugin.requestResync.cancel();
  t.plugin.syncScope(true);
  assert.equal(t.item('Inbox').collapsed, false);

  await t.plugin.addFolderRule('alwaysShowFilesFolders', 'Library');
  assert.deepEqual(t.plugin.data.alwaysExpandFolders, ['Inbox']);

  // Nothing this version uses changed: folders opened by hand stay as they are
  let resyncs = 0;
  t.plugin.requestResync = Object.assign(() => { resyncs++; }, { cancel() {} });
  t.plugin.data = { ...t.plugin.data, scopeEnabled: false, foldSnapshot: { other: [] } };
  await t.plugin.onExternalSettingsChange();
  assert.equal(resyncs, 0);
  assert.equal(t.plugin.scopeEnabled, true);
});

test('updating from 1.4.x keeps scope mode on and the remembered folders on every device', async () => {
  const shared = { scopeEnabled: true, foldSnapshot: { mac: ['Library'], phone: ['Inbox'] } };
  const mac = await setup(structuredClone(shared), { explorerId: 'mac', folds: ['Projects', 'Projects/Atlas'] });
  assert.equal(mac.plugin.scopeEnabled, true);
  mac.open(ATLAS);
  await mac.plugin.addFolderRule('alwaysExpandFolders', 'Projects');

  // The phone updates later, from the settings file the Mac has saved since
  const phone = await setup(structuredClone(mac.plugin.data), { explorerId: 'phone', folds: ['Projects', 'Projects/Atlas'] });
  assert.equal(phone.plugin.scopeEnabled, true);

  await mac.plugin.disableScope(true);
  await phone.plugin.disableScope(true);
  assert.deepEqual(mac.openFolders(), ['Library']);
  assert.deepEqual(phone.openFolders(), ['Inbox']);

  // Old values are read once only
  await mac.reload();
  assert.equal(mac.plugin.scopeEnabled, false);
});

test('updating from 1.4.8 or later ignores folders that version already restored', async () => {
  const storage = new Map([['active-folder-scope-restored', ['explorer']]]);
  const t = await setup({ scopeEnabled: true, foldSnapshot: { explorer: ['Library'] } }, { storage, folds: ['Inbox'] });
  assert.equal(storage.has('active-folder-scope-restored'), false);
  t.open(ATLAS);
  await t.plugin.disableScope(true);
  assert.deepEqual(t.openFolders(), ['Inbox']);
});

test('remembered folders of closed explorers are dropped at the next start', async () => {
  const t = await setup();
  t.open(ATLAS);
  await t.plugin.enableScope();
  const extra = t.addExplorer('extra');
  assert.deepEqual(Object.keys(t.deviceState().foldSnapshots), ['explorer', 'extra']);
  t.removeExplorer(extra.leaf);

  const next = new ActiveFolderScope(t.app);
  next.data = structuredClone(t.plugin.data);
  await next.onload();
  next.requestResync.cancel();
  assert.deepEqual(Object.keys(t.deviceState().foldSnapshots), ['explorer']);
});

test('renaming a folder keeps the remembered folders pointing at it', async () => {
  const t = await setup();
  t.item('Library').setCollapsed(false);
  t.open(ATLAS);
  await t.plugin.enableScope();
  t.move('Library', '/', 'Books');
  assert.deepEqual(t.deviceState().foldSnapshots, { explorer: ['Books'] });
  await t.plugin.disableScope(true);
  assert.deepEqual(t.openFolders(), ['Books']);
});

test('widening the scope needs a folder to start from', async () => {
  const t = await setup();
  notices.length = 0;
  await t.plugin.widenScopeToParent();
  assert.equal(t.plugin.scopeEnabled, false);
  assert.match(notices.at(-1), /open a note first/);

  t.open(ATLAS);
  await t.plugin.widenScopeToParent();
  assert.equal(t.plugin.scopeEnabled, true);
  assert.equal(t.plugin.widenedRoot, 'Projects');
  await t.plugin.widenScopeToParent();
  assert.equal(t.plugin.widenedRoot, '/');
  await t.plugin.widenScopeToParent();
  assert.match(notices.at(-1), /already at vault root/);
});
