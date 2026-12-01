# Bug ledger

Bugs that people reported from using Polaris, kept so a report that comes back
is matched to what was already found and changed instead of being diagnosed from
scratch. Each `BUG-*.md` says what was seen, the cause that was confirmed, what
was changed, what was and was not verified, and what to collect if it happens
again. A bug that returns after its fix is marked `regressed`, not filed again.

Security findings are not kept here; they live in
[`docs/vulnerabilities`](../vulnerabilities/README.md).

| ID | Title | Area | Status | Location | Reported |
|----|-------|------|--------|----------|----------|
| BUG-0001 | A shared screen goes out at low quality on a line that can carry the source | Calls | Fixed, watching (regression fixed in BUG-0036) | dashboard/apps/web/src/app/(app)/chat/call-quality.ts | 2026-11-21 |
| BUG-0002 | A conversation scrolls up into older messages on its own | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/channel-view.tsx | 2026-11-21 |
| BUG-0003 | Polar's messages are named "somebody who has left", and its delete preview has no face or AI tag | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/author-name.ts | 2026-11-21 |
| BUG-0004 | Polar answers a mention with its tool call written out as text | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/mention-answer.ts | 2026-11-21 |
| BUG-0005 | Polaris desktop seems not to open on its first start, and again after a host is added | Desktop | Fixed, watching | clients/desktop/src/main/window-front.ts | 2026-11-21 |
| BUG-0006 | Opening a link to another site in Polaris desktop ends the call | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts | 2026-11-21 |
| BUG-0007 | Polar's side panel opens on the old chat, then on an empty one when opened again | Polar | Fixed, watching (regression fixed in BUG-0016) | dashboard/apps/web/src/components/polar/polar-panel.tsx | 2026-11-21 |
| BUG-0008 | Items from a modpack's mods are missing from the Minecraft item picker | Game servers | Fixed, watching | dashboard/apps/game-servers/src/lib/minecraft/mod-items-service.ts | 2026-11-21 |
| BUG-0009 | The world optimizer removed chests, beds and signs, and left the world unsaveable | Game servers | Fixed, watching | dashboard/apps/game-servers/src/lib/minecraft/world-trim-script.ts | 2026-11-21 |
| BUG-0010 | The side panel says it needs Minecraft 1.16 on a 1.20.1 server | Game servers | Fixed, watching | dashboard/apps/game-servers/src/lib/minecraft/server-release.ts | 2026-11-21 |
| BUG-0011 | A phone in a call, or recording a voice message, sounds cut into pieces | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/mic-filter.ts | 2026-11-22 |
| BUG-0012 | The conversation with yourself shows initials instead of your picture | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/conversation-face.ts | 2026-11-22 |
| BUG-0013 | Unlock with passkey fails in the desktop app and never starts on its own | Vault | Fixed, watching | dashboard/apps/web/src/lib/vault/passkey-client.ts | 2026-11-22 |
| BUG-0014 | Signing in on the web jumps to the desktop app halfway through | Auth | Fixed, watching | dashboard/apps/web/src/components/open-in-app.tsx | 2026-11-22 |
| BUG-0015 | Moving to some screens, links or notices in Polaris ends the call | Calls | Fixed, watching | dashboard/apps/web/src/lib/keep-call.ts | 2026-11-22 |
| BUG-0016 | Polar's side panel still opens an old chat instead of a new one | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/open-chat.ts | 2026-11-22 |
| BUG-0017 | Active sessions on the same computer are not grouped under it | Sessions | Fixed, watching | dashboard/apps/web/src/lib/device-sessions/device-groups.ts | 2026-11-22 |
| BUG-0018 | The conversation list shows an older chat above one with a newer message | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/conversation-list.ts | 2026-11-22 |
| BUG-0019 | A conversation you are reading, or have just answered, stays unread for a while | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/read-marks.ts | 2026-11-22 |
| BUG-0020 | A link in a received email does nothing when clicked in Polaris desktop | Desktop | Open | dashboard/apps/web/src/app/(app)/mail/message-body.tsx | 2026-11-23 |
| BUG-0021 | A Gmail mailbox asks to be connected again when its authorization still works | Mail | Fixed, watching | dashboard/apps/web/src/lib/mailbox/credentials.ts | 2026-11-23 |
| BUG-0022 | The browser extension's automatic updates leave it versions behind, with nothing on screen | Extension | Fixed, watching | dashboard/apps/extension/scripts/install.ps1 | 2026-11-23 |
| BUG-0023 | Polaris desktop does not seem to open with the computer, or opens minutes later | Desktop | Fixed, watching | clients/desktop/src/main/login-item.ts | 2026-11-23 |
| BUG-0024 | Pages with a dynamic route are told their code was changed, and password fields are blocked | Integrity | Fixed, watching | dashboard/packages/core/src/integrity-paths.ts | 2026-11-23 |
| BUG-0025 | In Polaris desktop the top right of the window shows different or missing buttons compared with the web | Desktop | Fixed, watching | dashboard/packages/ui/src/shell/window-controls.ts | 2026-11-23 |
| BUG-0026 | Sharing a screen larger than 4K freezes the sharer, and the others cannot watch it | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/call-quality.ts | 2026-11-23 |
| BUG-0027 | A call is lost when Polaris desktop or the phone app updates, instead of carrying on | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/call-resume.ts | 2026-11-23 |
| BUG-0028 | A message with a link is not shown as sent until its preview has loaded | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/outbox.ts | 2026-11-23 |
| BUG-0029 | Typing @ in a group DM shows only Polar, @here and @everyone at first | Chat | Fixed, watching | dashboard/apps/web/src/components/rich-text/suggestion.tsx | 2026-11-23 |
| BUG-0030 | The @ picker is a small desktop popover on an iPhone | Chat | Fixed, watching | dashboard/apps/web/src/components/rich-text/suggestion.tsx | 2026-11-23 |
| BUG-0031 | The desktop voice widget shows initials instead of people's profile pictures | Desktop | Reopened | clients/desktop/src/main/voice-widget.ts | 2026-11-23 |
| BUG-0032 | In Polaris desktop, pressing "View full profile" in a direct message froze the window for a while | Chat | Open, not reproduced | dashboard/apps/web/src/app/(app)/chat/profile-details.tsx | 2026-11-23 |
| BUG-0033 | With Polaris unreachable, only the chat opens | Dashboard | Partly fixed | dashboard/apps/web/public/sw.js | 2026-11-23 |
| BUG-0034 | In Polaris desktop the Christmas Polaris logo does not load | Desktop | Fixed, watching | clients/desktop/src/main/app-icon.ts | 2026-11-24 |
| BUG-0035 | A note written offline is never saved | Dashboard | Partly fixed | dashboard/apps/web/src/app/(app)/notes/notes-view.tsx | 2026-11-23 |
| BUG-0036 | A watched screen share arrives at 540p instead of full quality | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/call-quality.ts | 2026-11-24 |
| BUG-0037 | Screens show translation keys instead of their words | Dashboard | Fixed, watching | dashboard/apps/web/test/i18n/client-namespaces.test.ts | 2026-11-25 |
| BUG-0038 | Every page of the public domain is shown as "Not secure" although its certificate is valid | Dashboard | Fixed, watching | dashboard/apps/web/src/lib/local-address.ts | 2026-11-25 |
| BUG-0039 | After an update, Polaris desktop says the page's code was changed | Integrity | Fixed, watching | dashboard/packages/core/src/integrity-guard.ts | 2026-11-25 |
| BUG-0040 | After Alt+Space the launcher opens but typing does not go into its search | Desktop | Fixed, watching | dashboard/apps/web/src/components/command-palette.tsx | 2026-11-23 |
| BUG-0041 | The launcher's first open after hours unused is jerky, and its dimmed backdrop behaves oddly | Desktop | Fixed, watching | clients/desktop/src/main/launcher.ts | 2026-11-25 |
| BUG-0042 | A Windows copy on 0.1.52 never updates itself and says to download the new version by hand | Desktop | Fixed, watching | clients/desktop/src/main/updates.ts | 2026-11-25 |
| BUG-0044 | The launcher does not find installed games such as Grand Theft Auto V, by name or by "gta" | Desktop | Fixed, watching | clients/desktop/src/main/launcher-programs.ts | 2026-11-25 |
| BUG-0045 | Typing an address into the launcher or the search panel does not offer to open it | Desktop | Fixed, watching | dashboard/packages/core/src/typed-url.ts | 2026-11-25 |
| BUG-0046 | An installed game disappears from the launcher while its store updates it | Desktop | Fixed, watching | clients/desktop/src/main/launcher-stores.ts | 2026-11-26 |
| BUG-0047 | The live preview's "Open in new tab" opens a window that cannot be moved or resized | Desktop | Fixed, watching | clients/desktop/src/main/windows.ts | 2026-11-26 |
| BUG-0048 | Opening a page from the launcher shows "Application error" and drops the call on screen | Desktop | Fixed, watching | clients/desktop/src/main/page-router.ts | 2026-11-25 |
| BUG-0049 | Polaris desktop does not show the Christmas icon of the winter season | Desktop | Fixed, watching | clients/desktop/src/main/shortcut-icon.ts | 2026-11-26 |
| BUG-0050 | Launcher rows show a generic picture instead of the program's or game's icon | Desktop | Fixed, watching | clients/desktop/src/main/launcher-icons.ts | 2026-11-26 |
| BUG-0051 | Typing in a task while Polaris updates says "The request could not be completed. Try again." | Dashboard | Fixed, watching | dashboard/apps/web/src/lib/offline/try-now.ts | 2026-11-26 |
| BUG-0055 | Server insights report hundreds of MB/s of traffic that never happened | Servers | Fixed, watching | dashboard/apps/web/src/lib/metrics-traffic.ts | 2026-11-26 |
| BUG-0056 | The Stream 100 add-on cannot read the controller through the Hercules software from the app | Device plugins | Fixed, watching | crates/polaris-stream100/src/native/sdk.rs | 2026-11-26 |
| BUG-0057 | The desktop app's header search opens a smaller search than Alt+Space | Desktop | Fixed, watching | dashboard/apps/web/src/lib/search/open-search.ts | 2026-11-26 |
| BUG-0058 | A Polar Code chat stays on "working" after the agent's own turn, and Stop does not end it | Polar | Fixed, watching | dashboard/apps/web/src/lib/agents/acp/session-driver.ts | 2026-11-26 |
| BUG-0059 | Polar's Automatic answers on free models, or not at all, while the person's own providers work | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/models.ts | 2026-11-25 |
| BUG-0060 | Opening the vault fires a passkey prompt in the browser while handing the page to the desktop app | Vault | Fixed, watching | dashboard/apps/web/src/components/open-in-app.tsx | 2026-11-26 |
| BUG-0061 | Security and system notifications open a page that says nothing about them | Notifications | Fixed, watching | dashboard/packages/core/src/schemas/notifications.ts | 2026-11-26 |
| BUG-0062 | A device plugin's new version stays invisible until the desktop app is restarted | Device plugins | Fixed, watching | clients/desktop/src/main/plugins/manager.ts | 2026-11-26 |
| BUG-0063 | An action the host service is too old for says "update" with no way to do it | Security | Fixed, watching | dashboard/apps/security-scans/src/screens/error-line.tsx | 2026-11-27 |
| BUG-0064 | A Stream 100 knob needs five full turns to go from silent to full, and the screen stays blank without saying why | Device plugins | Fixed, watching | crates/polaris-stream100/src/encoder.rs | 2026-11-27 |
| BUG-0065 | The Stream 100's screen never shows what the plugin sets, even with Polaris' own driver | Device plugins | Fixed, watching | crates/polaris-stream100/src/screen.rs | 2026-11-27 |
| BUG-0066 | A browser never builds a shared search segment, and trusts the ones it reads | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/device-across-tabs.ts | 2026-11-27 |
| BUG-0067 | No dashboard image was published for a day, so no install received an update | Updates | Fixed, watching | dashboard/apps/web/src/lib/polar/usage-report-shape.ts | 2026-11-27 |
| BUG-0068 | A device plugin never updates while another program holds its device, and Update gives no answer | Device plugins | Fixed, watching | clients/desktop/src/main/plugins/updates.ts | 2026-11-27 |
| BUG-0069 | A plugin installed before its driver was a requirement never gets the driver, and its page asks for a manual install | Device plugins | Fixed, watching | clients/desktop/src/main/plugins/requirements.ts | 2026-11-27 |
| BUG-0070 | The Booking.com connector shows a monogram instead of its logo | Polar | Fixed, watching | dashboard/apps/web/src/components/polar/connector-marks.tsx | 2026-11-27 |
| BUG-0071 | Opening a link from the desktop app shows Windows' "cannot access the specified device, path, or file" box | Desktop | Fixed, watching | clients/desktop/src/main/open-external.ts | 2026-11-27 |
| BUG-0072 | Setting up the Stream 100 driver opens a PowerShell window, and the controls are not found after it | Device plugins | Fixed, watching | clients/desktop/src/main/plugins/hercules-driver.ts | 2026-11-27 |
| BUG-0073 | Polar's answer shows control tags such as `<final_answer>` while it streams and once saved | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/control-tags.ts | 2026-11-27 |
| BUG-0074 | A Chat reply that asks the person a question is sent back by Enigma, and a second, odd answer follows | Polar | Fixed, watching | dashboard/apps/web/src/lib/agents/acp/pipe-commands.ts | 2026-11-28 |
| BUG-0075 | Polaris's update list shows changes that belong to a device plugin with its own update | Updates | Fixed, watching | dashboard/packages/core/src/changelog.ts | 2026-11-28 |
| BUG-0076 | The "Polaris for phones" card on Downloads takes seconds to show its files | Downloads | Fixed, watching | dashboard/packages/ui/src/downloads/account/app-releases.ts | 2026-11-28 |
| BUG-0076 | The Stream 100's screen turns blocky whenever it redraws, and its page does not follow the device | Device plugins | Fixed, watching | crates/polaris-stream100/src/screen.rs | 2026-11-28 |
| BUG-0077 | Add a successor accepts your own additional address, says nobody matches, and still sends a code | Account | Fixed, watching | dashboard/apps/web/src/lib/successor-service.ts | 2026-11-28 |
| BUG-0078 | A dialog form opens again holding what was typed the last time | UI | Fixed, watching | dashboard/packages/ui/src/lib/use-reset-on-open.ts | 2026-11-28 |
| BUG-0079 | Polar and app commands still run in a chat with advanced privacy or end-to-end encryption, and an approval shows as an edit | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/apps-off.ts | 2026-11-28 |
| BUG-0080 | "More apps" on the Overview rail opens the search instead of the app menu | Navigation | Fixed, watching | dashboard/apps/web/src/components/favorite-apps.tsx | 2026-11-28 |
| BUG-0081 | Mail says "Inbox 1" and the inbox shows nothing new | Mail | Fixed, watching | dashboard/apps/web/src/lib/mailbox/sync.ts | 2026-11-28 |
| BUG-0082 | The Stream 100's screen turns blocky whenever it redraws, and its page does not follow the device | Device plugins | Fixed, watching | crates/polaris-stream100/src/screen.rs | 2026-11-28 |
| BUG-0083 | A NAS that renamed itself was refused as a stranger, and reported as unreachable | Storage | Fixed, watching | dashboard/apps/web/src/lib/storage-whereabouts/identity.ts | 2026-11-29 |
| BUG-0084 | Authorizing the vault from the extension opens the desktop app and the browser's approval never completes | Vault / extension | Fixed, watching | dashboard/apps/web/src/lib/open-in-app.ts | 2026-11-29 |
| BUG-0085 | Every model on a computer vanishes from Polar's picker when one entry it announces cannot be read | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/local-models/catalogue.ts | 2026-11-29 |
| BUG-0086 | A long exchange in a live voice call is not saved to the chat | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/live-voice.ts | 2026-11-29 |
| BUG-0087 | A long Quick AI conversation sends its history starting on Polar's answer | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/quick-ask.ts | 2026-11-29 |
| BUG-0088 | Two exchanges of a live voice call saved close together fork the chat | Polar | Fixed, watching | dashboard/apps/web/src/components/polar/live-voice-call.tsx | 2026-11-29 |
| BUG-0089 | An OpenAI live call stays "live" after OpenAI ends the session | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/realtime-link.ts | 2026-11-29 |
| BUG-0090 | A message sent into a full Polar queue loses its files and quote | Polar | Fixed, watching | dashboard/apps/web/src/components/polar/polar-panel.tsx | 2026-11-29 |
| BUG-0091 | A second Polaris on the same network can take the name, DNS records, DHCP and sessions of the first | Network | Partly fixed, watching | dashboard/mdns/naming.mjs | 2026-11-29 |
| BUG-0092 | Polar answers as if it read a file it was never given | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/attachments.ts | 2026-11-29 |
| BUG-0093 | Trying a failed Polar answer again forgets what it asked, and offers the model that failed | Polar | Fixed, watching | dashboard/apps/web/src/components/polar/polar-panel.tsx | 2026-11-29 |
| BUG-0094 | A one-to-one chat's safety number is never worked out, and Try again changes nothing | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/account-key-client.ts | 2026-11-29 |
| BUG-0095 | A message in an end-to-end encrypted chat takes longer to send than in a normal one | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/mls-client.ts | 2026-11-29 |
| BUG-0096 | Polaris Terminal closes right after it opens | Terminal | Fixed, watching | clients/terminal/app/src/settings_view/pane_manager.rs | 2026-11-29 |
| BUG-0097 | Polar stops answering in a chat for good, and an OpenRouter key with no credit is asked paid models | Polar | Fixed, watching | dashboard/apps/web/src/lib/polar/tool-pairing.ts | 2026-11-29 |
| BUG-0098 | The sign-in QR never loads, or loads, runs out and never comes back | Sign-in | Fixed, watching | dashboard/apps/web/src/app/oauth/login/qr-panel.tsx | 2026-11-29 |
| BUG-0099 | Every page, the sign-in screen included, downloads all of the shared domain code before it can run | Performance | Fixed, watching | dashboard/apps/web/next.config.mjs | 2026-11-29 |
| BUG-0100 | A session moved to the local address reads "Sign-in not recorded" | Account | Fixed, watching | dashboard/apps/web/src/app/api/instance/handoff/redeem/route.ts | 2026-11-29 |
| BUG-0101 | A known NAS is refused as "not the device Polaris knows" after an update | Storage | Fixed, watching | dashboard/mdns/Dockerfile | 2026-11-29 |
| BUG-0102 | Sealed chat needed "Set up key", and read ticks counted messages that never opened | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts | 2026-11-29 |
| BUG-0103 | Messages sealed before the recipient had a key arrived as empty bubbles | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/mls-client.ts | 2026-11-29 |
| BUG-0104 | Sealed messages were opened one by one on the receive path | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/mls-client.ts | 2026-11-29 |
| BUG-0105 | The Devices tab of Hospitality shows no address to open on a device | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/lan-address.tsx | 2026-11-29 |
| BUG-0106 | A device linked on the Devices tab only shows in the list after a reload | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/devices-screen.tsx | 2026-11-29 |
| BUG-0107 | A waiter's handheld can open the kitchen screen and every other device screen | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/model/device-roles.ts | 2026-11-29 |
| BUG-0108 | A view-once message in an end-to-end encrypted chat is never sent | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/send-with-files.ts | 2026-11-29 |
| BUG-0109 | A crowded floor plan draws its tables too small to tap on a handheld | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/model/floor.ts | 2026-11-29 |
| BUG-0110 | On a handheld the open order leaves no room for the menu | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/service-screen.tsx | 2026-11-29 |
| BUG-0111 | An app's block page offers no way to another account on the same browser | Deploy | Fixed, watching | dashboard/apps/web/src/app/oauth/switch/page.tsx | 2026-11-29 |
| BUG-0112 | The kitchen ticket cuts off allergies and mixes courses | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/kitchen-screen.tsx | 2026-11-29 |
| BUG-0113 | Hospitality Spanish copy without accents | Hospitality | Fixed, watching | dashboard/apps/hospitality/messages/es-ES/hospitality.json | 2026-11-29 |
| BUG-0114 | Hospitality targets are 28-32 px unless the screen reports a touch pointer | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/touch.ts | 2026-11-29 |
| BUG-0115 | Closing the till prints no Z and says nothing about open checks | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/lib/till.ts | 2026-11-29 |
| BUG-0116 | An item sold out while in the round loses the whole round | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/service-screen.tsx | 2026-11-29 |
| BUG-0117 | Hospitality name fields and the cash button squeezed to a sliver on a phone | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/managers-panel.tsx | 2026-11-29 |
| BUG-0118 | A long hospitality dialog title runs under the close button | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/touch.ts | 2026-11-29 |
| BUG-0119 | Floor-plan tables and their chairs drawn on top of each other | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/model/floor-layout.ts | 2026-11-29 |
| BUG-0120 | The hospitality image picker shows images that do not load, and the rest are poor | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/image-library-dialog.tsx | 2026-11-29 |
| BUG-0121 | One product's CI holds back another product's release (dashboard image unpublished for hours) | CI | Fixed, watching | .github/workflows/dashboard-publish.yml | 2026-11-29 |
| BUG-0122 | Pay sat disabled next to Send with no reason given | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/service-screen.tsx | 2026-11-29 |
| BUG-0123 | On a phone the menu was a 144 px strip and jumped when an item was added | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/service-screen.tsx | 2026-11-29 |
| BUG-0124 | Every hospitality screen scrolled the whole page, tabs included | Hospitality | Fixed, watching | dashboard/apps/hospitality/src/screens/frame.tsx | 2026-11-29 |
| BUG-0125 | With the sealed chat pilot on, plain messages stayed on the clock when the MLS binding could not load | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/mls-client.ts | 2026-11-29 |
| BUG-0126 | Sealed messages drawn as empty rows while they were being opened | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/sealed-receipts.ts | 2026-11-29 |
| BUG-0127 | "Read" shown for a sealed message the recipient had not opened | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts | 2026-11-29 |
| BUG-0128 | Messages "Not sent" right after turning encryption on in a chat | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/outbox.ts | 2026-11-29 |
| BUG-0129 | Restarting into a desktop update closed Polaris and it never came back | Desktop | Fixed, watching | clients/desktop/src/main/updates.ts | 2026-11-30 |
| BUG-0130 | An update through the release's installer left Polaris closed | Desktop | Fixed, watching | clients/desktop/src/main/updates.ts | 2026-11-30 |
| BUG-0131 | A failed desktop update said nothing and left no trace | Desktop | Fixed, watching | clients/desktop/src/main/updates.ts, clients/desktop/src/main/index.ts | 2026-11-30 |
| BUG-0132 | A device profile's "in a meeting" rule was on all day (background services hold the microphone) | Desktop | Fixed, watching | clients/desktop/src/main/game-detect.ts | 2026-11-30 |
| BUG-0133 | What a device plugin said was lost when the app closed | Desktop | Fixed, watching | clients/desktop/src/main/plugins/electron.ts | 2026-11-30 |
| BUG-0134 | Polaris Terminal still offered Sign up, plans and upgrades after a Polaris sign-in | Terminal | Fixed, watching | clients/terminal/crates/pterm_server_auth/src/auth_state.rs | 2026-11-29 |
| BUG-0135 | A terminal release was public before its installers, so Windows could not update | Terminal | Fixed, watching | .github/workflows/terminal-release.yml | 2026-11-30 |
| BUG-0136 | A long prompt in Polar Code never reached the agent, and the session read as dead | Polar Code | Fixed, watching | dashboard/apps/web/src/lib/agents/session-exec.ts, dashboard/apps/web/src/lib/agents/session-commands.ts, dashboard/apps/web/src/lib/agents/acp/pipe-commands.ts | 2026-11-30 |
| BUG-0137 | Stop and Escape did not stop the agent in Polar Code | Polar | Fixed, watching | dashboard/apps/web/src/lib/agents/session-commands.ts, dashboard/apps/web/src/components/polar/polar-code-keys.tsx | 2026-11-30 |
| BUG-0138 | Polar Code session titles were the prompt's first line, tables included | Polar | Fixed, watching | dashboard/apps/web/src/lib/agents/session-title.ts | 2026-11-30 |
| BUG-0139 | In a call, a participant's microphone went silent on its own | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts, dashboard/apps/web/src/app/(app)/chat/mic-watch.ts, dashboard/apps/web/src/app/(app)/chat/voice-gate.ts | 2026-11-30 |
| BUG-0140 | Pressing a notification showed nothing of what it said | Notifications | Fixed, watching | dashboard/apps/web/src/components/notifications/notice-detail.tsx, dashboard/apps/web/src/components/notification-bell.tsx, dashboard/apps/web/src/app/(app)/account/notifications/notifications-view.tsx | 2026-11-30 |
| BUG-0141 | A new account's encryption key was lost when the page moved on during sign-in | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/account-key-client.ts, dashboard/apps/web/src/lib/account-switch.ts | 2026-11-30 |
| BUG-0142 | A sealed voice note or picture with no caption never opened | Chat | Fixed, watching | dashboard/apps/web/src/lib/chat/e2ee/sealed-chat.ts | 2026-11-30 |
| BUG-0149 | A Minecraft server's console filled with RCON connections, one every few seconds all day | Game servers | Fixed, watching | dashboard/apps/game-servers/src/lib/minecraft/rcon-session.ts, dashboard/apps/game-servers/src/lib/minecraft/service.ts, dashboard/apps/game-servers/src/lib/console-stream.ts | 2026-11-30 |
| BUG-0150 | List tables cut their badges to stubs and stacked them one per line | Dashboard | Fixed, watching | dashboard/packages/ui/src/styles/tokens.css, dashboard/apps/web/src/components/sessions-table.tsx, dashboard/apps/game-servers/src/screens/installed/minecraft-players.tsx | 2026-11-30 |
| BUG-0151 | The relay's tunnel crashed and dropped every player when one slow player was online | Backup access | Fixed, watching | vendor/smoltcp/src/socket/tcp.rs, vendor/smoltcp/src/wire/tcp.rs, crates/polaris-tunnel/Dockerfile, dashboard/apps/web/src/lib/backup-access/relay.ts | 2026-11-30 |
| BUG-0152 | Every commit started workflows for things it did not touch | CI | Fixed, watching | .github/workflows/rust-core.yml, .github/workflows/terminal.yml, .github/workflows/extension-version-check.yml | 2026-11-30 |
| BUG-0153 | An update to Polaris took hours to publish because CI runs filled every runner first | CI | Fixed, watching | .github/workflows/dashboard-publish.yml, .github/workflows/cache-cleanup.yml, .github/workflows/ci.yml | 2026-11-30 |
| BUG-0154 | Branches landed on main before their checks ran: a missing extension bump and a failing guard test | CI | Fixed, watching | dashboard/apps/extension/package.json, dashboard/package-lock.json | 2026-11-30 |
| BUG-0155 | The game server console scrolled with the wheel, but its scrollbar could not be dragged | Consoles | Fixed | dashboard/apps/web/src/app/(app)/apps/deploy/terminal-view.tsx, dashboard/apps/web/src/lib/use-follow-bottom.ts | 2026-11-30 |
| BUG-0156 | The soundboard in a call opened upward, over the call | Chat calls | Fixed | dashboard/apps/web/src/app/(app)/chat/soundboard-picker.tsx | 2026-11-30 |
| BUG-0157 | The microphone's menu in a call listed the output device | Chat calls | Fixed | dashboard/apps/web/src/app/(app)/chat/call-room.tsx, dashboard/apps/web/src/app/(app)/chat/call-audio.tsx | 2026-11-30 |
| BUG-0158 | GTA V Enhanced from the Rockstar Games Launcher was shown as "GTAV Enhanced" with no art | Desktop / presence | Fixed, watching | clients/desktop/src/main/launcher-stores.ts, dashboard/apps/web/src/lib/presence-activity/game-art-sources.ts | 2026-11-30 |
| BUG-0159 | Polaris Desktop opened one link in two browser tabs | Desktop | Fixed, watching | clients/desktop/src/main/open-external.ts, clients/desktop/src/main/deep-links.ts | 2026-11-30 |
| BUG-0160 | The desktop voice widget showed up in the Windows taskbar as "Voice - Polaris" | Desktop app | Fixed | clients/desktop/src/main/voice-widget.ts | 2026-11-30 |
| BUG-0161 | A shared game froze, lagged both computers, turned a slow viewer's voices robotic, and a first share could arrive blank | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/call-quality.ts, dashboard/apps/web/src/app/(app)/chat/use-sfu-call.ts, dashboard/apps/web/src/app/(app)/chat/call-pressure.ts, dashboard/apps/web/src/app/(app)/chat/screen-preview.ts, dashboard/apps/web/src/app/(app)/chat/call-share-pause.ts, dashboard/apps/web/src/app/(app)/chat/call-share-heal.ts, dashboard/docker/docker-compose.yml | 2026-11-30 |
| BUG-0162 | One missing macOS runner held back every desktop release (0.1.153-0.1.157 never published) | CI | Fixed | .github/workflows/desktop.yml | 2026-11-30 |
| BUG-0163 | Hospitality's menu was white with white text on the dark theme, and the standard view was larger than the rest of Polaris | Hospitality | Fixed, watching | dashboard/apps/web/tailwind.config.ts, dashboard/apps/hospitality/src/screens/touch.ts | 2026-11-30 |
| BUG-0164 | A new Polar environment said "Name - Required." before anything was typed | Polar settings | Fixed | dashboard/apps/web/src/app/(app)/polar/settings/polar-environments.tsx, dashboard/apps/web/src/components/variables/variables-editor.tsx | 2026-11-30 |
| BUG-0165 | A reply in an encrypted chat quoted "attachment" instead of the message it answers | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/opened-sealed.ts, dashboard/apps/web/src/lib/chat/messages.ts | 2026-11-30 |
| BUG-0166 | Words typed right after pressing Edit, or right after sending, could go nowhere | Chat | Fixed, watching | dashboard/apps/web/src/components/rich-text/rich-text-editor.tsx, dashboard/apps/web/src/app/(app)/chat/composer.tsx | 2026-11-30 |
| BUG-0167 | Enter on a game in the launcher did nothing | Desktop / launcher | Fixed, watching | clients/desktop/src/main/launcher-apps.ts, clients/desktop/src/main/launcher.ts, clients/desktop/src/main/default-browser.ts | 2026-11-30 |
| BUG-0168 | The receipt printed the VAT rate twice ("IVA 10 % 10%") | Hospitality | Fixed | dashboard/packages/core/src/receipt-print/ticket-layout.ts | 2026-12-01 |
| BUG-0169 | Hospitality said "personas", "cambio" and "bote" where a Spanish bar says comensales, fondo de caja and propina | Hospitality | Fixed | dashboard/apps/hospitality/messages/es-ES/hospitality.json | 2026-12-01 |
| BUG-0170 | Opening the till showed a bare "0,00" box with no label | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/till-screen.tsx | 2026-12-01 |
| BUG-0171 | Somebody starting to type could move the messages and the conversation list | Chat | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/typing-line.tsx, dashboard/apps/web/src/app/(app)/chat/chat-sidebar.tsx | 2026-12-01 |
| BUG-0172 | With the domain down, the banner offered the local address instead of switching to it, and never went back | Connection banner | Fixed, watching | dashboard/apps/web/src/lib/address-failover.ts, dashboard/apps/web/src/components/connection-banner.tsx, dashboard/apps/web/src/lib/local-address.ts, dashboard/apps/web/src/lib/reachability.ts, dashboard/apps/web/src/app/api/version/route.ts, dashboard/apps/web/public/offline.html | 2026-12-01 |
| BUG-0173 | Stuck game passes piled up every thirty minutes and the dashboard went unreachable | Scheduled work | Fixed, watching | dashboard/apps/web/src/lib/cron/scheduler.ts, dashboard/apps/web/src/lib/cron/job-context.ts, dashboard/packages/hostd-client/src/client.ts, dashboard/apps/game-servers/src/lib/turns.ts, dashboard/apps/game-servers/src/lib/minecraft/rcon-session.ts, dashboard/apps/game-servers/src/lib/games-jobs.ts | 2026-11-30 |
| BUG-0174 | Viewers heard themselves inside a screen shared with audio | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/share-audio.ts, dashboard/apps/web/src/app/(app)/chat/call-media.ts | 2026-12-01 |
| BUG-0175 | A set menu's dish names were cut off mid-word on a phone | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/set-menu-picker.tsx | 2026-12-01 |
| BUG-0176 | Hospitality called a seat "Puesto" (a kitchen station) and handing over tables "Pasar" (moving a check) | Hospitality | Fixed | dashboard/apps/hospitality/messages/es-ES/hospitality.json | 2026-12-01 |
| BUG-0177 | Hospitality hints and sold-out tiles were below readable contrast | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/touch.ts, dashboard/apps/hospitality/src/screens/menu-screen.tsx | 2026-12-01 |
| BUG-0178 | The page's own move to the LAN address was announced as a new sign-in | Account security | Fixed | dashboard/apps/web/src/lib/session-guard.ts, dashboard/apps/web/src/lib/handoff-continuation.ts, dashboard/apps/web/src/lib/instance-handoff.ts, dashboard/apps/web/src/app/api/instance/handoff/redeem/route.ts, dashboard/packages/auth/src/connection-sign-in.ts | 2026-12-01 |
| BUG-0179 | Hospitality's basic view drew the search, category chips, refund lines and dialog close at 48 px | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/touch.ts, dashboard/apps/hospitality/src/screens/product-search.tsx, dashboard/apps/hospitality/src/screens/menu-screen.tsx, dashboard/apps/hospitality/src/screens/paid-checks.tsx, dashboard/apps/hospitality/src/screens/till-screen.tsx, dashboard/apps/hospitality/src/screens/reservations-screen.tsx | 2026-12-01 |
| BUG-0180 | A round sent with no network left the check, and going back to the table opened a second one | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/offline.ts, dashboard/apps/hospitality/src/model/offline-queue.ts, dashboard/apps/hospitality/src/screens/service-screen.tsx | 2026-12-01 |
| BUG-0181 | Table headings on the hospitality reports and devices screens were below readable contrast | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/touch.ts | 2026-12-01 |
| BUG-0190 | Hospitality listed its screens inside the page instead of in Polaris' sidebar | Hospitality | Fixed | dashboard/apps/web/src/lib/apps.ts, dashboard/apps/hospitality/src/screens/frame.tsx, dashboard/apps/hospitality/src/screens/sections.ts | 2026-12-01 |
| BUG-0191 | The device-link screen was oversized, the code overflowed its box, and copy buttons said "Copy" | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/device-screens.tsx, dashboard/apps/hospitality/src/screens/copy-value.tsx | 2026-12-01 |
| BUG-0192 | Hospitality's Devices tab said "Not reached here" for addresses on the venue certificate that work | Hospitality | Fixed | dashboard/apps/hospitality/src/model/lan-address.ts, dashboard/apps/hospitality/src/screens/lan-address.tsx | 2026-12-01 |
| BUG-0193 | Your own avatar flashed in the call's list right after hanging up | Calls | Fixed, watching | dashboard/apps/web/src/app/(app)/chat/call-departures.ts, dashboard/apps/web/src/app/(app)/chat/call-session.tsx | 2026-12-01 |
| BUG-0195 | A hospitality venue could not add more rooms than its sample one | Hospitality | Fixed | dashboard/apps/hospitality/src/lib/rooms.ts, dashboard/apps/hospitality/src/screens/room-tools.tsx, dashboard/apps/hospitality/src/screens/service-screen.tsx, dashboard/apps/hospitality/src/screens/pricing-panel.tsx | 2026-12-01 |
| BUG-0196 | Hospitality's product editor drew Translations as a cramped "None" row and allergens as plain words | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/allergen-icons.tsx, dashboard/apps/hospitality/src/screens/translations-field.tsx, dashboard/apps/hospitality/src/screens/menu-screen.tsx, dashboard/apps/hospitality/src/screens/allergy-banner.tsx, dashboard/apps/hospitality/src/screens/menu-product-list.tsx, dashboard/apps/hospitality/src/screens/public-menu.tsx | 2026-12-01 |
| BUG-0197 | Hospitality's standard view drew many buttons as big as the basic view | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/touch.ts, dashboard/apps/hospitality/src/screens/view-prefs.ts | 2026-12-01 |
| BUG-0198 | A check with nothing left to pay could not be closed | Hospitality | Fixed | dashboard/apps/hospitality/src/lib/till.ts, dashboard/apps/hospitality/src/model/till-schemas.ts, dashboard/apps/hospitality/src/screens/till-screen.tsx | 2026-12-01 |
| BUG-0199 | Hospitality had no way to delete a product or a category | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/menu-screen.tsx, dashboard/apps/hospitality/src/lib/catalog.ts | 2026-12-01 |
| BUG-0200 | The venue's name could not be changed, and "Mi local" printed on every ticket | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/venue-settings.tsx | 2026-12-01 |
| BUG-0201 | The ticket footer was printed but could not be written | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/venue-settings.tsx, dashboard/apps/hospitality/src/model/schemas.ts | 2026-12-01 |
| BUG-0202 | Hospitality's settings were hidden under the menu's "..." | Hospitality | Fixed | dashboard/apps/web/src/lib/apps.ts, dashboard/apps/hospitality/src/screens/sections.ts, dashboard/apps/hospitality/src/screens/settings-screen.tsx | 2026-12-01 |
| BUG-0203 | Hospitality's pages were slow to open, with an empty work area until the screen arrived | Hospitality | Fixed | dashboard/packages/app-host/bundler/build.mjs, dashboard/apps/web/src/lib/app-bundles/loader.ts, dashboard/apps/web/src/lib/app-bundles/serve-page.tsx, dashboard/apps/hospitality/src/screens/screen-skeleton.tsx, dashboard/apps/web/src/app/(app)/hospitality/loading.tsx | 2026-12-01 |
| BUG-0205 | Hospitality offered "Excel" and "CSV" as two buttons instead of one Export button | Hospitality | Fixed | dashboard/apps/hospitality/src/screens/export-menu.tsx, dashboard/apps/hospitality/src/screens/reports-screen.tsx, dashboard/apps/hospitality/src/screens/invoice-book.tsx, dashboard/apps/hospitality/src/screens/stock-ledger.tsx, dashboard/apps/hospitality/src/screens/clock-report.tsx, dashboard/apps/hospitality/src/screens/menu-screen.tsx | 2026-12-01 |
| BUG-0206 | App parts failed to load on phones until the page was reloaded | App bundles | Fixed | dashboard/apps/web/src/components/app-bundles/part-retry.ts, dashboard/apps/web/src/components/app-bundles/runtime.ts, dashboard/apps/web/src/components/app-bundles/mount.tsx, dashboard/packages/app-host/bundler/build.mjs | 2026-12-01 |
| BUG-0207 | Chat slow on iOS, the back arrow slow, and a bounce back to Chat | Chat | Partly fixed | dashboard/apps/web/src/app/(app)/chat/loading.tsx | 2026-12-01 |
| BUG-0213 | Polar's "Add folder" was a separate entry beside "Add files or photos" | Polar | Fixed | dashboard/apps/web/src/components/polar/composer-plus-menu.tsx, dashboard/apps/web/src/components/file-picker/file-picker-dialog.tsx | 2026-12-01 |
