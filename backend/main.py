import os, secrets
from collections import deque
from pathlib import Path
from typing import Any
from fastapi import FastAPI, Header, HTTPException, UploadFile, File
from telegram import Bot, Update
from telegram.ext import Application, CommandHandler, ContextTypes

TOKEN=os.getenv("TELEGRAM_BOT_TOKEN","")
OWNER=int(os.getenv("OWNER_TELEGRAM_ID","0") or "0")
SECRET=os.getenv("AGENT_SECRET","")
app=FastAPI(title="SYNTRIX AI",version="0.1.0")
queue: deque[dict[str,Any]]=deque(maxlen=100)
tg: Application|None=None

def authorized(update:Update)->bool:
    return bool(OWNER and update.effective_user and update.effective_user.id==OWNER)

async def enqueue(update:Update,kind:str,value:str=""):
    if not authorized(update):
        await update.message.reply_text("Unauthorized account.")
        return
    queue.append({"kind":kind,"value":value,"chat_id":update.effective_chat.id})
    await update.message.reply_text("Command queued. Your laptop agent must be online.")

async def start(update:Update,ctx:ContextTypes.DEFAULT_TYPE):
    if authorized(update): await update.message.reply_text("SYNTRIX AI ready. Use /help.")
    else: await update.message.reply_text("Bot is running. Ask the owner to authorize your Telegram ID.")

async def myid(update:Update,ctx:ContextTypes.DEFAULT_TYPE):
    # This only returns the caller's own numeric Telegram ID.
    await update.message.reply_text(f"Your Telegram ID: {update.effective_user.id}")

async def help_cmd(update:Update,ctx:ContextTypes.DEFAULT_TYPE):
    if not authorized(update): return await update.message.reply_text("Unauthorized account.")
    await update.message.reply_text("/find filename\n/list\n/open notepad or /open calculator")

async def find_cmd(update:Update,ctx:ContextTypes.DEFAULT_TYPE):
    name=" ".join(ctx.args).strip()
    if not name or len(name)>160 or "/" in name or "\\" in name:
        return await update.message.reply_text("Usage: /find filename")
    await enqueue(update,"find",name)

async def list_cmd(update:Update,ctx:ContextTypes.DEFAULT_TYPE): await enqueue(update,"list")
async def open_cmd(update:Update,ctx:ContextTypes.DEFAULT_TYPE):
    name=" ".join(ctx.args).lower().strip()
    if name not in {"notepad","calculator"}: return await update.message.reply_text("Allowed: notepad, calculator")
    await enqueue(update,"open",name)

def check(secret):
    if not SECRET or not secret or not secrets.compare_digest(secret,SECRET):
        raise HTTPException(401,"Invalid agent credentials")

@app.get("/")
async def root(): return {"app":"SYNTRIX AI","status":"online"}
@app.get("/health")
async def health(): return {"ok":True,"telegram_configured":bool(TOKEN and OWNER),"agent_configured":bool(SECRET)}
@app.get("/agent/next")
async def next_command(x_agent_secret:str|None=Header(default=None)):
    check(x_agent_secret)
    return {"command":queue.popleft() if queue else None}
@app.post("/agent/result")
async def result(data:dict[str,Any],x_agent_secret:str|None=Header(default=None)):
    check(x_agent_secret)
    if not TOKEN: raise HTTPException(503,"Telegram not configured")
    await Bot(TOKEN).send_message(chat_id=int(data["chat_id"]),text=str(data.get("message",""))[:3500])
    return {"ok":True}
@app.post("/agent/file")
async def send_file(chat_id:int,upload:UploadFile=File(...),x_agent_secret:str|None=Header(default=None)):
    check(x_agent_secret)
    data=await upload.read(20*1024*1024+1)
    if len(data)>20*1024*1024: raise HTTPException(413,"File exceeds 20 MB")
    await Bot(TOKEN).send_document(chat_id=chat_id,document=data,filename=Path(upload.filename or "file").name)
    return {"ok":True}

@app.on_event("startup")
async def startup():
    global tg
    if TOKEN:
        tg=Application.builder().token(TOKEN).build()
        for command,handler in [("start",start),("myid",myid),("help",help_cmd),("find",find_cmd),("list",list_cmd),("open",open_cmd)]:
            tg.add_handler(CommandHandler(command,handler))
        await tg.initialize(); await tg.start(); await tg.updater.start_polling()
@app.on_event("shutdown")
async def shutdown():
    if tg:
        await tg.updater.stop(); await tg.stop(); await tg.shutdown()
