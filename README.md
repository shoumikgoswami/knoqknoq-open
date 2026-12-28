# Knoqknoq Open

A concierge for your website. It answers visitors from facts you approve, takes their requests, applies your rules and asks you to approve. Your own [Hermes](https://github.com/NousResearch/hermes-agent) agent is the model and carries the messages to you.

**Early work, not ready to run for real visitors.** See [what works](#what-works-and-what-does-not).

- [What you need](#what-you-need)
- [Install on a server](#install-on-a-server)
- [Trial without a domain](#trial-without-a-domain)
- [Your facts and rules](#your-facts-and-rules)
- [Settings](#settings)
- [Back up, update, remove](#back-up-update-remove)
- [If something goes wrong](#if-something-goes-wrong)
- [Run it locally](#run-it-locally)
- [What works and what does not](#what-works-and-what-does-not)
- [Licences](#licences)

## What you need

- A Linux server with Hermes installed, its gateway running, and a model that works in it.
- Docker with Compose v2 (`docker compose version`). On Ubuntu: `sudo apt update && sudo apt install docker.io docker-compose-v2 docker-buildx`.
- Node 22.13 or later (`node -v`), for the setup script. Ubuntu's own package is older; see [NodeSource](https://github.com/nodesource/distributions) or run `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs`.
- A domain or subdomain, with ports 80 and 443 free and open.
- A Telegram bot connected to Hermes, to get requests on your phone.

## Install on a server

### 1. Make a Hermes profile for visitors

Visitors talk to the model, so it gets a profile of its own, named `website`, that can do nothing but reply: no tools, plugins, MCP servers or memory. Never point Knoqknoq at your main profile.

Make an empty profile. **Do not use `--clone`**: it copies your plugins and MCP servers, and visitors could reach them even with tools switched off.

```
hermes profile create website --no-skills --no-alias
cat >> ~/.hermes/profiles/website/config.yaml <<'EOF'
memory:
  memory_enabled: false
  user_profile_enabled: false
platform_toolsets:
  api_server: []
EOF
```

The new profile uses the same model and sign-in as your main one. Run that second command once. If `config.yaml` already has a `memory` or `platform_toolsets` section, edit it instead of adding another.

Then turn on the Hermes API, with one listener shared by all profiles. In `~/.hermes/config.yaml`:

```yaml
gateway:
  multiplex_profiles: true
```

In `~/.hermes/.env` (the main profile):

```
API_SERVER_ENABLED=true
API_SERVER_PORT=8642
API_SERVER_KEY=<a long random value>
```

Give the `website` profile its own, different key:

```
echo "API_SERVER_KEY=$(openssl rand -hex 32)" >> ~/.hermes/profiles/website/.env
```

That file must hold no other `API_SERVER_` lines.

Restart and check. The last command should print `401`, meaning the API is there and wants a key:

```
hermes gateway restart
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8642/p/website/v1/models
```

Leave the API on `127.0.0.1`. Nothing outside your server needs it.

### 2. Point your domain at the server

Add an A record (and AAAA if you use IPv6). Open ports 80 and 443 in your provider's firewall and on the machine. If another web server already holds port 80, stop it first.

### 3. Get the code and set it up

```
git clone https://github.com/shoumikgoswami/knoqknoq-open.git
cd knoqknoq-open
node scripts/setup.mjs hello.example.com "Your Name"
```

Give the bare domain, without `https://`. Setup finds the `website` profile and writes `deploy/.env` (with fresh keys), `deploy/site.json` and `hermes/knoqknoq.json`. It never overwrites a file that exists. No Hermes key is copied: a small bridge container reads it from the profile and forwards only chat requests to that profile. The bridge refuses to start if the profile has tools or memory.

Keep a private copy of `deploy/.env`. Without `KNOQ_THREAD_KEY`, stored chats cannot be read.

### 4. Add your facts and rules

Edit `deploy/site.json`. See [Your facts and rules](#your-facts-and-rules).

### 5. Start

```
cd deploy
sudo docker compose up -d --build
sudo docker compose logs -f
```

Open `https://your-domain` and ask something your facts answer. The certificate can take a minute the first time.

### 6. Get requests on Telegram

Connect a bot to your main Hermes profile (`hermes gateway setup`) if you have not, and send `/sethome` once in its chat. Check that Hermes can reach you:

```
echo "Knoqknoq test" | hermes send --to telegram --file -
```

When that arrives on your phone, install the delivery script. Run this from the repository folder:

```
mkdir -p ~/.hermes/scripts
cp hermes/knoqknoq_deliver.py hermes/knoqknoq.json ~/.hermes/scripts/
hermes cron create 'every 1m' --name knoqknoq --script knoqknoq_deliver.py --no-agent --deliver local
```

Send a test request from the site; it should arrive within about a minute with Approve and Decline links. A message leaves Knoqknoq only after Hermes says it was sent. Until then it waits for up to 30 days and `hermes cron list` shows the error.

To use another platform, add it to `~/.hermes/scripts/knoqknoq.json`, for example `"to": "discord"`.

### 7. Put it on your website

Add your site to `allowedOrigins` in `deploy/site.json`, run `sudo docker compose restart knoqknoq` in `deploy`, and paste this into your pages:

```html
<script src="https://hello.example.com/embed.js" data-agent="site" async></script>
```

### Using another model instead of Hermes

Any OpenAI-compatible service works. Set it up like this, then put its key in `deploy/.env` as `KNOQ_MODEL_KEY`:

```
node scripts/setup.mjs hello.example.com https://openrouter.ai/api/v1 <model-name> "Your Name"
```

Hermes is still used to send you the messages.

## Trial without a domain

To try it over a private network such as Tailscale, with no HTTPS and no website embed, run setup with the server's private address in place of the domain. Then add to `deploy/.env`:

```
KNOQ_PUBLIC_URL=http://100.x.y.z:8080
```

and create `deploy/docker-compose.override.yml`:

```yaml
services:
  knoqknoq:
    environment:
      KNOQ_TRUST_PROXY: "0"
    ports:
      - "100.x.y.z:8080:8080"
```

In `deploy/.env`, change the `COMPOSE_FILE` line so the new file is included (without that line, Docker finds it by itself):

```
COMPOSE_FILE=docker-compose.yml:docker-compose.override.yml:docker-compose.hermes.yml
```

Start the app without the web server: `sudo docker compose up -d --build knoqknoq`.

Never put a public address in `ports`: this serves plain HTTP, and Docker ports bypass `ufw`. After a reboot Docker can start before the private network is up; if the page is unreachable, run the start command again.

## Your facts and rules

`deploy/site.json` is the only place to edit what the assistant knows. See `apps/server/site.example.json`.

| Field | What it is |
|---|---|
| `ownerName` | Your name, shown to visitors |
| `role` | A short line under your name |
| `timezone` | For example `Europe/London` |
| `accent` | Colour as `#rrggbb`, optional |
| `allowedOrigins` | Websites that may embed the chat, for example `"https://example.com"` |
| `facts` | What visitors may be told. Each has `fact` and an optional `sourceUrl` |
| `rules` | One sentence each |

Rules are read by pattern, not by a model. These shapes work:

- `No calls under $2k budget`
- `Never Fridays`
- `Only between 10am and 4pm`
- `Meetings are 30 minutes`
- `15 minute buffer between calls`
- `No more than 3 calls a day`
- `Don't take on logo work`
- `Always ask for a budget first`

A sentence that fits none of them is **not enforced**, and nothing warns you yet. Rules about times only bite once there is a calendar.

Restart after a change: `sudo docker compose restart knoqknoq` in `deploy`.

## Settings

These are lines in `deploy/.env`.

| Name | What it is |
|---|---|
| `KNOQ_DOMAIN` | The domain visitors use |
| `KNOQ_PUBLIC_URL` | Address used in approval links, if not `https://KNOQ_DOMAIN` |
| `KNOQ_ADMIN_TOKEN` | Owner API access |
| `KNOQ_DELIVERY_TOKEN` | Lets the delivery script read waiting messages, nothing else |
| `KNOQ_THREAD_KEY` | Encrypts stored chats. Never change it |
| `KNOQ_ACTION_KEY` | Signs approval links |
| `KNOQ_HERMES_SOCKET`, `KNOQ_HERMES_PROFILE`, `COMPOSE_FILE` | Use Hermes as the model (set by setup) |
| `KNOQ_MODEL_URL`, `KNOQ_MODEL_KEY`, `KNOQ_MODEL` | Use another model instead |

## Back up, update, remove

Run these in `deploy`.

Back up the database while the app is stopped, to a folder outside the repository, and keep `deploy/.env` somewhere else:

```
sudo docker compose stop knoqknoq
sudo docker compose cp knoqknoq:/data ~/knoqknoq-backup
sudo chown -R "$USER" ~/knoqknoq-backup
sudo docker compose start knoqknoq
```

The backup holds visitors' details. Keep it private.

Update:

```
git pull
sudo docker compose up -d --build
```

Remove (`-v` also deletes all stored chats and requests):

```
sudo docker compose down -v
hermes cron list
hermes cron remove <job id of knoqknoq>
rm ~/.hermes/scripts/knoqknoq_deliver.py ~/.hermes/scripts/knoqknoq.json
```

## If something goes wrong

Start with `sudo docker compose logs` in `deploy` and `hermes cron list`.

| What you see | Likely cause |
|---|---|
| Bridge: "profile is not safe for visitors" | The message says why; see step 1 |
| Bridge: "has no API_SERVER_KEY" | The profile's `.env` has no key |
| Chat says the assistant is unavailable | Hermes gateway stopped, or its model fails: try `hermes -p website chat` |
| Setup prints its usage and "No Hermes website profile found" | Run it as the user that owns `~/.hermes`, or set `KNOQ_HERMES_PROFILE` |
| Port 80 is already in use | Another web server is running |
| No certificate | The domain does not point here yet, or port 80 or 443 is closed |
| No Telegram messages | `hermes cron list` shows the error. Usually the bot is not connected or `/sethome` was not sent |

## Run it locally

Needs Node 22.13 or later and pnpm, with an OpenAI-compatible model.

```
pnpm install
pnpm build
cd apps/server
cp .env.example .env
cp site.example.json site.json
node --env-file=.env dist/server.mjs
```

Before the last command, fill in `.env`: four different random values for the keys (the file says how), your model, and

```
KNOQ_DOMAIN=localhost
KNOQ_PUBLIC_URL=http://localhost:8080
```

Then open http://localhost:8080. Checks: `pnpm typecheck` and `pnpm test`.

The code: `apps/server` (Node server and SQLite), `apps/widget` (chat page and embed), `packages/` (rules, shared server, model access), `deploy/`, `hermes/`, `scripts/`.

## What works and what does not

Works:

- Chat page and embed, with your Hermes or another model
- Requests, rules, approval by signed link, reminders, retention, visitor delete
- SQLite storage, one owner, no accounts

Not built yet:

- Calendar (busy times from an ICS address, emailed invite)
- Email to visitors; they read the outcome in their chat
- Admin page and `knoq` command line: facts and rules come from `site.json`
- Bot check, MCP, A2A and REST doors, Hermes chat tools
- CLA for outside contributions

Tried so far: trials on an ARM Ubuntu server over Tailscale, with Hermes as the model and delivery by cron. HTTPS on a real domain, Telegram delivery, the website embed and these steps on a fresh server have not been tried.

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Licences

AGPL-3.0, except the embed loader (`apps/widget/src/loader/`) and the Hermes script (`hermes/`), which are MIT. See [LICENSING.md](LICENSING.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
