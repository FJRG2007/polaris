from __future__ import annotations

import asyncio
import time
import unittest

import onpolaris
from onpolaris._transport import resolve_address
from stub import Stub, chunk, completion, refusal, reply, stream

KEY = "plk_test_placeholder"

class ClientTests(unittest.TestCase):
    def serve(self, handler, **options):
        server = Stub(handler)
        self.addCleanup(server.close)
        return onpolaris.Polar(server.url, KEY, **options), server

    def test_addresses(self):
        self.assertEqual(resolve_address("https://api.example.com")[0], "https://api.example.com/polar/v1")
        self.assertEqual(resolve_address("https://example.com/")[0], "https://example.com/api/polar/v1")
        self.assertEqual(resolve_address("https://example.com/api/polar/v1")[1], "https://example.com/api/v1")
        self.assertIsNone(resolve_address("https://example.com/api/v1")[1])
        with self.assertRaises(ValueError):
            resolve_address("example.com")

    def test_chat_says_who_answered(self):
        headers = {"x-polar-model": "m", "x-polar-provider": "p", "x-polar-fallbacks": "1"}
        polar, server = self.serve(lambda c, r, n: reply(r, 200, completion({"content": "hello"}), headers))
        answer = polar.chat(prompt="hi", tags={"feature": "x"})
        self.assertEqual((answer.text, answer.model, answer.provider, answer.fallbacks), ("hello", "m", "p", 1))
        call = server.calls[0]
        self.assertEqual(call["path"], "/api/polar/v1/chat/completions")
        self.assertEqual(call["headers"]["authorization"], f"Bearer {KEY}")
        self.assertEqual(call["body"]["model"], "auto")
        self.assertEqual(call["body"]["metadata"], {"feature": "x"})

    def test_older_server_is_found_and_remembered(self):
        def handler(call, request, count):
            if not call["path"].startswith("/api/v1/"):
                reply(request, 404, b"<h1>no</h1>", content_type="text/html")
            else:
                reply(request, 200, completion({"content": "old"}))

        polar, server = self.serve(handler)
        self.assertEqual(polar.text("a"), "old")
        self.assertEqual(polar.text("b"), "old")
        self.assertEqual(len(server.calls), 3)

    def test_list_of_models_and_typed_errors(self):
        def handler(call, request, count):
            if call["body"]["model"] == "a":
                reply(request, 404, refusal("not_found_error", "no"))
            else:
                reply(request, 200, completion({"content": call["body"]["model"]}))

        polar, _ = self.serve(handler)
        self.assertEqual(polar.text("hi", model=["a", "b"]), "b")
        with self.assertRaises(onpolaris.NotFoundError):
            polar.text("hi", model="a")

    def test_retries_and_limits_without_the_key(self):
        def handler(call, request, count):
            if count == 1:
                reply(request, 429, refusal("rate_limit_error", "slow"), {"retry-after": "0"})
            elif count == 2:
                reply(request, 200, completion({"content": "ok"}))
            else:
                reply(request, 429, refusal("rate_limit_error", f"limit {KEY}"), {"retry-after": "3600"})

        polar, server = self.serve(handler)
        self.assertEqual(polar.text("hi"), "ok")
        with self.assertRaises(onpolaris.LimitError) as caught:
            polar.text("hi")
        self.assertEqual(caught.exception.retry_after, 3600)
        self.assertNotIn(KEY, str(caught.exception))
        self.assertEqual(len(server.calls), 3)

    def test_server_error_is_not_sent_twice(self):
        polar, server = self.serve(lambda c, r, n: reply(r, 500, refusal("api_error", "broke")))
        with self.assertRaises(onpolaris.UnavailableError):
            polar.text("hi")
        self.assertEqual(len(server.calls), 1)

    def test_redirect_is_refused(self):
        polar, server = self.serve(lambda c, r, n: reply(r, 302, {}, {"location": "http://127.0.0.1:1/"}))
        with self.assertRaises(onpolaris.PolarError):
            polar.text("hi")

    def test_stream(self):
        chunks = [chunk({"reasoning_content": "t"}), chunk({"content": "héllo "}), chunk({"content": "you"}, "stop")]
        polar, _ = self.serve(lambda c, r, n: stream(r, chunks))
        answering = polar.stream(prompt="hi")
        text = "".join(part.text for part in answering if part.type == "text")
        self.assertEqual(text, "héllo you")
        self.assertEqual(answering.final().reasoning, "t")

    def test_stream_errors(self):
        def handler(call, request, count):
            parts = [chunk({"content": "a"})]
            if count == 1:
                parts.append(refusal("overloaded_error", "busy"))
            stream(request, parts, done=count == 1)

        polar, _ = self.serve(handler)
        with self.assertRaises(onpolaris.UnavailableError):
            polar.stream(prompt="hi").final()
        with self.assertRaisesRegex(onpolaris.UnavailableError, "before it was complete"):
            polar.stream(prompt="hi").final()

    def test_timeout(self):
        def handler(call, request, count):
            time.sleep(1)

        polar, _ = self.serve(handler)
        with self.assertRaises(onpolaris.PolarTimeoutError):
            polar.text("hi", timeout=0.2)

    def test_tools_loop_is_bounded(self):
        call = {"id": "c1", "type": "function", "function": {"name": "add", "arguments": '{"a":1,"b":2}'}}
        add = onpolaris.Tool(
            "add",
            parameters={"type": "object", "properties": {"a": {"type": "integer"}, "b": {"type": "integer"}}},
            run=lambda a, b: a + b,
        )

        def handler(request_call, request, count):
            done = any(m["role"] == "tool" for m in request_call["body"]["messages"])
            reply(request, 200, completion({"content": "3"} if done else {"content": None, "tool_calls": [call]}))

        polar, server = self.serve(handler)
        self.assertEqual(polar.chat(prompt="1+2", tools=[add]).text, "3")
        self.assertEqual(server.calls[1]["body"]["messages"][-1]["content"], "3")

        polar, server = self.serve(lambda c, r, n: reply(r, 200, completion({"content": None, "tool_calls": [call]})))
        self.assertEqual(len(polar.chat(prompt="x", tools=[add], max_steps=3).tool_calls), 1)
        self.assertEqual(len(server.calls), 3)

    def test_schema_asks_once_more_then_refuses(self):
        schema = {"type": "object", "properties": {"n": {"type": "integer"}}, "required": ["n"]}
        polar, server = self.serve(
            lambda c, r, n: reply(r, 200, completion({"content": "no" if n == 1 else '```json\n{"n":4}\n```'}))
        )
        self.assertEqual(polar.object(schema, prompt="n?").object, {"n": 4})
        self.assertEqual(len(server.calls), 2)
        polar, server = self.serve(lambda c, r, n: reply(r, 200, completion({"content": '{"n":"four"}'})))
        with self.assertRaises(onpolaris.SchemaError):
            polar.object(schema, prompt="n?")
        self.assertEqual(len(server.calls), 2)

    def test_async(self):
        server = Stub(
            lambda c, r, n: stream(r, [chunk({"content": "a"}, "stop")])
            if c["body"].get("stream")
            else reply(r, 200, completion({"content": "b"}))
        )
        self.addCleanup(server.close)

        async def run():
            polar = onpolaris.AsyncPolar(server.url, KEY)
            self.assertEqual(await polar.text("hi"), "b")
            parts = [part.text async for part in polar.stream(prompt="hi") if part.type == "text"]
            self.assertEqual(parts, ["a"])

        asyncio.run(run())

if __name__ == "__main__":
    unittest.main()
