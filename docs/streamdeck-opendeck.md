# The Polaris Stream Deck plugin on OpenDeck

[OpenDeck](https://github.com/nekename/OpenDeck) runs Stream Deck SDK plugins on
Linux, Windows and macOS. What it does with this plugin, read from its source
(`src-tauri/src/plugins/manifest.rs`, `plugins/mod.rs`, `plugins/info_param.rs`,
`events/inbound/mod.rs` and `events/inbound/misc.rs`):

| Plugin feature | OpenDeck | Result |
| --- | --- | --- |
| `CodePath: bin/plugin.js`, `Nodejs` | Runs any `.js` code path with the system `node` (20 or newer on `PATH`); ignores `Nodejs.Version` | Works when Node.js 20+ is installed |
| `OS` lists mac and windows only | On Linux, a manifest without `linux` is treated as a Windows plugin and told it runs on Windows 10 | Fixed: `manifest.linux.json` adds `linux`, which OpenDeck merges over `manifest.json` on Linux only (Stream Deck never reads it) |
| `SDKVersion: 3`, Keypad and Encoder controllers, property inspectors | Supported | Works |
| `setTitle`, `setImage`, `setState`, `setFeedback`, `showOk`, `showAlert`, `openUrl`, settings and global settings, `sendToPropertyInspector` | Supported | Works |
| `Profiles` and `switchToProfile` (the Folder action) | Not read; OpenDeck's own event is `switchProfile` with another shape | The Folder key cannot open its page. On Linux, where only OpenDeck runs the plugin, the key shows an alert instead of doing nothing; on Windows and macOS OpenDeck reports itself as Stream Deck 7.1 and cannot be told apart, so the key does nothing there |

Everything else in the plugin talks to Polaris over HTTPS and needs nothing
from the deck software.
