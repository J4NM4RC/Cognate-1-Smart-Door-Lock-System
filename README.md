# Smart Lock Pro

An ESP32-based smart door lock system featuring keypad PIN and RFID authentication, a web dashboard for remote access, servo-operated door movement, and relay-controlled solenoid locking. It also provides OLED feedback, activity monitoring, automatic locking, and SMS alerts for repeated failed attempts.

> RFID and Keypad-Based Door Lock System with OLED Display and Relay Control with IoT · Group 4

![image_alt](https://github.com/J4NM4RC/Cognate-1-Smart-Door-Lock-System/blob/a2d3fa08655b93b92e9c1c0adc600133ae4665b7/Smart%20Door%20Lock%20System.png)

## Features

- **Three ways in:** 4x3 keypad PIN (up to 8 digits), RFID master card (RC522), or the web dashboard.
- **Web dashboard** served directly from the ESP32 (stored in SPIFFS). Responsive for phones, tablets and laptops.
  - Live lock status with a one-tap lock/unlock button
  - Recent activity and a full access log (12-hour time)
  - Settings: change the keypad PIN, change the web password, register a new RFID master card, change the SMS alert number
- **Works with or without internet:** the ESP32 runs its own Wi-Fi access point and also joins your home Wi-Fi. The access point is always available, even if your router is down.
- **Auto-lock** 3 minutes after unlocking.
- **SMS alert** after 5 failed PIN or card attempts (via [iProgSMS](https://www.iprogsms.com)).
- **OLED feedback** (SSD1306) shows the keypad, typed digits, and access granted/denied messages. A buzzer gives audible feedback.
- **Time sync** over NTP, set to Philippines time (UTC+8).
- **Activity log:** the 5 most recent events are kept in memory, so they are lost when the board restarts.

## Hardware Components

| Part | Notes |
|---|---|
| **ESP32 Development Board** | Main microcontroller for processing inputs and controlling the connected components. |
| **RC522 RFID Reader** | 3.3 V only. Reads RFID cards and tags for authentication. |
| **4x3 Matrix Keypad** | 7 pins. Used for PIN entry. |
| **SSD1306 OLED Display (128×64, I2C)** | Separate display module with I2C address `0x3C`. Provides local system feedback. |
| **Servo Motor (SG90 / MG90S or similar)** | Opens and closes the door. Signal connected to GPIO 14. |
| **Buzzer** | Active buzzer for audible alerts and feedback. |
| **Relay Module** | Controls the solenoid lock. IN connected to GPIO 13. |
| **LED (Optional)** | Used for Wi-Fi or system status indication. |
| **External 5 V Supply** | Recommended for powering the servo motor. |
| **Jumper Wires and Breadboard** | Used for component connections and prototyping. |

### Important Wiring Notes

- Connect all component grounds together (common GND).
- Power the RC522 using 3.3 V only. Never connect it directly to 5 V.
- Use an appropriate external power supply for the servo motor.
- Verify the relay's active HIGH/LOW behavior before connecting the solenoid.

## Wiring

All pin numbers are **GPIO numbers**, taken from `main.cpp`.

### RC522 RFID reader (custom SPI pins)

| RC522 pin | ESP32 GPIO |
|---|---|
| SDA (SS) | 27 |
| SCK | 5 |
| MOSI | 17 |
| MISO | 16 |
| RST | 4 |
| 3.3V | 3V3 |
| GND | GND |
| IRQ | not connected |

### OLED display (I2C)

| OLED pin | ESP32 GPIO |
|---|---|
| SDA | 22 |
| SCL | 21 |
| VCC | 3V3 |
| GND | GND |

> Note: SDA and SCL are swapped compared with the usual ESP32 default (SDA 21 / SCL 22). The firmware calls `Wire.begin(22, 21)`, so follow the table above.

### 4x3 keypad

| Keypad line | ESP32 GPIO |
|---|---|
| Row 1 | 32 |
| Row 2 | 33 |
| Row 3 | 25 |
| Row 4 | 26 |
| Column 1 | 18 |
| Column 2 | 19 |
| Column 3 | 23 |

Key layout: digits `0-9`, `#` = enter, `*` = backspace.

If the keys come out wrong, the row and column wires are probably swapped. Check your keypad's pinout, because the order differs between manufacturers.

### Servo, solenoid relay, buzzer and LED

| Component | Connection |
|---|---|
| Servo signal | GPIO 14 (opens/closes the door) |
| Servo power | External 5 V (+) and GND |
| Buzzer (+) | GPIO 12 |
| Buzzer (-) | GND |
| Relay IN | GPIO 13 (controls the solenoid lock) |
| Relay VCC / GND | 5 V / GND (check your module's voltage) |
| Wi-Fi LED | GPIO 2 (onboard LED on most boards) |

Servo positions: **180° = door closed**, **90° = door open**. The relay on GPIO 13 separately controls the solenoid: it releases the solenoid when unlocking and engages it when locking. Verify the actual relay module's active-high/active-low behavior before connecting the solenoid; if its behavior is reversed, invert the relay logic (the simulator's `RELAY_UNLOCKED` setting is near the top of the Python file).

### Wiring diagram

```
                      ┌──────────────────────┐
   RC522              │                      │              Keypad 4x3
   SDA ───────────────┤ 27               32  ├─────────────── Row 1
   SCK ───────────────┤ 5                33  ├─────────────── Row 2
   MOSI ──────────────┤ 17               25  ├─────────────── Row 3
   MISO ──────────────┤ 16               26  ├─────────────── Row 4
   RST ───────────────┤ 4                18  ├─────────────── Col 1
                      │                  19  ├─────────────── Col 2
   OLED               │      ESP32       23  ├─────────────── Col 3
   SDA ───────────────┤ 22                   │
   SCL ───────────────┤ 21               14  ├─────────────── Servo signal
                      │                  12  ├─────────────── Buzzer (+)
                      │                  13  ├─────────────── Relay IN
                      │                   2  ├─────────────── Wi-Fi LED
                      │                      │
   3.3V devices ──────┤ 3V3              GND ├─── common ground (all parts)
                      └──────────────────────┘
```

### Power and safety notes

- **Common ground:** the ESP32, the servo's external supply, and every module must share GND.
- **Servo power:** a servo under load can draw several hundred mA and cause resets or brownouts if powered from the ESP32's 3V3 or a weak USB port. Use a separate regulated 5 V supply and connect its ground to the ESP32's ground.
- **Solenoid power:** do not power the solenoid directly from an ESP32 GPIO. Use a relay/driver rated for the solenoid's voltage and current, and provide a suitable external supply. Follow the relay and solenoid manufacturers' wiring requirements; add appropriate flyback protection if required by the driver/module.
- **Relay polarity:** relay modules may be active-low or active-high. Test the relay output safely before attaching the solenoid, and confirm that the locked state engages the solenoid and the unlocked state releases it.
- **RC522 is 3.3 V only.** Connecting it to 5 V can damage it.
- **GPIO 12 is a boot-strapping pin.** If the board fails to boot with the buzzer connected, disconnect the buzzer while uploading or use a different pin.
- Check your OLED module's voltage. Most accept 3.3 V.

## Getting started

### 1. Requirements

- [PlatformIO](https://platformio.org/) (VS Code extension or CLI). The Arduino IDE also works if you install the libraries below.
- Libraries:
  - Adafruit GFX Library
  - Adafruit SSD1306
  - Keypad
  - ESP32Servo
  - MFRC522

Example `platformio.ini` (change `board` to match yours):

```ini
[env:esp32dev]
platform = espressif32
board = esp32dev
framework = arduino
monitor_speed = 115200
board_build.filesystem = spiffs
lib_deps =
    adafruit/Adafruit GFX Library
    adafruit/Adafruit SSD1306
    chris--a/Keypad
    madhephaestus/ESP32Servo
    miguelbalboa/MFRC522
```

### 2. Project layout

```
.
├── src/main.cpp              # firmware
├── include/secrets.h         # your private settings (not committed)
├── include/secrets.example.h # template with placeholders
├── data/                     # web dashboard, uploaded to SPIFFS
│   ├── index.html
│   ├── styles.css
│   ├── script.js
│   └── background.webp
├── tools/esp32simulator.py # run the dashboard simulator without hardware
├── platformio.ini
└── README.md
```

Adjust the paths if your project is organized differently.

### 3. Configure your secrets

Copy `secrets.example.h` to `secrets.h` and fill in your own values. **Never commit `secrets.h`.** Add it to `.gitignore`:

```
include/secrets.h
```

| Setting | Meaning |
|---|---|
| `WIFI_SSID` / `WIFI_PASS` | Your home Wi-Fi (the ESP32 connects as a client) |
| `AP_PASS` | Password for the ESP32's own access point (at least 8 characters) |
| `WEB_USER` / `WEB_PASS` | Dashboard login |
| `LOCK_PIN` | Starting keypad PIN, digits only, up to 8 |
| `SMS_TOKEN` | API token from your iProgSMS account |
| `ALERT_PHONE` | Number that receives alerts, e.g. `09xxxxxxxxx` |

Change every `CHANGE_ME` value before flashing.

### 4. Upload

1. Put `index.html`, `styles.css`, `script.js` and `background.webp` in the `data/` folder.
2. Upload the web files to the ESP32's flash:
   ```bash
   pio run -t uploadfs
   ```
3. Build and flash the firmware:
   ```bash
   pio run -t upload
   ```
4. Open the serial monitor at 115200 baud:
   ```bash
   pio device monitor
   ```
   You should see the RC522 version, the Wi-Fi connection, the station IP and the access point address.

If the RC522 version prints `0x00` or `0xFF`, re-check its wiring.

### 5. Open the dashboard

Either:

- **Access point (always works):** connect your phone or laptop to the Wi-Fi network `SMART_DOOR_LOCK` (password = `AP_PASS`), then open `http://192.168.4.1`.
- **Home network:** open the **Station IP** printed in the serial monitor, on a device connected to the same Wi-Fi.

Sign in with `WEB_USER` / `WEB_PASS`.

### 6. Register your RFID master card

1. Go to **Settings > RFID card**.
2. Hold the new card on the reader.
3. Confirm **Save card**.

There is no card registered by default, so RFID unlocking will not work until you do this. Registering a new card replaces the previous one.

## Using the lock

| Action | How |
|---|---|
| Unlock with PIN | Type the PIN on the keypad, press `#` |
| Delete a digit | `*` |
| Unlock with card | Tap the registered card on the reader |
| Lock / unlock from the web | Press the large button on the Home screen |
| Auto-lock | 3 minutes after unlocking |
| SMS alert | After 5 failed attempts (PIN or card) |

## Try the dashboard without hardware

`esp32simulator.py` is a mock ESP32 that serves your dashboard files and simulates the lock's endpoints, so you can develop the UI on your computer. It needs Python 3.8+ and no extra packages.

```bash
python tools/esp32simulator_corrected.py --data data --port 8080
```

Open `http://localhost:8080` and sign in with the simulator's defaults (`admin` / `admin123`, set at the top of the script). The simulator also starts with PIN `12345678`; no RFID card is authorized until one is registered through the dashboard's RFID settings. These are test defaults only—change them before using any real deployment.

The terminal shows a numbered control menu for simulating keypad input, RFID taps, door locking/unlocking, status and activity logs, and failed-attempt resets. The simulator prints the simulated actuator actions: the servo on GPIO 14 moves the door between 90° (open) and 180° (closed), while the relay on GPIO 13 releases or engages the solenoid. Option `--auto-lock <seconds>` changes the auto-lock delay for faster testing.

**Important:** this Python program is a dashboard/API simulator only. It does not access ESP32 GPIO pins and cannot move a real servo or switch a real relay. Use the ESP32 firmware for physical hardware control.

## Security Notes and Limitations

This project was developed as a Cognate 1 final school project and is intended primarily for educational and demonstration purposes. The following security considerations and limitations should be noted:

- **HTTP communication:** The web dashboard uses plain HTTP over the local network. Data transmitted through the dashboard is not encrypted.
- **SMS security:** SMS requests use HTTPS, but certificate validation is disabled through `client.setInsecure()`. This should be addressed before deployment in a real-world environment.
- **Credential protection:** Default credentials and settings should be changed before testing or demonstration. Never upload `secrets.h` or expose private credentials in a public repository.
- **Manual access:** A physical key or alternative manual-release mechanism is recommended in case of power failure, network interruption, or system malfunction.
- **Door-position detection:** The current system does not include a door-closed sensor. A reed switch or similar door-position sensor is recommended for future improvements to ensure that the solenoid only engages when the door is fully closed.

These limitations are acknowledged as areas for future improvement and should be considered before adapting the prototype for actual residential or commercial security use.

## Troubleshooting

| Problem | Try this |
|---|---|
| Dashboard page is blank or "File not found" | Run `pio run -t uploadfs` again. The web files are not on the board |
| Can't open the page on the home network | Use the Station IP from the serial monitor, or connect through `SMART_DOOR_LOCK` instead |
| Times show `--:--` | The ESP32 has no internet yet. NTP time syncs once it joins a Wi-Fi network with internet access |
| Card never detected | Check RC522 wiring and that it is on 3.3 V. Look for the version line in the serial monitor |
| Random resets when the servo moves | Power the servo from a separate 5 V supply with common ground |
| OLED stays blank | Confirm SDA = 22, SCL = 21 and address `0x3C` |
| No SMS | Check `SMS_TOKEN`, phone number format, and that the ESP32 is connected to Wi-Fi with internet |

