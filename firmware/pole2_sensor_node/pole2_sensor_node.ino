/*
 * =====================================================================
 *  NIRIKSHA - POLE 2 SENSOR NODE   (FINAL: mesh + edge AI)
 * =====================================================================
 *  Sensors : JSN-SR04T ultrasonic, PZEM-004T v3 (V, A, W, kWh, Hz, PF),
 *            mercury tilt, battery voltage
 *  Outputs : green LED, red LED + active buzzer (SOS)
 *  Network : painlessMesh. Sends to Pole 3 (gateway), which alone talks
 *            to the dashboard. Identified by POLE_ID + its mesh node id.
 *
 *  Packet  : {"type":"telemetry","pole_id":2,"seq":..., ...} every 2.7 s
 *            and at once when an alert starts or clears.
 *  Commands from gateway: {"type":"cmd","target":2|0,"cmd":"test"|"mute"|"unmute"|"reset_energy"}
 *
 *  EDGE AI: Hampel spike rejection, persistence, EMA + deadband,
 *           dropout hold then FAULT (null), confidence %, water rise
 *           rate, tilt debounce, alert hysteresis.
 *
 *  Libraries: painlessMesh (installs TaskScheduler, AsyncTCP, ArduinoJson),
 *             PZEM004Tv30 (Mandula)
 *  Board: ESP32 Dev Module. Main switch OFF while uploading over USB.
 * =====================================================================
 */

#include "painlessMesh.h"
#include <PZEM004Tv30.h>

// ============================ IDENTITY + MESH ============================
const int POLE_ID = 2;
#define MESH_PREFIX   "NIRIKSHA_MESH"
#define MESH_PASSWORD "nirikshaSecure2026"
#define MESH_PORT     5555
const uint32_t SEND_MS = 2700;              // Pole 1 uses 2300 (no collisions)

// ============================ PINS ============================
const int PZEM_RX_PIN = 16;  // to PZEM TX
const int PZEM_TX_PIN = 17;  // to PZEM RX
const int TRIG_PIN   = 18;   // direct to JSN Trig
const int ECHO_PIN   = 19;   // JSN Echo -> 1k -> GPIO19, GPIO19 -> 2k -> GND
const int TILT_PIN   = 27;
const int BATT_PIN   = 35;   // B+ -> 100k -> GPIO35 -> 100k -> GND
const int GREEN_LED  = 25;
const int RED_LED    = 26;
const int BUZZER_PIN = 23;   // active buzzer, HIGH = sound

// ============================ SETTINGS ============================
const float SENSOR_HEIGHT_CM = 70.0;    // probe height above dry ground / bed
const float US_MIN_CM        = 25.0;
const float US_MAX_CM        = 400.0;
const float SPEED_OF_SOUND   = 0.0343;
const float US_CAL_SCALE     = 1.000;
const float US_CAL_OFFSET_CM = 0.0;

const bool  ENABLE_WATER_ALERT = true;
const float ALERT_DEPTH_CM     = 30.0;
const float OVER_VOLTAGE_V     = 190.0;
const uint32_t ALERT_CLEAR_MS  = 3000;


const int      TILT_UPRIGHT_LEVEL = HIGH;
const uint32_t TILT_CONFIRM_MS    = 2000;

const float BATT_DIVIDER = 2.0;
const float BATT_CAL     = 1.000;
const float LOW_BATT_PCT = 20.0;

const uint32_t PING_MS  = 250;
const uint32_t PZEM_MS  = 1000;            // 9600-baud Modbus
const uint32_t BATT_MS  = 2000;
const uint32_t TREND_MS = 5000;

PZEM004Tv30 pzem(Serial2, PZEM_RX_PIN, PZEM_TX_PIN);
painlessMesh mesh;
Scheduler    userScheduler;

// ============================ HELPERS ============================
float medianOf(const float *src, int n) {
  float a[9];
  for (int i = 0; i < n; i++) a[i] = src[i];
  for (int i = 1; i < n; i++) {
    float k = a[i]; int j = i - 1;
    while (j >= 0 && a[j] > k) { a[j + 1] = a[j]; j--; }
    a[j + 1] = k;
  }
  return a[n / 2];
}

int jsonInt(const String &m, const char *key, int fallback) {
  String k = String("\"") + key + "\":";
  int i = m.indexOf(k);
  return i < 0 ? fallback : m.substring(i + k.length()).toInt();
}

// ============================ EDGE AI FILTER ============================
struct EdgeFilter {
  static const int N = 7;
  float win[N];
  int   idx = 0, count = 0;
  float smooth = NAN, out = NAN, lastRaw = NAN;
  float quality = 0;
  uint32_t lastValidMs = 0, spikes = 0;
  float K, minSigma, deadband, alpha;
  uint32_t holdMs;

  EdgeFilter(float k, float ms, float db, float a, uint32_t h)
    : K(k), minSigma(ms), deadband(db), alpha(a), holdMs(h) {}

  void addInvalid() { quality *= 0.9f; }

  void add(float x) {
    lastRaw = x;
    quality = quality * 0.9f + 10.0f;
    lastValidMs = millis();
    win[idx] = x; idx = (idx + 1) % N;
    if (count < N) count++;
    if (count < 3) return;
    float med = medianOf(win, count);
    float dev[N];
    for (int i = 0; i < count; i++) dev[i] = fabs(win[i] - med);
    float sigma = max(medianOf(dev, count) * 1.4826f, minSigma);
    if (fabs(x - med) > K * sigma) spikes++;
    smooth = isnan(smooth) ? med : smooth + alpha * (med - smooth);
    if (isnan(out) || fabs(smooth - out) >= deadband) out = smooth;
  }

  bool  ok()    { return !isnan(out) && (millis() - lastValidMs) < holdMs; }
  float value() { return ok() ? out : NAN; }
};

EdgeFilter fDist(3.0, 2.0, 1.0, 0.35, 4000);   // cm
EdgeFilter fVolt(3.0, 3.0, 1.5, 0.40, 5000);   // V

// ============================ SENSORS ============================
void readUltrasonic() {
  digitalWrite(TRIG_PIN, LOW);  delayMicroseconds(5);
  digitalWrite(TRIG_PIN, HIGH); delayMicroseconds(20);
  digitalWrite(TRIG_PIN, LOW);
  long us = pulseIn(ECHO_PIN, HIGH, 30000);
  float d = us * SPEED_OF_SOUND / 2.0f * US_CAL_SCALE + US_CAL_OFFSET_CM;
  if (us == 0 || d < US_MIN_CM || d > US_MAX_CM) fDist.addInvalid();
  else fDist.add(d);
}

float waterDepth() {
  float d = fDist.value();
  return isnan(d) ? NAN : max(0.0f, SENSOR_HEIGHT_CM - d);
}

float pzemI = 0, pzemP = 0, pzemE = 0, pzemF = 0, pzemPF = 0;

void readPZEM() {
  float v = pzem.voltage();
  if (isnan(v) || v < 50.0f || v > 300.0f) {      // no AC or corrupted frame
    fVolt.addInvalid();
    if (!fVolt.ok()) { pzemI = 0; pzemP = 0; pzemF = 0; pzemPF = 0; }
    return;
  }
  fVolt.add(v);
  float i = pzem.current(), p = pzem.power(), e = pzem.energy(), f = pzem.frequency(), pf = pzem.pf();
  if (!isnan(i)  && i  >= 0 && i  <= 100)   pzemI  = i;
  if (!isnan(p)  && p  >= 0 && p  <= 25000) pzemP  = p;
  if (!isnan(e)  && e  >= 0 && e  <= 9999)  pzemE  = e;
  if (!isnan(f)  && f  >= 40 && f <= 70)    pzemF  = f;
  if (!isnan(pf) && pf >= 0 && pf <= 1)     pzemPF = pf;
}

float acVoltage() { float v = fVolt.value(); return isnan(v) ? 0.0f : v; }

float battV = 0;
void readBattery() {
  uint32_t sum = 0;
  for (int i = 0; i < 16; i++) sum += analogReadMilliVolts(BATT_PIN);
  float v = (sum / 16.0f) / 1000.0f * BATT_DIVIDER * BATT_CAL;
  battV = (battV == 0) ? v : battV * 0.8f + v * 0.2f;
}

float battPercent(float v) {
  const float V[] = {3.30, 3.50, 3.60, 3.70, 3.80, 3.90, 4.00, 4.10, 4.20};
  const float P[] = {   0,    5,   12,   30,   50,   65,   80,   92,  100};
  if (v <= V[0]) return 0;
  if (v >= V[8]) return 100;
  for (int i = 1; i < 9; i++)
    if (v < V[i]) return P[i-1] + (v - V[i-1]) * (P[i] - P[i-1]) / (V[i] - V[i-1]);
  return 100;
}

bool tiltFallen = false, tiltRawLast = false;
uint32_t tiltChangeSince = 0;
void updateTilt() {
  bool rawFallen = (digitalRead(TILT_PIN) != TILT_UPRIGHT_LEVEL);
  uint32_t now = millis();
  if (rawFallen != tiltRawLast) { tiltRawLast = rawFallen; tiltChangeSince = now; }
  uint32_t need = rawFallen ? TILT_CONFIRM_MS : 500;
  if (rawFallen != tiltFallen && now - tiltChangeSince >= need) tiltFallen = rawFallen;
}

// ============================ TREND ============================
const int TREND_N = 12;
float trendBuf[TREND_N];
int   trendIdx = 0, trendCount = 0;
float riseRate = 0;

void updateTrend() {
  float d = waterDepth();
  if (isnan(d)) return;
  trendBuf[trendIdx] = d;
  trendIdx = (trendIdx + 1) % TREND_N;
  if (trendCount < TREND_N) trendCount++;
  if (trendCount < 3) { riseRate = 0; return; }
  int oldest = (trendIdx - trendCount + TREND_N) % TREND_N;
  int newest = (trendIdx - 1 + TREND_N) % TREND_N;
  riseRate = (trendBuf[newest] - trendBuf[oldest]) / ((trendCount - 1) * TREND_MS / 60000.0f);
}

// ============================ ALERTS ============================
bool alertActive = false, forcedAlert = false;
int  alertCode = 0;                 // 1 over-voltage, 2 fallen, 4 water high, 8 test
uint32_t lastAlertSeen = 0, muteUntil = 0;

void evaluateAlerts() {
  float depth = waterDepth();
  int code = 0;
  if (acVoltage() >= OVER_VOLTAGE_V)                                  code |= 1;
  if (tiltFallen)                                                     code |= 2;
  if (ENABLE_WATER_ALERT && !isnan(depth) && depth >= ALERT_DEPTH_CM) code |= 4;
  if (forcedAlert)                                                    code |= 8;
  uint32_t now = millis();
  if (code) { alertActive = true; alertCode = code; lastAlertSeen = now; }
  else if (alertActive && now - lastAlertSeen >= ALERT_CLEAR_MS) { alertActive = false; alertCode = 0; }
}

const char *alertText() {
  static char s[60];
  if (!alertActive) return "none";
  s[0] = 0;
  if (alertCode & 1) strcat(s, "over-voltage ");
  if (alertCode & 2) strcat(s, "pole-fallen ");
  if (alertCode & 4) strcat(s, "water-high ");
  if (alertCode & 8) strcat(s, "test ");
  size_t n = strlen(s); if (n) s[n - 1] = 0;
  return s;
}

// ============================ OUTPUTS ============================
const uint8_t SOS[] = {1,1,1,1,1,3,  3,1,3,1,3,3,  1,1,1,1,1,7};
const int SOS_LEN = sizeof(SOS);
const uint16_t SOS_UNIT_MS = 150;
int sosStep = 0;
uint32_t sosStepStart = 0;

void updateOutputs() {
  uint32_t now = millis();
  if (alertActive) {
    if (now - sosStepStart >= (uint32_t)SOS[sosStep] * SOS_UNIT_MS) {
      sosStep = (sosStep + 1) % SOS_LEN;
      sosStepStart = now;
    }
    bool on = (sosStep % 2 == 0);
    digitalWrite(RED_LED, on);
    digitalWrite(BUZZER_PIN, on && now >= muteUntil);
  } else {
    sosStep = 0; sosStepStart = now;
    digitalWrite(RED_LED, LOW);
    digitalWrite(BUZZER_PIN, LOW);
  }
  // green: fast blink = searching mesh, slow blink = low battery, steady = OK
  bool meshUp  = mesh.getNodeList().size() > 0;
  bool lowBatt = battV > 1.0f && battPercent(battV) < LOW_BATT_PCT;
  if (!meshUp)      digitalWrite(GREEN_LED, (now / 200) % 2);
  else if (lowBatt) digitalWrite(GREEN_LED, (now / 1000) % 2);
  else              digitalWrite(GREEN_LED, HIGH);
}

void startupSound() {
  for (int i = 0; i < 12; i++) {
    bool g = (i % 2 == 0);
    digitalWrite(GREEN_LED, g); digitalWrite(RED_LED, !g);
    digitalWrite(BUZZER_PIN, HIGH); delay(60 - i * 4);
    digitalWrite(BUZZER_PIN, LOW);  delay(70 - i * 5);
  }
  digitalWrite(GREEN_LED, LOW); digitalWrite(RED_LED, LOW);
  delay(180);
  const uint16_t on[] = {90, 90, 320}, off[] = {90, 90, 150};
  for (int i = 0; i < 3; i++) {
    digitalWrite(GREEN_LED, HIGH); digitalWrite(RED_LED, HIGH); digitalWrite(BUZZER_PIN, HIGH);
    delay(on[i]);
    digitalWrite(GREEN_LED, LOW);  digitalWrite(RED_LED, LOW);  digitalWrite(BUZZER_PIN, LOW);
    delay(off[i]);
  }
}

// ============================ TELEMETRY ============================
uint32_t seq = 0;

void sendTelemetry() {
  float depth = waterDepth();
  float dist  = fDist.value();
  bool  usOk  = !isnan(depth);
  char dStr[12], wStr[12], buf[760];
  if (usOk) { snprintf(dStr, sizeof dStr, "%.1f", dist); snprintf(wStr, sizeof wStr, "%.1f", depth); }
  else      { strcpy(dStr, "null"); strcpy(wStr, "null"); }

  snprintf(buf, sizeof buf,
    "{\"type\":\"telemetry\",\"pole_id\":%d,\"node_id\":%u,\"seq\":%lu,\"uptime_s\":%lu,"
    "\"water_depth\":%s,\"distance\":%s,\"rise_rate\":%.1f,\"us_quality\":%d,"
    "\"voltage\":%.1f,\"current\":%.3f,\"power\":%.1f,\"energy\":%.3f,"
    "\"frequency\":%.1f,\"pf\":%.2f,\"pzem_ok\":%s,\"pzem_quality\":%d,"
    "\"is_upright\":%s,"
    "\"battery_v\":%.2f,\"battery_pct\":%d,"
    "\"alert\":%s,\"alert_code\":%d,\"alert_text\":\"%s\",\"muted\":%s,"
    "\"sensor_ok\":%s,\"spikes_rejected\":%lu,\"mesh_nodes\":%u}",
    POLE_ID, mesh.getNodeId(), (unsigned long)++seq, (unsigned long)(millis() / 1000),
    wStr, dStr, usOk ? riseRate : 0.0f, (int)fDist.quality,
    acVoltage(), pzemI, pzemP, pzemE,
    pzemF, pzemPF, fVolt.ok() ? "true" : "false", (int)fVolt.quality,
    tiltFallen ? "false" : "true",
    battV, (int)battPercent(battV),
    alertActive ? "true" : "false", alertCode, alertText(),
    millis() < muteUntil ? "true" : "false",
    usOk ? "true" : "false", (unsigned long)(fDist.spikes + fVolt.spikes),
    (unsigned)mesh.getNodeList().size());

  String msg(buf);
  mesh.sendBroadcast(msg);
  Serial.println(msg);
}

// ============================ COMMANDS FROM GATEWAY ============================
void receivedCallback(uint32_t from, String &msg) {
  if (msg.indexOf("\"type\":\"cmd\"") < 0) return;
  int target = jsonInt(msg, "target", -1);
  if (target != 0 && target != POLE_ID) return;
  if      (msg.indexOf("\"cmd\":\"test\"")   >= 0) forcedAlert = !forcedAlert;
  else if (msg.indexOf("\"cmd\":\"mute\"")   >= 0) muteUntil = millis() + 5UL * 60UL * 1000UL;
  else if (msg.indexOf("\"cmd\":\"unmute\"") >= 0) muteUntil = 0;
  else if (msg.indexOf("\"cmd\":\"reset_energy\"") >= 0) pzem.resetEnergy();
  sendTelemetry();                                  // confirm new state
}

// ============================ SCHEDULER ============================
struct Every {
  uint32_t period, last;
  Every(uint32_t p, uint32_t offset = 0) : period(p), last(offset) {}
  bool due(uint32_t now) { if (now - last >= period) { last = now; return true; } return false; }
};
Every tPing(PING_MS), tPzem(PZEM_MS, 120), tBatt(BATT_MS), tTrend(TREND_MS), tSend(SEND_MS), tFast(20);

// ============================ SETUP / LOOP ============================
void setup() {
  Serial.begin(115200);
  Serial2.begin(9600, SERIAL_8N1, PZEM_RX_PIN, PZEM_TX_PIN);
  pinMode(TRIG_PIN, OUTPUT);   digitalWrite(TRIG_PIN, LOW);
  pinMode(ECHO_PIN, INPUT);
  pinMode(TILT_PIN, INPUT);
  pinMode(GREEN_LED, OUTPUT);
  pinMode(RED_LED, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT); digitalWrite(BUZZER_PIN, LOW);

  analogReadResolution(12);
  analogSetPinAttenuation(BATT_PIN, ADC_11db);

  startupSound();
  readBattery();

  mesh.setDebugMsgTypes(ERROR | STARTUP);
  mesh.init(MESH_PREFIX, MESH_PASSWORD, &userScheduler, MESH_PORT);
  mesh.setContainsRoot(true);                 // Pole 3 is root
  mesh.onReceive(&receivedCallback);

  Serial.printf("Pole %d node started, mesh id %u\n", POLE_ID, mesh.getNodeId());
}

bool lastAlertState = false;

void loop() {
  mesh.update();
  uint32_t now = millis();

  if (tPing.due(now))  readUltrasonic();
  if (tPzem.due(now))  readPZEM();
  if (tBatt.due(now))  readBattery();
  if (tTrend.due(now)) updateTrend();
  if (tFast.due(now))  { updateTilt(); evaluateAlerts(); updateOutputs(); }

  if (alertActive != lastAlertState) { lastAlertState = alertActive; sendTelemetry(); }
  if (tSend.due(now)) sendTelemetry();
}