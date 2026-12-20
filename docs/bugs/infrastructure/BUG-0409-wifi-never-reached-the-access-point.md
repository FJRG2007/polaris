# BUG-0409: A Wi-Fi network was created and never appeared on the access point

- Area: Router, UniFi controller
- Status: Fixed, unverified on a real controller
- Reported: 2026-12-17 (owner)
- Where: `dashboard/apps/web/src/lib/router/equipment/controller-service.ts`, `controller-admin.ts`, `network-service.ts`

## Seen

The owner created a Wi-Fi network in Router > Networks and applied it. The
router accepted it, no error was shown, and nothing appeared on the adopted
access point.

## Cause

Polaris runs its own UniFi Network controller and only hands it over (stores it
as equipment, which is what `applyNetworkPlan` sends Wi-Fi to) once it signs in
with its own `polaris` account. The owner had finished the controller's setup
wizard by hand, before automatic setup existed, so the database held his admin
and no `polaris` one. Polaris could never sign in, never handed the controller
over, and `applyNetworkPlan` looped over zero stored controllers: no error, an
empty `wifiFailed`. The automatic setup added later asks the controller to
create the admin, which it refuses once one exists, so it fell back to manual
steps.

## Fix

- When the stored account cannot sign in, Polaris writes its own `polaris`
  administrator into the controller's database through the host daemon (exec in
  `polaris-unifi-db`): an `admin` document with a SHA-512 crypt hash in
  `x_shadow`, and a `privilege` document with the `admin` role on every site.
  An existing `polaris` account gets its hash replaced. No other account is
  touched. It then signs in and hands the controller over as usual.
- `applyNetworkPlan` hands a running but unlisted controller over before sending
  Wi-Fi, and when it still cannot, returns `wifiPending` and the screen says so.

- The controller card no longer shows first-run steps for a controller that
  already has an administrator, and says what it is doing instead. When the
  controller does not answer at the address Polaris dials (the server log showed
  `UnreachableError` from `logIn`), the card now says so with the address
  (`host:8443`): during setup at once, and for a start older than 10 minutes.
  The dial address was not changed: it is the host's LAN address on purpose, and
  whether the web container can reach it on the owner's server is not known.

Shapes follow the community recovery guides (admin and privilege documents);
the hash follows Drepper's SHA-crypt specification and its test vectors.

## Not verified

The write was exercised against a fake host daemon, not a real controller. The
document shapes come from community guides, not from Ubiquiti documentation.

## If it happens again

Collect the `router.unifi-controller` state (without secrets), whether
`router.equipment` lists a UniFi entry, and the admin and privilege documents in
the controller's `unifi` database.
