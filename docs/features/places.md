# Places

[Leer en español](places.es.md) - [Back to the README](../../README.md)

Your places, the cameras in them and the devices in them: what they saw, what is
on, and what to do about it. A place is a house, an office, a workshop - anywhere
with cameras or devices of its own.

Every picture is the real interface drawn with made-up people and data, and
follows your light or dark setting. Phone-sized versions are in
[docs/assets/media](../assets/media).

## A place at a glance

<picture>
  <source media="(prefers-color-scheme: light)" srcset="../assets/media/places-light-en-desktop.webp">
  <img src="../assets/media/places-dark-en-desktop.webp" alt="A place's cameras beside each room's locks, lights and climate">
</picture>

**Add a place** from the place switcher: a name, what kind of place it is
(house, office, site or other), and optionally an address and a location. The
location is only used for sunrise and sunset, and is kept to about 1 km. The
same switcher moves between places and shares one with other people.

The overview shows how the place is doing right now: how many devices are
online, which doors are open, what needs you, each room's devices, the cameras,
the automations and the latest events. **Rooms and floors** are named once, so
devices and automations can use them.

## Cameras

**Add a camera** and Polaris asks it what it streams, so most of the form fills
itself in. Tapo, VIGI, Reolink, Hikvision, Dahua and Amcrest cameras are listed
by brand and model; any ONVIF or RTSP camera works too. **Look for cameras**
asks the network first; give it an address range as well if the cameras sit
behind a repeater or an access point. A camera on another network is reached
through a server of yours that lives there, connected under Servers.

For each camera you choose what it notices:

| Choice                       | What it does                                                                            |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| Nothing                      | Watch it live, and record if you asked for that                                         |
| The camera's own alerts      | The camera decides something moved and tells Polaris                                    |
| Movement                     | Polaris watches the small stream for movement against what the view normally looks like |
| People, vehicles and animals | When something moves, Polaris says what it was and where in the picture                 |
| Who it is                    | Compares faces against the people you taught it; everybody else is a stranger           |

**Draw areas** on the picture: an area to watch means only what happens inside
counts, an area to ignore is never reported (the road, the tree that moves all
afternoon). Until you draw one, the whole picture counts. Sensitivity, how long
something has to last before it counts, and the gap between two reports are set
per camera; **Settings** holds the values every new camera starts with.

Privacy switches a camera to _Private - Polaris is not watching_, or switches
the camera itself off where it supports that. **Sets of cameras** are groups you
pick to switch privacy on all of them at once.

## Events, clips and alerts

**Events** lists everything the cameras noticed, with the picture each one took.
Narrow it to one camera, one person or one night, and open any of it to see the
footage of that moment. Deleting what the filters match removes the detections
and their pictures, not the footage.

**Clips** are recordings, newest first. A camera keeps footage once you tell it
to on its own settings. A clip you keep survives the retention window; play,
download or delete it from the list. Where recordings are written is set for
the whole instance under Uploads.

**Alerts** are the few things worth being told about. Each one says what to look
for (a person, a vehicle, an animal, a package, tampering, a camera going
offline), optionally who, on which camera or area, and between which hours. It
arrives as a message in a conversation with the people you pick, and can also
reach their notifications.

## People and face recognition

Face recognition is off until you turn it on under **Settings**, where Polaris
installs the recognizer on a server you choose: a few hundred megabytes, once,
running on the processor with no graphics card needed. While it is off, cameras
report that somebody is there, never who.

Under **People**, add each person who lives at the place with four or five
photographs of their face, in different light. The photographs stay on the
machine running the recognizer. Pick who to be told about with **Report when
... is seen**; everybody else is reported as a stranger. Forgetting a person
deletes their photographs from the recognizer too.

## Devices

**Connect a device** lists what Polaris can reach - plugs, switches, lights,
locks, air conditioners, purifiers and more - and how: on your own network or
from anywhere. A look on your own network also covers every other network or
VLAN Polaris is connected to, such as the **Home network** below, so a device
there is still found and named with that network. What it finds arrives as
devices you name and place in a room. A camera make, such as Tapo, is listed
there too, but opens its add form on the Cameras screen instead of connecting
from here. The steps for each brand are in
[Setting up integrations](../integrations-setup.md#places-devices).

Each device shows its state and the controls to work it, and its panel shows
its history, battery and firmware where the device reports them. A device from
an account arrives without a place, so it is listed on every place until you
open it and say which one it belongs to. Connecting devices needs the right to
administer Places; everybody else sees and uses what is connected.

A Matter light, plug, switch or remote is added with the pairing code or QR
its own app shares - nothing goes through the cloud. A remote's button
presses show in its history and can start automations; a device that needs
Thread rather than Wi-Fi needs a Thread border router already on your
network, and the screen says so by name if none answers.

**Open remote** on a TV opens its own full-screen remote, sized for a phone
or a tablet and bookmarkable or addable to a home screen. It shows only the
buttons that TV's protocol supports - a d-pad, a touchpad, numbers, color
keys, volume and channel, text typed into whatever field the TV has focused,
and the apps it has open - with haptics on each press and keyboard shortcuts
when it is open on a desktop.

Switching on a TV that has gone to sleep sends it a wake signal over the
network first, then tries the switch-on again for a while before giving up.
If the TV still does not come on, Places says which setting turns this on -
usually called Network standby, Quick start or Wake on LAN, and Fast TV start
on a Roku TV - so it can be switched on once by hand and reached from here
after that. A TV that stops answering, such as after it loses power, is shown
as off rather than left showing whatever it last reported.

Rename a device in its maker's own app and Places follows, next time it syncs.
Rename it here instead, and that name stays, whatever the maker's app calls it
after.

## Home network

**Home network** gives your smart home devices their own Wi-Fi, kept apart from
your phones and computers. It needs a MikroTik router connected under Router >
MikroTik and UniFi; add one there first if you have not. The network it creates
reaches Polaris and, if you allow it, the internet, and nothing else - a UniFi
access point broadcasts it as Wi-Fi, or it stays wired-only without one.
Opening it needs administrator rights, since it changes the router.

Devices and cameras that sit on a fixed IP are followed by their hardware (MAC)
address, so moving them to another network does not leave them "not answering".
Polaris learns the MAC the first time a device answers (from the server's own
view of the network and from the clients your router lists) and, when the
device goes quiet, looks it up again, moves the stored address to where it
answers now and notes it in the audit trail. In a camera's Address field,
Polaris suggests the address its MAC answers on, or lists the devices with the
camera's port open under **Find it** when it does not know the MAC yet. Nothing
is changed on the router.

## Device automations

What a place does by itself: switch something off after a while, run on a
schedule, have one device follow another, keep several devices in sync with
each other, lock what was left open, and tell you when. Add one with **New
automation**, build its steps on the canvas, and use **Run now** to try one.
**What it did** shows each run. An automation acts as whoever last saved it;
changing one needs the right to manage Places.

Saving warns, without blocking the save, when an automation could keep
setting itself or another one off in a loop - add a condition, or change what
it switches, to settle it.

## From an assistant

An AI assistant you connect can read device states, operate devices and run
routines when you approve those permissions. Cameras and footage are never
offered to it. See [Connecting AI assistants](../connecting-ai-assistants.md).

## From your phone

Star a device in Places and it shows up in the Polaris app's widgets. Nothing else to set up beyond signing in.

- **Widgets**: lights, switches, locks, scenes and routines, one press each (iPhone on iOS 17 or later, and Android).
- **Doors**: opening or unlocking always asks for Face ID, a fingerprint or the phone's lock.
- **iPhone, Siri and Shortcuts**: "Unlock a door" and "Toggle a control". For an NFC tag, add an NFC automation in Shortcuts and pick "Unlock a door".
- **Android**: three Quick Settings tiles for your first starred controls, and "Door tags" (hold the app icon) writes a tag that opens a door after your fingerprint.
