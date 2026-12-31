# SYNTRIX AI — Cloud-first Remote PC Assistant

SYNTRIX AI lets an authorized Telegram account retrieve documents that have already been synced from a Windows laptop to a private Railway object-storage bucket.

## How offline document access works

1. While the laptop is ON, the desktop agent syncs supported files from the selected folders to the cloud vault.
2. When the laptop is OFF, Telegram commands `/list` and `/find filename.pdf` retrieve those cloud copies.
3. New or changed local files cannot sync while the laptop is off, asleep, disconnected, or the agent is closed.

## Telegram commands

- `/start` — start the private bot
- `/help` — command list
- `/list` — list recently synced cloud documents
- `/find filename` — search and send one unique matching file
- `/sync` — ask the running laptop agent to scan now
- `/status` — check laptop-agent heartbeat
- `/open notepad` or `/open calculator` — open an allow-listed app (laptop must be online)

## Backend

- FastAPI API and Telegram webhook
- Railway object-storage (S3-compatible) cloud vault
- Telegram owner-ID authorization
- Agent shared-secret authentication
- Files stored under a per-owner key prefix

## Laptop agent

See `desktop_agent/`. The Windows package syncs supported documents from Documents, Desktop and Downloads every two minutes while running.

Supported extensions: PDF, DOC/DOCX, XLS/XLSX, PPT/PPTX, TXT, CSV, MD, RTF, ODT, ODS, ODP. Hidden files are skipped. Files larger than 20 MB are skipped. Local files are never changed or deleted.

## Railway environment variables

- `TELEGRAM_BOT_TOKEN`
- `OWNER_TELEGRAM_ID`
- `AGENT_SECRET`
- `PUBLIC_BASE_URL`
- `TELEGRAM_WEBHOOK_SECRET`
- `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`
- `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (prefer Railway bucket reference variables)

## Security and privacy

- Do not commit tokens, agent secrets, or local `.env` files.
- Keep the private laptop-agent ZIP secure; it contains the agent credential.
- Only the Telegram owner ID is authorized to use bot commands.
- The cloud vault retains synced copies even after the laptop is turned off. Remove cloud copies separately if they are no longer wanted.
- This MVP does not provide full remote desktop or arbitrary shell execution.

---

## ICT Chatbot — Nova AI

A separate multilingual chatbot project is available in [`ict-chatbot/`](ict-chatbot/). It supports Urdu script, Roman Urdu and English, includes MongoDB-backed chat history, and is deployed separately on Railway.

Project source: https://github.com/safdarbaloch3321-cmyk/Ai-/tree/main/ict-chatbot
