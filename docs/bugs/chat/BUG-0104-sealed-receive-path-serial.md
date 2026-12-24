# BUG-0104: sealed messages took longer to show than plain ones

Reported 2026-11-29 (owner). Follows BUG-0095 (send path).

## Receive path

stream `posted` frame -> page fetch of new rows (same as plain) -> `read-sealed` (one extra round trip, unavoidable: the ciphertext is not in the page) -> per row: signature check, history key, open -> render.

## Avoidable costs found

- Rows were opened one after the other: a page of N rows waited on N signature checks and N opens in series.
- A history key not yet held was asked of the server once per row of its epoch, in series.
- First open of the device did not create the account key, so every row of a new device failed and was retried only after a reload.

## Fix

- `readSealed` checks and opens every row of a page at once; bookkeeping still runs in server order.
- `historyKey` shares one in-flight lookup per epoch.
- The device is opened when chat is shown (`prepareSealedDevice`), not at the first sealed row, so the WebAssembly load and device registration are off the receive path.

## Not verified

Wall-clock numbers between two real browsers; the unit test only shows the parallel open.
