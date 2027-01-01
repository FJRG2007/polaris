"""The window the Linux probe looks at and types into. It says what happened to it."""

import base64

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import Gtk  # noqa: E402

def say(line):
    print(line, flush=True)

window = Gtk.Window(title="PolarisProbe")
window.set_default_size(420, 220)
window.move(100, 100)
box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12, margin=20)
field = Gtk.Entry()
field.get_accessible().set_name("Probe field")
button = Gtk.Button(label="Press me")
field.connect("changed", lambda entry: say("text:" + base64.b64encode(entry.get_text().encode("utf-8")).decode("ascii")))
button.connect("clicked", lambda _: say("pressed"))
box.pack_start(field, False, False, 0)
box.pack_start(button, False, False, 0)
window.add(box)
window.connect("destroy", Gtk.main_quit)
window.connect("map-event", lambda *_: say("ready"))
window.show_all()
Gtk.main()
