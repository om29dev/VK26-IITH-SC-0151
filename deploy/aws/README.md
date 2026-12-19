# AWS deployment (Lightsail + CloudFront)

Low-cost production layout for NIRIKSHA:

```text
Browser --HTTPS/WSS--> CloudFront (*.cloudfront.net, TLS, IPv4/IPv6)
                           |
                           | HTTP :80 + X-Origin-Verify secret header
                           v
                 Lightsail micro_3_1 (1 GB RAM + 2 GB swap, ap-south-1)
                   docker compose -f docker-compose.aws.yml
                     - edge    : nginx (static frontend, /api and /ws proxy, security headers)
                     - backend : FastAPI + FloodCast model
                     - db      : PostgreSQL 16 (private Docker network, volume pg_data)
```

Cognito user pool `niriksha-users` (`ap-south-1_s0oVSIOkc`) supplies sign-in;
the user pool client is `4mdg5lv7l15spsafnn44kkafb9`. No Bedrock model or
guardrail is configured, so the assistant uses its built-in rule-based replies
at no model cost. MQTT/Redis are disabled on this single-node deployment; the
dashboard runs live over WebSocket and stores history in PostgreSQL.

## Live endpoint

- https://dg475a0g2dl8p.cloudfront.net
- CloudFront distribution: `EPGK4QL2V1IPO`
- Lightsail instance: `niriksha-prod` (static IP `16.4.107.231`, name `niriksha-prod-ip`)

## Monthly cost (ap-south-1)

| Service | Configuration | Approx. cost |
| :--- | :--- | :--- |
| Lightsail | `micro_3_1` (1 GB RAM, 2 vCPU, 40 GB SSD, 1 TB transfer, static IPv4) | $7.00 |
| CloudFront | Default certificate, low traffic (1 TB / 10 M requests free tier) | ~$0.00 |
| Cognito | Essentials user pool, < 10,000 MAU free tier | ~$0.00 |
| **Total** | | **~$7 / month** |

## Files

- `docker-compose.aws.yml` – deployed stack (root of the repository)
- `deploy/aws/nginx.conf.template` – nginx origin config; envsubst fills `ORIGIN_VERIFY_SECRET`
- `deploy/aws/user-data.sh` – Lightsail first-boot bootstrap (swap + Docker)

Secrets are kept only in the server's `/opt/niriksha/.env` (mode 600) and in the
git-ignored local `secrets/` folder. Never commit them.

## Redeploying an update

Build the frontend locally (same-origin API, so no `VITE_API_URL`), upload the
bundle, and rebuild the backend image on the instance:

```powershell
Push-Location frontend; npm run build; Pop-Location
$bundle = Join-Path $env:TEMP 'niriksha-app.tar.gz'
tar -czf $bundle --exclude='__pycache__' --exclude='*.pyc' `
  docker-compose.aws.yml deploy/aws/nginx.conf.template `
  backend/Dockerfile backend/requirements.txt backend/app backend/models frontend/dist
$ssh = @('-i','secrets\lightsail-key.pem','-o','StrictHostKeyChecking=no','-o','UserKnownHostsFile=/dev/null')
scp @ssh $bundle ubuntu@16.4.107.231:/tmp/niriksha-app.tar.gz
ssh @ssh ubuntu@16.4.107.231 'cd /opt/niriksha && tar -xzf /tmp/niriksha-app.tar.gz && rm -f /tmp/niriksha-app.tar.gz && sudo docker compose -f docker-compose.aws.yml up -d --build'
```

If `deploy/aws/nginx.conf.template` changed, recreate the edge container:
`sudo docker compose -f /opt/niriksha/docker-compose.aws.yml up -d --force-recreate edge`.

## Verification checklist

```powershell
$cf = 'https://dg475a0g2dl8p.cloudfront.net'
curl.exe -sS -o NUL -w "%{http_code}`n" "$cf/"                 # 200
curl.exe -sS "$cf/api/health"                                   # database_connected:true
curl.exe -sS -o NUL -w "%{http_code}`n" "$cf/api/nodes"        # 401 without a session
curl.exe -sS -o NUL -w "%{http_code}`n" --max-time 15 http://16.4.107.231/  # 403 direct origin
```

The live verification performed after deployment covered: HTTPS 200 with valid
CloudFront certificate, HTTP-to-HTTPS 301 redirect, HSTS and CSP headers,
security headers on API responses, `/api/health` with PostgreSQL connected,
unauthenticated API returning 401, origin returning 403 when accessed directly,
Cognito registration (`POST /api/auth/register` -> 202), admin-confirmed login
returning a `Secure; HttpOnly; SameSite=lax` session cookie, authenticated API
endpoints returning 200, WebSocket `wss://.../ws` returning
`CONNECTION_ESTABLISHED`, and a headless browser sign-in rendering the full
dashboard with a live WebSocket connection and no failed requests. The test
account was removed afterwards.

### TLS note

The default `*.cloudfront.net` certificate works with CloudFront's own
`TLSv1` security policy, so TLS 1.2/1.3 work, but CloudFront also accepts older
TLS 1.0/1.1 clients on the default certificate. Enforcing TLS 1.2+ requires an
alternate domain name and an ACM certificate in `us-east-1` (custom domain +
hosted zone would add roughly $1/month and still fit the budget).
