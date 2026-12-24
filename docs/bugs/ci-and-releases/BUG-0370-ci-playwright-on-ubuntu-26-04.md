# BUG-0370: Every job that installs a browser failed when GitHub moved to Ubuntu 26.04

- Area: CI
- Status: Fixed, watching (PR #1518)
- Reported: 2026-12-10
- Where: `.github/workflows/dashboard-ci.yml`, `chat-e2ee-e2e.yml`,
  `play-screenshots.yml`, `polar-code-e2e.yml`, `readme-media.yml`,
  `rust-core.yml`

## What happened

- "web MLS devices (Node binding)" failed on an unrelated PR (#1517) before any
  test ran: `npx playwright install --with-deps chromium` exited 100.

## Cause

- `ubuntu-latest` became 26.04 (resolute). Playwright's dependency list asks apt
  for fonts-unifont, xfonts-cyrillic, fonts-ipafont-gothic, fonts-wqy-zenhei,
  fonts-tlwg-loma-otf and others that 26.04 does not carry.

## What was changed

- The six jobs that install Playwright browsers run on `ubuntu-24.04`. Move
  them back once Playwright's dependency list supports 26.04.
