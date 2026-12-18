# AWS integration plan

Status: **proposal, not built.** Date: 13 December 2026.
Scope: move NIRIKSHA onto AWS with no public entry point, many sensor networks, MFA user management, phone-call alerting and a Bedrock assistant that never sees site data.

The UML diagrams are in [docs/uml/](uml/) as SVG and PNG files. They were drawn on this machine and never sent to an outside rendering service, because the site is confidential. To change a diagram, edit `generate_uml.py`, then run `python docs/uml/generate_uml.py docs/uml`. To refresh the PNGs, also run `node docs/uml/render_png.cjs frontend/node_modules/playwright docs/uml docs/uml`, using absolute paths. The Mermaid sketches further down show the same views in text form.

| UML diagram | File |
| :--- | :--- |
| Deployment (whole system on AWS) | ![](uml/01-deployment.svg) |
| Use cases (roles, MFA, calls, assistant) | ![](uml/02-use-cases.svg) |
| Class model (users, call list, calls, alerts, audit) | ![](uml/03-class-model.svg) |
| State machine (critical alert and call escalation) | ![](uml/04-alert-state-machine.svg) |
| Sequence: telemetry ingestion and load balancing | ![](uml/05-seq-telemetry-ingest.svg) |
| Sequence: sign-in with MFA | ![](uml/06-seq-login-mfa.svg) |
| Sequence: critical alert to phone calls | ![](uml/07-seq-alert-calls.svg) |
| Sequence: Bedrock assistant with placeholders | ![](uml/08-seq-bedrock-assistant.svg) |
| Components (backend modules and services) | ![](uml/09-components.svg) |

---

## 1. Design rules

1. **Nothing is public.** No public load balancer, no public bucket, no CloudFront distribution and no public IP on any task. People reach the site only through AWS Client VPN. Pole gateways reach AWS only through AWS IoT Core with a certificate for each device.
2. **Encrypt everything with keys we hold.** Customer-managed KMS keys for Aurora, S3, Kinesis, SQS, Secrets Manager, CloudWatch Logs and EBS. TLS 1.2+ on every connection, including the one inside the VPC from the ALB to the tasks.
3. **Least privilege.** One IAM role for each service. AWS calls stay inside the VPC through interface endpoints (Bedrock, Secrets Manager, KMS, ECR, Logs, STS, IoT data, Kinesis, SQS, SMS Voice). The NAT gateway only allows outbound traffic to listed destinations (Network Firewall domain list).
4. **Bedrock sees only placeholders.** Tools run inside our VPC. Their results are replaced with placeholder IDs before they reach the model, and the IDs are turned back into real values after the answer comes back (section 6).
5. **The rules in AGENTS.md still hold:** one active stream, streams kept separate, no simulator, a unified schema, one voltage rule for every pole, and Kalman/EWMA/CUSUM/IsolationForest/fusion. Values that are specific to the site come from the database or Secrets Manager.

---

## 2. Deployment diagram (whole system)

```mermaid
flowchart TB
    subgraph SITE["Field site (many mesh networks)"]
        direction LR
        N1["ESP32 relay nodes"] -.->|painlessMesh| GW1["Gateway A<br/>MQTT over TLS"]
        N2["ESP32 relay nodes"] -.->|painlessMesh| GW2["Gateway B<br/>USB serial"]
        GW2 -->|USB| EB["Edge bridge PC<br/>IoT Greengrass v2<br/>serial-forwarder component"]
    end

    subgraph USERS["Operators"]
        LAP["Laptop / phone<br/>Client VPN app + browser"]
        PH["Phones of users and<br/>extra call contacts"]
    end

    subgraph AWS["AWS account: niriksha-prod (one Region)"]
        IOT["AWS IoT Core<br/>X.509 per gateway, IoT policy per thing<br/>Rule: SELECT * WHERE stream = active"]
        KDS["Kinesis Data Streams<br/>partition key = node uid<br/>KMS encrypted, on-demand"]

        subgraph VPC["VPC 10.20.0.0/16 (3 AZs)"]
            subgraph PRIV_APP["Private app subnets"]
                CVPN["Client VPN endpoint<br/>mutual TLS + SAML (IAM Identity Center)"]
                ALB["Internal ALB (HTTPS)<br/>WAF web ACL<br/>Cognito auth action"]
                API["ECS Fargate: api<br/>FastAPI REST + WebSocket<br/>autoscaled 2..N"]
                ING["Lambda: ingest-worker<br/>Kinesis event source<br/>Kalman, EWMA/CUSUM, IForest, fusion"]
                CALL["Lambda: call-dispatcher"]
                AI["ECS Fargate: ai-gateway<br/>placeholder swap + Bedrock Converse"]
                FC["ECS scheduled task<br/>XGBoost forecast retrain"]
            end
            subgraph PRIV_DATA["Isolated data subnets (no route to internet)"]
                AUR[("Aurora PostgreSQL<br/>Serverless v2, Multi-AZ<br/>via RDS Proxy, IAM auth")]
                VK[("ElastiCache Valkey<br/>filter state + pub/sub<br/>TLS + AUTH")]
            end
            VPCE["Interface endpoints<br/>bedrock-runtime, kinesis, sqs,<br/>sms-voice, secretsmanager, kms,<br/>ecr, logs, iot-data, s3 (gateway)"]
        end

        S3W[("S3: web bundle<br/>private, reached through VPC endpoint")]
        S3A[("S3: raw archive + audit logs<br/>Object Lock, KMS")]
        COG["Cognito user pool<br/>no self sign-up, MFA required"]
        SQS["SQS FIFO: critical-alerts"]
        EUM["End User Messaging<br/>SMS & Voice v2 (SendVoiceMessage)"]
        BR["Amazon Bedrock<br/>Claude + Guardrails"]
        SEC["CloudTrail, GuardDuty, Security Hub,<br/>Config, Macie, VPC Flow Logs, AWS Backup"]
    end

    GW1 -->|"MQTT 8883 mTLS"| IOT
    EB -->|"MQTT 8883 mTLS"| IOT
    IOT --> KDS --> ING
    ING -->|"batched executemany"| AUR
    ING <-->|"per-node state"| VK
    ING -->|"publish packets"| VK
    VK -->|"subscribe"| API
    ING -->|"critical alert"| SQS --> CALL --> EUM -->|"voice call"| PH
    CALL --> AUR
    LAP -->|"OpenVPN TLS"| CVPN --> ALB
    ALB --> API
    ALB -->|"/ static"| S3W
    ALB -. "OIDC" .-> COG
    API --> AUR
    API --> AI --> VPCE --> BR
    KDS -. "Firehose" .-> S3A
    FC --> AUR
```

### Network detail

```mermaid
flowchart LR
    subgraph VPC["VPC (3 AZs)"]
        subgraph PUB["Public subnets: NAT only, nothing listens"]
            NAT["NAT GW"] --- NFW["Network Firewall<br/>egress allow list only<br/>(package mirrors at build time)"]
        end
        subgraph APP["Private app subnets"]
            ALB["Internal ALB<br/>SG: 443 from Client VPN SG only"]
            ECS["ECS tasks<br/>SG: 8000 from ALB SG only"]
            LMB["Lambdas<br/>SG: egress to data SG + endpoints"]
        end
        subgraph DATA["Isolated data subnets"]
            RDS["RDS Proxy / Aurora<br/>SG: 5432 from ECS + Lambda SGs"]
            CACHE["Valkey<br/>SG: 6379 from ECS + Lambda SGs"]
        end
        R53["Route 53 private hosted zone<br/>niriksha.internal → internal ALB"]
    end
    VPN["Client VPN<br/>split tunnel: only 10.20.0.0/16"] --> ALB
```

Map tiles (OpenStreetMap, Esri, OpenTopoMap) still load straight from the browser over the user's own internet connection. The VPN uses a split tunnel, so the tile requests never pass through the VPC. AGENTS.md rule 1 allows this.

---

## 3. Sensor load and balancing

The pipeline keeps state for each node (Kalman, EWMA, CUSUM, tilt debounce). For that reason, balancing has to keep the packets of one node in order. Spreading them freely across workers would break the filters.

| Layer | How it scales | How order for each node is kept |
| :--- | :--- | :--- |
| IoT Core | Managed, millions of connections | One topic per gateway: `niriksha/{stream}/{network_id}/telemetry` |
| Kinesis Data Streams (on-demand) | Shards split automatically as load grows | Partition key = node `uid`, so one node always maps to one shard |
| Lambda event source | One concurrent batch per shard (raise ParallelizationFactor up to 10) | Lambda keeps order for each partition key even when parallelised |
| Filter state | Stored in Valkey under `state:{stream}:{uid}` | Workers hold no state, so any worker can take over a shard |
| DB writes | Each Kinesis batch becomes one `executemany` transaction through RDS Proxy | Batching window 0 s plus batch size caps latency near the current 250-300 ms |
| WebSocket fan-out | API tasks scale on connection count; Valkey pub/sub feeds every task | Browser keeps the 50-100 point sliding window (unchanged) |

Stream isolation: the IoT rule tags each record with `stream`. The worker drops any record whose stream is not the active one (`/api/stream` value stored in Aurora and cached in Valkey). A stream switch clears all `state:{old_stream}:*` keys. `test_stream_isolation.py` keeps running against the worker.

The serial stream in the cloud: a USB gateway cannot connect to AWS directly. A small Greengrass v2 component on the site PC reads the port, using the existing fault-tolerant `serial_manager` logic, and publishes the raw lines to `niriksha/serial/...`. Normalisation still happens in the cloud, so both streams go through one code path.

---

## 4. Telemetry data flow (sequence)

```mermaid
sequenceDiagram
    autonumber
    participant N as ESP32 node
    participant G as Gateway / edge bridge
    participant I as IoT Core
    participant K as Kinesis
    participant W as ingest-worker (Lambda)
    participant V as Valkey
    participant D as Aurora (RDS Proxy)
    participant Q as SQS critical-alerts
    participant A as api (ECS)
    participant B as Browser

    N->>G: painlessMesh JSON
    G->>I: MQTT publish (mTLS, QoS 1)
    I->>K: IoT rule, partition key = uid
    K->>W: ordered batch per shard
    W->>V: GET active stream, GET state:{stream}:{uid}
    alt record stream != active
        W-->>W: drop
    else active
        W->>W: normalise → Kalman → EWMA/CUSUM → IForest → fusion → hazards
        W->>V: SET new filter state
        W->>D: executemany telemetry rows (one transaction)
        W->>V: PUBLISH packets:{stream}
        opt voltage > 5 V or tilt critical (new alert)
            W->>D: INSERT alert (OPEN)
            W->>Q: SendMessage (group = alert id, dedup = alert id)
        end
    end
    V-->>A: packet
    A-->>B: WebSocket frame (rAF throttled in UI)
```

---

## 5. User management and MFA

**Service:** Amazon Cognito user pool, Essentials tier (Plus tier if threat protection is wanted). Admins create users; self sign-up is off. MFA is **required**.

**Constraint found in the Cognito docs:** a passkey can only be the *first* factor. Cognito cannot ask for "password, then passkey". The sign-in therefore offers three methods:

| Second factor picked by the user | How it is built | Native? |
| :--- | :--- | :--- |
| OTP from an authenticator app (TOTP) | Cognito TOTP MFA | Yes |
| OTP by SMS or email | Cognito SMS / email MFA | Yes |
| Biometric (Windows Hello, Touch ID, Face ID, Android) | Password via SRP, then a `CUSTOM_CHALLENGE` that checks a WebAuthn assertion. Built with Cognito Define/Create/Verify Auth Challenge Lambda triggers and the `webauthn` (py_webauthn) library, with credentials stored in Aurora | Custom (about 3 small Lambdas) |

**Simpler alternative (decision needed):** let the biometric option be a Cognito passkey with user verification required (`WebAuthnMfaSettings.Enabled`). Cognito counts that as MFA on its own (the device you hold plus your biometric), with no password. It needs no custom code but does not literally match "credential + biometric".

**Roles (Cognito groups → checked in FastAPI on every route):**

| Group | Can |
| :--- | :--- |
| `admin` | Manage users, call list, streams, database/MQTT settings, delete data |
| `operator` | Acknowledge, assign and resolve alerts; use the assistant |
| `viewer` | Read-only dashboards |

Every change made by an admin or operator is written to an `audit_log` table, and the table is also streamed to S3 with Object Lock.

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant VPN as Client VPN
    participant ALB as Internal ALB
    participant C as Cognito (managed login)
    participant L as Auth-challenge Lambdas
    participant API as api (FastAPI)

    U->>VPN: connect (device certificate + SSO)
    U->>ALB: GET https://niriksha.internal
    ALB->>C: redirect (OIDC code + PKCE)
    U->>C: username + password (SRP)
    C-->>U: choose 2nd factor
    alt TOTP / SMS / email OTP
        U->>C: 6-digit code
    else Biometric (WebAuthn)
        C->>L: CreateAuthChallenge → WebAuthn options
        U->>U: platform authenticator (fingerprint / face)
        U->>C: signed assertion
        C->>L: VerifyAuthChallenge (py_webauthn)
    end
    C-->>ALB: tokens
    ALB->>API: request + x-amzn-oidc-data (signed JWT)
    API->>API: verify ALB signature, map groups → role
```

Session lifetime: 8 h for the ID/access token and 12 h for the refresh token. Revoke tokens when a user is disabled. Lock the account after 5 failed tries (Cognito default behaviour, plus threat protection on the Plus tier).

---

## 6. Bedrock assistant ("can reach everything, knows nothing")

The existing tool-calling design in `backend/app/ai/` (Ollama provider, `AssistantToolbox`) stays. Bedrock becomes a second provider behind the same interface, and Ollama and the rule-based fallback remain.

**How it works:** the model only ever sees placeholder IDs and numbers. It never sees names, addresses, coordinates, people, phone numbers, network IDs or free text from the database.

1. Before a request goes to Bedrock, a **placeholder vault** (one for each request, kept in memory and never stored) replaces every sensitive value: `Pole 14 "Market Road"` → `NODE_7`, the operator name → `PERSON_2`, coordinates removed, timestamps made relative ("-4 min").
2. The model calls tools (`get_node_status(NODE_7)`, `list_open_alerts()`, ...). The ai-gateway turns the placeholders back into real values, runs the tool inside the VPC against Aurora, and replaces the values in the *result* with placeholders again before returning it.
3. When the final answer comes back, the gateway turns the placeholders back into real names for the user's browser only.
4. Defence in depth:
   - Bedrock Guardrails with sensitive-information filters set to BLOCK/ANONYMIZE (names, addresses, phone numbers, plus custom regexes for node and network IDs) catch anything the placeholder vault missed.
   - Calls go through the `bedrock-runtime` VPC endpoint, with an endpoint policy that limits them to the one allowed model ARN.
   - Model invocation logging is **off**. Bedrock does not use prompts or completions to train models.
   - An IAM condition `bedrock:GuardrailIdentifier` makes the guardrail mandatory on every call.
5. Write actions (acknowledge, assign) keep the current confirm-before-change flow.
6. `save_chat_to_markdown` writes chats to local disk today. In the cloud it writes to the KMS-encrypted audit bucket instead, or not at all, depending on the setting.

```mermaid
sequenceDiagram
    autonumber
    actor U as Operator
    participant API as api
    participant G as ai-gateway (placeholder vault)
    participant BR as Bedrock (Claude + Guardrail)
    participant DB as Aurora

    U->>API: "Why is Market Road pole alarming?"
    API->>G: prompt + user role
    G->>G: replace values: Market Road pole → NODE_7
    G->>BR: Converse(prompt with placeholders, tool specs)
    BR-->>G: toolUse get_node_status(NODE_7)
    G->>DB: query uid for NODE_7 (real value restored)
    DB-->>G: voltage 7.8 V, water 41 cm, tilt ok
    G->>G: replace values in result
    G->>BR: toolResult {node: NODE_7, voltage: 7.8, ...}
    BR-->>G: "NODE_7 reads 7.8 V (> 5 V) with water present…"
    G->>G: restore real names: NODE_7 → Pole 14 Market Road
    G-->>API: answer
    API-->>U: answer
```

---

## 7. Phone-call alerting

**Who is called:** every active Cognito user with a verified `phone_number`, plus every enabled entry in the new **extra call list** that admins manage on a new Settings → Call list page (name, E.164 number, which networks it covers, enabled). To add an extra number, an admin enters it, the system sends a confirmation call or SMS with a code, and the number is active once the code is entered. This stops typos and stops people being added without their knowledge.

**How:** AWS End User Messaging SMS & Voice v2 `SendVoiceMessage` (text-to-speech through Polly) from a dedicated origination number in a phone pool. Calls go out in parallel, and the dispatcher repeats them every 2 min, up to N rounds, until someone acknowledges in the dashboard. Each call and its delivery event (from the configuration set → SNS → Lambda) is stored in `call_attempts`.

**What is said:** short and contains nothing sensitive: *"NIRIKSHA critical alert. Pole 14, voltage hazard. Open the dashboard to acknowledge."* The wording is a template set by admins.

**Upgrade path (decision needed):** to let people acknowledge by pressing 1 on the call, use Amazon Connect `StartOutboundVoiceContact` with a contact flow that calls back the `/api/alerts/{id}/ack` route through a Lambda. This costs more and takes more setup.

**Country check (blocker):** voice origination needs a registered number in the destination country. Confirm which countries the users' numbers are in before choosing the Region.

```mermaid
stateDiagram-v2
    [*] --> OPEN: critical hazard (voltage > 5 V / tilt)
    OPEN --> CALLING: SQS → call-dispatcher
    CALLING --> CALLING: round n failed / no ack, wait 2 min (n < max)
    CALLING --> ESCALATED: max rounds reached → call admins again + SMS
    CALLING --> ACKNOWLEDGED: user acks in dashboard (or keypad 1 with Connect)
    ESCALATED --> ACKNOWLEDGED
    ACKNOWLEDGED --> ASSIGNED: assign
    ASSIGNED --> TRACKING
    TRACKING --> RESOLVED: resolve
    RESOLVED --> [*]
    note right of OPEN: a silent pole never clears a critical alert (AGENTS.md rule 11)
```

---

## 8. New data model

```mermaid
classDiagram
    class app_user {
        uuid id
        text cognito_sub
        text display_name
        text role  "admin|operator|viewer"
        text phone_e164  "encrypted"
        bool call_enabled
        timestamptz created_at
    }
    class webauthn_credential {
        bytea credential_id
        uuid user_id
        bytea public_key
        int sign_count
        text transports
    }
    class call_contact {
        uuid id
        text label
        text phone_e164  "encrypted"
        text[] network_ids
        bool verified
        bool enabled
        uuid added_by
    }
    class call_attempt {
        uuid id
        bigint alert_id
        text target_kind  "user|contact"
        uuid target_id
        int round
        text message_id
        text status  "QUEUED|RINGING|ANSWERED|FAILED|NO_ANSWER"
        timestamptz at
    }
    class alert {
        bigint id
        text stream
        uuid node_uid
        text status
        uuid acknowledged_by
    }
    class audit_log {
        bigint id
        uuid actor
        text action
        jsonb before
        jsonb after
        timestamptz at
    }
    app_user "1" --> "*" webauthn_credential
    app_user "1" --> "*" call_contact : added
    alert "1" --> "*" call_attempt
    app_user "1" --> "*" audit_log
```

Phone numbers are encrypted at the column level with `pgcrypto` and a data key from KMS (envelope encryption). Only the call dispatcher and the admin routes can decrypt them.

---

## 9. Component view (backend modules)

```mermaid
flowchart LR
    subgraph backend/app
        protocols["protocols/<br/>+ kinesis_consumer.py (Lambda handler)<br/>normalizer (unchanged)"]
        analytics["analytics/<br/>state store → Valkey adapter"]
        core["core/<br/>config: env or Secrets Manager<br/>hazards (unchanged)"]
        db["db/<br/>RDS Proxy IAM token<br/>+ users, call_contacts, audit repos"]
        auth["auth/ (new)<br/>ALB JWT verify, role guards"]
        notify["notify/ (new)<br/>call dispatcher, templates"]
        ai["ai/<br/>+ bedrock.py, redaction.py"]
        routers["routers/<br/>+ users.py, call_contacts.py"]
    end
    subgraph frontend/src
        views["views/ + Users, Call list pages"]
        hooks["hooks/ (WebSocket via same origin)"]
    end
    routers --> auth
    routers --> db
    protocols --> analytics --> core
    protocols --> db
    protocols --> notify
    ai --> db
    views --> routers
```

---

## 10. Security controls checklist

- **Identity:** IAM Identity Center for AWS console access (MFA required). No IAM users. Root account locked with a hardware MFA key. SCPs block leaving the Region and turning off CloudTrail or GuardDuty.
- **Detection:** CloudTrail organisation trail (log file validation, S3 Object Lock), GuardDuty (including RDS, Lambda and runtime monitoring), Security Hub with the Foundational Security Best Practices and CIS standards, AWS Config, VPC Flow Logs, Macie on the buckets, Inspector on ECR images and Lambdas.
- **Edge:** WAF on the internal ALB (AWS managed core and known-bad-inputs rules, plus a rate limit for each IP). Client VPN authorisation rules allow the Cognito/SSO `operators` group only. Connection logs go to CloudWatch.
- **Devices:** one IoT thing and certificate per gateway. The IoT policy only lets a gateway publish to its own topic (`${iot:Connection.Thing.ThingName}`). AWS IoT Device Defender audits the setup and detects unusual device behaviour. Certificates are revoked through the dashboard.
- **Secrets:** Secrets Manager with rotation for Aurora, Valkey AUTH and the Client VPN CA. Locally, `.env` / python-dotenv keeps working; in the cloud, values come from the ECS task definition `secrets`.
- **Backups and DR:** AWS Backup (Aurora 35-day point-in-time recovery plus daily snapshots, copied to a second Region with a different KMS key). Aurora deletion protection is on.
- **Open findings from PROJECT_AUDIT §6 fixed along the way:** auth on everything, CORS limited to the single internal origin, and the settings route no longer writes `.env`.

---

## 11. Infrastructure as code and CI/CD

- AWS CDK in **Python** (`infra/`, same language as the backend), with one stack per layer: `network`, `security`, `data`, `ingest`, `app`, `auth`, `notify`, `ai`, `observability`. Run `cdk-nag` (AwsSolutions pack) at synth time.
- GitHub Actions uses OIDC to assume a deploy role, so no long-lived keys. Steps: existing lint/tests, then build the images, push them to ECR (scan on push), `cdk diff`, manual approval, `cdk deploy`. The web bundle is synced to the private S3 bucket.
- Separate `dev` and `prod` accounts under AWS Organizations.

---

## 12. Delivery phases

| Phase | Work | Exit check |
| :--- | :--- | :--- |
| 0 | Decisions in section 13; AWS Organizations, Identity Center, budgets | Accounts exist, SCPs on |
| 1 | `infra/` network + security + data stacks; Aurora schema migration | Aurora reachable only from the VPN |
| 2 | Auth: Cognito, ALB auth, `auth/` module, role guards, Users page, audit log | Every route returns 401 without a token; MFA required for every user |
| 3 | Ingest: IoT Core things, Kinesis, Lambda worker, Valkey state, Greengrass serial bridge | Stream isolation tests pass; replay at 10× current load with no reordering for any node |
| 4 | Real-time: Valkey pub/sub → WebSocket, frontend uses the same origin | Live dashboard through the VPN |
| 5 | Calling: call list page, number verification, dispatcher, SQS, End User Messaging | Test alert rings every enabled number; stops once acknowledged |
| 6 | Bedrock: `bedrock.py`, `redaction.py`, guardrail, VPC endpoint | Redaction tests: no names, coordinates or phone numbers in any captured Bedrock request |
| 7 | Hardening: WAF, GuardDuty, Security Hub score, backups, DR restore drill, penetration test | No critical Security Hub findings; restore tested |

---

## 13. Decisions needed before building

1. **Biometric factor:** custom "password + WebAuthn" challenge (matches the request exactly, about 3 Lambdas) or a native Cognito passkey with user verification (no password, no custom code)?
2. **Acknowledge on the call:** a voice message only (End User Messaging) or press 1 to acknowledge (Amazon Connect)?
3. **Region and phone countries:** which countries are the users' and contacts' phone numbers in? Should data stay in one country (data residency)?
4. **VPN:** AWS Client VPN (recommended) or AWS Verified Access (zero-trust, works without a VPN client)?
5. **Ingest worker:** Lambda (recommended: scales with shards, no servers to run) or a long-running ECS consumer (lower latency per packet, more to run)?
