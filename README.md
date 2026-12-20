# Osher AI

A self-hosted chat workspace with a responsive sidebar, bottom composer, and device-level appearance and keyboard preferences. OpenAI is the sole provider enabled by default. Optional Ollama support is off unless the administrator sets OSHER_ENABLE_LOCAL=1. Local history is not moved to OpenAI.

## Preview

Use Python 3.10+. Install requirements.txt with pip, then run OSHER_DEMO=1 python3 app.py and open http://127.0.0.1:8074/ai/. Demo uses canned responses and never calls either provider.

## Deployment
The deploy/ files are examples. Before running in production, configure private HTTPS, Cloudflare Access, credentials stored outside the repo, and private server-side state. Never expose the Ollama service publicly or run demo mode in production.

## Checks
Run python3 -m unittest discover -s tests -v and node --check static/app.js.
