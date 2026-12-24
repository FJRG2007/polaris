# Places app: LG ThinQ

Ledger for connecting an LG ThinQ account to Places and drawing every
appliance on it from the capability profile LG publishes for each, rather
than from a list of models kept here. Status per item: `done`, `partial`,
`todo`. Nothing here has been exercised against the real ThinQ Connect API;
every row marked `done` is covered by tests against responses shaped as LG's
developer documentation and official SDK show them.

## Phases

| Phase | Scope                                                                                            | PR                   | Status |
| ----- | ------------------------------------------------------------------------------------------------ | -------------------- | ------ |
| 1     | Connect with a Personal Access Token, list devices, read and control them from their profile     | feat/places-lg-thinq | done   |
| 2     | Audio products (speakers, soundbars, the Sound Suite) once LG publishes a reachable API for them | -                    | todo   |

## Capabilities

| Capability                                                                                                                                                                | Phase | Status | Notes                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ------------------------------------------------------------------------------------ |
| Personal Access Token + account country as the connection's credentials                                                                                                   | 1     | done   | `device-connections.ts`, token page: `connect-pat.lgthinq.com`                       |
| Region picked from the account's country (`kic`/`aic`/`eic`)                                                                                                              | 1     | done   | `thinq-regions.ts`                                                                   |
| Device list, profile and state read from ThinQ Connect, held per account                                                                                                  | 1     | done   | `thinq-api.ts`, `drivers/lg-thinq.ts`                                                |
| Every appliance drawn from its own profile: scalar, enum, range, per-location and per-drum properties, and a wash tower's parts                                           | 1     | done   | `thinq-profile.ts`, `profile-kinds.ts`                                               |
| `machine` (has a power switch in its profile) vs. `equipment` (never switched, e.g. a fridge) decided from the profile, never guessed                                     | 1     | done   | `profile-kinds.ts`                                                                   |
| Turn on/off and set-option control, written back in the shape ThinQ Connect's control request expects                                                                     | 1     | done   | `thinq-profile.ts: thinqControlBody`, `drivers/lg-thinq.ts: act`                     |
| LG's error codes mapped to a refusal that says what to do (expired token, missing scope, account's country not the one picked, rate limited, appliance off/busy/erroring) | 1     | done   | `thinq-api.ts: failureFor`                                                           |
| A read LG could not answer this turn keeps the last state held, instead of blanking the appliance                                                                         | 1     | done   | `drivers/lg-thinq.ts: stateOf`                                                       |
| Profile controls screen: switch where the profile has one, then every other setting and reading                                                                           | 1     | done   | `screens/devices/profile-controls.tsx`                                               |
| A connection that signs in but lists no appliances says why, once a sync has run                                                                                          | 1     | done   | `screens/devices/accounts-table.tsx: emptyReason`, `connections.lg-thinq.empty`      |
| Audio products (speakers, soundbars, Sound Suite)                                                                                                                         | 2     | todo   | Not in ThinQ Connect's published device types; LG gives audio no reachable API today |

## Decisions

### Audio products are out of reach, not out of scope

ThinQ Connect's published device types are home appliances - air
conditioners, washers, fridges, ovens, purifiers and the like. Speakers,
soundbars and the Sound Suite are not among them, so Places cannot list or
control one through this connection. A device type LG adds later arrives on
its own, drawn from its profile like every other appliance; audio becomes
reachable the same way, the day LG's API lists it.

## Sources

- ThinQ Connect developer documentation (Personal Access Token, device API, regional hosts): https://thinq.developer.lge.com
- ThinQ Connect official SDK (exact requests, headers, error codes, profile and control body shapes): https://github.com/thinq-connect (Apache-2.0, LG Electronics)
- Personal Access Token issuing page: https://connect-pat.lgthinq.com
