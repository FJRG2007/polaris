# Polaris Terminal: Warp parity ledger

Owner's goal (2026-11-30): everything Warp has, Polaris Terminal must have.
This ledger is the source of truth for what is left. One row per Warp feature,
taken from the page list of docs.warp.dev (sitemap, 2026-11-30): Warp behavior,
Polaris Terminal's state with file:line evidence, and a priority.

Polaris Terminal is built from Warp's own open-source client
(`clients/terminal/`), so most of the terminal itself is inherited code. What it
does not inherit is anything served by Warp's cloud: that client points at
`*.polaris-terminal.invalid` (`clients/terminal/crates/pterm_core/src/channel/config.rs:81`),
so a cloud-backed feature either has a Polaris replacement or does not work.

States:

- **have** - present in the default build (`clients/terminal/app/Cargo.toml:512`
  lists the enabled features) and not dependent on Warp's servers.
- **partial** - present, but a part of it depends on Warp's servers or has not
  been rebuilt on Polaris.
- **missing** - not there, or there only as code that cannot work in this build.
- **dropped** - removed on purpose (billing, vendor cloud agents); not a gap.

Evidence paths are relative to `clients/terminal/`. "Unverified" means the code
is present and enabled but nobody has exercised it on a real screen in this
fork.

Priority: **P0** the owner asked for it by name; **P1** a visible Warp feature
that is broken here because it needs a cloud; **P2** present but unverified or
partly working; **P3** nice to have.

## Account and hosts

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Avatar in the tab bar | Signed-in user's photo (or initials) at the right of the tab bar; opens the account menu | have - the active Polaris account's photo from `GET /api/v1/me/avatar`, or its initial when there is none or it cannot be drawn (`app/src/workspace/view.rs:21854`, `app/src/ui_components/avatar.rs:29`); unverified on screen | P0 |
| Account menu | Name, email, plan, Settings, keyboard shortcuts, docs, feedback, Log out | have - name, email and host, a line when the host is unreachable or signed the terminal out, switch host, and "Sign out of <host>" acting on the Polaris key (`app/src/workspace/view.rs:9966`, `app/src/workspace/view.rs:10091`); unverified on screen | P0 |
| Several accounts / servers | Warp: one account per app. Termius: hosts list with groups. Tailscale: account switcher with several tailnets, each with its own login | have - hosts list in the OS keychain, one key entry per host, one active; add, switch, rename and sign out from Settings > Account; older single-host entries move into the list on first read (`app/src/polaris_hosts.rs:107`, `app/src/settings_view/main_page.rs:1243`); unverified on screen | P0 |
| Sign in | Browser sign-in, then back to the app | have - device grant against the Polaris host (`app/src/polaris_sign_in.rs:1`), Desktop approves when running | P0 |
| No sign-up while signed in | - | have - `should_offer_sign_up` (`crates/pterm_server_auth/src/auth_state.rs:386`), regression 8ae325e45f | P0 |
| Manage account (web) | Opens the account page on warp.dev | have - opens `<host>/account` on the active Polaris (`app/src/polaris_sign_in.rs:739`, `app/src/workspace/view.rs:24664`) | P0 |
| Plans, billing, referrals | Upgrade, credits, refer a friend | dropped - `app/Cargo.toml:513` | - |
| Teams | Create a team, invite by email or link, shared Drive | missing - vendor team code present (`app/src/app_menus.rs:609`) but talks to the vendor server; Polaris has organizations and teams to map it to | P1 |
| Admin panel, roles and permissions | Team admins, roles, SSO | missing - (`app/src/settings_view/admin_actions.rs:11`) vendor-only | P2 |
| Settings sync | Settings follow the account to every machine | missing - cloud-only (`app/src/ai/execution_profiles/profiles.rs:569`) | P1 |

## Terminal: blocks

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Blocks | Each command and its output is one block | have - inherited | - |
| Block actions | Copy command/output, rerun, bookmark, share | have, except share (below) - `app/src/pane_group/mod.rs:158` | - |
| Block filtering | Filter a block's output by text | have - `app/src/integration_testing/mod.rs:9` (filter tests), unverified | P2 |
| Block find | Find in all blocks, regex, case | have - `app/src/ai/blocklist/block/view_impl.rs:1014` | - |
| Block sharing | Permalink to a block on the web | missing - needs the vendor share server | P1 |
| Background blocks | Output from background jobs in its own block | have - `app/src/integration_testing/block/assertions.rs:188`, unverified | P2 |
| Sticky command header | Running command stays pinned while its output scrolls | partial - inherited rendering; no named entry found, unverified | P2 |

## Terminal: input and completions

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Autosuggestions | Ghost text from history | have - `app/src/features.rs:120` | - |
| Tab completions | Spec-driven completions for 400+ CLIs | have - `command-signatures-v2/`, classic completions on (`app/Cargo.toml:512`) | - |
| Command palette | One search for every action | have - `app/src/command_palette.rs` | - |
| Modern input editor | Cursor, selections, multi-cursor | have - `app/src/editor/` | - |
| Alias expansion | Expand an alias inline | have - `app/src/ai/predict/next_command_model.rs:12` | - |
| Command inspector | Hover a command for its docs | have - `app/src/editor/view/element.rs:73` | - |
| Syntax and error highlighting | Colors commands, flags, unknown commands | have - `app/src/code/local_code_editor.rs:1337` | - |
| Vim keybindings | Vim mode in the input editor | have - `app/src/vim_registers.rs:25` | - |
| Command corrections | Suggests a fix for a failed command | have - `app/src/features.rs:150` | - |
| Command history | Up-arrow history with metadata | have - `app/src/features.rs:532` | - |
| Command search | Ctrl-R over history, workflows, notebooks | have - `app/src/app_menus.rs:385` | - |
| Synchronized inputs | Type into several panes at once | have - `app/src/app_menus.rs:39`, `app/src/workspace/sync_inputs.rs` | - |
| YAML workflows | Workflows from files in the repo or home | have - `crates/graphql/src/api/workflow.rs:6`, local files unverified | P2 |

## Terminal: appearance

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Themes and custom themes | Built-in themes, YAML custom themes, theme picker | have - `app/src/server/telemetry/events.rs:1342`, `app/src/themes/` | - |
| Custom app icons | Choose the dock/taskbar icon | have - `app/src/appearance.rs:8` | - |
| Input position | Input pinned top, bottom, or classic | have - `app/src/ai/blocklist/inline_action/requested_command.rs:1597` | - |
| Pane dimming and focus | Dim inactive panes | have - `app/src/pane_group/pane/view/mod.rs:426` | - |
| Prompt | Warp prompt or the shell's PS1, context chips | have - `app/src/prompt/`, `app/src/context_chips/` | - |
| Size, opacity, blur | Window opacity and blur | have - `app/src/lib.rs:2757` | - |
| Text, fonts, cursor | Font, ligatures, cursor style | have - ligatures on (`app/Cargo.toml:512`) | - |
| Tabs behavior | Tab bar visibility, close button side, colors | have - `app/src/workspace/tab_settings.rs` | - |
| Zen mode | Hide all chrome | have - `app/src/features.rs:98` | - |
| UI zoom | Zoom the whole UI | have - `app/src/features.rs:302` | - |

## Terminal: windows, tabs, panes, sessions

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Tabs | Tabs, rename, color, drag between windows | have - `app/src/workspace/tab_group.rs` | - |
| Vertical tabs | Tab list on the side | have - `app/src/app_state.rs:57` | - |
| Pinned and grouped tabs | Pin, group | have - `app/src/features.rs:462` | - |
| Tab configs | Per-tab startup configuration | have - `app/src/features.rs:459` | - |
| Split panes | Split, resize, navigate, undo close | have - `app/src/app_menus.rs:491`, `app/src/app_menus.rs:35` | - |
| Configurable toolbar | Choose toolbar items | have - `app/src/chip_configurator/mod.rs:128` | - |
| Global hotkey (Quake mode) | Dedicated hotkey window | have - `app/src/app_state.rs:16`, unverified on Windows | P2 |
| Launch configurations | Save and reopen window/tab/pane layouts | have - `app/src/launch_configs/launch_config.rs:16` | - |
| Session navigation | Jump to any session by name | have - `app/src/app_menus.rs:377` | - |
| Session restoration | Reopen windows, tabs and blocks after restart | have - `app/src/lib.rs:2006`, saved every 15 s (README) | - |

## Terminal: remote and shells

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| SSH (Warpify) | Blocks, completions and prompt over SSH | have - `app/src/features.rs:480`, unverified | P2 |
| Subshells | Warpify docker exec, poetry shell, etc. | have - inherited, unverified | P2 |
| SSH drag and drop | Drop a file to upload over SSH | have - `app/src/features.rs:106`, unverified | P2 |
| Supported shells | bash, zsh, fish, PowerShell, Git Bash, WSL | have - `shell_selector` on | - |

## Terminal: more features

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Accessibility | Screen-reader announcements | have - `app/src/input_suggestions.rs:16`, unverified | P2 |
| Audible bell | Bell sound | have - `app/src/lib.rs:327` | - |
| Files and links | Click paths and URLs, open in editor | have - `app/src/features.rs:522` | - |
| Full-screen apps | vim, htop in the alternate screen | have - `app/src/app_menus.rs:32` | - |
| Markdown viewer | Render .md files | have - `app/src/code/file_tree/view.rs:2222` | - |
| Notifications | Notify when a long command finishes | have - `app/src/features.rs:396` | - |
| Quit warning | Warn before closing running processes | have - `app/src/quit_warning/mod.rs:62` | - |
| Text selection | Smart and rectangular selection | have - `app/src/features.rs:68` | - |
| URI scheme | Open the app from a link | have - `app/src/app_services/windows/registry.rs:26` | - |
| Working directory | New tabs start in the current directory | have - `app/src/input_suggestions.rs:1262` | - |
| Images (Kitty, iTerm) | Inline images | have - `app/src/features.rs:128` | - |
| Kitty keyboard protocol | Full key reporting | have - `app/src/features.rs:444` | - |
| Settings file | Settings in a TOML file | have - `app/src/features.rs:64` | - |
| Keyboard shortcuts page | Searchable, rebindable keys | have - `app/src/workspace/view.rs` (`ToggleKeybindingsPage`) | - |

## Warp Drive and collaboration

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Warp Drive | Personal and team folders of workflows, notebooks, prompts, env vars, synced | partial - panel and objects present (`app/src/drive/panel.rs`); sync goes to the vendor server, so objects stay on this machine | P1 |
| Workflows | Parameterized saved commands | partial - local; no sync (`crates/graphql/src/api/workflow.rs:6`) | P1 |
| Notebooks | Markdown with runnable commands | partial - local; no sync (`app/src/notebooks/link.rs:110`) | P1 |
| Prompts | Saved agent prompts | partial - local; no sync | P1 |
| Environment variables | Saved env var sets, secrets from 1Password/LastPass | partial - local (`app/src/app_state.rs:142`); external secrets `app/src/external_secrets/` | P1 |
| Drive on the web | Open Drive objects in a browser | missing - vendor web app | P3 |
| Import and export | Export Drive objects | have - `app/src/drive/export.rs` | - |
| Session sharing | Share a live session by link, view or control | partial - rebuilt on the Polaris relay with people and link grants (`docs/terminal-integration.md`, "Session sharing"); vendor share server path still present (`app/src/app_menus.rs:619`) | P2 |

## Agents and AI

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Agent mode | Natural-language agent in the terminal | have - through Polar on the signed-in host (`app/src/ai/agent/api/impl.rs:181`) | - |
| Model choice | Pick the model per conversation | have - `inline_model_selector` on | - |
| Profiles and permissions | Autonomy levels per profile | have - `app/src/lib.rs:159` | - |
| MCP servers | Add MCP servers, OAuth | have - `app/src/app_menus.rs:537` | - |
| Rules | Global and project rules (AGENTS.md) | have - `app/src/app_menus.rs:530` | - |
| Codebase context | Index the repo for the agent | partial - `app/src/features.rs:156`; remote indexing used the vendor server | P2 |
| Full terminal use | Agent drives interactive programs | have - `transfer_control_tool` on | - |
| Computer use | Agent drives a browser/desktop | partial - `app/src/features.rs:354`, unverified | P2 |
| Agent notifications | Notify when an agent needs input | have - `app/src/features.rs:396` | - |
| Skills | Reusable agent skills | have - `app/src/features.rs:257` | - |
| Agent memory | Persistent memory across conversations | missing - research preview served by the vendor (`app/src/ai/agent/telemetry.rs:33`) | P3 |
| Next-command suggestions | Suggest the next command | have - `app/src/features.rs:110` | - |
| Prompt suggestions | Suggest an agent prompt from output | have - `app/src/features.rs:122` | - |
| Images as context | Attach images to a prompt | have - `app/src/features.rs:178` | - |
| Voice input | Dictate a prompt | partial - transcription went to the vendor server (`app/src/lib.rs:2206`) | P2 |
| Conversation management | List, resume, fork, rewind | have - `agent_view_conversation_list_view`, `rewind_slash_command` on | - |
| CLI agents (Claude Code, Codex, Gemini) | Rich input and notifications for CLI agents | have - `plugins/` (README) | - |
| Cloud agents (Oz), handoff | Agents in Warp's cloud | dropped - `app/Cargo.toml:513` | - |

## Code

| Feature | Warp behavior | Polaris Terminal | Priority |
| --- | --- | --- | --- |
| Code editor | Tabbed editor with LSP | have - `app/src/lib.rs:278` | - |
| File tree | Project file tree | have - `app/src/app_state.rs:313` | - |
| Find and replace | In the editor | have - `app/src/features.rs:215` | - |
| Vim in the editor | Vim keybindings | have - `vim_code_editor` on | - |
| Code review | Review agent diffs, comment, revert hunks | have - `app/src/app_state.rs:149` | - |
| Git worktrees | Open a worktree in a new tab | have - `app/src/lib.rs:2158` | - |
| Global search | Search across the project | have - `app/src/app_menus.rs:382` | - |

## Order of work

1. P0 account, avatar and hosts - this change.
2. P1 cloud-backed rows - Drive sync and settings sync to the signed-in Polaris
   (`/api/terminal/objects`, `docs/terminal-integration.md`, "Session sharing"),
   teams mapped to Polaris organizations, block sharing as a Polaris public link.
   Each needs a server surface on the dashboard and stays hidden on a host that
   answers 404 (clients face many host versions).
3. P2 rows - exercise on a real machine and record what works.
