# Osher AI

A self-hosted chat workspace with an English interface, a responsive sidebar, and optional OpenAI mode. Local and OpenAI conversations are kept separate. Production history is stored on the server; only interface preferences are stored in your browser.

## Preview
Use Python 3.10 or newer.

```sh
python3 -m pip install -r requirements.txt
OSHER_DEMO=1 python3 app.py
# Open http://127.0.0.1:8074/ai/
```

Demo uses canned replies, does not save history, and does not call either provider. Do not run demo mode in production.

## Private deployment
The example files under `deploy/` are templates, not production configuration. Use a private HTTPS origin protected by Cloudflare Access; configure verified origin, audience, and allowed owner. Keep Ollama on loopback or a private network. Keep secrets and private SQLite state out of Git. Verify origin access controls and the separation between providers before enabling the service.

## Checks
```sh
python3 -m unittest discover -s tests -v
node --check static/app.js
```
