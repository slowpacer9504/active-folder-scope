# Active Folder Scope

Keep your folder tree in view while the built-in File Explorer follows the folders you are working in. Open a note in another folder and the scope follows. Turn scope mode off to restore the folders you had open before.

![The file explorer follows the open note from Atlas to Harbor, then restores the original folder layout when scope is turned off.](docs/demo.gif)

The demo uses zero recent folders to make the scope change visible.

## Install

Requires Obsidian 1.15.1 or later on desktop. Tested on macOS with Obsidian 1.15.1.

For manual installation, copy `main.js`, `manifest.json`, and `styles.css` from the release into `.obsidian/plugins/active-folder-scope/` in your vault. Reload Obsidian and enable **Active Folder Scope** under **Settings → Community plugins**.

## Use

1. Open a note and click the folder-tree icon in the File Explorer toolbar to turn scope mode on.
2. Open a note in another folder. The file list follows the new folder. By default, the previous working folder also stays in scope.
3. Click the same icon again to turn scope mode off and restore your previous folder layout.

Right-click the toolbar icon to switch how far the tree expands, reveal hidden files, or turn off scope mode while keeping the current layout. Under **Settings → Active Folder Scope**, you can hide or dim files in inactive parent folders, include folders from open tabs, and set exceptions for specific folders.

## Compatibility and data

Active Folder Scope uses internal File Explorer methods. Obsidian updates and other plugins that change the explorer's filtering or folding can affect its behavior. If the tree filter is unavailable, the plugin uses Dim mode.

The plugin stores its settings and folder expansion snapshots in its local plugin data. It does not change your notes or send data over the network.

## License

[MIT](LICENSE)
