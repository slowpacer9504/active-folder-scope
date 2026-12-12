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
class Plugin {
  constructor(app) {
    this.app = app;
    this.cleanups = [];
  }
  register(fn) { this.cleanups.push(fn); }
  registerEvent() {}
  addCommand() {}
  addSettingTab() {}
  async loadData() { return this.data; }
  async saveData(data) { this.data = structuredClone(data); }
}

const obsidian = {
  TFile, TFolder, Plugin,
  PluginSettingTab: class {}, FuzzySuggestModal: class {}, Setting: class {}, Menu: class {},
  Notice: class {}, setIcon() {}
};
const load = Module._load;
Module._load = function (id, ...rest) {
  return id === 'obsidian' ? obsidian : load.call(this, id, ...rest);
};
const ActiveFolderScope = require('../main.js');
Module._load = load;

const element = () => ({
  toggleClass() {}, appendChild() {}, remove() {}, empty() {}, setAttr() {}, removeAttribute() {}
});
globalThis.createSpan = element;

class FolderItem {
  constructor(view, file) {
    Object.assign(this, { view, file, collapsed: true, selfEl: element() });
  }
  setCollapsed(collapsed) { this.collapsed = collapsed; }
  onSelfClick() { this.setCollapsed(!this.collapsed); }
}

/** Library/Reference, Projects/Atlas and Projects/Harbor, like the demo vault. */
async function setup(settings = {}) {
  const root = new TFolder('', null);
  const handlers = {};
  const view = { fileItems: {}, searchQuery: null, fileBeingRenamed: null, ready: true };
  const scrolls = [];
  view.tree = {
    filter: null,
    setSearchFilter(fn) { this.filter = fn; },
    applySearchFilter() {},
    infinityScroll: { invalidateAll() {}, scrollIntoView: item => scrolls.push(item.file.path) }
  };
  const leaf = { id: 'explorer', view };
  view.leaf = leaf;
  let active = null;

  const all = (folder = root) => [folder, ...folder.children.flatMap(c => c instanceof TFolder ? all(c) : [c])];
  const find = path => all().find(f => f.path === path) || null;
  const addItem = file => {
    view.fileItems[file.path] = file instanceof TFolder
      ? new FolderItem(view, file)
      : { file, selfEl: element(), shouldDisplay: () => true };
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
  const on = (name, fn) => { handlers[name] = fn; };
  const app = {
    vault: { on, getRoot: () => root, getAbstractFileByPath: find, getAllLoadedFiles: () => all() },
    workspace: {
      on,
      layoutReady: true,
      onLayoutReady: fn => fn(),
      getActiveFile: () => active,
      getLeavesOfType: () => [leaf],
      iterateAllLeaves() {}
    }
  };
  for (const path of [
    'Library', 'Library/Reference', 'Library/Reference/Field guide.md', 'Library/Reading list.md',
    'Projects', 'Projects/Atlas', 'Projects/Atlas/Atlas plan.md', 'Projects/Atlas/Field notes.md',
    'Projects/Harbor', 'Projects/Harbor/Harbor brief.md', 'Inbox', 'Inbox/Idea.md'
  ]) make(path);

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
    plugin, view, scrolls, find, sync,
    item: path => view.fileItems[path],
    open(path) {
      active = find(path);
      handlers['file-open'](active);
      sync();
    },
    create(path) {
      const file = make(path);
      handlers.create(file);
      sync();
      return file;
    },
    remove(path) {
      const file = find(path);
      for (const f of file instanceof TFolder ? all(file) : [file]) delete view.fileItems[f.path];
      file.parent.children.splice(file.parent.children.indexOf(file), 1);
      handlers.delete(file);
      sync();
    },
    move(path, parentPath, name) {
      const file = find(path);
      const moved = file instanceof TFolder ? all(file) : [file];
      const items = moved.map(f => {
        const item = view.fileItems[f.path];
        delete view.fileItems[f.path];
        return item;
      });
      file.parent.children.splice(file.parent.children.indexOf(file), 1);
      file.parent = parentPath === '/' ? root : find(parentPath);
      file.name = name || file.name;
      file.parent.children.push(file);
      items.forEach(item => { view.fileItems[item.file.path] = item; });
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
