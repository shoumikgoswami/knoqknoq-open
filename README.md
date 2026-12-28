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
- Docker with Compose v2 (`docker compose version`). On Ubuntu: `sudo apt install docker.io docker-compose-v2`.
- Node 22.13 or later, for the setup script.
- A domain or subdomain, with ports 80 and 443 free and open.
- A Telegram bot connected to Hermes, to get requests on your phone.

## Install on a server

### 1. Make a Hermes profile for visitors

Visitors talk to the model, so it gets a profile of its own, named `website`, with no tools and no memory. Never point Knoqknoq at your main profile.

```
hermes profile create website --clone
hermes -p website config edit
```

In that file set:

```yaml
memory:
  memory_enabled: false
  user_profile_enabled: false
platform_toolsets:
  api_server: []
```

`--clone` copies your main profile's settings, keys, personality file and skills. Look through `~/.hermes/profiles/website/` and remove anything a visitor should not be able to draw out of the model, including private details in `SOUL.md`.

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

In `~/.hermes/profiles/website/.env`, remove any `API_SERVER_ENABLED` and `API_SERVER_PORT` lines and give it its own, different `API_SERVER_KEY`. This makes a random value:

```
openssl rand -base64 32
```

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

Connect a bot to your main Hermes profile (`hermes gateway setup`) if you have not. Then, from the repository folder:

```
mkdir -p ~/.hermes/scripts
cp hermes/knoqknoq_deliver.py hermes/knoqknoq.json ~/.hermes/scripts/
hermes cron create 'every 1m' --name knoqknoq --script knoqknoq_deliver.py --no-agent --deliver telegram
```

In your bot's chat, send `/sethome` once. Send a test request from the site; it should arrive within about a minute with Approve and Decline links. Without this step requests wait on the server unseen.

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

Back up the database while the app is stopped, and keep `deploy/.env` somewhere else:

```
sudo docker compose stop knoqknoq
sudo docker compose cp knoqknoq:/data ./backup
sudo docker compose start knoqknoq
```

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
| Bridge: "must have no api_server tools and memory off" | The `website` profile settings in step 1 |
| Bridge: "has no API_SERVER_KEY" | The profile's `.env` has no key |
| Chat says the assistant is unavailable | Hermes gateway stopped, or its model fails: try `hermes -p website chat` |
| Setup prints its usage and "No Hermes website profile found" | Run it as the user that owns `~/.hermes`, or set `KNOQ_HERMES_PROFILE` |
| Port 80 is already in use | Another web server is running |
| No certificate | The domain does not point here yet, or port 80 or 443 is closed |
| No Telegram messages | Bot not connected, `/sethome` not sent, or the cron job missing |

A message counts as delivered once the script collects it. If Telegram then fails, it is lost.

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

Tried so far: one trial on an ARM Ubuntu server over Tailscale, with Hermes as the model and delivery by cron. HTTPS on a real domain, Telegram delivery, the website embed and these steps on a fresh server have not been tried.

## Licences

AGPL-3.0, except the embed loader (`apps/widget/src/loader/`) and the Hermes script (`hermes/`), which are MIT. See [LICENSING.md](LICENSING.md).
