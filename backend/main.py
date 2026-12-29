import asyncio
import io
import os
import secrets
import time
from collections import deque
from pathlib import PurePosixPath
from typing import Any

import boto3
from botocore.config import Config
from fastapi import FastAPI, File, Header, HTTPException, Request, UploadFile
from telegram import Bot, Update
from telegram.ext import Application, CommandHandler, ContextTypes

TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
OWNER = int(os.getenv("OWNER_TELEGRAM_ID", "0") or "0")
AGENT_SECRET = os.getenv("AGENT_SECRET", "")
S3_ENDPOINT = os.getenv("S3_ENDPOINT", "")
S3_BUCKET = os.getenv("S3_BUCKET", "")
S3_REGION = os.getenv("S3_REGION", "auto")
S3_ACCESS_KEY_ID = os.getenv("S3_ACCESS_KEY_ID", "")
S3_SECRET_ACCESS_KEY = os.getenv("S3_SECRET_ACCESS_KEY", "")
PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "").rstrip("/")
WEBHOOK_SECRET = os.getenv("TELEGRAM_WEBHOOK_SECRET", "")
MAX_FILE_BYTES = 20 * 1024 * 1024
ALLOWED_EXTENSIONS = {
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
    ".txt", ".csv", ".md", ".rtf", ".odt", ".ods", ".odp",
}
PREFIX = f"users/{OWNER}/"

app = FastAPI(title="SYNTRIX AI", version="0.2.0")
commands: deque[dict[str, Any]] = deque(maxlen=100)
telegram_app: Application | None = None
last_agent_seen = 0.0
s3 = None


def storage():
    global s3
    if not all([S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY]):
        raise RuntimeError("Cloud vault is not configured")
    if s3 is None:
        s3 = boto3.client(
            "s3",
            endpoint_url=S3_ENDPOINT,
            aws_access_key_id=S3_ACCESS_KEY_ID,
            aws_secret_access_key=S3_SECRET_ACCESS_KEY,
            region_name=S3_REGION,
            config=Config(signature_version="s3v4", s3={"addressing_style": "virtual"}),
        )
    return s3


def authorized(update: Update) -> bool:
    return bool(OWNER and update.effective_user and update.effective_user.id == OWNER)


async def reply_unauthorized(update: Update):
    if update.message:
        await update.message.reply_text("This bot is private.")


async def start(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return await reply_unauthorized(update)
    await update.message.reply_text(
        "SYNTRIX AI is ready. Your cloud vault works even when your laptop is off. "
        "Use /help for commands."
    )


async def myid(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text(f"Your Telegram ID: {update.effective_user.id}")


async def help_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return await reply_unauthorized(update)
    await update.message.reply_text(
        "/list — list files already synced to your cloud vault\n"
        "/find filename — search the cloud vault and send a unique match\n"
        "/sync — ask your laptop to sync now (laptop must be on)\n"
        "/status — check whether your laptop agent is online\n"
        "/open notepad or /open calculator — open an approved app on your laptop"
    )


def require_storage():
    try:
        storage()
    except Exception:
        raise HTTPException(status_code=503, detail="Cloud vault is not configured")


def iter_user_objects():
    client = storage()
    paginator = client.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=S3_BUCKET, Prefix=PREFIX):
        for item in page.get("Contents", []):
            key = item.get("Key", "")
            if key and not key.endswith("/"):
                yield item


def find_matches(query: str, limit: int = 6):
    q = query.casefold()
    found = []
    for item in iter_user_objects():
        key = item["Key"]
        if q in PurePosixPath(key).name.casefold():
            found.append(item)
            if len(found) >= limit:
                break
    return found


async def send_cloud_match(update: Update, query: str):
    if not authorized(update):
        return await reply_unauthorized(update)
    try:
        matches = await asyncio.to_thread(find_matches, query)
    except Exception as exc:
        await update.message.reply_text(f"Cloud vault error: {type(exc).__name__}. Check Railway storage settings.")
        return
    if not matches:
        await update.message.reply_text(
            f"No synced document matched '{query}'. Your laptop must sync the document once before it is available while offline."
        )
        return
    if len(matches) > 1:
        lines = ["I found multiple matches. Search with a more specific filename:"]
        lines.extend(f"• {PurePosixPath(x['Key']).name} ({x['Size']} bytes)" for x in matches)
        await update.message.reply_text("\n".join(lines)[:3500])
        return
    item = matches[0]
    if item["Size"] > MAX_FILE_BYTES:
        await update.message.reply_text(
            f"{PurePosixPath(item['Key']).name} is larger than the current 20 MB Telegram transfer limit."
        )
        return
    try:
        response = await asyncio.to_thread(
            storage().get_object, Bucket=S3_BUCKET, Key=item["Key"]
        )
        body = await asyncio.to_thread(response["Body"].read)
        await update.message.reply_document(
            document=io.BytesIO(body),
            filename=PurePosixPath(item["Key"]).name,
            caption="Retrieved from your SYNTRIX cloud vault.",
        )
    except Exception as exc:
        await update.message.reply_text(f"Could not retrieve file: {type(exc).__name__}.")


async def list_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return await reply_unauthorized(update)
    try:
        items = await asyncio.to_thread(lambda: sorted(iter_user_objects(), key=lambda x: x.get("LastModified"), reverse=True)[:30])
    except Exception as exc:
        await update.message.reply_text(f"Cloud vault error: {type(exc).__name__}.")
        return
    if not items:
        await update.message.reply_text("Your cloud vault is empty. Install and run the laptop sync agent to upload selected documents.")
        return
    lines = ["Your latest synced documents:"]
    lines.extend(f"• {PurePosixPath(x['Key']).name} ({x['Size']} bytes)" for x in items)
    await update.message.reply_text("\n".join(lines)[:3500])


async def find_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    query = " ".join(ctx.args).strip()
    if not query or len(query) > 160:
        await update.message.reply_text("Usage: /find filename")
        return
    await send_cloud_match(update, query)


async def sync_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return await reply_unauthorized(update)
    commands.append({"kind": "sync_now", "chat_id": update.effective_chat.id})
    await update.message.reply_text("Sync request queued. Your laptop must be ON and the SYNTRIX agent running.")


async def status_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return await reply_unauthorized(update)
    age = time.time() - last_agent_seen
    if age < 180:
        msg = f"Laptop agent: ONLINE (last heartbeat {int(age)} seconds ago)."
    else:
        msg = "Laptop agent: OFFLINE. Cloud documents already synced are still available."
    await update.message.reply_text(msg)


async def open_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return await reply_unauthorized(update)
    value = " ".join(ctx.args).lower().strip()
    if value not in {"notepad", "calculator"}:
        await update.message.reply_text("Allowed apps: notepad, calculator.")
        return
    commands.append({"kind": "open", "value": value, "chat_id": update.effective_chat.id})
    await update.message.reply_text("Command queued. Laptop must be ON with the agent running.")


def check_agent(secret: str | None):
    if not AGENT_SECRET or not secret or not secrets.compare_digest(secret, AGENT_SECRET):
        raise HTTPException(status_code=401, detail="Invalid agent credentials")


def safe_relative_path(raw: str) -> str:
    cleaned = raw.replace("\\", "/").strip("/")
    parts = PurePosixPath(cleaned).parts
    if not cleaned or cleaned.startswith("/") or any(p in {"", ".", ".."} for p in parts):
        raise HTTPException(status_code=400, detail="Invalid relative path")
    if any(p.startswith(".") for p in parts):
        raise HTTPException(status_code=400, detail="Hidden/system files are not synced")
    if PurePosixPath(cleaned).suffix.lower() not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=415, detail="This file type is not included in document sync")
    return "/".join(parts)


@app.get("/")
async def root():
    return {"app": "SYNTRIX AI", "status": "online", "version": "0.2.0"}


@app.get("/health")
async def health():
    return {
        "ok": True,
        "telegram_configured": bool(TOKEN and OWNER),
        "agent_configured": bool(AGENT_SECRET),
        "cloud_vault_configured": bool(S3_ENDPOINT and S3_BUCKET and S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY),
        "telegram_webhook_configured": bool(PUBLIC_BASE_URL and WEBHOOK_SECRET),
    }


@app.get("/agent/next")
async def agent_next(x_agent_secret: str | None = Header(default=None)):
    check_agent(x_agent_secret)
    if not commands:
        return {"command": None}
    return {"command": commands.popleft()}


@app.post("/agent/heartbeat")
async def agent_heartbeat(x_agent_secret: str | None = Header(default=None)):
    global last_agent_seen
    check_agent(x_agent_secret)
    last_agent_seen = time.time()
    return {"ok": True}


@app.post("/agent/upload")
async def agent_upload(
    relative_path: str,
    upload: UploadFile = File(...),
    x_agent_secret: str | None = Header(default=None),
):
    check_agent(x_agent_secret)
    path = safe_relative_path(relative_path)
    data = await upload.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds the 20 MB sync limit")
    key = PREFIX + path
    try:
        await asyncio.to_thread(
            storage().put_object,
            Bucket=S3_BUCKET,
            Key=key,
            Body=data,
            ContentType=upload.content_type or "application/octet-stream",
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Cloud upload failed: {type(exc).__name__}")
    return {"ok": True, "key": key, "size": len(data)}


@app.post("/agent/result")
async def agent_result(data: dict[str, Any], x_agent_secret: str | None = Header(default=None)):
    check_agent(x_agent_secret)
    if not TOKEN:
        raise HTTPException(status_code=503, detail="Telegram is not configured")
    await Bot(TOKEN).send_message(
        chat_id=int(data["chat_id"]), text=str(data.get("message", ""))[:3500]
    )
    return {"ok": True}


async def start_telegram():
    global telegram_app
    if not TOKEN:
        return
    if not PUBLIC_BASE_URL or not WEBHOOK_SECRET:
        raise RuntimeError("Set PUBLIC_BASE_URL and TELEGRAM_WEBHOOK_SECRET for webhook mode")
    telegram_app = Application.builder().token(TOKEN).build()
    handlers = [
        ("start", start), ("myid", myid), ("help", help_cmd),
        ("find", find_cmd), ("list", list_cmd), ("sync", sync_cmd),
        ("status", status_cmd), ("open", open_cmd),
    ]
    for name, handler in handlers:
        telegram_app.add_handler(CommandHandler(name, handler))
    await telegram_app.initialize()
    await telegram_app.start()
    await telegram_app.bot.set_webhook(
        url=f"{PUBLIC_BASE_URL}/telegram/webhook",
        secret_token=WEBHOOK_SECRET,
        allowed_updates=Update.ALL_TYPES,
    )


async def stop_telegram():
    if telegram_app:
        await telegram_app.stop()
        await telegram_app.shutdown()


@app.post("/telegram/webhook")
async def telegram_webhook(
    request: Request,
    secret_header: str | None = Header(default=None, alias="X-Telegram-Bot-Api-Secret-Token"),
):
    if not WEBHOOK_SECRET or not secret_header or not secrets.compare_digest(secret_header, WEBHOOK_SECRET):
        raise HTTPException(status_code=403, detail="Invalid Telegram webhook secret")
    if telegram_app is None:
        raise HTTPException(status_code=503, detail="Telegram application is not ready")
    payload = await request.json()
    update = Update.de_json(payload, telegram_app.bot)
    await telegram_app.process_update(update)
    return {"ok": True}


@app.on_event("startup")
async def startup():
    await start_telegram()


@app.on_event("shutdown")
async def shutdown():
    await stop_telegram()
