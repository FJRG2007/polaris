/**
 * The line between two groups of a menu. Each screen decides which options a
 * row offers, so the group over or under a line can turn out empty: a line with
 * nothing on one side of it, or right after another one, is not drawn.
 */
export const MENU_SEPARATOR =
    "-mx-1 my-1 h-px bg-border first:hidden last:hidden [[role=separator]+&]:hidden";
