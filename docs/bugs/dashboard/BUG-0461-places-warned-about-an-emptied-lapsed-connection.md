# BUG-0461: Places kept warning about a lapsed connection that held no devices

**Symptom.** The devices screen showed "stopped answering through the cloud" for
Tuya while every Tuya device worked, and no connection banner could be dismissed.

**Cause.** A lapsed or refused connection was retired only at the moment its
devices moved to another one. One that emptied before it started failing (or
before retirement existed) stayed failing for good, was asked every minute, and
kept its banner.

**Fix.** The device availability pass retires, from what is stored, any failing
connection that holds nothing while a newer one of the same identity works.
Banners can be dismissed per person, stay dismissed while the status is the same
and return after the connection has worked again. A television that is off no
longer raises a banner.
