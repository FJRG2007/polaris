"""A stand-in gateway: each test says how it answers, and reads back what was asked."""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

class Stub:
    def __init__(self, handler):
        self.calls = []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            def _serve(self):
                raw = self.rfile.read(int(self.headers.get("content-length") or 0))
                is_json = (self.headers.get("content-type") or "").startswith("application/json")
                call = {
                    "path": self.path,
                    "headers": self.headers,
                    "raw": raw,
                    "body": json.loads(raw) if is_json else None,
                }
                stub.calls.append(call)
                handler(call, self, len(stub.calls))

            do_GET = _serve
            do_POST = _serve

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

def reply(request, status, body, headers=None, content_type="application/json"):
    data = body if isinstance(body, bytes) else json.dumps(body).encode()
    request.send_response(status)
    request.send_header("content-type", content_type)
    request.send_header("content-length", str(len(data)))
    for name, value in (headers or {}).items():
        request.send_header(name, value)
    request.end_headers()
    request.wfile.write(data)

def refusal(kind, message):
    return {"error": {"message": message, "type": kind, "param": None, "code": None}}

def completion(message):
    return {
        "model": "auto",
        "choices": [{"index": 0, "message": {"role": "assistant", **message}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5},
    }

def chunk(delta, finish=None):
    return {"model": "auto", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}

def stream(request, chunks, done=True, size=5):
    """An event stream written a few bytes at a time, so every boundary is crossed."""
    text = "".join(f"data: {json.dumps(entry)}\n\n" for entry in chunks)
    data = (text + ("data: [DONE]\n\n" if done else "")).encode()
    request.send_response(200)
    request.send_header("content-type", "text/event-stream")
    request.end_headers()
    for at in range(0, len(data), size):
        request.wfile.write(data[at : at + size])
        request.wfile.flush()
