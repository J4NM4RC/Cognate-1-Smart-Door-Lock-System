"""
Mock ESP32 smart door lock.

Serves your web UI (index.html, styles.css, script.js, background.webp) from the
data folder and implements the same endpoints as the firmware, including the
login token check. No third-party packages needed (Python 3.8+).

Run:
    python mock_esp32.py                  # uses ./data, port 8080
    python mock_esp32.py --data path/to/data --port 8080

Then open http://localhost:8080 and log in.

Use the numbered terminal menu to simulate keypad, RFID, lock/unlock,
view status and logs, and reset failed attempts.
"""

import argparse
import json
import os
import secrets
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse


# ---------- Settings (same defaults as secrets.h; edit freely) ----------
WEB_USER = "admin"
WEB_PASS = "admin123"
LOCK_PIN = "12345678"
ALERT_PHONE = "09xxxxxxxxx"
AUTO_LOCK_SECONDS = 180      # firmware uses 3 minutes
MAX_FAILED = 5               # failed attempts before the SMS alert

LOCKED, UNLOCKED = "LOCKED", "UNLOCKED"

SERVO_LOCKED = 180
SERVO_UNLOCKED = 90

# Assumption: energizing the relay releases the solenoid.
RELAY_UNLOCKED = True

class LockState:
    """All lock state in one place, guarded by a lock like a single-core MCU would be."""

    def __init__(self):
        self.mutex = threading.RLock()
        self.door = LOCKED
        self.unlock_time = 0.0
        self.pin = LOCK_PIN
        self.web_user = WEB_USER
        self.web_pass = WEB_PASS
        self.alert_phone = ALERT_PHONE
        self.authorized_rfid = ""
        self.scanned_uid = ""
        self.scanning = False
        self.failed = 0
        self.token = ""
        self.logs = ["System Started", "-", "-", "-", "-"]   # 5-entry circular buffer
        self.log_index = 0
        # Initial locked state: solenoid engaged.
        self.relay_energized = not RELAY_UNLOCKED
        self.servo_angle = SERVO_LOCKED

    # ----- logging -----
    def add_log(self, text):
        stamp = datetime.now().strftime("%m-%d %H:%M")
        self.logs[self.log_index] = f"{stamp} {text}"
        self.log_index = (self.log_index + 1) % 5

    # ----- door control (simulation only; no real GPIO is driven) -----
    def lock(self):
        if self.door == LOCKED:
            print("[INFO] Door is already locked.")
            return
        print("\n[LOCK] Closing sequence started.")
        self.servo_angle = SERVO_LOCKED
        print(f"[SERVO GPIO 14] Door CLOSING -> {self.servo_angle} degrees")
        self.relay_energized = not RELAY_UNLOCKED
        solenoid = "RELEASED" if self.relay_energized == RELAY_UNLOCKED else "ENGAGED"
        print(f"[RELAY GPIO 13] Solenoid {solenoid}")
        self.door = LOCKED
        self.unlock_time = 0.0
        self.add_log("Door Locked")
        print("[DOOR] LOCKED - Security Active")

    def unlock(self):
        if self.door == UNLOCKED:
            print("[INFO] Door is already unlocked.")
            return
        print("\n[ACCESS] Unlock sequence started.")
        self.relay_energized = RELAY_UNLOCKED
        print("[RELAY GPIO 13] Solenoid RELEASED")
        self.servo_angle = SERVO_UNLOCKED
        print(f"[SERVO GPIO 14] Door OPENING -> {self.servo_angle} degrees")
        self.door = UNLOCKED
        self.unlock_time = time.time()
        self.add_log("Door Unlocked")
        print("[DOOR] UNLOCKED - Access Granted")

    # ----- failed attempts / SMS -----
    def register_failure(self):
        self.failed += 1
        if self.failed >= MAX_FAILED:
            self.send_sms("WARNING: Unauthorized door-unlock attempt detected at your smart lock! "
                          "Please verify your homes security now.")
            self.failed = 0
            self.add_log("Message Alert")

    def send_sms(self, message):
        print(f"[SMS -> {self.alert_phone}] {message}")
        self.add_log("SMS Alert Sent")

    # ----- simulated hardware inputs -----
    def keypad_pin(self, code):
        if code == self.pin:
            self.failed = 0
            if self.door == UNLOCKED:
                print("[OLED] DOOR IS UNLOCK!")
            else:
                self.add_log("Keypad: UNLOCKED")
                print("[OLED] CORRECT PIN")
                self.unlock()
        else:
            self.add_log("Keypad: WRONG PIN")
            print("[OLED] WRONG PIN (two low beeps)")
            self.register_failure()

    def rfid_tap(self, uid):
        uid = uid.upper()
        if self.scanning:
            self.scanned_uid = uid
            self.scanning = False
            print(f"[OLED] CARD DETECTED {uid} (registration mode, two beeps)")
            return
        if self.authorized_rfid and uid == self.authorized_rfid:
            self.failed = 0
            if self.door == UNLOCKED:
                print("[OLED] ALREADY UNLOCKED")
            else:
                self.unlock()
                self.add_log("RFID Unlocked")
                print("[OLED] ACCESS GRANTED")
        else:
            self.add_log(f"RFID Denied: {uid}")
            print("[OLED] ACCESS DENIED (long error beep)")
            self.register_failure()


STATE = LockState()
DATA_DIR = "data"

CONTENT_TYPES = {
    "/": ("index.html", "text/html"),
    "/styles.css": ("styles.css", "text/css"),
    "/script.js": ("script.js", "application/javascript"),
    "/background.webp": ("background.webp", "image/webp"),
}

PROTECTED = {"/action", "/settings", "/status", "/getLogs", "/updateWeb",
             "/startScan", "/checkScan", "/saveRFID", "/savePhone"}


class Handler(BaseHTTPRequestHandler):
    server_version = "MockESP32/1.0"

    def log_message(self, fmt, *args):
        print(f"[HTTP] {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}")

    # ----- helpers -----
    def params(self):
        parsed = urlparse(self.path)
        data = {k: v[0] for k, v in parse_qs(parsed.query).items()}
        length = int(self.headers.get("Content-Length") or 0)
        if length:
            body = self.rfile.read(length).decode("utf-8", errors="replace")
            data.update({k: v[0] for k, v in parse_qs(body).items()})
        return data

    def send(self, code, body, ctype="text/plain"):
        raw = body if isinstance(body, bytes) else body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def send_json(self, obj):
        self.send(200, json.dumps(obj), "application/json")

    def serve_file(self, name, ctype):
        path = os.path.join(DATA_DIR, name)
        if not os.path.isfile(path):
            return self.send(404, "File not found")
        with open(path, "rb") as f:
            self.send(200, f.read(), ctype)

    # ----- routing -----
    def do_GET(self):
        self.route("GET")

    def do_POST(self):
        self.route("POST")

    def route(self, method):
        path = urlparse(self.path).path
        args = self.params()

        # static files (GET only, like the firmware)
        if method == "GET" and path in CONTENT_TYPES:
            name, ctype = CONTENT_TYPES[path]
            return self.serve_file(name, ctype)

        s = STATE
        with s.mutex:
            # login
            if path == "/login" and method == "POST":
                if args.get("u") == s.web_user and args.get("p") == s.web_pass and "u" in args:
                    s.token = secrets.token_hex(16)
                    s.add_log("Web login")
                    return self.send(200, "OK:" + s.token)
                time.sleep(1)   # same anti-guessing delay as the firmware
                return self.send(200, "FAIL")

            # which methods each protected endpoint accepts (matches the firmware)
            post_only = {"/settings", "/updateWeb"}
            get_only = PROTECTED - post_only
            if path in post_only and method != "POST":
                return self.send(404, "Not found")
            if path in get_only and method != "GET":
                return self.send(404, "Not found")
            if path not in PROTECTED:
                return self.send(404, "Not found")

            # token check
            if not s.token or args.get("t") != s.token:
                return self.send(401, "Unauthorized")

            if path == "/action":
                if args.get("go") == "toggle":
                    if s.door == LOCKED:
                        s.unlock()
                        s.add_log("Web: Unlocked")
                    else:
                        s.lock()
                return self.send(200, "Done")

            if path == "/settings":
                new_pin = args.get("newPin")
                if new_pin is None:
                    return self.send(400, "Missing PIN")
                if not (1 <= len(new_pin) <= 8 and new_pin.isdigit()):
                    return self.send(400, "PIN must be 1-8 digits")
                s.pin = new_pin
                s.add_log("PIN changed (web)")
                print("[OLED] WEB UPDATE - PIN CHANGED")
                return self.send(200, "PIN Updated")

            if path == "/status":
                return self.send_json({
                    "state": s.door,
                    "time": datetime.now().strftime("%H:%M"),
                    "wifi": True,
                })

            if path == "/getLogs":
                return self.send_json({"logs": list(s.logs)})

            if path == "/updateWeb":
                updated = False
                if "u" in args:
                    s.web_user = args["u"]
                    updated = True
                if "p" in args:
                    s.web_pass = args["p"]
                    updated = True
                if updated:
                    s.add_log("Admin Creds Updated")
                    return self.send(200, "Updated")
                return self.send(400, "No Data")

            if path == "/startScan":
                s.scanning = True
                s.scanned_uid = ""
                print("[RFID] Registration mode on. Type: card <uid>")
                return self.send(200, "Scanning Started")

            if path == "/checkScan":
                return self.send_json({"uid": s.scanned_uid})

            if path == "/saveRFID":
                if "uid" in args:
                    s.authorized_rfid = args["uid"]
                    s.scanning = False
                    s.add_log("New Card Registered")
                    print(f"[RFID] Master card saved: {s.authorized_rfid}")
                    return self.send(200, "Saved")
                return self.send(400, "Error")

            if path == "/savePhone":
                if "num" in args:
                    s.alert_phone = args["num"]
                    s.add_log("Alert Phone Updated")
                    return self.send(200, "Phone Updated")
                return self.send(400, "Missing Number")


# ---------- background threads ----------
def auto_lock_loop():
    while True:
        time.sleep(1)
        with STATE.mutex:
            if STATE.door == UNLOCKED and time.time() - STATE.unlock_time >= AUTO_LOCK_SECONDS:
                STATE.add_log("Auto-lock")
                STATE.lock()


def show_header():
    os.system("cls" if os.name == "nt" else "clear")
    print("=" * 55)
    print("          ESP32 SMART DOOR LOCK SYSTEM")
    print("                 CONTROL PANEL")
    print("=" * 55)


def show_status():
    with STATE.mutex:
        solenoid_released = STATE.relay_energized == RELAY_UNLOCKED
        print("\n---------- SYSTEM STATUS ----------")
        print(f" Door State       : {STATE.door}")
        print(f" Servo Position   : {STATE.servo_angle} degrees")
        print(f" Relay Coil       : {'ENERGIZED' if STATE.relay_energized else 'OFF'}")
        print(f" Solenoid         : {'RELEASED' if solenoid_released else 'ENGAGED'}")
        print(f" Security PIN     : {STATE.pin}")
        print(f" Registered RFID  : {STATE.authorized_rfid or 'Not registered'}")
        print(f" Alert Phone      : {STATE.alert_phone}")
        print(f" Failed Attempts  : {STATE.failed}/{MAX_FAILED}")
        print(f" RFID Scanning    : {'ACTIVE' if STATE.scanning else 'INACTIVE'}")
        print("-----------------------------------")


def show_logs():
    with STATE.mutex:
        print("\n---------- ACTIVITY HISTORY ----------")

        # Display logs in chronological order
        logs = STATE.logs[STATE.log_index:] + STATE.logs[:STATE.log_index]

        for entry in logs:
            if entry.strip() and entry != "-":
                print("  " + entry)

        print("--------------------------------------")


def simulate_pin():
    code = input("\nEnter keypad PIN: ").strip()

    if not code.isdigit() or not code:
        print("[ERROR] Please enter a valid numeric PIN.")
        return

    with STATE.mutex:
        STATE.keypad_pin(code)


def simulate_card():
    uid = input("\nEnter RFID card UID: ").strip()

    if not uid:
        print("[ERROR] Card UID cannot be empty.")
        return

    with STATE.mutex:
        STATE.rfid_tap(uid)


def menu():
    print("\n              MAIN MENU")
    print("-" * 55)
    print("  [1]  Simulate Keypad PIN")
    print("  [2]  Simulate RFID Card")
    print("  [3]  Lock Door")
    print("  [4]  Unlock Door")
    print("  [5]  View Door Status")
    print("  [6]  View Activity Logs")
    print("  [7]  View System Settings")
    print("  [8]  Clear Failed Attempts")
    print("  [0]  Exit Simulator")
    print("-" * 55)


def console_loop():
    print("\nStarting ESP32 Smart Lock Control Panel...")
    time.sleep(1)

    while True:
        show_header()
        show_status()
        menu()

        choice = input("\nSelect an option: ").strip()

        if choice == "1":
            simulate_pin()

        elif choice == "2":
            simulate_card()

        elif choice == "3":
            with STATE.mutex:
                STATE.lock()
            print("\n[OK] Door lock command executed.")

        elif choice == "4":
            with STATE.mutex:
                STATE.unlock()
            print("\n[OK] Door unlock command executed.")

        elif choice == "5":
            show_status()

        elif choice == "6":
            show_logs()

        elif choice == "7":
            show_status()
            print("\nSettings can also be changed through the web dashboard.")

        elif choice == "8":
            with STATE.mutex:
                STATE.failed = 0
            print("\n[OK] Failed attempt counter reset.")

        elif choice == "0":
            print("\nShutting down simulator...")
            os._exit(0)

        else:
            print("\n[ERROR] Invalid selection. Choose 0-8.")

        input("\nPress ENTER to return to the main menu...")

def main():
    global DATA_DIR, AUTO_LOCK_SECONDS
    parser = argparse.ArgumentParser(description="Mock ESP32 smart door lock")
    parser.add_argument("--data", default="data", help="folder with index.html, styles.css, script.js")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--auto-lock", type=int, default=AUTO_LOCK_SECONDS,
                        help="seconds before the door relocks itself")
    opts = parser.parse_args()
    DATA_DIR = opts.data
    AUTO_LOCK_SECONDS = opts.auto_lock

    if not os.path.isfile(os.path.join(DATA_DIR, "index.html")):
        print(f"Warning: {DATA_DIR}/index.html not found. Use --data to point at your data folder.")

    threading.Thread(target=auto_lock_loop, daemon=True).start()
    threading.Thread(target=console_loop, daemon=True).start()

    server = ThreadingHTTPServer(("0.0.0.0", opts.port), Handler)
    print(f"Mock ESP32 running at http://localhost:{opts.port}  (login: {WEB_USER} / {WEB_PASS})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()