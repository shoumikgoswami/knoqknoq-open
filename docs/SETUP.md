# Setup

You need a Linux server with Docker, a domain pointing at it, ports 80 and 443 open, and Hermes with a connected Telegram bot on the same machine. Your Hermes can also be the model, so no other model account is needed. Node 22.13 or later runs the setup script.

## 1. Point your domain at the server

Add an A record (and AAAA for IPv6). Open ports 80 and 443 in the provider's firewall and on the machine.

## 2. Configure

Visitors talk to the model, so use a Hermes profile of its own, named `website`, with no tools and memory off. In `~/.hermes/profiles/website/config.yaml`:

```yaml
memory:
  memory_enabled: false
platform_toolsets:
  api_server: []
```

Its `.env` needs an `API_SERVER_KEY`, and the Hermes API server must be on (port 8642 on this machine). Then:

```
node scripts/setup.mjs hello.example.com "Your Name"
```

Setup finds the profile and uses it. No key is copied: a small bridge container reads it from the profile and only forwards chat requests to that profile. It refuses to start if the profile has tools or memory.

To use another model instead, give its OpenAI-compatible address and name, then put its key in `deploy/.env` (`KNOQ_MODEL_KEY`):

```
node scripts/setup.mjs hello.example.com https://openrouter.ai/api/v1 <model-name> "Your Name"
```

Write your facts and rules in `deploy/site.json` (see `apps/server/site.example.json`). Visitors are told only what is there.

Keep a private copy of `deploy/.env`. Without `KNOQ_THREAD_KEY`, stored chats cannot be read.

## 3. Start

```
cd deploy
docker compose up -d --build
docker compose logs -f
```

Open `https://your-domain`. To change facts or rules, edit `site.json` and run `docker compose restart knoqknoq`.

## 4. Get messages on Telegram

```
cp hermes/knoqknoq_deliver.py hermes/knoqknoq.json ~/.hermes/scripts/
hermes cron create 'every 1m' --name knoqknoq --script knoqknoq_deliver.py --no-agent --deliver telegram
```

In your bot's chat, send `/sethome` once. Send a test request from the site; it should arrive within about a minute. Without this step requests wait on the server unseen.

## 5. Put it on your website

Add your site to `allowedOrigins` in `site.json` (for example `"https://example.com"`), restart, and paste:

```html
<script src="https://hello.example.com/embed.js" data-agent="site" async></script>
```

## Back up and update

Back up the database while the server is stopped, and keep `deploy/.env` somewhere else:

```
docker compose stop knoqknoq
docker compose cp knoqknoq:/data ./backup
docker compose start knoqknoq
```

To update: `git pull`, then `docker compose up -d --build`.
