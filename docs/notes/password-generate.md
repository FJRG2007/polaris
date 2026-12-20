# Password generate

Every screen where someone **chooses** a new password - an account, a Wi-Fi
network, a temporary credential, an export passphrase - offers the same
"Generate" button instead of rolling its own, the way `credentials-section.tsx`
and `mailboxes-tab.tsx` once did before their own copies were pulled out.

- **The button lives in `Input` itself** (`packages/ui/src/components/input.tsx`),
  behind `generate="account" | "wifi" | "readable" | "generic"` or a
  `PasswordPolicy` object - never a separate button drawn beside the field. A
  field with its own state passes `onGenerate`; a form with no state that reads
  its fields on submit passes `twinName` so the repeat field fills too.
- **What gets generated depends on what the field is for**, declared once in
  `PASSWORD_POLICIES` (`packages/core/src/password-policy.ts`): `account`
  (10-256, any printable character), `wifi` (8-63, WPA's own alphabet, no
  symbols - it gets typed on a TV remote), `readable` (shorter, no symbols, for
  a password meant to be read out or copied by hand), `generic`. A new password
  context adds a policy there instead of inventing its own alphabet.
- **A Wi-Fi password is also checked against the breach corpus as it is
  typed** (`usePasswordBreached`, the same k-anonymity range query an account
  password uses) and again on the server before it is applied
  (`anyWifiPasswordBreached` in `lib/router/wifi-breach.ts`) - a client check
  alone is not enough once the password reaches RouterOS in the clear. Same
  fail-open as an account password: a breach service that cannot be reached
  must never be what stops a network being set up.
- Not every password field has moved onto this yet - several still carry
  `enigma:allow-no-breach-check` - but a new or touched one should.
