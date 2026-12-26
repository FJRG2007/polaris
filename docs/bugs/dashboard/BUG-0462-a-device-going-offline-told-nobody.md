# BUG-0462: A device that stopped answering told nobody

**Symptom.** An air conditioner showed "Not answering" and no notification was
ever sent. Only cameras raised one.

**Cause.** The availability pass read cameras only, and devices were read only
while a screen was open or an automation needed them.

**Fix.** A scheduled pass reads stale accounts and sends one notice after ten
quiet minutes and one after five answering minutes, grouped per place, under a
new "A device stopped answering" kind. State lives on the device row, so a
restart or a second runner repeats nothing.
