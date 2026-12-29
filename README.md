# SYNTRIX AI — Remote PC Assistant

A secure, opt-in remote assistant. Send commands to a Telegram bot; your own desktop agent performs narrowly scoped tasks and sends requested files back.

## MVP
- Telegram: /start, /help, /find <filename>, /list, /open notepad|calculator
- Desktop agent makes outbound HTTPS requests; no inbound laptop port is opened.
- File access is restricted to configured allowed folders.
- Only the configured Telegram user ID is authorized.
- App launching is allow-listed; arbitrary shell commands are not supported.

## Components
- backend/: FastAPI + Telegram bot
- desktop_agent/: Windows-friendly polling agent
- Railway hosts the backend; the desktop agent runs on your laptop.

## Railway variables
Set on the backend service:
- TELEGRAM_BOT_TOKEN: token from BotFather
- OWNER_TELEGRAM_ID: your numeric Telegram user ID
- AGENT_SECRET: long random secret, same value on desktop agent
- PUBLIC_BASE_URL: Railway public URL

Never commit real tokens or secrets.

## Desktop setup
1. Install Python 3.11+.
2. Copy desktop_agent/.env.example to desktop_agent/.env.
3. Set API_BASE_URL, AGENT_SECRET, and ALLOWED_DIRS.
4. Run:
   ```powershell
   py -m venv .venv
   .venv\Scripts\Activate.ps1
   pip install -r desktop_agent/requirements.txt
   python desktop_agent/agent.py
   ```

## Safety
No remote shell or arbitrary command execution. No file deletion. File transfer is limited to explicitly configured folders. Review sensitive files before sharing.

## Status
Initial scaffold. Configure Railway secrets and install the desktop agent to activate end-to-end operation.
