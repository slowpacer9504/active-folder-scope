# Active Folder Scope

See the files you're working on without losing sight of your folder tree.

In a large vault, expanding File Explorer buries the current folder under files you don't need, and collapsing it hides the structure. Active Folder Scope keeps the folders visible and shows files only where you're working, following along as you open other notes.

![Before: 11 folders and 39 files fill the file explorer, and the current note is buried. After one click: the same 11 folders, but only the 3 files in the current folder, Atlas.](docs/before-after.png)

## See it in action

![Three-step demo. 1: Clicking the folder-tree icon reduces 39 visible files to the 3 next to the open note, while all 11 folders stay. 2: Opening another note moves the visible files to its folder, Harbor. 3: Clicking the icon again restores the original layout.](docs/demo.gif)

The highlight and animation are for illustration. By default, the previous folder also stays open, and numbers show how many files are hidden.

## Quick start

1. Install and enable **Active Folder Scope** from **Settings → Community plugins → Browse**, or from its [Community listing](https://community.obsidian.md/plugins/active-folder-scope).
2. Open a note and click the folder-tree icon in the File Explorer toolbar. On mobile, open the File Explorer drawer first.
3. Click the icon again to get your previous folder layout back.

## Common tasks

### See files that are hidden

A number next to a folder shows how many of its files are hidden. Click the folder to show them. To stop hiding files in every folder at once, including the vault root, run **Reveal hidden files** from the command palette. Closed folders stay closed, and files are hidden again when the scope changes.

If you would rather not hide files, set **Files in parent folders** to **Dim** or **Show normally**.

### Work across several folders

Set **Keep recent folders open** to keep up to five earlier folders in view. If you use split panes or many tabs, **Folders of open tabs** can also include the folders of visible tabs or all open tabs.

### Show less of the tree

Change **Expand folders** from **Full tree** to **Up to a depth** or **Active path only**. On desktop, you can also switch by right-clicking the toolbar icon.

### Move between folders

**Switch to previous folder** takes you back to the folder you were in before. **Jump to folder** lets you search for any folder. Both open the last note you used there, or the most recently modified one.

### See neighboring folders

Run **Widen scope to parent folder** to add the parent folder and its direct subfolders. Run it again to go up another level, or use **Reset widened scope** to go back.

### Browse other folders one at a time

Turn on **Single leaf browse (peek mode)** in the plugin settings. When you click a closed folder that has no subfolders, other folders like it that you opened by hand close automatically. Folders in scope stay open.

### Make exceptions for a folder

Right-click a folder on desktop, or use **Folder rules** in the plugin settings.

| Rule | Effect |
| --- | --- |
| **Always expand** | Keeps the folder open. Its own files still follow the **Files in parent folders** setting. |
| **Always show files** | Keeps the folder and its files visible, and opens the folders above it. |
| **Always collapse** | Keeps the folder closed unless it leads to the active note or to a folder set to **Always show files**. |

## Other commands

You can assign hotkeys to these and the commands above under **Settings → Hotkeys**.

| Command | What it does |
| --- | --- |
| **Toggle scope mode** | Does the same as clicking the toolbar icon. |
| **Apply scope now (turn on and re-fold the tree)** | Folds the tree back to the current scope after you have opened or closed folders by hand. |
| **Turn off scope mode and keep current folders** | Turns scope mode off and leaves the tree as it is. |
| **Cycle expand mode (Full tree / Depth / Active path)** | Switches how far the tree expands. |

## Requirements and manual installation

Requires Obsidian 1.15.1 or later. Tested with Obsidian 1.15.1 on Mac and iPhone.

To install manually, download `main.js`, `manifest.json`, and `styles.css` from [the latest release](https://github.com/slowpacer9504/active-folder-scope/releases/latest) into `.obsidian/plugins/active-folder-scope/` in your vault. Then reload Obsidian and enable the plugin.

## Compatibility and data

Active Folder Scope uses internal File Explorer methods. Obsidian updates and other plugins that change the explorer's filtering or folding can affect its behavior.

The plugin does not change your notes or send data over the network.

## License

[MIT](LICENSE)
