"""Run with the built wheel installed: one call against the stub gateway."""

import onpolaris
from stub import Stub, completion, reply

server = Stub(lambda call, request, count: reply(request, 200, completion({"content": "packed"})))
assert onpolaris.Polar(server.url, "plk_test_placeholder").text("hi") == "packed"
server.close()
print("The built wheel works.")
