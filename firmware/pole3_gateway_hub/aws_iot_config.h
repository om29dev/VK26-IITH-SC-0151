#pragma once
#include <pgmspace.h>

// Upstream Wi-Fi credentials for internet access to AWS IoT Core.
// Leave as "YOUR_WIFI_SSID" to run offline (Serial + local Wi-Fi dashboard only).
#define WIFI_SSID     "YOUR_WIFI_SSID"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"

// AWS IoT Core settings
#define AWS_IOT_ENDPOINT     "YOUR_ENDPOINT-ats.iot.REGION.amazonaws.com"
#define AWS_IOT_PORT         8883
#define AWS_IOT_CLIENT_ID    "niriksha-pole3-gateway"
#define AWS_IOT_TOPIC_PREFIX "niriksha/poles"

// Amazon Root CA 1
static const char AWS_CERT_CA[] PROGMEM = R"EOF(
-----BEGIN CERTIFICATE-----
YOUR_AMAZON_ROOT_CA_1
-----END CERTIFICATE-----
)EOF";

// Device Certificate (from AWS IoT Core Thing)
static const char AWS_CERT_CRT[] PROGMEM = R"EOF(
-----BEGIN CERTIFICATE-----
YOUR_DEVICE_CERTIFICATE
-----END CERTIFICATE-----
)EOF";

// Device Private Key (from AWS IoT Core Thing)
static const char AWS_CERT_PRIVATE[] PROGMEM = R"EOF(
-----BEGIN RSA PRIVATE KEY-----
YOUR_DEVICE_PRIVATE_KEY
-----END RSA PRIVATE KEY-----
)EOF";
