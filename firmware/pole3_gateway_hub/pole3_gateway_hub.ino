/*
 * =====================================================================
 *  NIRIKSHA - POLE 3 GATEWAY + WI-FI DASHBOARD   (FINAL, plain ESP32)
 * =====================================================================
 *  - painlessMesh root: Pole 1 and Pole 2 join it
 *  - hosts a live dashboard over Wi-Fi (works with no PC, no internet)
 *  - tracks every pole by pole_id + mesh node id, detects offline poles,
 *    counts lost packets, keeps an event log
 *  - sends commands to poles (test alarm, mute, unmute, reset energy)
 *  - still prints everything on USB Serial for a PC server:
 *      MESH_JSON:{...}  MESH_STATUS:{...}  MESH_EVENT:{...}  MESH_LOG:...
 *    and accepts  CMD:<pole>:<command>  on Serial (0 = all poles)
 *
 *  OPEN THE DASHBOARD
 *    1. On a phone / laptop join Wi-Fi  NIRIKSHA_MESH
 *       password                         nirikshaSecure2026
 *    2. Open  http://10.62.157.1   (this board; the exact address is
 *       also printed on Serial at start-up as "MESH_LOG:dashboard ...")
 *
 *  FILES: keep dashboard.h in the SAME folder as this .ino file.
 *
 *  Libraries (Library Manager):
 *    painlessMesh, AsyncTCP (by ESP32Async), ESPAsyncWebServer (by ESP32Async),
 *    PubSubClient (by Nick O'Leary)
 *  Board: ESP32 Dev Module.
 * =====================================================================
 */

#include "painlessMesh.h"
#include <ESPAsyncWebServer.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include "dashboard.h"
#include "aws_iot_config.h"

#define MESH_PREFIX   "NIRIKSHA_MESH"
#define MESH_PASSWORD "nirikshaSecure2026"
#define MESH_PORT     5555

const int  LED_PIN        = 2;           // on-board LED
const int  EXPECTED[]     = {1, 2};      // poles that must be online
const int  N_EXPECTED     = sizeof(EXPECTED) / sizeof(EXPECTED[0]);
const uint32_t OFFLINE_MS = 10000;       // silent this long = offline
const uint32_t STATUS_MS  = 5000;
const uint32_t STATE_MS   = 1000;        // dashboard data refresh

painlessMesh   mesh;
Scheduler      userScheduler;
AsyncWebServer server(80);
WiFiClientSecure netClient;
PubSubClient     mqttClient(netClient);
SemaphoreHandle_t lock;                  // web task vs main loop

// ============================ POLE TABLE ============================
struct Pole {
  int      id = 0;
  uint32_t nodeId = 0, lastSeen = 0, packets = 0, lastSeq = 0, lost = 0;
  bool     everSeen = false, online = false, alert = false;
  int      battPct = -1;
  String   last;                          // last telemetry JSON
};
const int MAX_POLES = 8;
Pole poles[MAX_POLES];

Pole *poleById(int id) {
  for (int i = 0; i < MAX_POLES; i++) if (poles[i].id == id) return &poles[i];
  for (int i = 0; i < MAX_POLES; i++) if (poles[i].id == 0) { poles[i].id = id; return &poles[i]; }
  return nullptr;
}

long jsonNum(const String &m, const char *key, long fallback) {
  char k[32];
  snprintf(k, sizeof k, "\"%s\":", key);
  int i = m.indexOf(k);
  return i < 0 ? fallback : strtol(m.c_str() + i + strlen(k), nullptr, 10);
}
bool jsonTrue(const String &m, const char *key) {
  char k[36];
  snprintf(k, sizeof k, "\"%s\":true", key);
  return m.indexOf(k) >= 0;
}

// ============================ EVENT LOG ============================
const int LOG_N = 20;
String eventLog[LOG_N];
int logHead = 0, logCount = 0;

void emitEvent(const char *event, int poleId, uint32_t nodeId) {
  char buf[160];
  snprintf(buf, sizeof buf, "{\"event\":\"%s\",\"pole_id\":%d,\"node_id\":%u,\"uptime_s\":%lu}",
           event, poleId, nodeId, (unsigned long)(millis() / 1000));
  Serial.printf("MESH_EVENT:%s\n", buf);
  eventLog[logHead] = buf;                         // caller holds the lock
  logHead = (logHead + 1) % LOG_N;
  if (logCount < LOG_N) logCount++;
}

// ============================ MESH ============================
uint32_t ledFlickerUntil = 0;

void receivedCallback(uint32_t from, String &msg) {
  if (msg.indexOf("\"type\":\"telemetry\"") < 0) return;
  int id = (int)jsonNum(msg, "pole_id", 0);
  if (id <= 0) return;

  xSemaphoreTake(lock, portMAX_DELAY);
  Pole *p = poleById(id);
  if (p) {
    if (p->nodeId && p->nodeId != from && p->online) emitEvent("pole_id_conflict", id, from);
    uint32_t seq = (uint32_t)jsonNum(msg, "seq", 0);
    if (p->everSeen && seq > p->lastSeq + 1) p->lost += seq - p->lastSeq - 1;
    if (seq) p->lastSeq = seq;
    p->nodeId = from;
    p->lastSeen = millis();
    p->packets++;
    p->alert = jsonTrue(msg, "alert");
    p->battPct = (int)jsonNum(msg, "battery_pct", -1);
    p->everSeen = true;
    p->last = msg;
    if (!p->online) { p->online = true; emitEvent("pole_online", id, from); }
  }
  xSemaphoreGive(lock);

  Serial.print("MESH_JSON:");
  Serial.println(msg);
  if (mqttClient.connected()) {
    char topic[64];
    snprintf(topic, sizeof topic, "%s/%d/telemetry", AWS_IOT_TOPIC_PREFIX, id);
    mqttClient.publish(topic, msg.c_str());
  }
  ledFlickerUntil = millis() + 60;
}

void newConnectionCallback(uint32_t nodeId)     { Serial.printf("MESH_LOG:new connection %u\n", nodeId); }
void droppedConnectionCallback(uint32_t nodeId) { Serial.printf("MESH_LOG:dropped connection %u\n", nodeId); }

// ============================ HEALTH + STATE ============================
bool allOnline = false;

void checkOffline() {
  uint32_t now = millis();
  bool ok = true;
  xSemaphoreTake(lock, portMAX_DELAY);
  for (int e = 0; e < N_EXPECTED; e++) {
    Pole *p = poleById(EXPECTED[e]);
    if (!p) continue;
    if (p->online && now - p->lastSeen > OFFLINE_MS) { p->online = false; emitEvent("pole_offline", p->id, p->nodeId); }
    if (!p->online) ok = false;
  }
  xSemaphoreGive(lock);
  allOnline = ok;
}

String statusJson(bool withData) {          // caller holds the lock
  uint32_t now = millis();
  char buf[280];
  String s;
  s.reserve(withData ? 2048 : 512);
  snprintf(buf, sizeof buf,
           "{\"type\":\"status\",\"gateway_id\":%u,\"uptime_s\":%lu,\"mesh_nodes\":%u,\"all_online\":%s,\"poles\":[",
           mesh.getNodeId(), (unsigned long)(now / 1000),
           (unsigned)mesh.getNodeList().size(), allOnline ? "true" : "false");
  s += buf;
  bool first = true;
  for (int i = 0; i < MAX_POLES; i++) {
    Pole &p = poles[i];
    if (p.id == 0) continue;
    float age = p.everSeen ? (now - p.lastSeen) / 1000.0f : -1;
    snprintf(buf, sizeof buf,
             "%s{\"pole_id\":%d,\"online\":%s,\"node_id\":%u,\"last_seen_s\":%.1f,"
             "\"packets\":%lu,\"lost\":%lu,\"alert\":%s,\"battery_pct\":%d",
             first ? "" : ",", p.id, p.online ? "true" : "false", p.nodeId, age,
             (unsigned long)p.packets, (unsigned long)p.lost,
             p.alert ? "true" : "false", p.battPct);
    first = false;
    s += buf;
    if (withData) {
      s += ",\"data\":";
      s += p.last.length() ? p.last : "null";
    }
    s += "}";
  }
  s += "]";
  if (withData) {
    s += ",\"events\":[";
    for (int i = 0; i < logCount; i++) {
      if (i) s += ",";
      s += eventLog[(logHead - 1 - i + LOG_N) % LOG_N];      // newest first
    }
    s += "]";
  }
  s += "}";
  return s;
}

String stateCache = "{}";

void refreshState() {
  xSemaphoreTake(lock, portMAX_DELAY);
  stateCache = statusJson(true);
  xSemaphoreGive(lock);
}

void sendStatus() {
  xSemaphoreTake(lock, portMAX_DELAY);
  String s = statusJson(false);
  xSemaphoreGive(lock);
  Serial.print("MESH_STATUS:");
  Serial.println(s);
}

// ============================ COMMANDS ============================
volatile bool cmdPending = false;
int    cmdTarget = 0;
String cmdName;

bool validCmd(const String &c) {
  return c == "test" || c == "mute" || c == "unmute" || c == "reset_energy";
}

void queueCommand(int target, const String &cmd) {
  xSemaphoreTake(lock, portMAX_DELAY);
  cmdTarget = target; cmdName = cmd; cmdPending = true;
  xSemaphoreGive(lock);
}

void sendPendingCommand() {                 // runs in loop (mesh task)
  if (!cmdPending) return;
  char out[96];
  xSemaphoreTake(lock, portMAX_DELAY);
  snprintf(out, sizeof out, "{\"type\":\"cmd\",\"target\":%d,\"cmd\":\"%s\"}",
           cmdTarget, cmdName.c_str());
  cmdPending = false;
  xSemaphoreGive(lock);
  String outStr(out);
  mesh.sendBroadcast(outStr);
  Serial.print("MESH_LOG:sent ");
  Serial.println(outStr);
}

String serialLine;
void handleSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') { if (serialLine.length() < 80) serialLine += c; continue; }
    String line = serialLine; serialLine = "";
    line.trim();
    if (!line.startsWith("CMD:")) continue;
    int c2 = line.indexOf(':', 4);
    if (c2 < 0) continue;
    String cmd = line.substring(c2 + 1); cmd.trim();
    if (validCmd(cmd)) queueCommand(line.substring(4, c2).toInt(), cmd);
    else Serial.println("MESH_LOG:unknown command");
  }
}

// Dashboard page lives in dashboard.h (same folder as this sketch)


// ============================ SCHEDULER ============================
struct Every {
  uint32_t period, last;
  Every(uint32_t p) : period(p), last(0) {}
  bool due(uint32_t now) { if (now - last >= period) { last = now; return true; } return false; }
};
Every tCheck(1000), tStatus(STATUS_MS), tState(STATE_MS), tLed(20), tMqtt(10000);

// ============================ AWS IOT CORE ============================
bool awsConfigured() {
  return strlen(WIFI_SSID) > 0 && strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0 &&
         strlen(AWS_IOT_ENDPOINT) > 0 && strcmp(AWS_IOT_ENDPOINT, "YOUR_ENDPOINT-ats.iot.REGION.amazonaws.com") != 0;
}

void mqttCallback(char *topic, byte *payload, unsigned int length) {
  String t(topic);
  String prefix = String(AWS_IOT_TOPIC_PREFIX) + "/";
  if (!t.startsWith(prefix) || !t.endsWith("/cmd")) return;
  int target = t.substring(prefix.length(), t.length() - 4).toInt();

  String cmd;
  cmd.reserve(length);
  for (unsigned int i = 0; i < length; i++) cmd += (char)payload[i];
  cmd.trim();

  if (validCmd(cmd)) queueCommand(target, cmd);
  else Serial.println("MESH_LOG:unknown mqtt command");
}

void connectAwsIot() {
  if (!awsConfigured() || WiFi.status() != WL_CONNECTED || mqttClient.connected()) return;
  netClient.setCACert(AWS_CERT_CA);
  netClient.setCertificate(AWS_CERT_CRT);
  netClient.setPrivateKey(AWS_CERT_PRIVATE);
  mqttClient.setServer(AWS_IOT_ENDPOINT, AWS_IOT_PORT);
  mqttClient.setCallback(mqttCallback);
  if (mqttClient.connect(AWS_IOT_CLIENT_ID)) {
    char subTopic[48];
    snprintf(subTopic, sizeof subTopic, "%s/+/cmd", AWS_IOT_TOPIC_PREFIX);
    mqttClient.subscribe(subTopic);
    Serial.println("MESH_LOG:AWS IoT Core connected");
  } else {
    Serial.printf("MESH_LOG:AWS IoT Core connect failed rc=%d\n", mqttClient.state());
  }
}

void updateLed() {
  uint32_t now = millis();
  bool on = allOnline ? true : (now / 300) % 2;
  if (now < ledFlickerUntil) on = !on;
  digitalWrite(LED_PIN, on);
}

// ============================ SETUP / LOOP ============================
void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
  lock = xSemaphoreCreateMutex();
  for (int e = 0; e < N_EXPECTED; e++) poleById(EXPECTED[e]);

  mesh.setDebugMsgTypes(ERROR | STARTUP);
  mesh.init(MESH_PREFIX, MESH_PASSWORD, &userScheduler, MESH_PORT);
  if (awsConfigured()) {
    mesh.stationManual(WIFI_SSID, WIFI_PASSWORD);
    mesh.setHostname("niriksha-pole3");
    mqttClient.setBufferSize(1024);
  }
  mesh.setRoot(true);
  mesh.setContainsRoot(true);
  mesh.onReceive(&receivedCallback);
  mesh.onNewConnection(&newConnectionCallback);
  mesh.onDroppedConnection(&droppedConnectionCallback);

  server.on("/", HTTP_GET, [](AsyncWebServerRequest *r) {
    AsyncWebServerResponse *res = r->beginResponse(200, "text/html", PAGE_GZ, PAGE_GZ_LEN);
    res->addHeader("Content-Encoding", "gzip");
    r->send(res);
  });
  server.on("/api/state", HTTP_GET, [](AsyncWebServerRequest *r) {
    xSemaphoreTake(lock, portMAX_DELAY);
    String s = stateCache;
    xSemaphoreGive(lock);
    r->send(200, "application/json", s);
  });
  server.on("/api/cmd", HTTP_GET, [](AsyncWebServerRequest *r) {
    if (!r->hasParam("target") || !r->hasParam("cmd")) { r->send(400, "text/plain", "missing"); return; }
    String c = r->getParam("cmd")->value();
    if (!validCmd(c)) { r->send(400, "text/plain", "bad cmd"); return; }
    queueCommand(r->getParam("target")->value().toInt(), c);
    r->send(200, "text/plain", "ok");
  });
  server.begin();

  Serial.printf("MESH_LOG:NIRIKSHA gateway started, node id %u\n", mesh.getNodeId());
  Serial.printf("MESH_LOG:dashboard: join Wi-Fi %s, open http://%s\n",
                MESH_PREFIX, mesh.getAPIP().toString().c_str());
}

void loop() {
  mesh.update();
  uint32_t now = millis();
  handleSerial();
  sendPendingCommand();
  if (awsConfigured()) {
    mqttClient.loop();
    if (tMqtt.due(now)) connectAwsIot();
  }
  if (tCheck.due(now))  checkOffline();
  if (tState.due(now))  refreshState();
  if (tStatus.due(now)) sendStatus();
  if (tLed.due(now))    updateLed();
}