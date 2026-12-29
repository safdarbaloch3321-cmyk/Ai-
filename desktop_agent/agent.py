import os,platform,subprocess,time
from pathlib import Path
import httpx
from dotenv import load_dotenv
load_dotenv()
BASE=os.getenv("API_BASE_URL","").rstrip("/")
SECRET=os.getenv("AGENT_SECRET","")
DIRS=[Path(x.strip()).expanduser().resolve() for x in os.getenv("ALLOWED_DIRS","").split(";") if x.strip()]
POLL=max(2,int(os.getenv("POLL_SECONDS","3")))
HEAD={"X-Agent-Secret":SECRET}
def allowed(p):
    try:
        p=p.resolve()
        return any(p==d or d in p.parents for d in DIRS)
    except OSError: return False
def report(c,chat,msg):
    c.post(BASE+"/agent/result",json={"chat_id":chat,"message":msg}).raise_for_status()
def execute(c,cmd):
    kind,val,chat=cmd.get("kind"),cmd.get("value",""),cmd["chat_id"]
    if kind=="find":
        found=[]
        for root in DIRS:
            if root.is_dir():
                for p in root.rglob("*"):
                    if p.is_file() and p.name.casefold()==val.casefold() and allowed(p):
                        found.append(p)
                        if len(found)>=5: break
        if len(found)!=1:
            report(c,chat,"No match found." if not found else "Multiple matches; refine the filename:\n"+"\n".join(map(str,found)))
            return
        p=found[0]
        with p.open("rb") as f:
            c.post(BASE+"/agent/file",params={"chat_id":chat},files={"upload":(p.name,f)}).raise_for_status()
        report(c,chat,"Sent file: "+p.name)
    elif kind=="list":
        rows=[]
        for d in DIRS:
            if d.is_dir(): rows.append(str(d)+":\n"+"\n".join("  "+p.name for p in list(d.iterdir())[:30]))
        report(c,chat,"\n".join(rows)[:3500] or "No allowed folders configured.")
    elif kind=="open" and platform.system()=="Windows":
        subprocess.Popen({"notepad":["notepad.exe"],"calculator":["calc.exe"]}[val],shell=False)
        report(c,chat,"Opened "+val)
    else: report(c,chat,"Unsupported command.")
def main():
    if not BASE.startswith("https://") or not SECRET or not DIRS: raise SystemExit("Configure HTTPS API_BASE_URL, AGENT_SECRET and ALLOWED_DIRS in .env")
    print("SYNTRIX AI agent running. Ctrl+C to stop.")
    with httpx.Client(timeout=30,headers=HEAD) as c:
        while True:
            try:
                data=c.get(BASE+"/agent/next").raise_for_status().json()
                if data.get("command"): execute(c,data["command"])
            except Exception as e: print("Agent error:",e)
            time.sleep(POLL)
if __name__=="__main__": main()
