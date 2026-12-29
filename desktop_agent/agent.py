import json
import os
import platform
import subprocess
import time
from pathlib import Path

import httpx
from dotenv import load_dotenv

load_dotenv()
BASE = os.getenv("API_BASE_URL", "").rstrip("/")
SECRET = os.getenv("AGENT_SECRET", "")
POLL_SECONDS = max(3, int(os.getenv("POLL_SECONDS", "5")))
SYNC_INTERVAL = max(60, int(os.getenv("SYNC_INTERVAL_SECONDS", "120")))
MAX_FILE_BYTES = 20 * 1024 * 1024
ALLOWED_EXTENSIONS = {
    ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
    ".txt", ".csv", ".md", ".rtf", ".odt", ".ods", ".odp",
}
DIRS = [Path(p.strip()).expanduser() for p in os.getenv("ALLOWED_DIRS", "").split(";") if p.strip()]
HEADERS = {"X-Agent-Secret": SECRET}
STATE_DIR = Path(os.getenv("APPDATA", str(Path.home()))) / "SYNTRIX_AI"
STATE_FILE = STATE_DIR / "sync-state.json"


def load_state():
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(state):
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    temp = STATE_FILE.with_suffix(".tmp")
    temp.write_text(json.dumps(state, indent=2), encoding="utf-8")
    temp.replace(STATE_FILE)


def safe_relative(root: Path, path: Path, root_label: str) -> str:
    rel = path.relative_to(root).as_posix()
    return f"{root_label}/{rel}" if rel else root_label


def scan_documents(client, state):
    uploaded = 0
    skipped = 0
    for root in DIRS:
        if not root.is_dir():
            continue
        label = root.name or "Files"
        for path in root.rglob("*"):
            try:
                if path.is_symlink() or not path.is_file():
                    continue
                if any(part.startswith(".") for part in path.relative_to(root).parts):
                    continue
                if path.suffix.lower() not in ALLOWED_EXTENSIONS:
                    continue
                stat = path.stat()
                if stat.st_size > MAX_FILE_BYTES:
                    skipped += 1
                    continue
                rel = safe_relative(root, path, label)
                stamp = f"{stat.st_size}:{stat.st_mtime_ns}"
                if state.get(rel) == stamp:
                    continue
                with path.open("rb") as handle:
                    response = client.post(
                        f"{BASE}/agent/upload",
                        params={"relative_path": rel},
                        files={"upload": (path.name, handle)},
                        timeout=90,
                    )
                response.raise_for_status()
                state[rel] = stamp
                uploaded += 1
                if uploaded % 10 == 0:
                    save_state(state)
            except (OSError, httpx.HTTPError) as exc:
                print(f"Sync warning for {path}: {exc}")
    save_state(state)
    return uploaded, skipped


def report(client, chat_id, message):
    response = client.post(
        f"{BASE}/agent/result",
        json={"chat_id": chat_id, "message": message},
        timeout=30,
    )
    response.raise_for_status()


def execute_command(client, command, state):
    kind = command.get("kind")
    chat_id = command.get("chat_id")
    if kind == "sync_now":
        uploaded, skipped = scan_documents(client, state)
        report(client, chat_id, f"Cloud sync finished. Uploaded/updated: {uploaded}. Skipped over 20 MB: {skipped}.")
    elif kind == "open" and platform.system() == "Windows":
        value = command.get("value", "")
        apps = {"notepad": ["notepad.exe"], "calculator": ["calc.exe"]}
        if value in apps:
            subprocess.Popen(apps[value], shell=False)
            report(client, chat_id, f"Opened {value} on your laptop.")
        else:
            report(client, chat_id, "That app is not allow-listed.")
    else:
        report(client, chat_id, "Unsupported desktop command.")


def main():
    if not BASE.startswith("https://") or not SECRET or not DIRS:
        raise SystemExit("Configuration is missing. Run START_SYNTRIX.bat from the supplied package.")
    print("SYNTRIX AI laptop sync agent is running.")
    print("Sync folders:", ", ".join(str(p) for p in DIRS))
    print("Included file types:", ", ".join(sorted(ALLOWED_EXTENSIONS)))
    print("Files over 20 MB are skipped. Files are copied to cloud; local originals are not changed.")
    state = load_state()
    last_sync = 0.0
    last_heartbeat = 0.0
    with httpx.Client(timeout=35, headers=HEADERS) as client:
        while True:
            now = time.time()
            try:
                if now - last_heartbeat >= 30:
                    client.post(f"{BASE}/agent/heartbeat", timeout=20).raise_for_status()
                    last_heartbeat = now
                if now - last_sync >= SYNC_INTERVAL:
                    uploaded, skipped = scan_documents(client, state)
                    if uploaded:
                        print(f"Cloud sync: {uploaded} files uploaded/updated; {skipped} large files skipped.")
                    last_sync = now
                response = client.get(f"{BASE}/agent/next", timeout=20)
                response.raise_for_status()
                command = response.json().get("command")
                if command:
                    execute_command(client, command, state)
            except Exception as exc:
                print(f"Agent connection/sync warning: {exc}")
            time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
