#!/usr/bin/env python3
"""Launch a built jdraw.app twice and check note persistence through its bundled CLI."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
import uuid


DEFAULT_APP = Path(__file__).resolve().parents[1] / "src-tauri/target/release/bundle/macos/jdraw.app"
HOST = "127.0.0.1"


def unused_ports():
    # Hold both sockets until the OS has assigned distinct ports.
    with socket.socket() as canvas, socket.socket() as artifacts:
        canvas.bind((HOST, 0))
        artifacts.bind((HOST, 0))
        return [sock.getsockname()[1] for sock in (canvas, artifacts)]


def listening(port):
    with socket.socket() as sock:
        sock.settimeout(0.5)
        return sock.connect_ex((HOST, port)) == 0


@contextmanager
def launch(executable, env, directory, ports):
    app = subprocess.Popen([executable], cwd=directory, env=env, start_new_session=True)
    try:
        # The CLI can start a server of its own. Wait for the app before using it.
        deadline = time.monotonic() + 30
        while not all(listening(port) for port in ports):
            if app.poll() is not None:
                raise RuntimeError(f"jdraw exited during launch with status {app.returncode}")
            if time.monotonic() >= deadline:
                raise RuntimeError(f"jdraw did not open both ports {ports}")
            time.sleep(0.1)
        yield

        # Send the normal macOS quit request to this instance, including when
        # the user's installed jdraw is running under the same bundle ID.
        quit_app = f"""
            ObjC.import('AppKit');
            const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier({app.pid});
            if (!app.terminate) throw Error('jdraw declined the quit request');
        """
        subprocess.run(
            ["/usr/bin/osascript", "-l", "JavaScript", "-e", quit_app], check=True, timeout=10,
        )
        if app.wait(timeout=10) != 0:
            raise RuntimeError(f"jdraw exited with status {app.returncode}")
        if any(listening(port) for port in ports):
            raise RuntimeError(f"jdraw quit but a server is still listening on {ports}")
    finally:
        # Also clean up the app's server if a check failed or the app crashed.
        try:
            os.killpg(app.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        app.wait(timeout=5)


def call_tool(cli, env, directory, name, arguments):
    messages = [
        {"id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "desktop-smoke", "version": "1"},
        }},
        {"method": "notifications/initialized"},
        {"id": 2, "method": "tools/call", "params": {"name": name, "arguments": arguments}},
    ]
    stdin = "".join(json.dumps({"jsonrpc": "2.0", **msg}) + "\n" for msg in messages)
    bridge = subprocess.run(
        [cli, "mcp"], input=stdin, stdout=subprocess.PIPE, text=True,
        cwd=directory, env=env, check=True, timeout=15,
    )
    hello, reply = map(json.loads, bridge.stdout.splitlines())
    if hello.get("id") != 1 or hello.get("result", {}).get("serverInfo", {}).get("name") != "jdraw":
        raise RuntimeError(f"Unexpected MCP initialize reply: {hello}")
    if reply.get("id") != 2 or "error" in reply or reply["result"].get("isError"):
        raise RuntimeError(f"{name} failed: {reply}")
    return json.loads(reply["result"]["content"][0]["text"])


def smoke(app):
    cli = app / "Contents/Resources/cli/jdraw"
    executable = app / "Contents/MacOS/jdraw"
    for path in (executable, cli, app / "Contents/MacOS/node"):
        if not os.access(path, os.X_OK):
            raise SystemExit(f"Missing or non-executable {path}. Build with cargo tauri build --bundles app")

    with tempfile.TemporaryDirectory(prefix="jdraw-smoke-") as directory:
        data = Path(directory) / "boards"
        ports = unused_ports()
        env = {
            "HOME": directory,
            "SHELL": "/bin/sh",
            "PATH": "/usr/bin:/bin",
            "JDRAW_HOST": HOST,
            "JDRAW_DATA": str(data),
            "JDRAW_PORT": str(ports[0]),
            "JDRAW_ARTIFACT_PORT": str(ports[1]),
            "JDRAW_URL": f"http://{HOST}:{ports[0]}",
        }
        text = f"Desktop smoke {uuid.uuid4()}"
        board = "smoke"
        try:
            with launch(executable, env, directory, ports):
                result = call_tool(cli, env, directory, "canvas_add", {
                    "board": board, "elements": [{"type": "note", "text": text}],
                })
                note_id = result["added"][0]["id"]

            with launch(executable, env, directory, ports):
                result = call_tool(cli, env, directory, "canvas_read", {"board": board, "ids": [note_id]})
                expected = (note_id, "note", text)
                notes = [(el["id"], el["type"], el.get("text")) for el in result["elements"]]
                if result["board"] != board or notes != [expected]:
                    raise RuntimeError(f"Reopened board did not contain the original note: {result}")
        except Exception:
            log = data / "server.log"
            if log.exists():
                print(log.read_text(errors="replace"), file=sys.stderr)
            raise
        print(f"PASS: note {note_id} survived quitting and reopening {app}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("app", nargs="?", type=Path, default=DEFAULT_APP, help="path to jdraw.app")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("this smoke test requires macOS")
    smoke(args.app.resolve())
