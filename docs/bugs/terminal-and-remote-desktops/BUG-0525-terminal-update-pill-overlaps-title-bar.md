# BUG-0525: The terminal's update pill was drawn over the title bar icons

- Area: Terminal
- Status: Fixed, watching
- Reported: 2026-12-31 (owner, Windows: "Update Polaris Terminal" overlaps the icons next to it)

## Seen

The text of the "Update Polaris Terminal" pill ran under the share icon, the
inbox icon and the avatar at the right of the tab bar.

## Cause

`render_tab_overflow_menu` (`clients/terminal/app/src/workspace/view.rs`) held
the pill at a fixed `TAB_BAR_PILL_WIDTH` of 100 px. That fit the shorter label
the fork started from; after the rename the label is wider than the box, the
text is not clipped, and the neighbors are placed by the box, not by the text.

## Changed

- The pill is sized by its label, with its own padding and gap.
- Below a 720 px tab bar it is a download icon, chosen at layout time.
- The other title bar pills were checked: the team switcher already caps and
  ellipsizes its name, and the search bar already shrinks and ellipsizes.
