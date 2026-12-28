# Security

Knoqknoq talks to strangers on the internet, so reports are welcome.

**Report privately.** Use "Report a vulnerability" on the repository's Security tab. Do not open a public issue for a security problem.

Say what you did, what happened and which commit you ran. You should get a reply within a week. This is early software kept by one person, with no bounty and no guaranteed fix time.

Only the latest commit on `main` is supported.

## What matters most

- A visitor reaching anything beyond a reply: tools, another Hermes profile, another visitor's chat.
- Approving or changing a request without the signed link or the owner token.
- Leaking the Hermes key, the other keys or stored chats.
- Reaching the outbox or the owner API from outside the server.

## When you run it

- Keep the `website` Hermes profile empty: no tools, plugins, MCP servers or memory.
- Publish only Caddy. Never publish port 8081.
- Keep `deploy/.env` private and backed up.
