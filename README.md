# Knoqknoq Open

A concierge for your website that answers visitors from facts you approve, takes their requests, applies your rules and asks you to approve. Your own Hermes agent carries the messages to you.

**Early work, not ready to run for real visitors.**

## Run it on a server

See [docs/SETUP.md](docs/SETUP.md).

## Run it locally

Needs Node 22.13 or later and pnpm.

```
pnpm install
pnpm build
cd apps/server
cp .env.example .env              # fill in the empty values
cp site.example.json site.json    # your facts and rules
node --env-file=.env dist/server.mjs
```

## Delivery through Hermes

Copy `hermes/knoqknoq_deliver.py` to `~/.hermes/scripts/`, put `knoqknoq.json` beside it (see the script), and add the cron job shown at the top of the script.

## Works now

- Chat page and embed, using your own Hermes as the model, or any OpenAI-compatible one
- Requests, rules, approval by signed link, reminders, retention, visitor delete
- SQLite storage, one owner, no accounts

## Not built yet

- Calendar (busy times from an ICS address, emailed invite)
- Email to visitors; they read the outcome in their chat
- Admin page and `knoq` command line: facts and rules come from `site.json`
- CLA for outside contributions
- Bot check, MCP, A2A and REST doors, Hermes chat tools

A message counts as delivered once the script collects it. If Telegram then fails, it is lost.
