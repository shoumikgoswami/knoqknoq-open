#!/usr/bin/env python3
"""Hermes script-only cron job: print waiting Knoqknoq messages, or nothing.

Hermes delivers stdout word for word and stays silent when it is empty. No model is called.
Reads knoqknoq.json from the same folder: {"url": "http://127.0.0.1:8081", "token": "<KNOQ_DELIVERY_TOKEN>"}

  hermes cron create 'every 1m' --name knoqknoq --script knoqknoq_deliver.py --no-agent --deliver telegram
"""
import json, sys, urllib.request
from pathlib import Path

config = json.loads((Path(__file__).resolve().parent / "knoqknoq.json").read_text("utf-8"))
request = urllib.request.Request(config["url"] + "/outbox", headers={"authorization": f"Bearer {config['token']}"})
# No proxy: the address is on this machine or the tailnet.
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
try:
    with opener.open(request, timeout=10) as response:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stdout.write(response.read().decode("utf-8"))
except OSError as error:  # a failed run shows in `hermes cron runs`
    sys.exit(f"Knoqknoq outbox unreachable: {error}")
