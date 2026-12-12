const obsidian = require('obsidian');

const DEFAULT_SETTINGS = {
  scopeEnabled: false,
  expandMode: 'all',          // 'all' | 'depth' | 'path'
  expandDepth: 2,
  singleLeafBrowse: false,
  recentFolderCount: 1,
  openTabsScope: 'off',       // 'off' | 'visible' | 'all'
  parentFileMode: 'hide',     // 'hide' | 'dim' | 'off'
  hideRootFiles: true,
  showHiddenBadges: true,
  showRootBadge: true,
  showScopeIndicators: true,
  showExplorerButton: true,
  alwaysExpandFolders: [],
  alwaysCollapseFolders: [],
  alwaysShowFilesFolders: [],
  foldSnapshot: null          // per-explorer map { [leafId]: string[] } (legacy string[] also supported)
};

const RULE_KEYS = ['alwaysExpandFolders', 'alwaysCollapseFolders', 'alwaysShowFilesFolders'];
const EXPAND_MODES = ['all', 'depth', 'path'];
const EXPAND_MODE_LABELS = {
  all: 'Full tree',
  depth: 'Up to a depth',
  path: 'Active path only'
};
const OPEN_TABS_MODES = ['off', 'visible', 'all'];
const PARENT_FILE_MODES = ['hide', 'dim', 'off'];
const MAX_RECENT = 10;
const MAX_INIT_RETRIES = 5;
const BUTTON_CLS = 'active-folder-scope-explorer-btn';
const META_CLS = 'afs-folder-meta';
const BADGE_CLS = 'afs-hidden-badge';
const INDICATOR_CLS = 'afs-state-indicator';
const DIMMED_CLS = 'afs-dimmed-file';
/** Local storage key: explorers (leaf ids) whose folders were restored when the plugin was last unloaded. */
const RESTORED_KEY = 'active-folder-scope-restored';

function debounce(fn, wait = 80) {
  let timeoutId = null;
  const debounced = function (...args) {
    if (timeoutId) clearTimeout(timeoutId);
    timeoutId = setTimeout(() => {
      timeoutId = null;
      fn.apply(this, args);
    }, wait);
  };
  debounced.cancel = () => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  };
  return debounced;
}

/**
 * Wraps target[name] and returns an uninstaller.
 * If another plugin wrapped the method on top of ours, the uninstaller leaves the chain
 * intact and turns our wrapper into a pass-through instead of breaking it.
 */
function patchMethod(target, name, createWrapper) {
  const hadOwn = Object.prototype.hasOwnProperty.call(target, name);
  const original = target[name];
  const wrapper = createWrapper(original);
  let active = true;

  const patched = function (...args) {
    return active ? wrapper.apply(this, args) : original.apply(this, args);
  };
  target[name] = patched;

  return () => {
    active = false;
    if (target[name] !== patched) return;
    if (hadOwn) {
      target[name] = original;
    } else {
      delete target[name];
    }
  };
}

function hasSubfolders(folder) {
  return Boolean(
    folder &&
    Array.isArray(folder.children) &&
    folder.children.some(child => child instanceof obsidian.TFolder)
  );
}

function isRootFolder(folder) {
  return typeof folder.isRoot === 'function' ? folder.isRoot() : folder.path === '/';
}

function isPlainActivation(evt) {
  if (!evt) return true;
  if (typeof evt.button === 'number' && evt.button !== 0) return false;
  return !(evt.shiftKey || evt.metaKey || evt.ctrlKey || evt.altKey);
}

function parentPathOf(file) {
  return file && file.parent ? file.parent.path : null;
}

function parentPathOfPath(path) {
  const idx = path.lastIndexOf('/');
  return idx <= 0 ? '/' : path.slice(0, idx);
}

/** True when `path` is `target` itself or one of its ancestor folders. */
function isSameOrAncestor(path, target) {
  if (path === '/') return true;
  return target === path || target.startsWith(path + '/');
}

function depthOf(path) {
  return path.split('/').length;
}

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Normalizes slashes without stripping meaningful leading/trailing spaces in folder names. */
function normalizeFolderPath(raw) {
  if (typeof raw !== 'string') return null;
  const normalized = raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^\/+|\/+$/g, '');
  if (normalized === '') return raw.includes('/') ? '/' : null;
  return normalized;
}

function sanitizePathList(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const path = normalizeFolderPath(item);
    if (path && !out.includes(path)) out.push(path);
  }
  return out;
}

function sanitizeSnapshot(raw) {
  if (Array.isArray(raw)) {
    return sanitizePathList(raw);
  }
  if (raw && typeof raw === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (Array.isArray(v)) out[k] = sanitizePathList(v);
    }
    return Object.keys(out).length > 0 ? out : null;
  }
  return null;
}

/** Forgets the snapshots of explorers restored on unload: their folders may have changed since. */
function dropSnapshots(snapshot, keys) {
  if (!snapshot || Array.isArray(snapshot)) return null;
  const remaining = Object.entries(snapshot).filter(([key]) => !keys.includes(key));
  return remaining.length ? Object.fromEntries(remaining) : null;
}

/** Maps a path inside a renamed folder to its new location. */
function remapPath(path, oldPath, newPath) {
  if (typeof path !== 'string') return path;
  if (path === oldPath) return newPath;
  if (path.startsWith(oldPath + '/')) return newPath + path.slice(oldPath.length);
  return path;
}

class FolderSuggestModal extends obsidian.FuzzySuggestModal {
  constructor(app, folders, placeholder, onChoose) {
    super(app);
    this.folders = folders;
    this.onChoose = onChoose;
    this.setPlaceholder(placeholder);
  }

  getItems() {
    return this.folders;
  }

  getItemText(folder) {
    return isRootFolder(folder) ? '/ (Vault root)' : folder.path;
  }

  onChooseItem(folder) {
    this.onChoose(folder);
  }
}

function describeOptions(options, note) {
  return createFragment(fragment => {
    options.forEach(([label, description], index) => {
      if (index > 0) fragment.createEl('br');
      fragment.createEl('strong', { text: label });
      fragment.appendText(` — ${description}`);
    });
    if (note) {
      fragment.createEl('br');
      fragment.createEl('br');
      fragment.appendText(note);
    }
  });
}

class ActiveFolderScopeSettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl, plugin } = this;
    const s = plugin.settings;
    containerEl.empty();

    const saveAndResync = async () => {
      await plugin.saveSettings();
      plugin.requestResync();
    };

    new obsidian.Setting(containerEl)
      .setName('Scope mode')
      .setDesc('Same as the toolbar button. While on, the File Explorer follows the active note. Turning it off restores the folders you had open before.')
      .addToggle(toggle => toggle
        .setValue(s.scopeEnabled)
        .onChange(async (value) => {
          if (value) await plugin.enableScope();
          else await plugin.disableScope(true);
        }));

    // --- Folder expansion ----------------------------------------------------
    new obsidian.Setting(containerEl).setName('Folder expansion').setHeading();

    new obsidian.Setting(containerEl)
      .setName('Expand folders')
      .setDesc(describeOptions([
        [EXPAND_MODE_LABELS.all, 'Open every folder that contains subfolders.'],
        [EXPAND_MODE_LABELS.depth, 'Open folders up to the depth set below.'],
        [EXPAND_MODE_LABELS.path, 'Open the paths to your working folders.']
      ], this.app.isMobile
        ? 'Use Cycle expand mode in the command palette to switch modes.'
        : "You can also switch modes from the toolbar button's right-click menu."))
      .addDropdown(dropdown => dropdown
        .addOptions(EXPAND_MODE_LABELS)
        .setValue(s.expandMode)
        .onChange(async (value) => {
          s.expandMode = value;
          await saveAndResync();
          this.display();
        }));

    if (s.expandMode === 'depth') {
      new obsidian.Setting(containerEl)
        .setName('Expansion depth')
        .setDesc(describeOptions([
          ['1', 'Open top-level folders and leave their subfolders closed.'],
          ['2 and higher', 'Each step opens one more level.']
        ]))
        .addSlider(slider => slider
          .setLimits(1, 6, 1)
          .setValue(s.expandDepth)
          .setDynamicTooltip()
          .onChange(async (value) => {
            s.expandDepth = value;
            await saveAndResync();
          }));
    }

    new obsidian.Setting(containerEl)
      .setName('Single leaf browse (peek mode)')
      .setDesc('When you click a collapsed leaf folder to browse its files without opening a note, automatically collapse other inactive leaf folders you opened by hand.')
      .addToggle(toggle => toggle
        .setValue(s.singleLeafBrowse)
        .onChange(async (value) => {
          s.singleLeafBrowse = value;
          await plugin.saveSettings();
        }));

    new obsidian.Setting(containerEl)
      .setName('Keep recent folders open')
      .setDesc(describeOptions([
        ['0', 'Skip recent folders.'],
        ['1–5', 'Keep files from that many recently used folders visible.']
      ]))
      .addSlider(slider => slider
        .setLimits(0, 5, 1)
        .setValue(s.recentFolderCount)
        .setDynamicTooltip()
        .onChange(async (value) => {
          s.recentFolderCount = value;
          await saveAndResync();
        }));

    const openTabsLabels = { off: 'Off (active note only)', visible: 'Visible tabs', all: 'All open tabs' };
    new obsidian.Setting(containerEl)
      .setName('Folders of open tabs')
      .setDesc(describeOptions([
        [openTabsLabels.off, 'Skip folders from other tabs.'],
        [openTabsLabels.visible, 'Include folders from tabs visible in split panes.'],
        [openTabsLabels.all, 'Include folders from all open tabs, including background tabs.']
      ]))
      .addDropdown(dropdown => dropdown
        .addOptions(openTabsLabels)
        .setValue(s.openTabsScope)
        .onChange(async (value) => {
          s.openTabsScope = value;
          await saveAndResync();
        }));

    // --- Parent folder files & indicators ------------------------------------
    new obsidian.Setting(containerEl).setName('Parent folder files & indicators').setHeading();

    const parentFileLabels = { hide: 'Hide', dim: 'Dim (reduced opacity)', off: 'Show normally' };
    new obsidian.Setting(containerEl)
      .setName('Files in parent folders')
      .setDesc(describeOptions([
        [parentFileLabels.hide, 'Hide files until you click or tap the folder.'],
        [parentFileLabels.dim, 'Keep files visible and clickable at reduced opacity.'],
        [parentFileLabels.off, 'Show files at full opacity.']
      ], 'Applies to files directly inside inactive folders that contain subfolders.'))
      .addDropdown(dropdown => dropdown
        .addOptions(parentFileLabels)
        .setValue(s.parentFileMode)
        .onChange(async (value) => {
          s.parentFileMode = value;
          if (value !== 'hide') plugin.clearAllFilters();
          if (value !== 'dim') plugin.clearAllDimmed();
          await saveAndResync();
          this.display();
        }));

    if (s.parentFileMode !== 'off') {
      new obsidian.Setting(containerEl)
        .setName('Apply to vault root files')
        .setDesc('Also hide or dim files placed at the vault root (e.g. Index.md).')
        .addToggle(toggle => toggle
          .setValue(s.hideRootFiles)
          .onChange(async (value) => {
            s.hideRootFiles = value;
            await saveAndResync();
          }));
    }

    if (s.parentFileMode === 'hide') {
      new obsidian.Setting(containerEl)
        .setName('Show hidden file counts')
        .setDesc('Show how many visible files are hidden next to each folder name.')
        .addToggle(toggle => toggle
          .setValue(s.showHiddenBadges)
          .onChange(async (value) => {
            s.showHiddenBadges = value;
            await plugin.saveSettings();
            plugin.updateAllFolderMeta();
          }));

      new obsidian.Setting(containerEl)
        .setName('Show vault root count on toolbar button')
        .setDesc('Show the number of hidden vault root files as a badge on the top-right of the toolbar button.')
        .addToggle(toggle => toggle
          .setValue(s.showRootBadge)
          .onChange(async (value) => {
            s.showRootBadge = value;
            await plugin.saveSettings();
            plugin.updateAllFolderMeta();
          }));
    }

    new obsidian.Setting(containerEl)
      .setName('Show folder state indicators')
      .setDesc('Show a subtle icon on folders kept open by a rule, recent history, open tabs, or widened scope (hover for reason).')
      .addToggle(toggle => toggle
        .setValue(s.showScopeIndicators)
        .onChange(async (value) => {
          s.showScopeIndicators = value;
          await plugin.saveSettings();
          plugin.updateAllFolderMeta();
        }));

    // --- Folder rules --------------------------------------------------------
    new obsidian.Setting(containerEl)
      .setName('Folder rules')
      .setDesc(this.app.isMobile
        ? 'The active note and folders set to Always show files keep their paths open.'
        : 'The active note and folders set to Always show files keep their paths open. You can also change rules from a folder\'s right-click menu.')
      .setHeading();

    const ruleSettings = [
      ['alwaysExpandFolders', 'Always expand', 'These folders always stay open (their own files still follow the parent-folder file setting).', false],
      ['alwaysShowFilesFolders', 'Always show files', 'Show these folders and their files, opening any ancestors needed to reach them. This also supports the vault root (/).', true],
      ['alwaysCollapseFolders', 'Always collapse', 'Close these folders unless needed to reach the active note or a folder set to Always show files.', false]
    ];
    for (const [key, name, desc, allowRoot] of ruleSettings) {
      new obsidian.Setting(containerEl)
        .setName(name)
        .setDesc(desc)
        .addButton(btn => btn
          .setButtonText('Add folder')
          .onClick(() => {
            const existing = new Set(s[key]);
            const candidates = plugin.getAllVaultFolders(allowRoot)
              .filter(f => !existing.has(f.path));
            if (candidates.length === 0) {
              new obsidian.Notice('Active Folder Scope: all folders are already in this list.');
              return;
            }
            new FolderSuggestModal(
              this.app,
              candidates,
              `Select a folder for "${name}"...`,
              async (folder) => {
                await plugin.addFolderRule(key, folder.path);
                this.display();
              }
            ).open();
          }));

      const listEl = containerEl.createDiv({ cls: 'afs-rule-list' });
      if (s[key].length === 0) {
        listEl.createSpan({ cls: 'afs-rule-empty', text: 'No folders added.' });
      } else {
        for (const path of s[key]) {
          const exists = plugin.folderExists(path);
          const chip = listEl.createDiv({ cls: `afs-rule-chip${exists ? '' : ' is-missing'}` });
          chip.createSpan({
            cls: 'afs-rule-chip-path',
            text: path === '/' ? '/ (Vault root)' : path,
            attr: exists ? {} : { 'aria-label': 'Folder not found in vault' }
          });
          const removeBtn = chip.createEl('button', {
            cls: 'clickable-icon afs-rule-chip-remove',
            attr: { type: 'button', 'aria-label': `Remove ${path}` }
          });
          obsidian.setIcon(removeBtn, 'x');
          removeBtn.addEventListener('click', async () => {
            await plugin.removeFolderRule(key, path);
            this.display();
          });
        }
      }
    }

    // --- Toolbar -------------------------------------------------------------
    new obsidian.Setting(containerEl).setName('Toolbar').setHeading();

    new obsidian.Setting(containerEl)
      .setName('Show File Explorer header button')
      .setDesc(this.app.isMobile
        ? 'Show the scope mode button in the File Explorer header (right after Collapse/Expand All).'
        : 'Show the scope mode button in the File Explorer header (right after Collapse/Expand All). Right-click it to switch expand modes or run actions.')
      .addToggle(toggle => toggle
        .setValue(s.showExplorerButton)
        .onChange(async (value) => {
          s.showExplorerButton = value;
          await plugin.saveSettings();
          plugin.injectExplorerButtons();
        }));
  }
}

module.exports = class ActiveFolderScopePlugin extends obsidian.Plugin {
  async onload() {
    this.unloaded = false;
    this.initRetryTimer = null;
    this.initRetries = 0;
    this.filterApiWarned = false;
    this.settings = Object.assign({}, DEFAULT_SETTINGS);

    // Per-tree state: tree -> { view, revealed, filterFn, lastAppliedKey, pendingFolds, activeFile, activeFolder, hasDimmed }
    this.treeStates = new WeakMap();
    this.folderStructure = new WeakMap();
    this.treePatchUninstallers = new Map();
    this.patchedRenamePrototypes = new WeakSet();
    this.metaEls = new WeakMap();
    this.injectedButtons = new Set();
    this.folderClickPatched = false;
    this.revealPatched = false;
    this.ownFilterCall = false;

    // Folder of the focused note, recent folders (most recent first), last opened file per folder
    this.focusPath = null;
    this.recentFolders = [];
    this.lastFileByFolder = new Map();
    // Temporary widened parent folder (set by "Widen scope to parent folder")
    this.widenedRoot = null;
    this.scope = {
      focusPath: null,
      recentSet: new Set(),
      tabSet: new Set(),
      ruleShowSet: new Set(),
      ruleShowPaths: new Set(),
      widenedSet: new Set(),
      visible: new Set(),
      key: ''
    };

    this.debouncedSync = debounce(() => this.syncScope(false), 80);
    this.requestResync = debounce(() => this.syncScope(true), 150);

    await this.loadSettings();
    if (this.unloaded) return;

    this.addCommand({
      id: 'toggle-scope',
      name: 'Toggle scope mode',
      callback: () => this.toggleScope()
    });
    this.addCommand({
      id: 'apply-scope',
      name: 'Apply scope now (turn on and re-fold the tree)',
      callback: () => this.enableScope()
    });
    this.addCommand({
      id: 'turn-off-keep-folds',
      name: 'Turn off scope mode and keep current folders',
      callback: () => this.disableScope(false)
    });
    this.addCommand({
      id: 'cycle-expand-mode',
      name: 'Cycle expand mode (Full tree / Depth / Active path)',
      callback: () => this.cycleExpandMode()
    });
    this.addCommand({
      id: 'reveal-hidden-files',
      name: 'Reveal hidden files (including vault root)',
      callback: () => this.revealAllHiddenFiles()
    });
    this.addCommand({
      id: 'switch-to-previous-folder',
      name: 'Switch to previous folder',
      callback: () => this.switchToPreviousFolder()
    });
    this.addCommand({
      id: 'jump-to-folder',
      name: 'Jump to folder (open its most recent note)',
      callback: () => this.promptJumpToFolder()
    });
    this.addCommand({
      id: 'widen-scope-to-parent',
      name: 'Widen scope to parent folder',
      callback: () => this.widenScopeToParent()
    });
    this.addCommand({
      id: 'reset-widened-scope',
      name: 'Reset widened scope',
      callback: () => this.resetWidenedScope()
    });

    this.app.workspace.onLayoutReady(() => {
      if (this.unloaded) return;
      this.trackFocus(this.app.workspace.getActiveFile());
      this.injectExplorerButtons();
      this.installExplorerPatches();
      if (this.settings.scopeEnabled) this.requestResync();
      else if (this.restorePendingFolds()) this.saveSettings();
    });

    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        if (this.unloaded) return;
        this.injectExplorerButtons();
        this.installExplorerPatches();
        if (this.settings.scopeEnabled) this.debouncedSync();
        else if (this.restorePendingFolds()) this.saveSettings();
      })
    );

    this.registerEvent(
      this.app.workspace.on('file-open', (file) => {
        if (file) {
          this.trackFocus(file);
        } else {
          this.clearActiveFileCache();
        }
        if (this.settings.scopeEnabled) this.debouncedSync();
      })
    );

    this.registerEvent(
      this.app.workspace.on('active-leaf-change', () => {
        if (this.settings.scopeEnabled && this.settings.openTabsScope !== 'off') this.debouncedSync();
      })
    );

    this.registerEvent(
      this.app.vault.on('create', (file) => {
        if (this.app.workspace.layoutReady === false) return;
        if (file instanceof obsidian.TFolder) {
          this.queueFold(file, 'open');
          this.onSubfolderAdded(file.parent);
        }
        if (this.settings.scopeEnabled) this.debouncedSync();
      })
    );

    this.registerEvent(
      this.app.vault.on('delete', (file) => {
        if (this.app.workspace.layoutReady === false) return;
        if (file instanceof obsidian.TFolder) {
          this.pruneDeletedFolder(file.path);
          this.onSubfolderRemoved(parentPathOfPath(file.path));
        } else if (file instanceof obsidian.TFile) {
          const parentPath = parentPathOf(file) || parentPathOfPath(file.path);
          if (this.lastFileByFolder.get(parentPath) === file.path) {
            this.lastFileByFolder.delete(parentPath);
          }
        }
        if (this.settings.scopeEnabled) this.debouncedSync();
      })
    );

    this.registerEvent(
      this.app.vault.on('rename', (file, oldPath) => {
        if (this.app.workspace.layoutReady === false) return;
        if (file instanceof obsidian.TFolder) {
          const inPlaceRename = parentPathOf(file) === parentPathOfPath(oldPath);
          this.remapPaths(oldPath, file.path, { inPlaceRename });
          if (!inPlaceRename) {
            this.onSubfolderRemoved(parentPathOfPath(oldPath));
            this.onSubfolderAdded(file.parent);
          }
        } else if (file instanceof obsidian.TFile) {
          const oldParent = parentPathOfPath(oldPath);
          const newParent = parentPathOf(file);
          if (this.lastFileByFolder.get(oldParent) === oldPath) {
            if (oldParent === newParent) this.lastFileByFolder.set(newParent, file.path);
            else this.lastFileByFolder.delete(oldParent);
          }
          if (file === this.app.workspace.getActiveFile()) {
            // The active note moved to another folder: follow it without counting a visit
            if (newParent !== oldParent) {
              this.focusPath = newParent;
              this.resetWidenedIfOutside(newParent);
            }
            if (newParent) this.lastFileByFolder.set(newParent, file.path);
          }
        }
        if (this.settings.scopeEnabled) this.debouncedSync();
      })
    );

    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => this.addFolderRuleMenuItems(menu, file))
    );

    this.addSettingTab(new ActiveFolderScopeSettingTab(this.app, this));
  }

  onunload() {
    this.unloaded = true;
    if (this.initRetryTimer) {
      clearTimeout(this.initRetryTimer);
      this.initRetryTimer = null;
    }
    if (this.debouncedSync) this.debouncedSync.cancel();
    if (this.requestResync) this.requestResync.cancel();
    this.clearAllFilters();
    this.clearAllDimmed();
    this.clearAllFolderMeta();
    this.restoreFoldsOnUnload();
    this.removeAllExplorerButtons();
    this.uninstallAllTreePatches();
    // Prototype-level method patches are removed by the uninstallers registered via this.register()
  }

  async loadSettings() {
    const raw = await this.loadData();
    if (this.unloaded) return;
    const data = Object.assign({}, raw);
    let migrated = false;

    // 1.2.x migration: autoApplyOnFileOpen -> scopeEnabled
    if (data.scopeEnabled === undefined && typeof data.autoApplyOnFileOpen === 'boolean') {
      data.scopeEnabled = data.autoApplyOnFileOpen;
      migrated = true;
    }
    if ('autoApplyOnFileOpen' in data) {
      delete data.autoApplyOnFileOpen;
      migrated = true;
    }
    // 1.3.x migration: hideParentFolderFiles -> parentFileMode
    if (data.parentFileMode === undefined && typeof data.hideParentFolderFiles === 'boolean') {
      data.parentFileMode = data.hideParentFolderFiles ? 'hide' : 'off';
      migrated = true;
    }
    if ('hideParentFolderFiles' in data) {
      delete data.hideParentFolderFiles;
      migrated = true;
    }

    const settings = Object.assign({}, DEFAULT_SETTINGS, data);
    for (const key of RULE_KEYS) {
      settings[key] = sanitizePathList(settings[key]);
    }
    if (!EXPAND_MODES.includes(settings.expandMode)) settings.expandMode = DEFAULT_SETTINGS.expandMode;
    if (!OPEN_TABS_MODES.includes(settings.openTabsScope)) settings.openTabsScope = DEFAULT_SETTINGS.openTabsScope;
    if (!PARENT_FILE_MODES.includes(settings.parentFileMode)) settings.parentFileMode = DEFAULT_SETTINGS.parentFileMode;
    settings.expandDepth = clampInt(settings.expandDepth, 1, 6, DEFAULT_SETTINGS.expandDepth);
    settings.recentFolderCount = clampInt(settings.recentFolderCount, 0, 5, DEFAULT_SETTINGS.recentFolderCount);
    settings.foldSnapshot = sanitizeSnapshot(settings.foldSnapshot);
    const restored = this.app.loadLocalStorage(RESTORED_KEY);
    if (Array.isArray(restored)) settings.foldSnapshot = dropSnapshots(settings.foldSnapshot, restored);
    this.settings = settings;

    if (migrated || restored) await this.saveSettings();
    if (restored) this.app.saveLocalStorage(RESTORED_KEY, null);
  }

  saveSettings() {
    const previous = this.settingsWrite || Promise.resolve();
    this.settingsWrite = previous.catch(() => {}).then(() => this.saveData(this.settings));
    return this.settingsWrite;
  }

  getExplorerLeaves() {
    return this.app.workspace.getLeavesOfType('file-explorer');
  }

  getExplorerViews() {
    return this.getExplorerLeaves()
      .map(leaf => leaf.view)
      .filter(view => view && view.fileItems && view.tree);
  }

  getExplorerKey(view) {
    return view.leaf?.id;
  }

  folderItemsOf(view) {
    return Object.values(view.fileItems).filter(item =>
      item && item.file instanceof obsidian.TFolder && !isRootFolder(item.file)
    );
  }

  folderExists(path) {
    if (path === '/') return true;
    return this.app.vault.getAbstractFileByPath(path) instanceof obsidian.TFolder;
  }

  getAllVaultFolders(includeRoot = false) {
    const folders = this.app.vault.getAllLoadedFiles()
      .filter(f => f instanceof obsidian.TFolder && (includeRoot || !isRootFolder(f)));
    return folders.sort((a, b) => {
      if (isRootFolder(a)) return -1;
      if (isRootFolder(b)) return 1;
      return a.path.localeCompare(b.path);
    });
  }

  /** True when Obsidian can open `file` internally (never launching an external OS app). */
  isFileSupported(file) {
    if (!(file instanceof obsidian.TFile)) return false;
    const reg = this.app.viewRegistry;
    if (reg && typeof reg.isExtensionRegistered === 'function') {
      return Boolean(reg.isExtensionRegistered(file.extension));
    }
    return file.extension === 'md';
  }

  /** True when Obsidian displays `file` in the File Explorer (respects `showUnsupportedFiles`). */
  isFileDisplayed(file, view) {
    if (!(file instanceof obsidian.TFile)) return false;
    const item = view && view.fileItems && view.fileItems[file.path];
    if (item && typeof item.shouldDisplay === 'function') {
      return Boolean(item.shouldDisplay());
    }
    if (typeof this.app.vault.getConfig === 'function' && this.app.vault.getConfig('showUnsupportedFiles')) {
      return true;
    }
    return this.isFileSupported(file);
  }

  clearActiveFileCache() {
    for (const view of this.getExplorerViews()) {
      const state = this.treeStates.get(view.tree);
      if (state) {
        state.activeFile = null;
        state.activeFolder = null;
      }
    }
  }

  invalidateAppliedKeys() {
    this.folderStructure = new WeakMap();
    for (const view of this.getExplorerViews()) {
      const state = this.treeStates.get(view.tree);
      if (state) state.lastAppliedKey = undefined;
    }
  }

  /**
   * Queues a fold check for one folder in every explorer already in sync with the scope.
   * The rest of the tree keeps the folds and scroll position you set by hand.
   */
  queueFold(folder, action) {
    if (!this.settings.scopeEnabled || isRootFolder(folder)) return;
    for (const view of this.getExplorerViews()) {
      const state = this.treeStates.get(view.tree);
      if (state) state.pendingFolds.set(folder, action);
    }
  }

  /** A leaf folder that gets its first subfolder becomes a parent folder: open it if the expand mode says so. */
  onSubfolderAdded(parent) {
    this.folderStructure = new WeakMap();
    if (!(parent instanceof obsidian.TFolder)) return;
    const subfolders = parent.children.filter(child => child instanceof obsidian.TFolder);
    if (subfolders.length === 1) this.queueFold(parent, 'open');
  }

  /** A parent folder that loses its last subfolder becomes a leaf folder: close it if it is out of scope. */
  onSubfolderRemoved(parentPath) {
    this.folderStructure = new WeakMap();
    const parent = this.app.vault.getAbstractFileByPath(parentPath);
    if (parent instanceof obsidian.TFolder && !hasSubfolders(parent)) this.queueFold(parent, 'close');
  }

  // ---------------------------------------------------------------------------
  // Scope mode on/off & expand mode switching
  // ---------------------------------------------------------------------------

  async toggleScope() {
    if (this.settings.scopeEnabled) await this.disableScope(true);
    else await this.enableScope();
  }

  /** Turns scope mode on (remembering each explorer's current folders) or, if already on, re-folds the tree. */
  async enableScope() {
    const wasEnabled = this.settings.scopeEnabled;
    this.settings.scopeEnabled = true;
    this.widenedRoot = null;
    this.trackFocus(this.app.workspace.getActiveFile());
    const snapshotWrite = this.syncScope(true);
    this.updateButtons();
    if (snapshotWrite) await snapshotWrite;
    else if (!wasEnabled) await this.saveSettings();
  }

  /** Turns scope mode off; with `restore`, reopens each non-searching explorer's previous folders. */
  async disableScope(restore) {
    this.debouncedSync.cancel();
    this.requestResync.cancel();
    this.settings.scopeEnabled = false;
    if (!restore) this.settings.foldSnapshot = null;
    this.widenedRoot = null;
    this.invalidateAppliedKeys();
    this.clearAllFilters();
    this.clearAllDimmed();
    this.clearAllFolderMeta();
    if (restore) this.restorePendingFolds();
    this.updateButtons();
    await this.saveSettings();
  }

  async setExpandMode(mode) {
    if (!EXPAND_MODES.includes(mode)) return;
    this.settings.expandMode = mode;
    await this.saveSettings();
    if (this.settings.scopeEnabled) this.syncScope(true);
  }

  async cycleExpandMode() {
    const idx = EXPAND_MODES.indexOf(this.settings.expandMode);
    const next = EXPAND_MODES[(idx + 1) % EXPAND_MODES.length];
    await this.setExpandMode(next);
    const label = next === 'depth'
      ? `${EXPAND_MODE_LABELS[next]} (${this.settings.expandDepth})`
      : EXPAND_MODE_LABELS[next];
    new obsidian.Notice(`Active Folder Scope: expand mode → ${label}`);
  }

  getFoldSnapshots() {
    const { foldSnapshot } = this.settings;
    if (!Array.isArray(foldSnapshot)) return { ...foldSnapshot };
    const snapshots = {};
    for (const view of this.getExplorerViews()) {
      const key = this.getExplorerKey(view);
      if (key) snapshots[key] = foldSnapshot;
    }
    return snapshots;
  }

  restorePendingFolds() {
    const snapshot = this.settings.foldSnapshot;
    if (!snapshot || this.settings.scopeEnabled || this.app.workspace.layoutReady === false) return false;
    const snapshots = this.getFoldSnapshots();
    const liveKeys = new Set(this.getExplorerLeaves().map(leaf => leaf.id));
    let changed = false;
    for (const key of Object.keys(snapshots)) {
      if (!liveKeys.has(key)) {
        delete snapshots[key];
        changed = true;
      }
    }
    for (const view of this.getExplorerViews()) {
      if (view.searchQuery || view.fileBeingRenamed || view.ready === false) continue;
      const key = this.getExplorerKey(view);
      const list = snapshots[key];
      if (!Array.isArray(list)) continue;
      this.restoreFolds(view, list);
      delete snapshots[key];
      changed = true;
    }
    if (changed) this.settings.foldSnapshot = Object.keys(snapshots).length ? snapshots : null;
    return changed;
  }

  /** Opens exactly the folders in `expandedPaths` and closes the rest. */
  restoreFolds(view, expandedPaths) {
    const expanded = new Set(expandedPaths);
    let anyExpanded = false;
    const items = this.folderItemsOf(view)
      .sort((a, b) => depthOf(a.file.path) - depthOf(b.file.path));
    for (const item of items) {
      const collapse = !expanded.has(item.file.path);
      if (!collapse) anyExpanded = true;
      if (typeof item.setCollapsed === 'function' && Boolean(item.collapsed) !== collapse) {
        item.setCollapsed(collapse, false);
      }
    }
    this.finishTreeUpdate(view, { allCollapsed: !anyExpanded });
  }

  /**
   * Puts your folders back before the plugin goes away; uninstalling deletes the snapshot for good.
   * Saved settings stay untouched (uninstalling removes the plugin folder right after this), so scope
   * mode resumes when the plugin is enabled again. RESTORED_KEY then marks the snapshot as outdated.
   */
  restoreFoldsOnUnload() {
    if (!this.settings.foldSnapshot || this.app.workspace.layoutReady === false) return;
    const snapshots = this.getFoldSnapshots();
    const restored = [];
    for (const view of this.getExplorerViews()) {
      // A search only filters the tree, so its folders can be restored too
      if (view.fileBeingRenamed || view.ready === false) continue;
      const key = this.getExplorerKey(view);
      if (!Array.isArray(snapshots[key])) continue;
      this.restoreFolds(view, snapshots[key]);
      // Store the folds now, so they cannot get out of step with RESTORED_KEY
      if (typeof view.tree.saveFolds === 'function') view.tree.saveFolds();
      restored.push(key);
    }
    if (restored.length) this.app.saveLocalStorage(RESTORED_KEY, restored);
  }

  // ---------------------------------------------------------------------------
  // Active folder set & folder navigation
  // ---------------------------------------------------------------------------

  resetWidenedIfOutside(path) {
    if (this.widenedRoot && (!path || !isSameOrAncestor(this.widenedRoot, path))) {
      this.widenedRoot = null;
    }
  }

  /** Records the folder of the focused note; the previous folder moves to the recent list. */
  trackFocus(file) {
    const path = parentPathOf(file);
    if (file instanceof obsidian.TFile && path) {
      this.lastFileByFolder.set(path, file.path);
    }
    if (path === this.focusPath) return;
    if (this.focusPath) {
      this.recentFolders = [this.focusPath, ...this.recentFolders.filter(p => p !== this.focusPath)];
    }
    this.recentFolders = this.recentFolders.filter(p => p !== path).slice(0, MAX_RECENT);
    this.focusPath = path;
    this.resetWidenedIfOutside(path);
  }

  getOpenTabFolders() {
    const mode = this.settings.openTabsScope;
    const folders = new Set();
    if (mode === 'off') return folders;

    const { workspace, vault } = this.app;
    workspace.iterateAllLeaves(leaf => {
      const root = typeof leaf.getRoot === 'function' ? leaf.getRoot() : null;
      if (root && (root === workspace.leftSplit || root === workspace.rightSplit)) return;
      if (mode === 'visible' && !this.isLeafVisible(leaf)) return;

      let path = leaf.view && leaf.view.file ? leaf.view.file.path : null;
      if (!path) {
        // Background tabs may not be loaded yet (deferred views): read the path from the state
        const state = leaf.getViewState();
        path = state && state.state && typeof state.state.file === 'string' ? state.state.file : null;
      }
      if (!path) return;
      const file = vault.getAbstractFileByPath(path);
      if (file instanceof obsidian.TFile && file.parent) folders.add(file.parent.path);
    });
    return folders;
  }

  isLeafVisible(leaf) {
    if (typeof leaf.isVisible === 'function') return leaf.isVisible();
    const el = leaf.view && leaf.view.containerEl;
    return !el || typeof el.isShown !== 'function' || el.isShown();
  }

  /** Folders whose files are shown: focused folder, recent folders, open tabs, widened parent, "always show files" rules. */
  computeScope() {
    const { settings } = this;
    const { vault } = this.app;
    const focusPath = this.focusPath;
    const recentSet = new Set();
    const tabSet = new Set();
    const ruleShowSet = new Set();
    const ruleShowPaths = new Set();
    const widenedSet = new Set();
    const visible = new Set();

    if (focusPath) visible.add(focusPath);

    let recentCount = 0;
    for (const path of this.recentFolders) {
      if (recentCount >= settings.recentFolderCount) break;
      if (path === focusPath || !this.folderExists(path)) continue;
      recentSet.add(path);
      visible.add(path);
      recentCount++;
    }
    for (const path of this.getOpenTabFolders()) {
      tabSet.add(path);
      visible.add(path);
    }
    for (const path of settings.alwaysShowFilesFolders) {
      if (!this.folderExists(path)) continue;
      ruleShowSet.add(path);
      visible.add(path);
      for (let ancestor = path; ancestor !== '/'; ancestor = parentPathOfPath(ancestor)) {
        ruleShowPaths.add(ancestor);
      }
    }
    if (this.widenedRoot && this.folderExists(this.widenedRoot)) {
      const wideFolder = this.widenedRoot === '/'
        ? vault.getRoot()
        : vault.getAbstractFileByPath(this.widenedRoot);
      if (wideFolder instanceof obsidian.TFolder) {
        widenedSet.add(wideFolder.path);
        visible.add(wideFolder.path);
        for (const child of wideFolder.children) {
          if (child instanceof obsidian.TFolder) {
            widenedSet.add(child.path);
            visible.add(child.path);
          }
        }
      }
    }

    // The focused folder only changes folds by itself when it overrides an "always collapse" rule
    const focusOverridesRule = Boolean(focusPath) &&
      settings.alwaysCollapseFolders.some(rule => isSameOrAncestor(rule, focusPath));
    const key = [...visible].sort().join('\n') +
      (focusOverridesRule ? `\n@${focusPath}` : '') +
      (this.widenedRoot ? `\n^${this.widenedRoot}` : '');
    return { focusPath, recentSet, tabSet, ruleShowSet, ruleShowPaths, widenedSet, visible, key };
  }

  shouldExpandFolder(folder, ctx) {
    const { path } = folder;
    if (ctx.focusPath && isSameOrAncestor(path, ctx.focusPath)) return true;
    if (ctx.ruleShowPaths.has(path)) return true;
    if (ctx.collapse.has(path)) return false;
    for (const target of ctx.visible) {
      if (isSameOrAncestor(path, target)) return true;
    }
    for (const target of ctx.expand) {
      if (isSameOrAncestor(path, target)) return true;
    }
    if (!hasSubfolders(folder)) return false;
    if (ctx.mode === 'path') return false;
    if (ctx.mode === 'depth') return depthOf(path) <= ctx.depth;
    return true;
  }

  getFoldContext(scope) {
    const { settings } = this;
    return {
      focusPath: scope.focusPath,
      visible: scope.visible,
      ruleShowPaths: scope.ruleShowPaths,
      collapse: new Set(settings.alwaysCollapseFolders),
      expand: settings.alwaysExpandFolders,
      mode: settings.expandMode,
      depth: settings.expandDepth
    };
  }

  /** Applies fold states shallow-to-deep and returns true when at least one folder stays expanded. */
  applyFolds(view, scope) {
    const ctx = this.getFoldContext(scope);
    let anyExpanded = false;
    const items = this.folderItemsOf(view)
      .sort((a, b) => depthOf(a.file.path) - depthOf(b.file.path));
    for (const item of items) {
      const collapse = !this.shouldExpandFolder(item.file, ctx);
      if (!collapse) anyExpanded = true;
      if (typeof item.setCollapsed === 'function' && Boolean(item.collapsed) !== collapse) {
        item.setCollapsed(collapse, false); // no animation
      }
    }
    return anyExpanded;
  }

  /** Applies queued folder structure changes without touching any other folder. */
  applyPendingFolds(view, scope, state) {
    if (state.pendingFolds.size === 0) return;
    const ctx = this.getFoldContext(scope);
    for (const [folder, action] of state.pendingFolds) {
      const item = view.fileItems[folder.path];
      if (!item || item.file !== folder || typeof item.setCollapsed !== 'function') continue;
      const expand = this.shouldExpandFolder(folder, ctx);
      if (action === 'open' && expand && item.collapsed) {
        item.setCollapsed(false, false);
      } else if (action === 'close' && !expand && !item.collapsed && !state.revealed.has(folder.path)) {
        item.setCollapsed(true, false);
      }
    }
    state.pendingFolds.clear();
  }

  /** Opens only the folders that lead to `file`. */
  openPathTo(view, file) {
    for (let folder = file.parent; folder && !isRootFolder(folder); folder = folder.parent) {
      const item = view.fileItems[folder.path];
      if (item && item.collapsed && typeof item.setCollapsed === 'function') item.setCollapsed(false, false);
    }
  }

  scrollToFile(view, file) {
    const { infinityScroll } = view.tree;
    if (!file || !view.fileItems[file.path] || !infinityScroll ||
        typeof infinityScroll.scrollIntoView !== 'function') return;
    const doScroll = () => {
      if (this.unloaded || !this.settings.scopeEnabled || view.fileBeingRenamed) return;
      const target = view.fileItems[file.path];
      if (target) infinityScroll.scrollIntoView(target);
    };
    const raf = view.containerEl?.win?.requestAnimationFrame ||
      (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null);
    if (raf) raf(doScroll);
    else doScroll();
  }

  finishTreeUpdate(view, { allCollapsed = false, revealFile = null } = {}) {
    const { tree } = view;
    if (typeof view.setIsAllCollapsed === 'function') view.setIsAllCollapsed(allCollapsed);
    if (tree.infinityScroll && typeof tree.infinityScroll.invalidateAll === 'function') {
      tree.infinityScroll.invalidateAll();
    }
    if (typeof tree.requestSaveFolds === 'function') tree.requestSaveFolds();
    this.scrollToFile(view, revealFile);
  }

  /**
   * Brings every File Explorer in line with the active folder set.
   * Tracks `lastAppliedKey` per tree so multiple explorers, newly opened explorers,
   * and searches all re-fold accurately without disturbing manual expansions. While the folder set
   * stays the same, only a newly active note's path and structurally changed folders are touched.
   */
  syncScope(force) {
    if (this.unloaded || !this.settings.scopeEnabled) return;
    this.installExplorerPatches();

    const scope = this.computeScope();
    this.scope = scope;

    const allViews = this.getExplorerViews();
    const readyViews = allViews.filter(view => !view.searchQuery && view.ready !== false);
    if (readyViews.length === 0) {
      // Startup deferred explorer views may not be ready yet: retry briefly
      const hasPending = this.getExplorerLeaves().length > 0 && allViews.every(v => !v.searchQuery);
      if (hasPending && this.initRetries < MAX_INIT_RETRIES && !this.initRetryTimer) {
        this.initRetries++;
        this.initRetryTimer = setTimeout(() => {
          this.initRetryTimer = null;
          if (!this.unloaded && this.settings.scopeEnabled) {
            this.injectExplorerButtons();
            this.installExplorerPatches();
            this.syncScope(true);
          }
        }, 250);
      }
      return;
    }
    this.initRetries = 0;

    const mode = this.settings.parentFileMode;
    const activeFile = this.app.workspace.getActiveFile();
    const snapshots = this.getFoldSnapshots();
    let captured = false;

    for (const view of readyViews) {
      const state = this.getTreeState(view.tree, view);
      if (view.fileBeingRenamed) {
        // The tree can unmount the inline editor when its parent folds.
        if (force) state.lastAppliedKey = undefined;
        state.renameSyncPending = true;
        continue;
      }
      const hasFilterApi = this.hasTreeFilterApi(view.tree);
      const foreignFilter = Boolean(view.tree.filter && !this.isFilterActive(view.tree));
      const effectiveMode = (mode === 'hide' && !hasFilterApi) ? 'dim' : mode;

      if (mode === 'hide' && !hasFilterApi && !this.filterApiWarned) {
        this.filterApiWarned = true;
        new obsidian.Notice('Active Folder Scope: File Explorer filter API unavailable; falling back to Dim mode.');
      }

      const refold = force || state.lastAppliedKey !== scope.key;

      let anyExpanded = true;
      if (refold) {
        if (effectiveMode === 'hide' && !foreignFilter) state.revealed.clear();
        const key = this.getExplorerKey(view);
        if (key && !Array.isArray(snapshots[key])) {
          snapshots[key] = this.folderItemsOf(view).filter(item => !item.collapsed).map(item => item.file.path);
          captured = true;
        }
        anyExpanded = this.applyFolds(view, scope);
        state.pendingFolds.clear();
      } else {
        this.applyPendingFolds(view, scope, state);
      }

      // Object identity, so renaming the active note in place does not count as a new note
      let noteChanged = false;
      if (!activeFile) {
        state.activeFile = null;
        state.activeFolder = null;
      } else if (state.activeFile !== activeFile || state.activeFolder !== activeFile.parent) {
        noteChanged = true;
        state.activeFile = activeFile;
        state.activeFolder = activeFile.parent;
        if (!refold) this.openPathTo(view, activeFile);
      }

      if (effectiveMode === 'hide') {
        this.clearDimmed(view);
        if (!foreignFilter) this.applyFilter(view);
      } else if (effectiveMode === 'dim') {
        this.clearFilter(view.tree);
        this.applyDimmed(view);
      } else {
        this.clearFilter(view.tree);
        this.clearDimmed(view);
      }

      if (refold) {
        this.finishTreeUpdate(view, {
          allCollapsed: !anyExpanded,
          revealFile: state.renameSyncPending ? null : activeFile
        });
        state.lastAppliedKey = scope.key;
      } else if (noteChanged && !state.renameSyncPending) {
        this.scrollToFile(view, activeFile);
      }
      state.renameSyncPending = false;
      this.updateFolderMeta(view);
    }
    if (captured || Array.isArray(this.settings.foldSnapshot)) {
      this.settings.foldSnapshot = snapshots;
      return this.saveSettings();
    }
  }

  pickFileInFolder(folder) {
    const lastPath = this.lastFileByFolder.get(folder.path);
    if (lastPath) {
      const lastFile = this.app.vault.getAbstractFileByPath(lastPath);
      if (lastFile instanceof obsidian.TFile && lastFile.parent === folder && this.isFileSupported(lastFile)) {
        return lastFile;
      }
    }
    const supported = folder.children.filter(c => c instanceof obsidian.TFile && this.isFileSupported(c));
    if (supported.length === 0) return null;
    const mdFiles = supported.filter(f => f.extension === 'md');
    const pool = mdFiles.length > 0 ? mdFiles : supported;
    return pool.reduce((best, cur) => {
      const bestMtime = best.stat ? best.stat.mtime : 0;
      const curMtime = cur.stat ? cur.stat.mtime : 0;
      return curMtime > bestMtime ? cur : best;
    }, pool[0]);
  }

  async openFolder(folder) {
    const file = this.pickFileInFolder(folder);
    if (file) {
      const leaf = this.app.workspace.getLeaf(false);
      if (leaf && typeof leaf.openFile === 'function') {
        await leaf.openFile(file);
        return;
      }
    }
    // No openable notes directly inside: reveal and expand it in File Explorer
    for (const view of this.getExplorerViews()) {
      const item = view.fileItems[folder.path];
      if (item && typeof item.setCollapsed === 'function') item.setCollapsed(false, false);
      if (typeof view.revealInFolder === 'function') view.revealInFolder(folder);
    }
    new obsidian.Notice(`Active Folder Scope: no supported notes directly inside "${folder.path}".`);
  }

  async switchToPreviousFolder() {
    const prevPath = this.recentFolders.find(p => p !== this.focusPath && this.folderExists(p));
    if (!prevPath) {
      new obsidian.Notice('Active Folder Scope: no previous folder yet.');
      return;
    }
    const folder = prevPath === '/'
      ? this.app.vault.getRoot()
      : this.app.vault.getAbstractFileByPath(prevPath);
    if (folder instanceof obsidian.TFolder) await this.openFolder(folder);
  }

  promptJumpToFolder() {
    const recentRank = new Map(this.recentFolders.map((p, i) => [p, i]));
    const folders = this.getAllVaultFolders(true).sort((a, b) => {
      const ra = recentRank.has(a.path) ? recentRank.get(a.path) : Infinity;
      const rb = recentRank.has(b.path) ? recentRank.get(b.path) : Infinity;
      if (ra !== rb) return ra - rb;
      if (isRootFolder(a)) return -1;
      if (isRootFolder(b)) return 1;
      return a.path.localeCompare(b.path);
    });
    new FolderSuggestModal(
      this.app,
      folders,
      'Jump to folder (opens its most recent note)...',
      (folder) => this.openFolder(folder)
    ).open();
  }

  async widenScopeToParent() {
    if (!this.settings.scopeEnabled) {
      await this.enableScope();
    }
    const base = this.widenedRoot || this.focusPath || parentPathOf(this.app.workspace.getActiveFile());
    if (!base || base === '/') {
      new obsidian.Notice('Active Folder Scope: already at vault root.');
      return;
    }
    this.widenedRoot = parentPathOfPath(base);
    this.syncScope(true);
    const label = this.widenedRoot === '/' ? 'vault root (/)' : this.widenedRoot;
    new obsidian.Notice(`Active Folder Scope: widened to ${label}.`);
  }

  resetWidenedScope() {
    if (!this.widenedRoot) {
      new obsidian.Notice('Active Folder Scope: scope is not currently widened.');
      return;
    }
    this.widenedRoot = null;
    if (this.settings.scopeEnabled) this.syncScope(true);
    new obsidian.Notice('Active Folder Scope: reset widened scope.');
  }

  // ---------------------------------------------------------------------------
  // Parent-folder file filter & dim mode
  // ---------------------------------------------------------------------------

  hasTreeFilterApi(tree) {
    return Boolean(tree && typeof tree.setSearchFilter === 'function' && typeof tree.applySearchFilter === 'function');
  }

  getTreeState(tree, view) {
    let state = this.treeStates.get(tree);
    if (!state) {
      state = {
        view,
        revealed: new Set(),
        filterFn: null,
        lastAppliedKey: undefined,
        pendingFolds: new Map(),
        activeFile: null,
        activeFolder: null,
        hasDimmed: false
      };
      state.filterFn = (item) => this.shouldShowItem(item, state);
      this.treeStates.set(tree, state);
    }
    if (view) state.view = view;
    return state;
  }

  isFilterActive(tree) {
    const state = tree && this.treeStates.get(tree);
    return Boolean(state && tree.filter === state.filterFn);
  }

  /** Returns false only for files placed directly inside a folder containing subfolders. */
  shouldShowParentFile(file, state) {
    const parent = file && file.parent;
    if (!parent) return true;
    if (this.scope.visible.has(parent.path)) return true;
    if (state && state.revealed.has(parent.path)) return true;
    if (isRootFolder(parent)) return !this.settings.hideRootFiles;
    const childCount = parent.children.length;
    let structure = this.folderStructure.get(parent);
    if (structure?.childCount !== childCount) {
      structure = { childCount, hasSubfolders: hasSubfolders(parent) };
      this.folderStructure.set(parent, structure);
    }
    return !structure.hasSubfolders;
  }

  shouldShowItem(item, state) {
    const file = item && item.file;
    if (!(file instanceof obsidian.TFile)) return true;
    return this.shouldShowParentFile(file, state);
  }

  setTreeFilter(tree, filterFn) {
    if (!tree || typeof tree.setSearchFilter !== 'function') return;
    this.ownFilterCall = true;
    try {
      tree.setSearchFilter(filterFn);
    } finally {
      this.ownFilterCall = false;
    }
  }

  applyFilter(view) {
    const { tree } = view;
    if (!this.hasTreeFilterApi(tree)) return;

    // Never override the File Explorer's own search filter (or anyone else's)
    if (view.searchQuery) return;
    if (tree.filter && !this.isFilterActive(tree)) return;

    const state = this.getTreeState(tree, view);

    if (tree.filter === state.filterFn) {
      tree.applySearchFilter();
    } else {
      this.setTreeFilter(tree, state.filterFn);
    }
  }

  /** Re-runs the active filter after the revealed set changed. */
  refreshFilter(view) {
    view.tree.applySearchFilter();
    this.updateFolderMeta(view);
  }

  clearFilter(tree) {
    if (!this.isFilterActive(tree)) return;
    const state = this.getTreeState(tree);
    state.revealed.clear();
    this.setTreeFilter(tree, null);
    if (state.view) this.updateFolderMeta(state.view);
  }

  clearAllFilters() {
    for (const view of this.getExplorerViews()) {
      this.clearFilter(view.tree);
    }
  }

  applyDimmed(view) {
    const mode = this.settings.parentFileMode;
    const active = this.settings.scopeEnabled && !view.searchQuery &&
      (mode === 'dim' || (mode === 'hide' && !this.hasTreeFilterApi(view.tree)));
    const state = this.getTreeState(view.tree, view);
    if (!active && !state.hasDimmed) return;
    let anyDimmed = false;
    for (const item of Object.values(view.fileItems)) {
      if (!item || !(item.file instanceof obsidian.TFile) || !item.selfEl) continue;
      const shouldDim = active && this.isFileDisplayed(item.file, view) && !this.shouldShowParentFile(item.file, null);
      if (shouldDim) anyDimmed = true;
      item.selfEl.toggleClass(DIMMED_CLS, shouldDim);
    }
    state.hasDimmed = anyDimmed;
  }

  clearDimmed(view) {
    const state = view.tree && this.treeStates.get(view.tree);
    if (state && !state.hasDimmed) return;
    for (const item of Object.values(view.fileItems)) {
      if (item && item.selfEl) item.selfEl.toggleClass(DIMMED_CLS, false);
    }
    if (state) state.hasDimmed = false;
  }

  clearAllDimmed() {
    for (const view of this.getExplorerViews()) this.clearDimmed(view);
  }

  /** Makes a single hidden file visible by revealing its parent folder's files. */
  revealFileInScope(view, file) {
    const tree = view && view.tree;
    if (!this.isFilterActive(tree)) return;
    if (!(file instanceof obsidian.TFile) || !file.parent) return;

    const state = this.getTreeState(tree, view);
    if (this.shouldShowItem({ file }, state)) return;
    state.revealed.add(file.parent.path);
    this.refreshFilter(view);
  }

  /** Command: shows every displayable file the parent-folder filter currently hides (root files included). */
  revealAllHiddenFiles() {
    const revealedPaths = new Set();
    for (const view of this.getExplorerViews()) {
      const { tree } = view;
      if (!this.isFilterActive(tree)) continue;

      const state = this.getTreeState(tree, view);
      const hiddenFiles = Object.values(view.fileItems)
        .map(item => item && item.file)
        .filter(file =>
          file instanceof obsidian.TFile &&
          file.parent &&
          this.isFileDisplayed(file, view) &&
          !this.shouldShowItem({ file }, state)
        );
      if (hiddenFiles.length === 0) continue;
      for (const file of hiddenFiles) {
        state.revealed.add(file.parent.path);
        revealedPaths.add(file.path);
      }
      this.refreshFilter(view);
    }
    const count = revealedPaths.size;
    new obsidian.Notice(count > 0
      ? `Active Folder Scope: revealed ${count} hidden file(s).`
      : 'Active Folder Scope: no hidden files in the current scope.');
  }

  /**
   * Folder title click while scope mode is active:
   * 1. Parent folder with hidden displayable files (hide mode): reveal its files instead of collapsing it.
   * 2. Collapsed leaf folder (singleLeafBrowse on): collapse other manually-opened inactive leaf folders.
   * Returns true when the click was fully handled (suppressing native toggle).
   */
  handleFolderClick(folderItem, evt) {
    const view = folderItem.view;
    const tree = view && view.tree;
    if (!this.settings.scopeEnabled || !tree || view.searchQuery) return false;
    if (!isPlainActivation(evt)) return false;

    const folder = folderItem.file;
    if (!(folder instanceof obsidian.TFolder) || view.fileBeingRenamed === folder) return false;

    // 1. Reveal hidden displayable files inside a parent folder
    if (this.settings.parentFileMode === 'hide' && this.isFilterActive(tree)) {
      const state = this.getTreeState(tree, view);
      const hasHiddenFiles = folder.children.some(child =>
        child instanceof obsidian.TFile &&
        this.isFileDisplayed(child, view) &&
        !this.shouldShowItem({ file: child }, state)
      );
      if (hasHiddenFiles) {
        if (folderItem.collapsed) {
          state.revealed.add(folder.path);
          this.refreshFilter(view);
          return false;
        }
        if (evt && typeof tree.handleItemSelection === 'function' && tree.handleItemSelection(evt, folderItem)) {
          return true;
        }
        state.revealed.add(folder.path);
        this.refreshFilter(view);
        return true;
      }
    }

    // 2. Single leaf browse (peek mode): close other manually-opened inactive leaf folders
    if (this.settings.singleLeafBrowse && folderItem.collapsed && !hasSubfolders(folder)) {
      const alwaysExpand = new Set(this.settings.alwaysExpandFolders);
      let collapsedAny = false;
      for (const item of this.folderItemsOf(view)) {
        if (item === folderItem || item.collapsed) continue;
        if (hasSubfolders(item.file)) continue;
        if (this.scope.visible.has(item.file.path) || alwaysExpand.has(item.file.path)) continue;
        if (typeof item.setCollapsed === 'function') {
          item.setCollapsed(true, false);
          collapsedAny = true;
        }
      }
      if (collapsedAny) {
        if (tree.infinityScroll && typeof tree.infinityScroll.invalidateAll === 'function') {
          tree.infinityScroll.invalidateAll();
        }
        if (typeof tree.requestSaveFolds === 'function') tree.requestSaveFolds();
      }
    }

    return false;
  }

  // ---------------------------------------------------------------------------
  // Folder state indicators & hidden file badges
  // ---------------------------------------------------------------------------

  countHiddenFiles(folder, state, view) {
    let count = 0;
    for (const child of folder.children) {
      if (child instanceof obsidian.TFile &&
          this.isFileDisplayed(child, view) &&
          !this.shouldShowItem({ file: child }, state)) {
        count++;
      }
    }
    return count;
  }

  getFolderIndicator(path, ruleSets) {
    const { settings, scope } = this;
    const showSet = ruleSets ? ruleSets.show : settings.alwaysShowFilesFolders;
    const expandSet = ruleSets ? ruleSets.expand : settings.alwaysExpandFolders;
    const collapseSet = ruleSets ? ruleSets.collapse : settings.alwaysCollapseFolders;
    const has = (col, val) => (col instanceof Set ? col.has(val) : col.includes(val));

    if (has(showSet, path)) {
      return { kind: 'rule-show', icon: 'pin', label: 'Scope rule: always show files' };
    }
    if (has(expandSet, path)) {
      return { kind: 'rule-expand', icon: 'folder-open', label: 'Scope rule: always expand' };
    }
    if (has(collapseSet, path)) {
      if (scope.focusPath && isSameOrAncestor(path, scope.focusPath)) {
        return { kind: 'focus-override', icon: 'folder-open', label: 'Kept open to reach the active note' };
      }
      if (scope.ruleShowPaths.has(path)) {
        return { kind: 'rule-show-path', icon: 'pin', label: 'Kept open to reach a folder set to Always show files' };
      }
      return { kind: 'rule-collapse', icon: 'lock', label: 'Scope rule: always collapse' };
    }
    if (path === scope.focusPath) return null;
    if (scope.widenedSet.has(path)) {
      return { kind: 'widened', icon: 'maximize-2', label: 'Kept open: widened to parent folder' };
    }
    if (scope.tabSet.has(path)) {
      return { kind: 'tab', icon: 'columns-2', label: 'Kept open: open tab' };
    }
    if (scope.recentSet.has(path)) {
      return { kind: 'recent', icon: 'history', label: 'Kept open: recent folder' };
    }
    return null;
  }

  setFolderMeta(item, indicator, hiddenCount) {
    let entry = this.metaEls.get(item);
    const key = `${indicator ? indicator.kind : ''}|${hiddenCount}`;
    if (!indicator && hiddenCount <= 0) {
      if (entry) {
        entry.el.remove();
        this.metaEls.delete(item);
      }
      return;
    }
    const appendSpan = (parent, opts) => {
      if (typeof parent.createSpan === 'function') return parent.createSpan(opts);
      const el = createSpan(opts);
      parent.appendChild(el);
      return el;
    };
    if (entry && entry.el.isConnected === false) {
      item.selfEl.appendChild(entry.el);
    }
    if (entry && entry.key === key) return;
    if (!entry) {
      const el = appendSpan(item.selfEl, { cls: META_CLS });
      entry = { el, key: '' };
      this.metaEls.set(item, entry);
    }
    entry.key = key;
    entry.el.empty();

    if (indicator) {
      const indEl = appendSpan(entry.el, {
        cls: INDICATOR_CLS,
        attr: { 'data-afs-kind': indicator.kind, 'aria-label': indicator.label }
      });
      obsidian.setIcon(indEl, indicator.icon);
    }
    if (hiddenCount > 0) {
      appendSpan(entry.el, {
        cls: BADGE_CLS,
        text: String(hiddenCount),
        attr: { 'aria-label': `${hiddenCount} hidden file(s) — click the folder to show them` }
      });
    }
  }

  updateFolderMeta(view) {
    const { tree } = view;
    const scopeOn = this.settings.scopeEnabled && !view.searchQuery;
    const filterActive = this.isFilterActive(tree);
    const state = filterActive ? this.getTreeState(tree, view) : null;
    const showIndicators = scopeOn && this.settings.showScopeIndicators;
    const showFolderBadge = filterActive && this.settings.showHiddenBadges;
    const showRootBadge = filterActive && this.settings.showRootBadge;
    const ruleSets = showIndicators ? {
      show: new Set(this.settings.alwaysShowFilesFolders),
      expand: new Set(this.settings.alwaysExpandFolders),
      collapse: new Set(this.settings.alwaysCollapseFolders)
    } : null;

    for (const item of this.folderItemsOf(view)) {
      if (!item.selfEl) continue;
      const indicator = showIndicators ? this.getFolderIndicator(item.file.path, ruleSets) : null;
      const hiddenCount = showFolderBadge ? this.countHiddenFiles(item.file, state, view) : 0;
      this.setFolderMeta(item, indicator, hiddenCount);
    }
    const rootHidden = showRootBadge ? this.countHiddenFiles(this.app.vault.getRoot(), state, view) : 0;
    this.setRootBadge(view, rootHidden);
  }

  updateAllFolderMeta() {
    for (const view of this.getExplorerViews()) this.updateFolderMeta(view);
  }

  clearFolderMeta(view) {
    for (const item of this.folderItemsOf(view)) this.setFolderMeta(item, null, 0);
    this.setRootBadge(view, 0);
  }

  clearAllFolderMeta() {
    for (const view of this.getExplorerViews()) this.clearFolderMeta(view);
  }

  setRootBadge(view, count) {
    const btn = view.containerEl && view.containerEl.querySelector(`.${BUTTON_CLS}`);
    if (!btn) return;
    if (count > 0) btn.setAttr('data-afs-root-hidden', String(count));
    else btn.removeAttribute('data-afs-root-hidden');
    this.updateButtonLabel(btn, count);
  }

  // ---------------------------------------------------------------------------
  // Folder rules & path maintenance
  // ---------------------------------------------------------------------------

  addFolderRuleMenuItems(menu, file) {
    if (!(file instanceof obsidian.TFolder) || isRootFolder(file)) return;
    const path = file.path;
    const items = [
      ['alwaysExpandFolders', 'Scope: always expand', 'folder-open'],
      ['alwaysShowFilesFolders', 'Scope: always show files', 'pin'],
      ['alwaysCollapseFolders', 'Scope: always collapse', 'lock']
    ];
    for (const [key, title, icon] of items) {
      const hasPinnedDescendant = key === 'alwaysCollapseFolders' &&
        this.settings.alwaysShowFilesFolders.some(p =>
          p !== path && isSameOrAncestor(path, p) && this.folderExists(p)
        );
      menu.addItem(item => item
        .setTitle(hasPinnedDescendant ? `${title} (pinned paths stay open)` : title)
        .setIcon(icon)
        .setChecked(this.settings[key].includes(path))
        .onClick(() => this.toggleFolderRule(key, path)));
    }
  }

  async addFolderRule(key, exactPath) {
    const path = normalizeFolderPath(exactPath);
    if (!path) return;
    const s = this.settings;
    if (!s[key].includes(path)) s[key] = [...s[key], path];
    // "Always collapse" contradicts the other two rules
    const conflicts = key === 'alwaysCollapseFolders'
      ? ['alwaysExpandFolders', 'alwaysShowFilesFolders']
      : ['alwaysCollapseFolders'];
    for (const other of conflicts) s[other] = s[other].filter(p => p !== path);
    await this.saveSettings();
    if (s.scopeEnabled) this.syncScope(true);
  }

  async removeFolderRule(key, path) {
    const s = this.settings;
    s[key] = s[key].filter(p => p !== path);
    await this.saveSettings();
    if (s.scopeEnabled) this.syncScope(true);
  }

  async toggleFolderRule(key, path) {
    if (this.settings[key].includes(path)) await this.removeFolderRule(key, path);
    else await this.addFolderRule(key, path);
  }

  pruneDeletedFolder(deletedPath) {
    this.recentFolders = this.recentFolders.filter(p => !isSameOrAncestor(deletedPath, p));
    if (this.focusPath && isSameOrAncestor(deletedPath, this.focusPath)) this.focusPath = null;
    if (this.widenedRoot && isSameOrAncestor(deletedPath, this.widenedRoot)) this.widenedRoot = null;
    for (const folderPath of [...this.lastFileByFolder.keys()]) {
      if (isSameOrAncestor(deletedPath, folderPath)) this.lastFileByFolder.delete(folderPath);
    }
    for (const view of this.getExplorerViews()) {
      const state = this.treeStates.get(view.tree);
      if (!state) continue;
      for (const path of [...state.revealed]) {
        if (isSameOrAncestor(deletedPath, path)) state.revealed.delete(path);
      }
    }
  }

  /** Keeps rules, recent folders, widened root, revealed folders, last-opened map and saved folds pointing at a renamed folder. */
  remapPaths(oldPath, newPath, { inPlaceRename = false } = {}) {
    const s = this.settings;
    const prevKey = this.scope.key;
    const hadTargetRule = RULE_KEYS.some(key =>
      s[key].some(p => isSameOrAncestor(p, newPath) || isSameOrAncestor(newPath, p))
    );
    let changed = false;
    const remapList = (list) => {
      const next = [];
      for (const item of list) {
        const mapped = remapPath(item, oldPath, newPath);
        if (!next.includes(mapped)) next.push(mapped);
      }
      if (next.length !== list.length || next.some((p, i) => p !== list[i])) changed = true;
      return next;
    };
    for (const key of RULE_KEYS) s[key] = remapList(s[key]);
    if (Array.isArray(s.foldSnapshot)) {
      s.foldSnapshot = remapList(s.foldSnapshot);
    } else if (s.foldSnapshot && typeof s.foldSnapshot === 'object') {
      for (const k of Object.keys(s.foldSnapshot)) {
        if (Array.isArray(s.foldSnapshot[k])) s.foldSnapshot[k] = remapList(s.foldSnapshot[k]);
      }
    }
    this.recentFolders = [...new Set(this.recentFolders.map(p => remapPath(p, oldPath, newPath)))];
    if (this.focusPath) this.focusPath = remapPath(this.focusPath, oldPath, newPath);
    if (this.widenedRoot) this.widenedRoot = remapPath(this.widenedRoot, oldPath, newPath);
    this.resetWidenedIfOutside(this.focusPath);
    const nextLastFiles = new Map();
    for (const [folderPath, filePath] of this.lastFileByFolder.entries()) {
      nextLastFiles.set(remapPath(folderPath, oldPath, newPath), remapPath(filePath, oldPath, newPath));
    }
    this.lastFileByFolder = nextLastFiles;

    const views = this.getExplorerViews();
    for (const view of views) {
      const state = this.treeStates.get(view.tree);
      if (!state || state.revealed.size === 0) continue;
      const nextRevealed = new Set();
      for (const path of state.revealed) nextRevealed.add(remapPath(path, oldPath, newPath));
      state.revealed = nextRevealed;
    }

    // Renaming a folder in place keeps the tree structure identical; keep manual folds and scroll
    if (inPlaceRename && !hadTargetRule && this.settings.scopeEnabled) {
      const nextScope = this.computeScope();
      for (const view of views) {
        const state = this.treeStates.get(view.tree);
        if (state && state.lastAppliedKey === prevKey) {
          state.lastAppliedKey = nextScope.key;
        }
      }
      this.scope = nextScope;
    }
    if (changed) this.saveSettings();
  }

  // ---------------------------------------------------------------------------
  // Explorer hooks
  // ---------------------------------------------------------------------------

  /** Pressing Collapse/Expand All (or collapsing the root by keyboard) hands control back to you. */
  onNativeCollapseAll(view) {
    if (this.settings.scopeEnabled) {
      this.disableScope(false);
    } else {
      this.clearFilter(view.tree);
      const snapshots = this.getFoldSnapshots();
      const key = this.getExplorerKey(view);
      if (Array.isArray(snapshots[key])) {
        delete snapshots[key];
        this.settings.foldSnapshot = Object.keys(snapshots).length ? snapshots : null;
        this.saveSettings();
      }
    }
  }

  uninstallAllTreePatches() {
    if (!this.treePatchUninstallers) return;
    for (const uninstallers of this.treePatchUninstallers.values()) {
      for (const uninstall of uninstallers) uninstall();
    }
    this.treePatchUninstallers.clear();
  }

  pruneClosedTreePatches(liveTrees) {
    for (const [tree, uninstallers] of [...this.treePatchUninstallers.entries()]) {
      if (liveTrees.has(tree)) continue;
      for (const uninstall of uninstallers) uninstall();
      this.treePatchUninstallers.delete(tree);
    }
  }

  /** Hooks native Collapse/Expand All, the tree filter, folder clicks and "Reveal file" so the scope never locks the explorer. */
  installExplorerPatches() {
    const plugin = this;
    const views = this.getExplorerViews();
    this.pruneClosedTreePatches(new Set(views.map(v => v.tree)));

    for (const view of views) {
      const { tree } = view;

      if (!this.treePatchUninstallers.has(tree)) {
        const uninstallers = [];
        // Native Collapse/Expand All button -> tree.toggleCollapseAll() -> tree.setCollapseAll()
        if (typeof tree.setCollapseAll === 'function') {
          uninstallers.push(patchMethod(tree, 'setCollapseAll', original => function (collapsed, ...rest) {
            if (this.isAllCollapsed !== collapsed) plugin.onNativeCollapseAll(view);
            return original.call(this, collapsed, ...rest);
          }));
        }
        // Search replaces our filter (drop badges/dim/indicators); clearing search re-applies scope
        if (typeof tree.setSearchFilter === 'function') {
          uninstallers.push(patchMethod(tree, 'setSearchFilter', original => function (filterFn, ...rest) {
            const result = original.call(this, filterFn, ...rest);
            if (!plugin.ownFilterCall) {
              if (!plugin.isFilterActive(this)) {
                plugin.clearFolderMeta(view);
                plugin.clearDimmed(view);
              }
              if (!filterFn && !view.searchQuery) {
                if (plugin.settings.scopeEnabled) plugin.debouncedSync();
                else if (plugin.restorePendingFolds()) plugin.saveSettings();
              }
            }
            return result;
          }));
        }
        this.treePatchUninstallers.set(tree, uninstallers);
      }

      const viewPrototype = Object.getPrototypeOf(view);
      if (!this.patchedRenamePrototypes.has(viewPrototype) && typeof viewPrototype.exitRename === 'function') {
        this.patchedRenamePrototypes.add(viewPrototype);
        this.register(patchMethod(viewPrototype, 'exitRename', original => function (...args) {
          const wasRenaming = Boolean(this.fileBeingRenamed);
          const result = original.apply(this, args);
          if (wasRenaming && !this.fileBeingRenamed) {
            const state = plugin.treeStates.get(this.tree);
            if (plugin.settings.scopeEnabled) {
              if (state?.renameSyncPending) plugin.debouncedSync();
            } else {
              if (state) state.renameSyncPending = false;
              if (plugin.restorePendingFolds()) plugin.saveSettings();
            }
          }
          return result;
        }));
      }

      // "Reveal file in navigation" -> FileExplorerView.prototype.revealInFolder()
      if (!this.revealPatched && typeof view.revealInFolder === 'function') {
        this.revealPatched = true;
        this.register(patchMethod(Object.getPrototypeOf(view), 'revealInFolder', original => function (file, ...rest) {
          plugin.revealFileInScope(this, file);
          return original.call(this, file, ...rest);
        }));
      }

      // Folder title click -> FolderItem.prototype.onSelfClick()
      if (!this.folderClickPatched) {
        const folderItem = Object.values(view.fileItems).find(item =>
          item && item.file instanceof obsidian.TFolder && typeof item.onSelfClick === 'function'
        );
        if (folderItem) {
          this.folderClickPatched = true;
          const proto = Object.getPrototypeOf(folderItem);
          this.register(patchMethod(proto, 'onSelfClick', original => function (evt) {
            if (plugin.handleFolderClick(this, evt)) return;
            return original.call(this, evt);
          }));
          if (typeof proto.setCollapsed === 'function') {
            this.register(patchMethod(proto, 'setCollapsed', original => function (collapsed, ...rest) {
              const wasExpanded = !this.collapsed;
              const result = original.call(this, collapsed, ...rest);
              if (collapsed && wasExpanded && this.collapsed && plugin.isFilterActive(this.view.tree)) {
                const state = plugin.treeStates.get(this.view.tree);
                if (state.revealed.delete(this.file.path)) plugin.refreshFilter(this.view);
              }
              return result;
            }));
          }
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Toolbar button (popout-safe via per-view containers + tracked button Set)
  // ---------------------------------------------------------------------------

  updateButtonLabel(btn, rootHidden) {
    const on = this.settings.scopeEnabled;
    let label = on ? 'Active folder scope: on (click to turn off)' : 'Active folder scope: off (click to turn on)';
    if (rootHidden > 0) label += `\n${rootHidden} vault root file(s) hidden`;
    btn.setAttr('aria-label', label);
    btn.setAttr('aria-pressed', String(on));
    btn.toggleClass('is-active', on);
  }

  updateButtons() {
    for (const btn of [...this.injectedButtons]) {
      if (btn.isConnected === false) {
        this.injectedButtons.delete(btn);
        continue;
      }
      const rootHidden = Number(btn.getAttribute('data-afs-root-hidden')) || 0;
      this.updateButtonLabel(btn, rootHidden);
    }
  }

  removeAllExplorerButtons() {
    for (const btn of this.injectedButtons) btn.remove();
    this.injectedButtons.clear();
    for (const leaf of this.getExplorerLeaves()) {
      const container = leaf.view && leaf.view.containerEl;
      if (!container || typeof container.querySelectorAll !== 'function') continue;
      container.querySelectorAll(`.${BUTTON_CLS}`).forEach(el => el.remove());
    }
  }

  showButtonMenu(evt) {
    const s = this.settings;
    const on = s.scopeEnabled;
    const menu = new obsidian.Menu();

    menu.addItem(item => item
      .setTitle(on ? 'Turn off (restore previous folders)' : 'Turn on')
      .setIcon('folder-tree')
      .onClick(() => this.toggleScope()));
    menu.addItem(item => item
      .setTitle('Apply scope now (re-fold the tree)')
      .setIcon('refresh-cw')
      .onClick(() => this.enableScope()));
    if (on) {
      menu.addItem(item => item
        .setTitle('Turn off and keep current folders')
        .setIcon('folder-open')
        .onClick(() => this.disableScope(false)));
      if (s.parentFileMode === 'hide') {
        menu.addItem(item => item
          .setTitle('Reveal hidden files')
          .setIcon('eye')
          .onClick(() => this.revealAllHiddenFiles()));
      }
      if (this.widenedRoot) {
        menu.addItem(item => item
          .setTitle('Reset widened scope')
          .setIcon('minimize-2')
          .onClick(() => this.resetWidenedScope()));
      }
    }

    // Quick expand mode switcher
    menu.addSeparator();
    for (const mode of EXPAND_MODES) {
      const title = mode === 'depth'
        ? `Expand: ${EXPAND_MODE_LABELS[mode]} (${s.expandDepth})`
        : `Expand: ${EXPAND_MODE_LABELS[mode]}`;
      menu.addItem(item => item
        .setTitle(title)
        .setChecked(s.expandMode === mode)
        .onClick(() => this.setExpandMode(mode)));
    }

    const setting = this.app.setting;
    if (setting && typeof setting.open === 'function' && typeof setting.openTabById === 'function') {
      menu.addSeparator();
      menu.addItem(item => item
        .setTitle('Settings')
        .setIcon('settings')
        .onClick(() => {
          setting.open();
          setting.openTabById(this.manifest.id);
        }));
    }
    menu.showAtMouseEvent(evt);
  }

  injectExplorerButtons() {
    for (const btn of [...this.injectedButtons]) {
      if (btn.isConnected === false) this.injectedButtons.delete(btn);
    }
    if (!this.settings.showExplorerButton) {
      this.removeAllExplorerButtons();
      return;
    }

    for (const leaf of this.getExplorerLeaves()) {
      const view = leaf.view;
      const container = view && view.containerEl;
      if (!container) continue;

      const navButtons = container.querySelector('.nav-buttons-container');
      if (!navButtons || navButtons.querySelector(`.${BUTTON_CLS}`)) continue;

      const btnOpts = {
        cls: `clickable-icon nav-action-button ${BUTTON_CLS}`,
        attr: { tabindex: '0', role: 'button' }
      };
      const btn = typeof navButtons.createEl === 'function'
        ? navButtons.createEl('div', btnOpts)
        : createEl('div', btnOpts);
      obsidian.setIcon(btn, 'folder-tree');
      this.updateButtonLabel(btn, 0);

      // Attach listeners directly on the button so removing it releases them for GC
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.toggleScope();
      });
      btn.addEventListener('keydown', (e) => {
        if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        e.stopPropagation();
        this.toggleScope();
      });
      btn.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.showButtonMenu(e);
      });

      // Place it right after the native Collapse/Expand All button when possible
      const anchor = view.collapseOrExpandAllEl;
      if (anchor && anchor.parentElement === navButtons) {
        anchor.after(btn);
      } else if (btn.parentElement !== navButtons) {
        navButtons.append(btn);
      }
      this.injectedButtons.add(btn);
      if (view.tree) this.updateFolderMeta(view);
    }
  }
};
