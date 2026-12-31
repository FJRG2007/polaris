# BUG-0522: An automation with two buttons opens only on the canvas

- Area: Automations
- Status: Fixed, not verified on a deployment
- Reported: 2026-12-30
- Where: dashboard/packages/core/src/automation-graph.ts, dashboard/apps/places/src/lib/simple-automation.ts

## Seen

A scene with two "Run by hand" triggers, each starting several device steps,
could be edited neither in List ("joins the list cannot draw") nor in Simple
("does more than the simple view shows"). Nothing in it joins.

A second automation (six device triggers, each moving two other lights) had the
same cause: the List refused more than one first step, and Simple more than one
When.

## Cause

- `listFromGraph` returned null as soon as the triggers' successors held more
  than one node, so two triggers with their own steps, or one trigger starting
  two steps, both counted as a join.
- The list followed only the first edge out of any port, and drew an app's own
  condition ("Only if") with a `next` port it does not have.
- `readSimple` allowed one When/Do, with every trigger wired to every first
  step, no Finally, and none of the backlight or "set an option" actions.

## Changed

- The list draws one When and Do per group of triggers, steps started together
  side by side, forks as lanes beside a row, and app conditions with Then/Else.
- Simple draws one When/Only if/Do per block and a Finally chain, and offers the
  backlight and option actions.
- When a view cannot draw a graph, its notice names the step that is the reason
  and opens the canvas on it.
- A step two Whens both reach is drawn under each and edited as the one node.
  Only two paths of the same When meeting keep a graph on the canvas.

A view somebody chose (kept in the browser) is left as it was.

## Verified

Unit tests over a graph of the reported shape (read, written back with the same
nodes and wires), core graph tests and list rendering tests. No browser or
deployment was exercised.

## If it happens again

Keep the automation's draft graph and the step the notice names.
