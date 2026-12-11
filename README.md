# Active Folder Scope

Keep the folder tree visible in Obsidian's built-in File Explorer while focusing the file list on the active note's folder. Open a note in another folder and the scope follows. Use the toolbar toggle to restore your previous folder layout when you're done.

![The file explorer follows the open note from Atlas to Harbor, then restores the original folder layout when scope is turned off.](docs/demo.gif)

The demo sets **Keep recent folders open** to **0** so the change is easier to see.

## Install

Requires Obsidian 1.15.1 or later. Tested on macOS and in Obsidian's mobile emulation.

In Obsidian, open **Settings → Community plugins → Browse**, search for **Active Folder Scope**, then install and enable it. [Obsidian Community listing](https://community.obsidian.md/plugins/active-folder-scope)

For manual installation, use the files from [the latest GitHub release](https://github.com/slowpacer9504/active-folder-scope/releases/latest).

1. Under **Assets**, download `main.js`, `manifest.json`, and `styles.css`.
2. Copy the three files into `.obsidian/plugins/active-folder-scope/` in your vault. Create the folder if needed.
3. Reload Obsidian and enable **Active Folder Scope** under **Settings → Community plugins**.

## Use

1. Open a note and click the folder-tree icon in the File Explorer toolbar to turn scope mode on.
2. Open a note in another folder. The file list follows the new folder. By default, the previous working folder also stays in scope.
3. Click the same icon again to turn scope mode off and restore your previous folder layout.

On mobile, open the File Explorer drawer and tap the folder-tree icon to toggle scope mode. Use the command palette for actions such as **Cycle expand mode** and **Reveal hidden files**.

If you turn scope mode off during a File Explorer search, clear the search to restore the previous layout. Using the built-in **Collapse all** or **Expand all** button turns scope mode off and keeps the resulting folder layout.

On desktop, right-click the toolbar icon to switch how far the tree expands, reveal hidden files, or turn off scope mode while keeping the current layout. Under **Settings → Active Folder Scope**, you can hide or dim files in inactive parent folders, include folders from open tabs, and set exceptions for specific folders.

## Compatibility and data

Active Folder Scope uses internal File Explorer methods. Obsidian updates and other plugins that change the explorer's filtering or folding can affect its behavior. If the tree filter is unavailable, the plugin uses Dim mode.

The plugin stores its settings and folder expansion snapshots in its local plugin data. It does not change your notes or send data over the network.

## License

[MIT](LICENSE)
