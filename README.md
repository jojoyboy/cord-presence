# CordPresence

Display your active vault and note as Discord Rich Presence with customizable templates, folder/tag/frontmatter privacy rules, custom RPC buttons, and idle detection.

Built natively for modern Obsidian (`ES2018+` classes) with a zero-dependency Discord Local IPC client over Node's `net` module.

## Features

- **Native ES2018+ build**: Fully compatible with Obsidian 1.15+ (no legacy ES5 class transpilation or abandoned `discord-rpc` dependencies).
- **Zero-dependency Discord IPC**: Connects directly to the local Discord desktop client on macOS, Windows, and Linux (including Snap/Flatpak socket paths), probing existing Unix sockets immediately.
- **Rich template tokens**: Customize details and state lines using `{{file}}`, `{{filename}}`, `{{ext}}`, `{{vault}}`, `{{folder}}`, `{{words}}`, `{{chars}}`, `{{heading}}`, and `{{mode}}`.
- **Per-note frontmatter overrides**: Add `cord-presence: false` to hide a specific note, or `cord-status: "..."` / `cord-state: "..."` in YAML frontmatter to customize its status text.
- **Folder & tag privacy rules**: Global Privacy Mode command/toggle plus per-folder and per-tag blocklists (show generic text or clear Rich Presence completely).
- **Custom Discord RPC buttons**: Configure up to 2 clickable URL buttons on your Rich Presence card.
- **Idle detection & timer modes**: Automatically switch to idle after configurable inactivity, and choose whether the elapsed timer resets, pauses, or keeps counting.
- **Live preview & diagnostics**: Inspect the exact Discord Rich Presence card, active IPC socket path, and last error directly inside Settings.

## Setup

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and create an application (its name is what appears as *"Playing <App Name>"* on Discord, e.g., `Obsidian`).
2. Copy the **Application ID** (Client ID).
3. *(Optional)* Under **Rich Presence -> Art Assets**, upload an icon image (for example with key `obsidian-logo`).
4. In Obsidian, open **Settings -> CordPresence**, paste your **Discord Application Client ID**, and click **Connect now**.

## Frontmatter Overrides

```yaml
---
cord-presence: false
---
```

Or customize a specific note's status:

```yaml
---
cord-status: "Drafting Chapter 3 ({{words}} words)"
cord-state: "Section: {{heading}}"
---
```

## Commands

- `Reconnect to Discord`
- `Disconnect from Discord`
- `Toggle privacy mode`

## Development

```bash
npm install
npm test
npm run lint
npm run build
```

## License

MIT
