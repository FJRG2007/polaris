# BUG-0473: The run history could not be searched

**Symptom.** Run history offered four status tabs and a "Load more" button: no
search, no way to narrow by automation, trigger, date or test run, and no link
that reproduced a view.

**Cause.** The history read took one status group and a cursor. A run did not
store what kind of trigger started it, and no index served the shelf-wide order.

**Fix.** The server searches and filters the history, the address keeps the
choices, older runs load on scroll, and each run records its trigger type
(backfilled for existing runs).
