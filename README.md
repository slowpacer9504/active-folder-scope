# Active Folder Scope

See the files you're working on without losing sight of your folder tree.

In a large vault, expanding File Explorer buries the current folder under files you don't need, and collapsing it hides the structure. Active Folder Scope keeps the folders visible and shows files only where you're working. When you open a note somewhere else, the file list follows.

![Before: 11 folders and 39 files fill the file explorer, and the current note is buried. After one click: the same 11 folders, but only the 3 files in the current folder, Atlas.](docs/before-after.png)

## See it in action

![Three-step demo. 1: Clicking the folder-tree icon reduces 39 visible files to the 3 next to the open note, while all 11 folders stay. 2: Opening another note moves the visible files to its folder, Harbor. 3: Clicking the icon again restores the original layout.](docs/demo.gif)

The yellow highlight and folding animation are added for illustration. To keep the demo simple, **Keep recent folders open** is set to **0**, and **Show hidden file counts** and **Show vault root count on toolbar button** are off. By default, the previous folder stays open too, and numbers show how many files are hidden.

## Quick start

1. In Obsidian, open **Settings → Community plugins → Browse**, search for **Active Folder Scope**, then install and enable it.
2. Open a note and click the folder-tree icon in the File Explorer toolbar. On mobile, open the File Explorer drawer first.
3. Open a note in another folder and watch the file list follow.
4. Click the icon again to get your previous folder layout back.

## Common tasks

### See files that are hidden

A number next to a folder shows how many of its files are hidden. Click the folder to show them. To stop hiding files in every folder at once, including the vault root, run **Reveal hidden files** from the command palette. The command doesn't open closed folders, so files inside them appear when you open the folder. Files are hidden again when the scope changes.

If you would rather not hide files, set **Files in parent folders** to **Dim** or **Show normally**.

### Move between folders

**Switch to previous folder** takes you back to the folder you were in before. **Jump to folder** lets you search for any folder. Both open the last note you used there; if you haven't opened one since Obsidian started, they open the most recently modified note.

### See neighboring folders

Run **Widen scope to parent folder** to add the parent folder and its direct subfolders. Run it again to go up another level, or use **Reset widened scope** to go back.

### Work across several folders

Set **Keep recent folders open** to keep up to five earlier folders in view. If you use split panes or many tabs, **Folders of open tabs** can also include the folders of visible tabs or all open tabs.

### Show less of the tree

Change **Expand folders** from **Full tree** to **Up to a depth** or **Active path only**. On desktop, you can also switch by right-clicking the toolbar icon.

### Browse other folders one at a time

Turn on **Single leaf browse (peek mode)** in the plugin settings. When you click a closed folder that has no subfolders, other folders like it that you opened by hand close automatically. Folders in scope stay open.

### Make exceptions for a folder

Right-click a folder on desktop, or use **Folder rules** in the plugin settings.

| Rule | Effect |
| --- | --- |
| **Always expand** | Keeps the folder open. Its own files still follow the **Files in parent folders** setting. |
| **Always show files** | Keeps the folder and its files visible, and opens the folders above it. |
| **Always collapse** | Keeps the folder closed unless it leads to the active note or to a folder set to **Always show files**. |

## All commands

You can assign hotkeys to these under **Settings → Hotkeys**.

| Command | What it does |
| --- | --- |
| **Toggle scope mode** | Turns scope mode on, or turns it off and restores your previous folder layout. |
| **Apply scope now (turn on and re-fold the tree)** | Folds the tree back to the current scope after you have opened or closed folders by hand. |
| **Turn off scope mode and keep current folders** | Turns scope mode off and leaves the tree as it is. |
| **Cycle expand mode (Full tree / Depth / Active path)** | Switches how far the tree expands. |
| **Reveal hidden files (including vault root)** | Stops hiding files in parent folders until the scope changes. Closed folders stay closed. |
| **Switch to previous folder** | Opens a note in the folder you worked in before this one. |
| **Jump to folder (open its most recent note)** | Lets you search for a folder and opens a note in it. |
| **Widen scope to parent folder** | Adds the parent folder and its direct subfolders to the scope. Run it again to go up another level. |
| **Reset widened scope** | Returns to the normal scope. |

## Requirements and manual installation

Requires Obsidian 1.15.1 or later. Tested on macOS and in Obsidian's mobile emulation.

The plugin is in the [Obsidian Community listing](https://community.obsidian.md/plugins/active-folder-scope). To install it manually, use the files from [the latest GitHub release](https://github.com/slowpacer9504/active-folder-scope/releases/latest).

1. Under **Assets**, download `main.js`, `manifest.json`, and `styles.css`.
2. Copy the three files into `.obsidian/plugins/active-folder-scope/` in your vault. Create the folder if needed.
3. Reload Obsidian and enable **Active Folder Scope** under **Settings → Community plugins**.

## Compatibility and data

Using the built-in **Collapse all** or **Expand all** button turns scope mode off and keeps the resulting layout. If you turn scope mode off during a File Explorer search, clear the search to restore the previous layout.

Turn scope mode off before you disable or uninstall the plugin. Otherwise, your previous folder layout is not restored.

Active Folder Scope uses internal File Explorer methods. Obsidian updates and other plugins that change the explorer's filtering or folding can affect its behavior. If the tree filter is unavailable, the plugin uses Dim mode.

The plugin stores its settings and folder expansion snapshots in its local plugin data. It does not change your notes or send data over the network.

## License

[MIT](LICENSE)
