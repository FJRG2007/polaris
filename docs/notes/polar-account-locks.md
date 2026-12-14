# Polar's two account-level locks

Account > Security carries two switches an owner turns on for themselves, and
every door onto Polar or a passkey has to honor both - the first commit missed
a couple of those doors, and review had to close them after.

- **Lockdown mode** (`polarLockdown` on `UserSecurity`) means nothing that
  reaches outside the account runs: no web search, no reading a page, no
  connector, no command on a server, nothing sent (mail, chat, a share link),
  no steering or starting an agent session, none of an installed app's own
  tools. A tool stays in only when `withheldUnderLockdown`
  (`apps/web/src/lib/polar/lockdown.ts`) says so - a short allowlist of writes
  that stay inside the account (notes, tasks, alarms, session labels).
  **`polarLockdownOn` has to be checked at every entry into Polar's tools, not
  only the chat route**: the chat route itself
  (`app/api/polar/chat/route.ts`), a room's `@mention` and its approved call
  (`lib/chat/polar-calls.ts`, through `lockdownSwitches`), and an agent
  session's own web calls (`app/api/agents/sessions/[id]/web/route.ts`, keyed
  off the session's starter, not the caller) each ask on their own, because
  each is its own path into the account.
- **Advanced protection** (`advancedProtectionAt` on `UserSecurity`) means
  every session has to have opened with a passkey or a security key once it is
  on: `advancedProtectionOwesKey` folds into `owesKeySignIn`
  (`packages/auth/src/auth.ts`) ahead of the instance-wide policy, and an
  emailed sign-in link is refused outright (`emailLinkSignInAllowed`). It also
  keeps a floor of `ADVANCED_PROTECTION_MIN_PASSKEYS` (2) passkeys, and
  **leaving it needs a session already opened with a passkey**, not just the
  dialog's own proof - proof only shows who is at the keyboard, not what
  unlocked this session. It no longer has a screen of its own: Custom carries it
  as the top level of "New sign-ins", one rule merging the passkey requirement
  and advanced protection into three levels (`newSignInLevel`,
  `packages/core/src/schemas/security-profile.ts`), and
  `setOwnSecurityProfileAction` (`account/security/profile-actions.ts`) still
  calls `setAdvancedProtection` and enforces the floor and the passkey-session
  check on the way out. The account card has no "No profile" choice and no
  "always ask the second step" switch either: an account with no profile, one
  that always asks on its own, or one enrolled on its own reads as Custom with
  its own rules (`accountProfileView`, same file) - never rewritten, only read
  that way. `advancedProtectionEnrolled`
  (`packages/auth/src/security.ts`) reads true from either side - the account's
  own `advancedProtectionAt`, or a profile that turns it on for every account
  held to it - but `advancedProtectionOwesKey` still only reads the account's
  own enrollment; a profile-derived requirement reaches `owesKeySignIn` through
  `securityProfileOwesKey` instead, so both have to be checked there.
- **Removing a passkey under that floor is one atomic step**,
  `removePasskeyAboveFloor` (`packages/auth/src/security.ts`, a `Serializable`
  transaction), never a count-then-delete: two removals racing over the last
  spare would otherwise both see one and both succeed. Both doors that can
  delete a passkey - the account page's own action and better-auth's
  `/passkey/delete-passkey` (`refuseProtectedEndpoint` in `auth.ts`) - call it,
  so neither can be used to go around the other's floor.
- **Turning a passkey off is held to the same floor, through the same kind of
  step**, `setPasskeyDisabled` (`packages/auth/src/security.ts`): a turned-off
  passkey signs nobody in, so only the enabled ones count toward the floor, and
  it never deletes the row - the key stays on the account so it can prove
  itself again to turn back on. `refuseDisabledPasskey` (`auth.ts`) is what
  stops a turned-off passkey from signing in. Turning one off or on is itself
  gated behind a fresh step-up proof, and a passkey being toggled is one of the
  two factors that may answer with itself (`passkey-step-up.ts`'s `only`).
