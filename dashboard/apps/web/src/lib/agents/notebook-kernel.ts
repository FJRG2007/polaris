/**
 * The Python process that keeps a notebook's variables between cells, as the
 * file a session's machine runs. Only the standard library: nothing is
 * installed for it.
 */

export const NOTEBOOK_KERNEL = String.raw`"""Runs a notebook's cells in one Python process, which keeps their variables.

kernel.py DIR            the process itself: listens on DIR/sock, writes DIR/state.json
kernel.py DIR ask        hands it the request on standard input and prints the answer

Only the standard library, so it runs wherever Python does.
"""
import ast
import asyncio
import base64
import io
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import traceback

MOST_TEXT = 100_000
MOST_IMAGE = 1_500_000
MOST_OUTPUTS = 50
MOST_KEPT = 8_000_000
IDLE_SECONDS = 6 * 3600

def ask(folder):
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(10)
        client.connect(os.path.join(folder, "sock"))
        client.sendall(sys.stdin.buffer.read().strip() + b"\n")
        return client.makefile().readline().strip()

class Kernel:
    def __init__(self, folder):
        self.folder = folder
        self.lock = threading.RLock()
        self.wake = threading.Event()
        self.queue = []
        self.cells = {}
        self.running = None
        self.count = 0
        self.turn = 0
        self.id = f"{os.getpid()}-{int(time.time())}"
        self.used = time.time()
        self.saved = 0.0
        self.stale = False
        self.names = {"__name__": "__main__", "display": self.display, "_polaris_sh": self.shell}
        self.loop = asyncio.new_event_loop()

    def touch(self, name):
        """Stamps a cell that changed, so a reader is sent only what is new."""
        self.turn += 1
        if name in self.cells:
            self.cells[name]["turn"] = self.turn

    # What a cell shows.

    def kept(self):
        return sum(size(each) for cell in self.cells.values() for each in cell["outputs"])

    def out(self):
        return self.cells[self.running]["outputs"] if self.running else []

    def stream(self, name, text):
        with self.lock:
            outputs = self.out()
            last = outputs[-1] if outputs else None
            if not last or last.get("name") != name:
                if len(outputs) >= MOST_OUTPUTS:
                    return
                last = {"output_type": "stream", "name": name, "text": ""}
                outputs.append(last)
            last["text"] = tail(last["text"] + text)
            self.touch(self.running)
        self.save()

    def add(self, output):
        with self.lock:
            if len(self.out()) < MOST_OUTPUTS and self.kept() + size(output) <= MOST_KEPT:
                self.out().append(output)
                self.touch(self.running)
        self.save()

    def display(self, *values):
        for value in values:
            self.add({"output_type": "display_data", "data": shown(value), "metadata": {}})

    def shell(self, command):
        ran = subprocess.Popen(
            command, shell=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL, text=True, errors="replace",
        )
        try:
            for line in ran.stdout:
                self.stream("stdout", line)
        finally:
            if ran.poll() is None:
                ran.terminate()
            ran.wait()

    def figures(self):
        plots = sys.modules.get("matplotlib.pyplot")
        if not plots:
            return
        for number in plots.get_fignums():
            buffer = io.BytesIO()
            plots.figure(number).savefig(buffer, format="png", bbox_inches="tight")
            data = base64.b64encode(buffer.getvalue()).decode()
            if len(data) <= MOST_IMAGE:
                made = {"output_type": "display_data", "data": {"image/png": data}, "metadata": {}}
                self.add(made)
        plots.close("all")

    # Running them.

    def value(self, code):
        result = eval(code, self.names)
        return self.loop.run_until_complete(result) if asyncio.iscoroutine(result) else result

    def run(self, source):
        flags = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
        tree = ast.parse(plain(source), "<cell>")
        last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
        # A semicolon at the end keeps the value quiet, as in every notebook.
        quiet = source.rstrip().endswith(";")
        self.value(compile(tree, "<cell>", "exec", flags))
        if last is None:
            return
        value = self.value(compile(ast.Expression(last.value), "<cell>", "eval", flags))
        if value is None or quiet:
            return
        self.names["_"] = value
        self.add({
            "output_type": "execute_result", "execution_count": self.count,
            "data": shown(value), "metadata": {},
        })

    def drop(self):
        """Nothing waiting runs any more."""
        with self.lock:
            for name, _ in self.queue:
                self.cells.pop(name, None)
            self.queue = []
            self.turn += 1

    def step(self):
        with self.lock:
            if not self.queue:
                self.wake.clear()
                return False
            name, source = self.queue.pop(0)
            self.count += 1
            self.running = name
            self.cells[name] = {
                "count": self.count, "outputs": [], "state": "running", "source": source,
            }
            self.touch(name)
            # Results are in the notebook by now; the oldest make room here.
            for old in list(self.cells):
                if self.kept() <= MOST_KEPT // 2:
                    break
                if self.cells[old]["state"] in ("done", "failed"):
                    del self.cells[old]
        self.save(True)
        state = "done"
        try:
            self.run(source)
            self.figures()
        except BaseException as error:  # a cell that exits or is stopped ends only itself
            state = "failed"
            kept = [f for f in traceback.extract_tb(error.__traceback__) if f.filename != __file__]
            if isinstance(error, SyntaxError) and error.filename == "<cell>":
                kept = []
            trace = ["Traceback (most recent call last):\n"] + traceback.format_list(kept)
            trace += traceback.format_exception_only(type(error), error)
            self.drop()
            self.out().append({
                "output_type": "error", "ename": type(error).__name__,
                "evalue": str(error)[:2000], "traceback": tail("".join(trace)).splitlines(),
            })
        with self.lock:
            self.cells[name]["state"] = state
            self.touch(name)
            self.running = None
            self.used = time.time()
        self.save(True)
        return True

    def save(self, now=False):
        if not now and time.time() - self.saved < 0.3:
            self.stale = True  # written by the flush thread
            return
        with self.lock:
            self.saved = time.time()
            self.stale = False
            state = {
                "kernel": self.id, "turn": self.turn, "running": self.running,
                "queue": [name for name, _ in self.queue], "cells": self.cells,
            }
            part = os.path.join(self.folder, "state.part")
            with open(part, "w", encoding="utf-8") as file:
                json.dump(state, file)
            os.replace(part, os.path.join(self.folder, "state.json"))

    def flush(self):
        while True:
            time.sleep(0.5)
            if self.stale:
                self.save(True)

    # What it is asked.

    def answer(self, request):
        kind = request["op"]
        if kind == "run":
            with self.lock:
                for cell in request["cells"]:
                    waiting = [name for name, _ in self.queue]
                    if cell["id"] == self.running or cell["id"] in waiting:
                        continue
                    self.queue.append((cell["id"], cell["source"]))
                    self.cells[cell["id"]] = {
                        "count": None, "outputs": [], "state": "waiting", "source": cell["source"],
                    }
                    self.touch(cell["id"])
            self.save(True)
            self.wake.set()
        elif kind == "interrupt":
            self.drop()
            with self.lock:
                running = self.running
            self.save(True)
            if running:
                os.kill(os.getpid(), signal.SIGINT)
        return "ok"

    def listen(self):
        path = os.path.join(self.folder, "sock")
        if os.path.exists(path):
            os.unlink(path)
        server = socket.socket(socket.AF_UNIX)
        server.bind(path)
        os.chmod(path, 0o600)
        server.listen(8)
        while True:
            client, _ = server.accept()
            with client:
                try:
                    client.settimeout(10)
                    said = self.answer(json.loads(client.makefile().readline()))
                except Exception as error:
                    said = "error " + type(error).__name__
                try:
                    client.sendall(said.encode() + b"\n")
                except OSError:
                    pass

    def serve(self):
        import fcntl

        # One process per notebook: a second one finds the first still here.
        held = open(os.path.join(self.folder, "lock"), "w")
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            return
        with open(os.path.join(self.folder, "pid"), "w") as file:
            file.write(str(os.getpid()))
        self.save(True)
        sys.stdout = Stream(self, "stdout")
        sys.stderr = Stream(self, "stderr")
        sys.path.insert(0, os.getcwd())
        sys.argv = [""]
        threading.Thread(target=self.listen, daemon=True).start()
        threading.Thread(target=self.flush, daemon=True).start()
        while time.time() - self.used < IDLE_SECONDS:
            try:
                if not self.step():
                    self.wake.wait(30)
            except KeyboardInterrupt:
                # Asked to stop just as a cell began or ended.
                if self.running:
                    self.cells[self.running]["state"] = "failed"
                    self.touch(self.running)
                    self.running = None
                    self.save(True)
        os._exit(0)

class Stream(io.TextIOBase):
    def __init__(self, kernel, name):
        self.kernel = kernel
        self.name = name

    def writable(self):
        return True

    def write(self, text):
        if text:
            self.kernel.stream(self.name, text)
        return len(text)

def size(output):
    return len(output.get("text", "")) + sum(len(made) for made in output.get("data", {}).values())


def tail(text):
    return text if len(text) <= MOST_TEXT else "...\n" + text[-MOST_TEXT:]

def shown(value):
    data = {}
    for kind, method in (("image/png", "_repr_png_"), ("text/html", "_repr_html_")):
        try:
            made = getattr(value, method, lambda: None)() if not isinstance(value, type) else None
        except Exception:
            made = None
        if isinstance(made, tuple):
            made = made[0]
        if isinstance(made, bytes):
            made = base64.b64encode(made).decode()
        if isinstance(made, str) and made and len(made) <= MOST_IMAGE:
            data[kind] = made
    data["text/plain"] = tail(repr(value))
    return data

def plain(source):
    """Shell lines and the common magics, which are not Python."""
    try:
        ast.parse(source)
        return source
    except SyntaxError:
        pass
    lines = []
    for line in source.split("\n"):
        bare = line.lstrip()
        indent = line[: len(line) - len(bare)]
        if bare.startswith("!"):
            line = f"{indent}_polaris_sh({bare[1:]!r})"
        elif bare.startswith("%pip "):
            command = f'"{sys.executable}" -m pip {bare[5:]}'
            line = f"{indent}_polaris_sh({command!r})"
        elif bare.startswith("%matplotlib"):
            line = f"{indent}pass"
        lines.append(line)
    return "\n".join(lines)

if __name__ == "__main__":
    if len(sys.argv) > 2:
        print(ask(sys.argv[1]))
    else:
        os.environ["MPLBACKEND"] = "Agg"
        signal.signal(signal.SIGINT, signal.default_int_handler)
        Kernel(sys.argv[1]).serve()
`;
