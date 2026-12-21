#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WebServer.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <Keypad.h>
#include <ESP32Servo.h>
#include <SPI.h>
#include <MFRC522.h>
#include <SPIFFS.h>
#include <time.h>
#include <HTTPClient.h>

#include "secrets.h"

//-----------PINOUTS-------------
#define buzzerPin 12
#define relayPin 13
#define servoPin 14
#define WIFI_LED_PIN 2
Servo myServo;

#define SERVO_LOCKED   180
#define SERVO_UNLOCKED 90

//-----------DOOR STATE-------
enum DoorState { LOCKED, UNLOCKED, ERROR };
DoorState door = LOCKED;

unsigned long unlockTime = 0;
unsigned long autoLockDelay = 3UL * 60UL * 1000UL;  // 3 minutes

//-----------OLED DISPLAY-------
#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OLED_ADDR 0x3C
Adafruit_SSD1306 display(SCREEN_WIDTH, SCREEN_HEIGHT, &Wire);

// ---------- Keypad Setup ----------
const byte ROWS = 4;
const byte COLS = 3;
String inputString = "";

char keys[ROWS][COLS] = {
  {'1','2','3'},
  {'4','5','6'},
  {'7','8','9'},
  {'*','0','#'}
};

byte rowPins[ROWS] = {32, 33, 25, 26};
byte colPins[COLS] = {18, 19, 23};
Keypad keypad = Keypad(makeKeymap(keys), rowPins, colPins, ROWS, COLS);

// ---------- RC522 RFID (Custom SPI) ----------
#define SS_PIN   27
#define RST_PIN  4
#define SCK_PIN  5
#define MISO_PIN 16
#define MOSI_PIN 17

MFRC522 mfrc522(SS_PIN, RST_PIN);
String authorizedRFID = "";
String scannedUID = "";
bool isScanningMode = false;

String getUidString(byte *buffer, byte bufferSize) {
  String uidString = "";
  for (byte i = 0; i < bufferSize; i++) {
    if (buffer[i] < 0x10) uidString += "0";
    uidString += String(buffer[i], HEX);
  }
  uidString.toUpperCase();
  return uidString;
}

// ===== Credentials (from secrets.h) =====
String correctPIN = LOCK_PIN;
String webUser = WEB_USER;
String webPass = WEB_PASS;

// ===== LOGGING (circular buffer) =====
String accessLogs[5] = {"System Started", "-", "-", "-", "-"};
int logIndex = 0;

String getCurrentTime() {
  struct tm timeinfo;
  if (!getLocalTime(&timeinfo, 100)) {
    return "--/-- --:--";
  }
  char timeStringBuff[25];
  strftime(timeStringBuff, sizeof(timeStringBuff), "%m-%d %H:%M", &timeinfo);
  return String(timeStringBuff);
}

void addLog(String text) {
  accessLogs[logIndex] = getCurrentTime() + " " + text;
  logIndex++;
  if (logIndex >= 5) logIndex = 0;
}

//---------------WIFI SETUP-------------------------
const char* ssid = "SMART_DOOR_LOCK";   // AP name
const char* password = AP_PASS;         // AP password (min 8 chars)
const char* wifi_ssid = WIFI_SSID;
const char* wifi_password = WIFI_PASS;

// Time Settings (Philippines UTC+8)
const char* ntpServer = "pool.ntp.org";
const long  gmtOffset_sec = 28800;
const int   daylightOffset_sec = 0;

// SMS SETTINGS
String alertPhone = ALERT_PHONE;
int failedAttempts = 0;
String apiToken = SMS_TOKEN;

WebServer server(80);

// ---------- URL encode helper ----------
String urlEncode(const String &s) {
  String out = "";
  char buf[4];
  for (size_t i = 0; i < s.length(); i++) {
    char c = s[i];
    if (isalnum((unsigned char)c) || c == '-' || c == '_' || c == '.' || c == '~') {
      out += c;
    } else if (c == ' ') {
      out += '+';
    } else {
      snprintf(buf, sizeof(buf), "%%%02X", (unsigned char)c);
      out += buf;
    }
  }
  return out;
}

// ---------- SMS (POST over HTTPS) ----------
void sendSMS(String message) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("No WiFi. SMS Skipped.");
    return;
  }

  WiFiClientSecure client;
  client.setInsecure();  // skips certificate check; fine for a hobby project

  HTTPClient http;
  http.begin(client, "https://www.iprogsms.com/api/v1/sms_messages");
  http.addHeader("Content-Type", "application/x-www-form-urlencoded");

  String postData = "api_token=" + urlEncode(apiToken) +
                    "&phone_number=" + urlEncode(alertPhone) +
                    "&message=" + urlEncode(message);

  int httpCode = http.POST(postData);

  if (httpCode >= 200 && httpCode < 300) {
    Serial.printf("SMS Sent! HTTP Code: %d\n", httpCode);
    addLog("SMS Alert Sent");
  } else {
    Serial.printf("SMS Failed! HTTP Code: %d\n", httpCode);
  }
  http.end();
}

// -------------------------------
//     DRAW KEYPAD FUNCTION
// -------------------------------
void drawSmallKeypad() {
  int startX = 44;
  int startY = 14;
  int btnWidth = 9;
  int btnHeight = 11;
  int spacing = 2;

  for (int row = 0; row < 4; row++) {
    for (int col = 0; col < 3; col++) {
      int x = startX + col * (btnWidth + spacing);
      int y = startY + row * (btnHeight + spacing);

      display.drawRect(x, y, btnWidth, btnHeight, SSD1306_WHITE);
      display.setCursor(x + 2, y + 2);
      display.print(keys[row][col]);
    }
  }
}

void highlightKey(char pressedKey) {
  int startX = 44;
  int startY = 14;
  int btnWidth = 9;
  int btnHeight = 11;
  int spacing = 2;

  for (int row = 0; row < 4; row++) {
    for (int col = 0; col < 3; col++) {
      if (keys[row][col] == pressedKey) {
        int x = startX + col * (btnWidth + spacing);
        int y = startY + row * (btnHeight + spacing);

        display.fillRect(x, y, btnWidth, btnHeight, SSD1306_WHITE);
        display.setTextColor(SSD1306_BLACK);
        display.setCursor(x + 2, y + 2);
        display.print(pressedKey);
        display.setTextColor(SSD1306_WHITE);
        return;
      }
    }
  }
}

// Reset OLED back to the keypad screen
void showKeypadScreen() {
  display.clearDisplay();
  display.setCursor(36, 0);
  display.println(inputString);
  drawSmallKeypad();
  display.display();
}

void playTones() {
  int tones[] = {900, 1100, 1300, 1500};
  for (int i = 0; i < 4; i++) {
    tone(buzzerPin, tones[i], 100);
    delay(120);
  }
  noTone(buzzerPin);
}

void lock() {
  if (door == LOCKED) return;
  door = LOCKED;
  addLog("Door locked");
  myServo.write(SERVO_LOCKED);
  delay(500);                      // let the servo reach position
  digitalWrite(relayPin, HIGH);
  playTones();
}

void unlock() {
  if (door == UNLOCKED) return;
  door = UNLOCKED;
  addLog("Door Unlocked");
  myServo.write(SERVO_UNLOCKED);
  delay(500);                      // let the servo reach position
  digitalWrite(relayPin, HIGH);
  playTones();
  unlockTime = millis();           // start auto-lock timer
}

// -------------------------------
//            SETUP
// -------------------------------
void setup() {
  Serial.begin(115200);
  delay(500);

  pinMode(buzzerPin, OUTPUT);
  pinMode(relayPin, OUTPUT);
  pinMode(WIFI_LED_PIN, OUTPUT);

  myServo.attach(servoPin);
  delay(300);
  myServo.write(SERVO_LOCKED);     // start in the locked position
  delay(500);

  // ===== OLED (initialised early so every handler can use it) =====
  Wire.begin(22, 21);              // SDA = 22, SCL = 21
  delay(100);
  if (!display.begin(SSD1306_SWITCHCAPVCC, OLED_ADDR)) {
    Serial.println("OLED init failed");
  }
  display.clearDisplay();
  display.setTextSize(1);
  display.setTextColor(SSD1306_WHITE);
  drawSmallKeypad();
  display.display();

  // ===== RFID (custom SPI pins, initialised once) =====
  SPI.begin(SCK_PIN, MISO_PIN, MOSI_PIN, SS_PIN);
  mfrc522.PCD_Init();
  Serial.print(F("RFID Reader Firmware Version: "));
  mfrc522.PCD_DumpVersionToSerial();   // 0x00 or 0xFF = check wiring

  // ===== Wi-Fi: Access Point + Station =====
  WiFi.mode(WIFI_AP_STA);
  configTime(gmtOffset_sec, daylightOffset_sec, ntpServer);

  WiFi.begin(wifi_ssid, wifi_password);
  Serial.print("Connecting to WiFi");
  int tryCount = 0;
  while (WiFi.status() != WL_CONNECTED && tryCount < 10) {
    delay(500);
    Serial.print(".");
    tryCount++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    digitalWrite(WIFI_LED_PIN, HIGH);
    Serial.println("\nConnected to WiFi!");
    Serial.print("Station IP: ");
    Serial.println(WiFi.localIP());
  } else {
    digitalWrite(WIFI_LED_PIN, LOW);
    Serial.println("\nWiFi not connected, retrying in background...");
  }

  WiFi.softAP(ssid, password);
  Serial.print("Access Point Link: http://");
  Serial.println(WiFi.softAPIP());

  // ===== SPIFFS (no early return, so the rest still works if it fails) =====
  bool spiffsOK = SPIFFS.begin(true);
  if (!spiffsOK) {
    Serial.println("Failed to mount SPIFFS (web pages unavailable)");
  }

  if (spiffsOK) {
    server.on("/", HTTP_GET, []() {
      File file = SPIFFS.open("/index.html", "r");
      if (!file) { server.send(404, "text/plain", "File not found"); return; }
      server.streamFile(file, "text/html");
      file.close();
    });

    server.on("/background.webp", HTTP_GET, []() {
      File file = SPIFFS.open("/background.webp", "r");
      if (!file) { server.send(404, "text/plain", "File not found"); return; }
      server.streamFile(file, "image/webp");
      file.close();
    });

    server.on("/styles.css", HTTP_GET, []() {
      File file = SPIFFS.open("/styles.css", "r");
      if (!file) { server.send(404, "text/plain", "File not found"); return; }
      server.streamFile(file, "text/css");
      file.close();
    });

    server.on("/script.js", HTTP_GET, []() {
      File file = SPIFFS.open("/script.js", "r");
      if (!file) { server.send(404, "text/plain", "File not found"); return; }
      server.streamFile(file, "application/javascript");
      file.close();
    });
  }

  // 1. LOGIN API
  server.on("/login", HTTP_GET, []() {
    if (server.hasArg("u") && server.hasArg("p")) {
      if (server.arg("u") == webUser && server.arg("p") == webPass) {
        server.send(200, "text/plain", "OK");
      } else {
        server.send(200, "text/plain", "FAIL");
      }
    } else {
      server.send(400, "text/plain", "Bad Request");
    }
  });

  // 2. TOGGLE API
  server.on("/action", HTTP_GET, []() {
    if (server.hasArg("go") && server.arg("go") == "toggle") {
      if (door == LOCKED) { unlock(); addLog("Web: Unlocked"); }
      else lock();
    }
    server.send(200, "text/plain", "Done");
  });

  // 3. SETTINGS API (Change PIN)
  server.on("/settings", HTTP_GET, []() {
    if (!server.hasArg("newPin")) {
      server.send(400, "text/plain", "Missing PIN");
      return;
    }
    String newPin = server.arg("newPin");
    bool valid = newPin.length() >= 1 && newPin.length() <= 8;   // keypad accepts max 8 digits
    for (size_t i = 0; i < newPin.length() && valid; i++) {
      if (!isdigit((unsigned char)newPin[i])) valid = false;
    }
    if (!valid) {
      server.send(400, "text/plain", "PIN must be 1-8 digits");
      return;
    }

    correctPIN = newPin;
    addLog("PIN changed (web)");

    display.clearDisplay();
    display.setCursor(20, 20);
    display.println("WEB UPDATE");
    display.println("PIN CHANGED");
    display.display();
    delay(1500);
    showKeypadScreen();

    server.send(200, "text/plain", "PIN Updated");
  });

  // 4. STATUS API
  server.on("/status", HTTP_GET, []() {
    String state = (door == LOCKED) ? "LOCKED" : "UNLOCKED";
    struct tm timeinfo;
    String timeStr = "--:--";
    if (getLocalTime(&timeinfo, 50)) {
      char timeBuff[10];
      strftime(timeBuff, sizeof(timeBuff), "%H:%M", &timeinfo);
      timeStr = String(timeBuff);
    }
    bool wifiCon = (WiFi.status() == WL_CONNECTED);
    String json = "{\"state\":\"" + state + "\", \"time\":\"" + timeStr + "\", \"wifi\":" + (wifiCon ? "true" : "false") + "}";
    server.send(200, "application/json", json);
  });

  // 5. GET LOGS
  server.on("/getLogs", HTTP_GET, []() {
    String json = "{\"logs\":[";
    for (int i = 0; i < 5; i++) {
      json += "\"" + accessLogs[i] + "\"";
      if (i < 4) json += ",";
    }
    json += "]}";
    server.send(200, "application/json", json);
  });

  // 6. UPDATE WEB CREDENTIALS
  server.on("/updateWeb", HTTP_GET, []() {
    bool updated = false;
    if (server.hasArg("u")) { webUser = server.arg("u"); updated = true; }
    if (server.hasArg("p")) { webPass = server.arg("p"); updated = true; }

    if (updated) {
      addLog("Admin Creds Updated");
      server.send(200, "text/plain", "Updated");
    } else {
      server.send(400, "text/plain", "No Data");
    }
  });

  // 7. RFID REGISTRATION
  server.on("/startScan", HTTP_GET, []() {
    isScanningMode = true;
    scannedUID = "";
    server.send(200, "text/plain", "Scanning Started");
  });

  server.on("/checkScan", HTTP_GET, []() {
    String json = "{\"uid\":\"" + scannedUID + "\"}";
    server.send(200, "application/json", json);
  });

  server.on("/saveRFID", HTTP_GET, []() {
    if (server.hasArg("uid")) {
      authorizedRFID = server.arg("uid");
      isScanningMode = false;
      addLog("New Card Registered");
      server.send(200, "text/plain", "Saved");
    } else {
      server.send(400, "text/plain", "Error");
    }
  });

  // 8. ALERT PHONE
  server.on("/savePhone", HTTP_GET, []() {
    if (server.hasArg("num")) {
      alertPhone = server.arg("num");
      addLog("Alert Phone Updated");
      server.send(200, "text/plain", "Phone Updated");
    } else {
      server.send(400, "text/plain", "Missing Number");
    }
  });

  server.begin();
  Serial.println("HTTP server started");
}

// -------------------------------
//            LOOP
// -------------------------------
void loop() {
  // Wi-Fi status LED
  digitalWrite(WIFI_LED_PIN, WiFi.status() == WL_CONNECTED ? HIGH : LOW);

  server.handleClient();

  // --- AUTO-LOCK (non-blocking) ---
  if (door == UNLOCKED && (millis() - unlockTime >= autoLockDelay)) {
    addLog("Auto-lock");
    lock();
  }

  // --- 1. RFID LOGIC ---
  if (mfrc522.PICC_IsNewCardPresent() && mfrc522.PICC_ReadCardSerial()) {
    String uid = getUidString(mfrc522.uid.uidByte, mfrc522.uid.size);

    if (isScanningMode) {
      // REGISTRATION MODE: just store the UID
      scannedUID = uid;
      isScanningMode = false;

      tone(buzzerPin, 2000, 100); delay(150);
      tone(buzzerPin, 2000, 100); delay(150);

      display.clearDisplay();
      display.setCursor(32, 0);
      display.println("CARD DETECTED");
      display.setCursor(36, 20);
      display.println(uid);
      display.display();
      delay(2000);
      showKeypadScreen();

    } else {
      // NORMAL MODE
      if (authorizedRFID.length() > 0 && uid == authorizedRFID) {
        failedAttempts = 0;

        if (door == UNLOCKED) {
          display.clearDisplay();
          display.setCursor(20, 20);
          display.println("ALREADY");
          display.setCursor(20, 35);
          display.println("UNLOCKED");
          display.display();
          delay(2000);
          showKeypadScreen();
        } else {
          unlock();
          addLog("RFID Unlocked");

          display.clearDisplay();
          display.setCursor(20, 20);
          display.println("ACCESS GRANTED");
          display.display();
          delay(2000);
          showKeypadScreen();
        }

      } else {
        failedAttempts++;
        tone(buzzerPin, 400, 500);
        addLog("RFID Denied: " + uid);

        if (failedAttempts >= 5) {
          sendSMS("WARNING: Unauthorized door-unlock attempt detected at your smart lock! Please verify your homes security now.");
          failedAttempts = 0;
          addLog("Message Alert");
        }
        display.clearDisplay();
        display.setCursor(30, 20);
        display.println("ACCESS DENIED");
        display.display();
        delay(1000);
        showKeypadScreen();
      }
    }

    mfrc522.PICC_HaltA();
    mfrc522.PCD_StopCrypto1();
  }

  // --- 2. KEYPAD LOGIC ---
  char key = keypad.getKey();

  if (key) {
    highlightKey(key);
    display.display();
    delay(120);
    showKeypadScreen();

    if (key == '#') {
      display.fillRect(0, 0, 128, 7, SSD1306_BLACK);

      if (inputString == correctPIN) {
        failedAttempts = 0;
        if (door == UNLOCKED) {
          display.clearDisplay();
          display.setCursor(32, 0);
          display.println("DOOR IS UNLOCK!");
          display.display();
          delay(2000);
          showKeypadScreen();
        } else {
          addLog("Keypad: UNLOCKED");
          display.setCursor(32, 0);
          display.println("CORRECT PIN");
          display.display();
          delay(2000);
          showKeypadScreen();
          unlock();
        }
      } else {
        failedAttempts++;
        display.setCursor(32, 0);
        display.println("WRONG PIN");
        addLog("Keypad: WRONG PIN");
        display.display();
        tone(buzzerPin, 400, 150);
        delay(200);
        tone(buzzerPin, 400, 150);
        delay(1800);
        showKeypadScreen();

        if (failedAttempts >= 5) {
          sendSMS("WARNING: Unauthorized door-unlock attempt detected at your smart lock! Please verify your homes security now.");
          failedAttempts = 0;
        }
      }

      inputString = "";
      showKeypadScreen();

    } else if (key == '*') {
      if (inputString.length() > 0) {
        inputString.remove(inputString.length() - 1);
      }
      showKeypadScreen();

    } else {
      if (inputString.length() < 8) {
        inputString += key;
      }
      showKeypadScreen();
    }
  }
}