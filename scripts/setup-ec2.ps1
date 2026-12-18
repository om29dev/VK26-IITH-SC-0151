<#
.SYNOPSIS
    Provisions a 2GB RAM t3.small EC2 instance in ap-south-1, syncs secrets to AWS Secrets Manager,
    and deploys the full NIRIKSHA Docker Compose stack (PostgreSQL, Redis, FastAPI, Nginx).
.DESCRIPTION
    - Never prints or commits secret values.
    - Stores merged environment variables and IoT certs in AWS Secrets Manager.
    - Creates a least-privilege IAM Instance Profile for Bedrock, Secrets Manager, and SSM.
    - Enforces IMDSv2 (HttpPutResponseHopLimit=2 for Docker) and Standard T3 CPU credits.
    - Keeps PostgreSQL (5432) and Redis (6379) private on 127.0.0.1 (accessible via SSH tunnel).
#>
param(
    [string]$Region = "ap-south-1",
    [string]$InstanceType = "t3.micro",
    [string]$InstanceName = "niriksha-prod",
    [string]$SecretPrefix = "niriksha/prod",
    [string]$KeyName = "niriksha-ec2-key",
    [switch]$SkipBuild,
    [switch]$SkipDeploy
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot
$SecretsDir = Join-Path $RootDir "secrets"
$SecretsEnvPath = Join-Path $SecretsDir ".env"
$RootEnvPath = Join-Path $RootDir ".env"

function Read-EnvMap([string]$Path) {
    $map = [ordered]@{}
    if (-not (Test-Path $Path)) { return $map }
    Get-Content $Path | ForEach-Object {
        $line = $_.Trim()
        if (-not $line -or $line.StartsWith("#")) { return }
        $idx = $line.IndexOf("=")
        if ($idx -le 0) { return }
        $k = $line.Substring(0, $idx).Trim()
        $v = $line.Substring($idx + 1).Trim()
        if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
            $v = $v.Substring(1, $v.Length - 2)
        }
        $map[$k] = $v
    }
    return $map
}

function Write-EnvMap([string]$Path, [System.Collections.Specialized.OrderedDictionary]$Map) {
    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($k in $Map.Keys) {
        $lines.Add("$k=$($Map[$k])")
    }
    $parent = Split-Path -Parent $Path
    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    Set-Content -Path $Path -Value $lines -Encoding UTF8
}

function Test-AwsCmd([scriptblock]$Cmd) {
    $prev = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $Cmd 2>&1 | Out-Null
        return ($LASTEXITCODE -eq 0)
    } finally {
        $ErrorActionPreference = $prev
    }
}

function Upsert-Secret([string]$Name, [string]$SecretString, [string]$Reg) {
    $exists = Test-AwsCmd { aws secretsmanager describe-secret --secret-id $Name --region $Reg }
    $tmp = [System.IO.Path]::GetTempFileName()
    try {
        [System.IO.File]::WriteAllText($tmp, $SecretString, [System.Text.UTF8Encoding]::new($false))
        if ($exists) {
            aws secretsmanager put-secret-value --secret-id $Name --secret-string "file://$tmp" --region $Reg | Out-Null
        } else {
            aws secretsmanager create-secret --name $Name --secret-string "file://$tmp" --region $Reg | Out-Null
        }
        if ($LASTEXITCODE -ne 0) { throw "Failed to store secret $Name" }
    } finally {
        if (Test-Path $tmp) { Remove-Item $tmp -Force }
    }
}

Write-Host "[1/6] Verifying AWS session..." -ForegroundColor Cyan
$identityJson = aws sts get-caller-identity --output json 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Error "AWS CLI not authenticated. Run 'aws login' and retry."
    exit 1
}
$accountId = ($identityJson | ConvertFrom-Json).Account
Write-Host "Authenticated to AWS Account $accountId in $Region." -ForegroundColor Green

Write-Host "[2/6] Ensuring IAM role and instance profile..." -ForegroundColor Cyan
$roleName = "niriksha-ec2-role"
$profileName = "niriksha-ec2-profile"

$trustPolicy = @{
    Version = "2012-10-17"
    Statement = @(
        @{
            Effect = "Allow"
            Principal = @{ Service = "ec2.amazonaws.com" }
            Action = "sts:AssumeRole"
        }
    )
} | ConvertTo-Json -Depth 5 -Compress

$roleExists = Test-AwsCmd { aws iam get-role --role-name $roleName }

if (-not $roleExists) {
    $tmpTrust = [System.IO.Path]::GetTempFileName()
    try {
        [System.IO.File]::WriteAllText($tmpTrust, $trustPolicy, [System.Text.UTF8Encoding]::new($false))
        aws iam create-role --role-name $roleName --assume-role-policy-document "file://$tmpTrust" | Out-Null
    } finally {
        if (Test-Path $tmpTrust) { Remove-Item $tmpTrust -Force }
    }
}

aws iam attach-role-policy --role-name $roleName --policy-arn "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore" | Out-Null

$inlinePolicy = @{
    Version = "2012-10-17"
    Statement = @(
        @{
            Effect = "Allow"
            Action = @("secretsmanager:GetSecretValue", "secretsmanager:DescribeSecret")
            Resource = "arn:aws:secretsmanager:${Region}:${accountId}:secret:${SecretPrefix}/*"
        },
        @{
            Effect = "Allow"
            Action = @("bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream", "bedrock:ApplyGuardrail")
            Resource = "*"
        },
        @{
            Effect = "Allow"
            Action = @("kms:Decrypt", "kms:GenerateDataKey")
            Resource = "*"
        }
    )
} | ConvertTo-Json -Depth 5 -Compress

$tmpInline = [System.IO.Path]::GetTempFileName()
try {
    [System.IO.File]::WriteAllText($tmpInline, $inlinePolicy, [System.Text.UTF8Encoding]::new($false))
    aws iam put-role-policy --role-name $roleName --policy-name "niriksha-ec2-app-policy" --policy-document "file://$tmpInline" | Out-Null
} finally {
    if (Test-Path $tmpInline) { Remove-Item $tmpInline -Force }
}

if (-not (Test-AwsCmd { aws iam get-instance-profile --instance-profile-name $profileName })) {
    aws iam create-instance-profile --instance-profile-name $profileName | Out-Null
    aws iam add-role-to-instance-profile --instance-profile-name $profileName --role-name $roleName | Out-Null
    Start-Sleep -Seconds 10
}

Write-Host "[3/6] Ensuring VPC Security Group and SSH key pair..." -ForegroundColor Cyan
$vpcId = (aws ec2 describe-vpcs --filters "Name=isDefault,Values=true" --region $Region --query "Vpcs[0].VpcId" --output text).Trim()
if (-not $vpcId -or $vpcId -eq "None") {
    $vpcId = (aws ec2 describe-vpcs --region $Region --query "Vpcs[0].VpcId" --output text).Trim()
}
if (-not $vpcId -or $vpcId -eq "None") {
    throw "No VPC found in $Region."
}
$subnetId = (aws ec2 describe-subnets --filters "Name=vpc-id,Values=$vpcId" --region $Region --query "Subnets[?MapPublicIpOnLaunch==``true``]|[0].SubnetId" --output text).Trim()
if (-not $subnetId -or $subnetId -eq "None") {
    $subnetId = (aws ec2 describe-subnets --filters "Name=vpc-id,Values=$vpcId" --region $Region --query "Subnets[0].SubnetId" --output text).Trim()
}
if (-not $subnetId -or $subnetId -eq "None") {
    throw "No subnet found in VPC $vpcId."
}

$sgName = "niriksha-ec2-sg"
$sgId = (aws ec2 describe-security-groups --filters "Name=group-name,Values=$sgName" "Name=vpc-id,Values=$vpcId" --region $Region --query "SecurityGroups[0].GroupId" --output text).Trim()
if (-not $sgId -or $sgId -eq "None") {
    $sgId = (aws ec2 create-security-group --group-name $sgName --description "NIRIKSHA EC2 web (80) and operator SSH (22)" --vpc-id $vpcId --region $Region --query "GroupId" --output text).Trim()
}

# Open HTTP port 80 for dashboard
Test-AwsCmd { aws ec2 authorize-security-group-ingress --group-id $sgId --protocol tcp --port 80 --cidr "0.0.0.0/0" --region $Region } | Out-Null

# Open SSH port 22 only to operator's current public IP
$myIp = (Invoke-RestMethod -Uri "https://checkip.amazonaws.com" -TimeoutSec 10).Trim()
if ($myIp -match '^\d+\.\d+\.\d+\.\d+$') {
    Test-AwsCmd { aws ec2 authorize-security-group-ingress --group-id $sgId --protocol tcp --port 22 --cidr "$myIp/32" --region $Region } | Out-Null
    Write-Host "Security group $sgId allows HTTP (80) and SSH (22 from $myIp/32). Postgres/Redis remain private." -ForegroundColor Green
}

$keyFile = Join-Path $SecretsDir "$KeyName.pem"
if (-not (Test-AwsCmd { aws ec2 describe-key-pairs --key-names $KeyName --region $Region })) {
    if (-not (Test-Path $SecretsDir)) { New-Item -ItemType Directory -Path $SecretsDir -Force | Out-Null }
    if (Test-Path $keyFile) {
        icacls $keyFile /grant "${env:USERNAME}:F" | Out-Null
        Remove-Item $keyFile -Force
    }
    ssh-keygen -t ed25519 -f $keyFile -N '""' -q
    icacls $keyFile /inheritance:r /grant:r "${env:USERNAME}:R" | Out-Null
    $pubBytes = [System.IO.File]::ReadAllBytes("$keyFile.pub")
    $pubB64 = [Convert]::ToBase64String($pubBytes)
    aws ec2 import-key-pair --key-name $KeyName --public-key-material $pubB64 --region $Region | Out-Null
    Write-Host "Created EC2 key pair and saved privately to secrets\$KeyName.pem." -ForegroundColor Green
}

Write-Host "[4/6] Checking/launching $InstanceType EC2 instance..." -ForegroundColor Cyan
$instanceId = (aws ec2 describe-instances --filters "Name=tag:Name,Values=$InstanceName" "Name=instance-state-name,Values=pending,running,stopping,stopped" --region $Region --query "Reservations[0].Instances[0].InstanceId" --output text).Trim()

if (-not $instanceId -or $instanceId -eq "None") {
    $amiId = (aws ssm get-parameter --name "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id" --region $Region --query "Parameter.Value" --output text).Trim()

    $userData = @"
#!/bin/bash
set -euo pipefail
fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
chmod 600 /swapfile
mkswap /swapfile
swapon /swapfile
echo '/swapfile none swap sw,pri=10 0 0' >> /etc/fstab

cat <<'EOF' > /etc/sysctl.d/99-niriksha-oom.conf
vm.swappiness=20
vm.vfs_cache_pressure=50
vm.oom_kill_allocating_task=1
vm.panic_on_oom=0
EOF
sysctl --system

mkdir -p /etc/systemd/journald.conf.d
cat <<'EOF' > /etc/systemd/journald.conf.d/size.conf
[Journal]
SystemMaxUse=100M
EOF
systemctl restart systemd-journald || true

apt-get update -y
apt-get install -y ca-certificates curl jq unzip zram-tools
echo -e "ALGO=lz4\nPERCENT=25\nPRIORITY=100" > /etc/default/zramswap
systemctl enable --now zramswap || true
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=`$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu `$(. /etc/os-release && echo "`$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
usermod -aG docker ubuntu

curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-x86_64.zip" -o /tmp/awscliv2.zip
unzip -q /tmp/awscliv2.zip -d /tmp
/tmp/aws/install
rm -rf /tmp/aws /tmp/awscliv2.zip

mkdir -p /opt/niriksha/secrets/certs
chown -R ubuntu:ubuntu /opt/niriksha
"@
    $tmpUd = [System.IO.Path]::GetTempFileName()
    try {
        [System.IO.File]::WriteAllText($tmpUd, $userData.Replace("`r`n", "`n"), [System.Text.UTF8Encoding]::new($false))
        $instanceId = (aws ec2 run-instances `
            --image-id $amiId `
            --instance-type $InstanceType `
            --key-name $KeyName `
            --subnet-id $subnetId `
            --associate-public-ip-address `
            --security-group-ids $sgId `
            --iam-instance-profile "Name=$profileName" `
            --credit-specification "CpuCredits=standard" `
            --metadata-options "HttpTokens=required,HttpPutResponseHopLimit=2,HttpEndpoint=enabled" `
            --block-device-mappings "DeviceName=/dev/sda1,Ebs={VolumeSize=20,VolumeType=gp3,Encrypted=true}" `
            --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$InstanceName}]" `
            --user-data "file://$tmpUd" `
            --region $Region `
            --query "Instances[0].InstanceId" `
            --output text).Trim()
    } finally {
        if (Test-Path $tmpUd) { Remove-Item $tmpUd -Force }
    }
    Write-Host "Launched EC2 instance $instanceId ($InstanceType). Waiting for running state..." -ForegroundColor Yellow
}

aws ec2 wait instance-running --instance-ids $instanceId --region $Region
$publicIp = (aws ec2 describe-instances --instance-ids $instanceId --region $Region --query "Reservations[0].Instances[0].PublicIpAddress" --output text).Trim()
$dashboardUrl = "http://$publicIp"
Write-Host "EC2 instance $instanceId is running at $dashboardUrl" -ForegroundColor Green

Write-Host "[5/6] Syncing secrets and endpoint links to AWS Secrets Manager (no values printed)..." -ForegroundColor Cyan
$envMap = Read-EnvMap $RootEnvPath
$secMap = Read-EnvMap $SecretsEnvPath
foreach ($k in $secMap.Keys) {
    if ($secMap[$k]) { $envMap[$k] = $secMap[$k] }
}

# Fill EC2 / Docker links without exposing secrets
$envMap["AWS_REGION"] = $Region
$envMap["AI_PROVIDER"] = "bedrock"
$envMap["REDIS_ENABLED"] = "true"
$envMap["REDIS_URL"] = "redis://redis:6379/0"
$envMap["CORS_ORIGINS"] = "$dashboardUrl,http://localhost:5173,http://127.0.0.1:5173"
$envMap["CORS_ALLOW_LOCALHOST"] = "false"
$envMap["WEBAUTHN_RP_ID"] = $publicIp
$envMap["WEBAUTHN_ORIGIN"] = $dashboardUrl
$envMap["EC2_INSTANCE_ID"] = $instanceId
$envMap["EC2_PUBLIC_IP"] = $publicIp
$envMap["EC2_DASHBOARD_URL"] = $dashboardUrl
$envMap["EC2_SECRET_NAME"] = "$SecretPrefix/env"

# Update local secrets/.env with the new EC2 links
Write-EnvMap $SecretsEnvPath $envMap

# Point local Vite dev server to the EC2 backend (gitignored via *.local)
Set-Content -Path (Join-Path $RootDir "frontend\.env.local") -Value "VITE_API_URL=$dashboardUrl" -Encoding UTF8

# Upload merged .env to Secrets Manager
$envText = ($envMap.Keys | ForEach-Object { "$_=$($envMap[$_])" }) -join "`n"
Upsert-Secret "$SecretPrefix/env" $envText $Region

# Upload IoT certs if present
$certsDir = Join-Path $SecretsDir "certs"
if (Test-Path $certsDir) {
    $certBundle = @{}
    Get-ChildItem -Path $certsDir -File | ForEach-Object {
        $certBundle[$_.Name] = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($_.FullName))
    }
    if ($certBundle.Count -gt 0) {
        Upsert-Secret "$SecretPrefix/iot-certs" ($certBundle | ConvertTo-Json -Compress) $Region
    }
}
Write-Host "Secrets and links synced to Secrets Manager ($SecretPrefix/env)." -ForegroundColor Green

if ($SkipDeploy) {
    Write-Host "[6/6] Skipping deploy (-SkipDeploy)." -ForegroundColor Yellow
    exit 0
}

Write-Host "[6/6] Building frontend and deploying stack to EC2..." -ForegroundColor Cyan
if (-not $SkipBuild) {
    Push-Location (Join-Path $RootDir "frontend")
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "Frontend build failed." }
    } finally {
        Pop-Location
    }
}

$bundlePath = Join-Path $env:TEMP "niriksha-deploy.tar.gz"
if (Test-Path $bundlePath) { Remove-Item $bundlePath -Force }
Push-Location $RootDir
try {
    tar -czf $bundlePath `
        --exclude=".git" `
        --exclude="node_modules" `
        --exclude=".venv" `
        --exclude="secrets" `
        --exclude=".env" `
        --exclude="backend/.env" `
        --exclude="backend/data/ai_logs/*.md" `
        --exclude="backend/data/floodcast" `
        --exclude="*_flash" `
        docker-compose.yml nginx backend frontend/dist
    if ($LASTEXITCODE -ne 0) { throw "Failed to create deployment archive." }
} finally {
    Pop-Location
}

Write-Host "Waiting for SSH / cloud-init readiness on $publicIp..." -ForegroundColor Yellow
$sshOpts = @("-i", $keyFile, "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "ConnectTimeout=10")
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
    if (Test-AwsCmd { ssh @sshOpts "ubuntu@$publicIp" "command -v docker >/dev/null && command -v aws >/dev/null" }) { $ready = $true; break }
    Start-Sleep -Seconds 10
}
if (-not $ready) {
    throw "Timed out waiting for EC2 cloud-init / Docker installation."
}

scp @sshOpts $bundlePath "ubuntu@${publicIp}:/tmp/niriksha-deploy.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "SCP upload failed." }
Remove-Item $bundlePath -Force

$remoteCmd = @"
set -euo pipefail
mkdir -p /opt/niriksha/secrets/certs
tar -xzf /tmp/niriksha-deploy.tar.gz -C /opt/niriksha
rm -f /tmp/niriksha-deploy.tar.gz

aws secretsmanager get-secret-value --secret-id $SecretPrefix/env --region $Region --query SecretString --output text > /opt/niriksha/.env
chmod 600 /opt/niriksha/.env

if aws secretsmanager get-secret-value --secret-id $SecretPrefix/iot-certs --region $Region --query SecretString --output text > /tmp/iot-certs.json 2>/dev/null; then
  python3 -c "import json,base64,pathlib; d=json.load(open('/tmp/iot-certs.json')); [pathlib.Path('/opt/niriksha/secrets/certs/'+k).write_bytes(base64.b64decode(v)) for k,v in d.items()]"
  chmod 600 /opt/niriksha/secrets/certs/*
  rm -f /tmp/iot-certs.json
fi

cd /opt/niriksha
docker compose build
docker compose up -d
"@
$remoteCmdUnix = $remoteCmd.Replace("`r`n", "`n")
$remoteCmdUnix | ssh @sshOpts "ubuntu@$publicIp" "tr -d '\r' | bash -s"
if ($LASTEXITCODE -ne 0) { throw "Remote Docker Compose deployment failed." }

Write-Host "`nDeployment complete! Dashboard URL: $dashboardUrl" -ForegroundColor Green
Write-Host "SSH Tunnel for local Postgres/Redis access:" -ForegroundColor Gray
Write-Host "  ssh -i `"$keyFile`" -N -L 5432:127.0.0.1:5432 -L 6379:127.0.0.1:6379 ubuntu@$publicIp" -ForegroundColor Gray
