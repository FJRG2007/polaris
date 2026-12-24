# Discord through its local RPC

The device buttons that control Discord (Hercules Stream 100, and any plugin
that calls `discord.run`) talk to the Discord app on the same computer through
its local RPC, the way Hercules Stream Control and Elgato's Discord plugin do.
Keyboard shortcuts are only the fallback while Discord is not connected.

## Why each person brings a Discord application

Discord grants the voice scopes (`rpc`, `rpc.voice.read`, `rpc.voice.write`)
only to an application's owner and its listed testers, and the token exchange
needs the application's client secret, which an open-source project cannot
ship. StreamDeck-Discord and Macro Deck's Discord plugin solve it the same way:
each user creates their own application in the developer portal. Polaris does
the same, with a guide on the plugin's page (`discord-connection.tsx`):

1. Discord Developer Portal -> New Application, named for example `Polaris Deck`.
2. OAuth2 -> Redirects: add `https://127.0.0.1` and save (the address Macro Deck's
   plugin asks for; the code never travels to it, the portal only wants one).
3. Copy the Client ID and Client Secret into the page and press Connect, then
   Authorize in Discord.

The secret and the tokens are kept only on that computer, encrypted with
Electron's `safeStorage` (`clients/desktop/src/main/discord/credentials.ts`),
and are sent only to `https://discord.com/api/oauth2/token`. Nothing reaches a
Polaris server. A Linux desktop without a secret service keeps nothing.

## Protocol

| Piece | What Polaris does | Source |
| --- | --- | --- |
| Transport | `\\?\pipe\discord-ipc-0..9` on Windows; `$XDG_RUNTIME_DIR`, `$TMPDIR`, `$TMP`, `$TEMP` or `/tmp` + `discord-ipc-N` elsewhere, also the Flatpak (`app/com.discordapp.Discord`) and Snap (`snap.discord`) subfolders | Discord RPC docs, "IPC Path"; StreamDeck-Discord `connection.cpp` |
| Framing | int32 LE opcode + int32 LE length + JSON; HANDSHAKE 0, FRAME 1, CLOSE 2, PING 3, PONG 4 (PING answered with PONG) | Discord RPC docs, "Opcodes" |
| Handshake | `{ v: 1, client_id }`, answered by the `READY` dispatch | Discord RPC docs |
| Sign-in | `AUTHORIZE { client_id, scopes }` -> `code`; POST form `grant_type=authorization_code, code, client_id, client_secret` (no `redirect_uri`, as both projects send it); `AUTHENTICATE { access_token }` | Discord RPC docs "Authenticating"; StreamDeck-Discord `DiscordClient.cpp`; Macro Deck `RPCClient.cs` |
| Refresh | A token within a day of `expires_in`, or one Discord refuses (4009), is refreshed with `grant_type=refresh_token`; with no refresh left, Authorize again, only when the person pressed Connect | StreamDeck-Discord `DiscordClient.cpp` |
| Mute, deafen | `SET_VOICE_SETTINGS { mute }` / `{ deaf }`; toggles read `GET_VOICE_SETTINGS` first | Discord RPC docs |
| Push to talk | `PUSH_TO_TALK { active }` on press and release (scopes `rpc` + `rpc.voice.write`) | Discord client command table, as dumped in MiraboxSpace/StreamDock-Plugins `Plugins/Discord/docs/command.json`; used by that plugin's `client.ts` |
| Join, leave | `SELECT_VOICE_CHANNEL { channel_id }`, retried with `force: true` on 5003 (the press is the consent); `channel_id: null` leaves | Discord RPC docs |
| Live state | `SUBSCRIBE VOICE_SETTINGS_UPDATE` and `VOICE_CHANNEL_SELECT` | Discord RPC docs |
| Channels | `GET_GUILDS`, then `GET_CHANNELS { guild_id }`, types 2 (voice) and 13 (stage) | Discord RPC docs |

## Soundboard

Discord's public RPC documentation does not list soundboard commands, but the
client's own command table has `GET_SOUNDBOARD_SOUNDS` (scope `rpc`) and
`PLAY_SOUNDBOARD_SOUND` (scopes `rpc` + `rpc.voice.write`), and Discord plugins
for other decks use them: StreamDock's Discord plugin and Orbolay
(`crates/orbolay-transport/src/ipc/setters.rs`) send `PLAY_SOUNDBOARD_SOUND
{ sound_id, guild_id }`. Polaris lists the sounds with `GET_SOUNDBOARD_SOUNDS`
(items `sound_id`, `guild_id`, `name`, `emoji_name`; guild `0` is Discord's own
sounds) and plays one the same way. Being undocumented, it can change; a Discord
that does not have it answers an error, read as no sounds. Discord plays a sound
only in a voice channel.

## Device ids

| Value | Action |
| --- | --- |
| `device:discord.mute`, `device:discord.deafen` | Toggle (the fallback presses Ctrl+Shift+F13 / F14, the keys the Toggle Mute / Toggle Deafen keybinds are recorded with) |
| `device:discord.mute.on`, `.mute.off`, `.deafen.on`, `.deafen.off` | Set |
| `device:discord.ptt` | Talk while held (`device:discord.ptt.release` is sent on release) |
| `device:discord.leave` | Leave the voice channel |
| `device:discord.join.<channel id>` | Join that channel |
| `device:discord.sound.<guild id>.<sound id>` | Play that soundboard sound |

The join and sound values carry their target, so they are not in the manifest's
static `actions`; a picker fills them from the desktop bridge
(`plugins.discord({ kind: "channels" })` and `{ kind: "sounds" }`).

## Sources

- https://discord.com/developers/docs/topics/rpc (and `developers/topics/rpc.mdx` in github.com/discord/discord-api-docs)
- https://github.com/fredemmott/StreamDeck-Discord
- https://github.com/RecklessBoon/Macro-Deck-Discord-Plugin
- https://github.com/discordjs/discord-api-types (`rpc/v10.ts`, `rpc/common.ts`: error codes)
- https://github.com/MiraboxSpace/StreamDock-Plugins (`Plugins/Discord`)
