# Setup

You need a Linux server with Docker, a domain pointing at it, ports 80 and 443 open, an OpenAI-compatible model endpoint, and Hermes with a connected Telegram bot on the same machine. Node 22.13 or later runs the setup script.

## 1. Point your domain at the server

Add an A record (and AAAA for IPv6). Open ports 80 and 443 in the provider's firewall and on the machine.

## 2. Configure

```
node scripts/setup.mjs hello.example.com https://openrouter.ai/api/v1 <model-name> "Your Name"
```

Then:

- put your model key in `deploy/.env` (`KNOQ_MODEL_KEY`);
- write your facts and rules in `deploy/site.json` (see `apps/server/site.example.json`). Visitors are told only what is there.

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
