<#
.SYNOPSIS
    Provisions AWS IoT Core Thing, certificates, and updates Pole 3 + backend/.env via AWS CLI.
.DESCRIPTION
    1. Queries the AWS IoT Core ATS endpoint.
    2. Creates a Thing (niriksha-pole3-gateway) and device certificates in backend/certs/.
    3. Downloads Amazon Root CA 1.
    4. Updates firmware/pole3_gateway_hub/aws_iot_config.h if -WifiSsid is provided.
#>
param(
    [string]$ThingName = "niriksha-pole3-gateway",
    [string]$PolicyName = "niriksha-pole3-policy",
    [string]$CertDir = (Join-Path $PSScriptRoot "..\secrets\certs"),
    [string]$WifiSsid = "",
    [string]$WifiPassword = ""
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command aws -ErrorAction SilentlyContinue)) {
    Write-Error "AWS CLI (aws) is not installed or not in PATH."
    exit 1
}

New-Item -ItemType Directory -Force -Path $CertDir | Out-Null

$endpoint = (aws iot describe-endpoint --endpoint-type iot:Data-ATS --query "endpointAddress" --output text).Trim()
if (-not $endpoint) {
    Write-Error "Could not retrieve AWS IoT Core endpoint. Check 'aws sts get-caller-identity'."
    exit 1
}
Write-Host "AWS IoT Endpoint: $endpoint"

$caPath = Join-Path $CertDir "AmazonRootCA1.pem"
if (-not (Test-Path $caPath)) {
    Invoke-WebRequest -Uri "https://www.amazontrust.com/repository/AmazonRootCA1.pem" -OutFile $caPath
}

$crtPath = Join-Path $CertDir "$ThingName.cert.pem"
$keyPath = Join-Path $CertDir "$ThingName.private.key"

if (-not (Test-Path $crtPath) -or -not (Test-Path $keyPath)) {
    aws iot create-thing --thing-name $ThingName | Out-Null

    $certJson = aws iot create-keys-and-certificate --set-as-active `
        --certificate-pem-outfile $crtPath `
        --private-key-outfile $keyPath `
        --output json | ConvertFrom-Json

    $certArn = $certJson.certificateArn

    $policyDoc = '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["iot:Connect","iot:Publish","iot:Subscribe","iot:Receive"],"Resource":"*"}]}'
    $existingPolicy = aws iot list-policies --query "policies[?policyName=='$PolicyName'].policyName" --output text
    if (-not $existingPolicy) {
        aws iot create-policy --policy-name $PolicyName --policy-document $policyDoc | Out-Null
    }
    aws iot attach-policy --policy-name $PolicyName --target $certArn | Out-Null
    aws iot attach-thing-principal --thing-name $ThingName --principal $certArn | Out-Null
    Write-Host "Created and attached AWS IoT Core certificates in $CertDir"
} else {
    Write-Host "Using existing certificates in $CertDir"
}

if ($WifiSsid) {
    $caText = Get-Content $caPath -Raw
    $crtText = Get-Content $crtPath -Raw
    $keyText = Get-Content $keyPath -Raw
    $headerPath = Join-Path $PSScriptRoot "..\firmware\pole3_gateway_hub\aws_iot_config.h"

    $content = @"
#pragma once
#include <pgmspace.h>

#define WIFI_SSID     "$WifiSsid"
#define WIFI_PASSWORD "$WifiPassword"

#define AWS_IOT_ENDPOINT     "$endpoint"
#define AWS_IOT_PORT         8883
#define AWS_IOT_CLIENT_ID    "$ThingName"
#define AWS_IOT_TOPIC_PREFIX "niriksha/poles"

static const char AWS_CERT_CA[] PROGMEM = R"EOF(
$caText)EOF";

static const char AWS_CERT_CRT[] PROGMEM = R"EOF(
$crtText)EOF";

static const char AWS_CERT_PRIVATE[] PROGMEM = R"EOF(
$keyText)EOF";
"@
    Set-Content -Path $headerPath -Value $content -Encoding UTF8
    Write-Host "Updated $headerPath"
}

Write-Host ""
Write-Host "Add/verify these in backend/.env:"
Write-Host "MQTT_BROKER_HOST=$endpoint"
Write-Host "MQTT_BROKER_PORT=8883"
Write-Host "MQTT_CA_CERT=$caPath"
Write-Host "MQTT_CLIENT_CERT=$crtPath"
Write-Host "MQTT_CLIENT_KEY=$keyPath"
