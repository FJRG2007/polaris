# Places drivers: how each one learns of a change

Audited 2026-12-30, from the code and `device-accounts.ts`'s driver list.
"Every change" means the account is then only reconciled every 5 minutes.

Common to all: a push channel is reopened with a backoff (5 s to 5 min,
`device-push.ts`), WebSockets are pinged and MQTT has its keepalive; commands go
through one lane per account (`write-batch.ts`); the run-context leak was in the
shared coordinator and engine, so it affected every driver and is fixed for all.
A polled driver misses a press that is undone before the next read.

| Driver | Learns state by | Vendor push (source) | Verdict |
|---|---|---|---|
| tuya-app | Held LAN connection and cloud MQTT | tinytuya, LocalTuya, tuya-device-sharing-sdk | Fixed, BUG-0511 |
| tuya-cloud | Held LAN connection; cloud-only devices polled | Message Service, switched on by hand in Tuya's console | LAN fixed, cloud open |
| home-assistant | WebSocket `state_changed` | same | OK, every change |
| dirigera-hub | WebSocket events | same | OK, every change |
| nuki-local | MQTT | same | OK, every change |
| nuki-web | MQTT for locks linked locally, else polled | Nuki Web webhooks (not read) | Partial |
| mqtt-discovery | MQTT state and availability topics, plus poll | same | Partial: other state topics wait for the poll |
| hue-bridge | Bridge event stream | CLIP v2 event stream (aiohue) | Fixed, BUG-0512 |
| shelly-local | Gen2 WebSocket; Gen1 polled | Gen2 WebSocket (aioshelly) | Fixed, BUG-0513 |
| matter | The Matter server's subscription, over the bridge | python-matter-server events (matterjs-server; HA matter) | Fixed, BUG-0514 |
| philips-coap | CoAP observe held on each unit | CoAP observe (philips-airctrl; HA ha-philips-airpurifier) | Fixed, BUG-0515 |
| philips-cloud (and its kitchen appliances) | The apps' MQTT links, per device | MQTT (NikGro, Yooork integrations) | Fixed, BUG-0516 |
| lg-thinq | ThinQ Connect events over MQTT | MQTT (pythinqconnect; HA lg_thinq) | Fixed, BUG-0517 |
| androidtv | The TV's messages on the held remote connection | Remote v2 (androidtvremote2) | Fixed, BUG-0518 |
| roku | Poll | None: ECP only answers (HA `roku` is `local_polling`, `rokuecp`) | Polling is the way, not a bug |
| philips-dynalite | One held link to the gateway | Gateway broadcast (python-dynalite-devices) | Fixed, BUG-0519 |
| lg-speaker | Messages on one held connection | Socket notifications (python-temescal) | Fixed, BUG-0520 |
| switchbot-cloud | Poll | Webhook to a public address (SwitchBotAPI) | Open: needs a public address |
| tapo-local, kasa-local | Poll | None known | Polling is the way |
| gree-local | Poll | None known | Polling is the way |
| midea-lan | Poll | None known | Polling is the way |
| petkit-cloud | Poll | No public API | Polling is the way |

## Do reads and writes have to take turns?

Writes already queue per device (`write-batch.ts`); a read did not wait for them.
Per protocol, after what its reference library does:

| Driver | Answer |
|---|---|
| tapo-local, kasa-local | Yes: python-kasa holds `_query_lock` per device (`smartprotocol.py`, `iotprotocol.py`). Done (`inTurnFor`) |
| midea-lan | Yes: midea-local holds `_query_lock` per device (`device.py`). Done (`inTurnFor`) |
| gree-local | No: one datagram each way, nothing held between them |
| roku, shelly Gen1 | No: stateless HTTP |
| switchbot-cloud, petkit-cloud, nuki-web, tuya cloud-only | No: a cloud API, not the device |

