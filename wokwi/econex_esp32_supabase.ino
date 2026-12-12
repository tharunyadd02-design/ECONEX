/*
 * ECONEX – Intelligent Campus Resource & Sustainability System
 * Wokwi ESP32 Secure HTTPS Telemetry Client (NO MQTT / NO HiveMQ)
 *
 * Sends clearly labelled SIMULATED readings for all 5 campus zones to your
 * Supabase Edge Function (`ingest-wokwi-telemetry`), which validates the
 * `x-device-token` header and inserts rows into:
 *   - public.sensor_readings (occupancy, light_status, fan_status,
 *     temperature, humidity, electricity_usage, water_flow)
 *   - public.ai_alerts       (simulated anomaly alerts)
 *
 * Security notes:
 *   - NEVER put a Supabase service_role or sb_secret_ key in ESP32 / Wokwi code.
 *   - Use only a dedicated, revocable WOKWI_DEVICE_TOKEN stored in your
 *     Supabase Edge Function secrets.
 *   - Remove your token before sharing a Wokwi link publicly.
 *
 * Zone IDs matching public.campus_zones:
 *   1 = Classroom
 *   2 = Computer Laboratory
 *   3 = Washroom
 *   4 = Seminar Hall
 *   5 = Canteen
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>

// ── Wi-Fi credentials (Wokwi default virtual Wi-Fi) ──────────────────────────
const char* WIFI_SSID = "Wokwi-GUEST";
const char* WIFI_PASSWORD = "";
const int WIFI_CHANNEL = 6;

// ── Supabase Edge Function endpoint (replace if you switch projects) ─────────
const char* INGEST_URL = "https://zficyhjwesduoomymsrl.supabase.co/functions/v1/ingest-wokwi-telemetry";

// ── Dedicated device token (must match Edge Function secret WOKWI_DEVICE_TOKEN)
// Generate with: openssl rand -hex 32
const char* DEVICE_TOKEN = "PASTE_YOUR_WOKWI_DEVICE_TOKEN_HERE";

// Send one 5-zone batch every 15 seconds (stays well under the 20 req/min limit)
const unsigned long SEND_INTERVAL_MS = 15000;

// Set to 1 to override Zone 1 (Classroom) using your Wokwi GPIO pins below.
// Leave at 0 to run immediately on a standalone ESP32 without extra wiring.
#define USE_OPTIONAL_CLASSROOM_PINS 0
const int PIN_PIR_OCCUPANCY = 13;
const int PIN_LIGHT_STATE   = 26;
const int PIN_FAN_STATE     = 27;
const int PIN_ELEC_POT      = 34; // Analog 0..4095 mapped to 0.0..10.0 kWh
const int PIN_WATER_POT     = 35; // Analog 0..4095 mapped to 0.0..15.0 L/min

// Public trust anchor: Google Trust Services Root R4 (valid through 2036-06-22)
// Verifies the TLS certificate chain for *.supabase.co without disabling TLS checks.
const char* GTS_ROOT_R4_CA =
"-----BEGIN CERTIFICATE-----\n"
"MIICCTCCAY6gAwIBAgINAgPlwGjvYxqccpBQUjAKBggqhkjOPQQDAzBHMQswCQYD\n"
"VQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2VzIExMQzEUMBIG\n"
"A1UEAxMLR1RTIFJvb3QgUjQwHhcNMTYwNjIyMDAwMDAwWhcNMzYwNjIyMDAwMDAw\n"
"WjBHMQswCQYDVQQGEwJVUzEiMCAGA1UEChMZR29vZ2xlIFRydXN0IFNlcnZpY2Vz\n"
"IExMQzEUMBIGA1UEAxMLR1RTIFJvb3QgUjQwdjAQBgcqhkjOPQIBBgUrgQQAIgNi\n"
"AATzdHOnaItgrkO4NcWBMHtLSZ37wWHO5t5GvWvVYRg1rkDdc/eJkTBa6zzuhXyi\n"
"QHY7qca4R9gq55KRanPpsXI5nymfopjTX15YhmUPoYRlBtHci8nHc8iMai/lxKvR\n"
"HYqjQjBAMA4GA1UdDwEB/wQEAwIBhjAPBgNVHRMBAf8EBTADAQH/MB0GA1UdDgQW\n"
"BBSATNbrdP9JNqPV2Py1PsVq8JQdjDAKBggqhkjOPQQDAwNpADBmAjEA6ED/g94D\n"
"9J+uHXqnLrmvT/aDHQ4thQEd0dlq7A/Cr8deVl5c1RxYIigL9zC2L7F8AjEA8GE8\n"
"p/SgguMh1YQdc4acLa/KNJvxn7kjNuK8YAOdgLOaVsjh4rsUecrNIdSUtUlD\n"
"-----END CERTIFICATE-----\n";

struct ZoneReading {
  int zoneId;
  const char* zoneName;
  int occupancy;
  int lightStatus;       // 0 = OFF, 1 = ON
  int fanStatus;         // 0 = OFF, 1 = ON
  float temperature;     // °C
  float humidity;        // %
  float electricityKwh;  // kWh
  float waterFlowLpm;    // L/min
};

struct AlertRecord {
  int zoneId;
  const char* alertType;
  const char* severity;  // low | medium | high | critical
  char message[180];
};

unsigned long lastSendMs = 0;
unsigned long cycleCount = 0;

float randFloat(float minVal, float maxVal) {
  return minVal + (float)random(0, 1001) / 1000.0f * (maxVal - minVal);
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;
  Serial.print("[ECONEX SIMULATED] Connecting to Wi-Fi");
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD, WIFI_CHANNEL);
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    delay(250);
    Serial.print(".");
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print(" connected. IP: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println(" failed (will retry).");
  }
}

void syncUtcClockBriefly() {
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  struct tm timeinfo;
  if (getLocalTime(&timeinfo, 3000)) {
    Serial.println("[ECONEX SIMULATED] NTP UTC clock synchronized.");
  } else {
    Serial.println("[ECONEX SIMULATED] NTP skipped; server will stamp recorded_at.");
  }
}

void generateSimulatedZones(ZoneReading zones[5], unsigned long cycle) {
  // Baseline simulated readings for all five ECONEX campus zones
  zones[0] = { 1, "Classroom",           (int)random(12, 42), 1, 1, randFloat(23.5f, 26.8f), randFloat(46.0f, 60.0f), randFloat(2.1f, 3.8f), 0.0f };
  zones[1] = { 2, "Computer Laboratory", (int)random(8, 28),  1, 1, randFloat(21.0f, 24.0f), randFloat(42.0f, 54.0f), randFloat(5.2f, 8.6f), 0.0f };
  zones[2] = { 3, "Washroom",            (int)random(0, 5),   1, 1, randFloat(24.0f, 27.5f), randFloat(62.0f, 78.0f), randFloat(0.3f, 0.7f), randFloat(0.4f, 3.2f) };
  zones[3] = { 4, "Seminar Hall",        0,                   0, 0, randFloat(22.5f, 25.0f), randFloat(45.0f, 56.0f), randFloat(0.4f, 0.9f), 0.0f };
  zones[4] = { 5, "Canteen",             (int)random(10, 55), 1, 1, randFloat(26.0f, 30.5f), randFloat(55.0f, 70.0f), randFloat(4.5f, 7.8f), randFloat(2.0f, 6.5f) };

  // Rotate one realistic simulated waste/leak anomaly periodically for testing ai_alerts
  unsigned long slot = cycle % 5;
  if (slot == 0) {
    // Empty classroom with lights and fan left ON
    zones[0].occupancy = 0;
    zones[0].lightStatus = 1;
    zones[0].fanStatus = 1;
    zones[0].electricityKwh = randFloat(2.6f, 3.5f);
  } else if (slot == 1) {
    // Empty computer lab with equipment still drawing power
    zones[1].occupancy = 0;
    zones[1].lightStatus = 1;
    zones[1].fanStatus = 1;
    zones[1].electricityKwh = randFloat(4.8f, 6.9f);
  } else if (slot == 2) {
    // Unoccupied washroom showing continuous water flow (possible simulated leak)
    zones[2].occupancy = 0;
    zones[2].waterFlowLpm = randFloat(8.5f, 14.5f);
  } else if (slot == 3) {
    // Empty seminar hall with unusually high electricity load
    zones[3].occupancy = 0;
    zones[3].lightStatus = 1;
    zones[3].fanStatus = 1;
    zones[3].electricityKwh = randFloat(6.2f, 9.4f);
  } else {
    // Canteen abnormal water/electricity spike
    zones[4].electricityKwh = randFloat(9.8f, 12.6f);
    zones[4].waterFlowLpm = randFloat(11.2f, 15.8f);
  }

#if USE_OPTIONAL_CLASSROOM_PINS
  // Override Zone 1 (Classroom) directly from your wired Wokwi controls
  zones[0].occupancy      = digitalRead(PIN_PIR_OCCUPANCY) == HIGH ? 18 : 0;
  zones[0].lightStatus    = digitalRead(PIN_LIGHT_STATE) == HIGH ? 1 : 0;
  zones[0].fanStatus      = digitalRead(PIN_FAN_STATE) == HIGH ? 1 : 0;
  zones[0].electricityKwh = (analogRead(PIN_ELEC_POT) / 4095.0f) * 10.0f;
  zones[0].waterFlowLpm   = (analogRead(PIN_WATER_POT) / 4095.0f) * 15.0f;
  // If your existing sketch reads a DHT22 sensor, assign it here:
  // zones[0].temperature = dhtTemp;
  // zones[0].humidity    = dhtHumidity;
#endif
}

int evaluateSimulatedAlerts(const ZoneReading zones[5], AlertRecord alerts[5]) {
  int count = 0;

  if (zones[0].occupancy == 0 && (zones[0].lightStatus == 1 || zones[0].fanStatus == 1)) {
    alerts[count].zoneId = 1;
    alerts[count].alertType = "empty_classroom_energy_waste";
    alerts[count].severity = "medium";
    snprintf(alerts[count].message, sizeof(alerts[count].message),
             "Classroom is empty while light=%s and fan=%s (%.2f kWh).",
             zones[0].lightStatus ? "ON" : "OFF",
             zones[0].fanStatus ? "ON" : "OFF",
             zones[0].electricityKwh);
    count++;
  }

  if (zones[1].occupancy == 0 && zones[1].electricityKwh > 3.5f) {
    alerts[count].zoneId = 2;
    alerts[count].alertType = "lab_idle_equipment_load";
    alerts[count].severity = "medium";
    snprintf(alerts[count].message, sizeof(alerts[count].message),
             "Computer Laboratory is unoccupied with %.2f kWh active load.",
             zones[1].electricityKwh);
    count++;
  }

  if (zones[2].occupancy == 0 && zones[2].waterFlowLpm > 6.0f) {
    alerts[count].zoneId = 3;
    alerts[count].alertType = "washroom_continuous_water_flow";
    alerts[count].severity = "high";
    snprintf(alerts[count].message, sizeof(alerts[count].message),
             "Washroom shows %.2f L/min continuous water flow with 0 occupants.",
             zones[2].waterFlowLpm);
    count++;
  }

  if (zones[3].occupancy == 0 && zones[3].electricityKwh > 5.0f) {
    alerts[count].zoneId = 4;
    alerts[count].alertType = "seminar_hall_idle_power";
    alerts[count].severity = "high";
    snprintf(alerts[count].message, sizeof(alerts[count].message),
             "Seminar Hall is unoccupied with %.2f kWh electricity draw.",
             zones[3].electricityKwh);
    count++;
  }

  if (zones[4].electricityKwh > 9.0f || zones[4].waterFlowLpm > 10.0f) {
    alerts[count].zoneId = 5;
    alerts[count].alertType = "canteen_abnormal_usage";
    alerts[count].severity = "medium";
    snprintf(alerts[count].message, sizeof(alerts[count].message),
             "Canteen usage spike: %.2f kWh electricity, %.2f L/min water flow.",
             zones[4].electricityKwh,
             zones[4].waterFlowLpm);
    count++;
  }

  return count;
}

String buildTelemetryJson(const ZoneReading zones[5], const AlertRecord alerts[5], int alertCount) {
  String json;
  json.reserve(1800);
  json += "{\"source_type\":\"SIMULATED\",\"zones\":[";

  char buf[260];
  for (int i = 0; i < 5; i++) {
    if (i > 0) json += ",";
    snprintf(
      buf,
      sizeof(buf),
      "{\"zone_id\":%d,\"occupancy\":%d,\"light_status\":%d,\"fan_status\":%d,"
      "\"temperature\":%.2f,\"humidity\":%.2f,\"electricity_usage\":%.2f,\"water_flow\":%.2f}",
      zones[i].zoneId,
      zones[i].occupancy,
      zones[i].lightStatus,
      zones[i].fanStatus,
      zones[i].temperature,
      zones[i].humidity,
      zones[i].electricityKwh,
      zones[i].waterFlowLpm
    );
    json += buf;
  }

  json += "],\"alerts\":[";
  for (int i = 0; i < alertCount; i++) {
    if (i > 0) json += ",";
    snprintf(
      buf,
      sizeof(buf),
      "{\"zone_id\":%d,\"alert_type\":\"%s\",\"severity\":\"%s\",\"message\":\"%s\"}",
      alerts[i].zoneId,
      alerts[i].alertType,
      alerts[i].severity,
      alerts[i].message
    );
    json += buf;
  }
  json += "]}";
  return json;
}

void sendTelemetryBatch() {
  if (strcmp(DEVICE_TOKEN, "PASTE_YOUR_WOKWI_DEVICE_TOKEN_HERE") == 0 || strlen(DEVICE_TOKEN) < 16) {
    Serial.println("[ECONEX SIMULATED] Set DEVICE_TOKEN before sending telemetry.");
    return;
  }

  connectWiFi();
  if (WiFi.status() != WL_CONNECTED) return;

  ZoneReading zones[5];
  AlertRecord alerts[5];
  generateSimulatedZones(zones, cycleCount++);
  int alertCount = evaluateSimulatedAlerts(zones, alerts);
  String payload = buildTelemetryJson(zones, alerts, alertCount);

  WiFiClientSecure secureClient;
  secureClient.setCACert(GTS_ROOT_R4_CA);

  HTTPClient http;
  http.setTimeout(10000);
  if (!http.begin(secureClient, INGEST_URL)) {
    Serial.println("[ECONEX SIMULATED] Failed to initialize HTTPS client.");
    return;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("x-device-token", DEVICE_TOKEN);

  int statusCode = http.POST(payload);
  String response = http.getString();
  http.end();

  if (statusCode == 200 || statusCode == 201) {
    Serial.print("[ECONEX SIMULATED] Sent 5 zones + ");
    Serial.print(alertCount);
    Serial.print(" alert(s) -> HTTP ");
    Serial.print(statusCode);
    Serial.print(": ");
    Serial.println(response);
  } else {
    Serial.print("[ECONEX SIMULATED] Upload failed -> HTTP ");
    Serial.print(statusCode);
    Serial.print(": ");
    Serial.println(response);
  }
}

void setup() {
  Serial.begin(115200);
  delay(200);
  randomSeed(esp_random());

#if USE_OPTIONAL_CLASSROOM_PINS
  pinMode(PIN_PIR_OCCUPANCY, INPUT);
  pinMode(PIN_LIGHT_STATE, INPUT);
  pinMode(PIN_FAN_STATE, INPUT);
  pinMode(PIN_ELEC_POT, INPUT);
  pinMode(PIN_WATER_POT, INPUT);
#endif

  connectWiFi();
  syncUtcClockBriefly();
  sendTelemetryBatch();
  lastSendMs = millis();
}

void loop() {
  if (millis() - lastSendMs >= SEND_INTERVAL_MS) {
    lastSendMs = millis();
    sendTelemetryBatch();
  }
  delay(100);
}
