# BUG-0287: a terminal release listed every pull request in the repository

- **Area:** CI; Terminal
- **Status:** Fixed, watching
- **Reported:** 2026-12-03, by the owner, on terminal-v0.2026.12.03.19.55.oss_00
- **Fixed in:** this change

## What happened

The notes of terminal-v0.2026.12.03.19.55.oss_00 listed 31 pull requests -
hospitality, mail, Polar, remote desktops, the launcher - and a "Full
Changelog" from `extension-v0.1.375`. Two of them changed the terminal (#1326,
#1322).

## Why

`terminal-release.yml` created the draft with `gh release create
--generate-notes`. GitHub's generated notes start from the previous release of
the repository, whatever product it belongs to, and list every pull request
merged since, with no filter by path.

## Fix

The draft job checks out the tag and writes the notes itself: the first-parent
commits since the previous `terminal-v*` tag that touch `clients/terminal` or
the terminal's own workflows and actions, and a compare link from that tag.
Run against the tag above, it lists exactly #1326 and #1322.

## Still open

The notes of that release, already drafted, keep the old text; they are
corrected on the release itself.
