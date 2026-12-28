#!/usr/bin/env python3
"""Hermes script-only cron job: send waiting Knoqknoq messages with `hermes send`.

A message is removed from Knoqknoq only after Hermes says it was sent. If sending fails, the run
fails (see `hermes cron list`) and the message is tried again next time. No model is called.
Reads knoqknoq.json from the same folder:
  {"url": "http://127.0.0.1:8081", "token": "<KNOQ_DELIVERY_TOKEN>", "to": "telegram"}

  hermes cron create 'every 1m' --name knoqknoq --script knoqknoq_deliver.py --no-agent --deliver local
"""
import json, shutil, subprocess, sys, urllib.request
from pathlib import Path

config = json.loads((Path(__file__).resolve().parent / "knoqknoq.json").read_text("utf-8"))
target = config.get("to", "telegram")
hermes = shutil.which("hermes") or str(Path.home() / ".local" / "bin" / "hermes")
# No proxy: the address is on this machine or the tailnet.
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def call(path, body=None):
    headers = {"authorization": f"Bearer {config['token']}", "content-type": "application/json"}
    data = None if body is None else json.dumps(body).encode("utf-8")
    with opener.open(urllib.request.Request(config["url"] + path, data=data, headers=headers), timeout=10) as response:
        return response.read().decode("utf-8")


try:
    for message in json.loads(call("/outbox"))["messages"]:
        sent = subprocess.run([hermes, "send", "--to", target, "--file", "-"], input=message["text"],
                              capture_output=True, text=True, encoding="utf-8", timeout=60)
        if sent.returncode != 0:
            sys.exit(f"Knoqknoq could not send to {target}; the message is kept. {(sent.stderr or sent.stdout).strip()[:400]}")
        call("/outbox/delivered", {"ids": [message["id"]]})
except (OSError, subprocess.TimeoutExpired) as error:
    sys.exit(f"Knoqknoq delivery failed: {error}")
