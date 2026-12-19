#!/bin/bash
# Lightsail Ubuntu 24.04 first-boot bootstrap: swap, Docker Engine and compose plugin.
set -eux

if [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  echo '/swapfile none swap sw,pri=10 0 0' >> /etc/fstab
fi

cat <<'EOF' > /etc/sysctl.d/99-niriksha.conf
vm.swappiness=20
vm.vfs_cache_pressure=50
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
apt-get install -y ca-certificates curl gnupg
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
usermod -aG docker ubuntu

mkdir -p /opt/niriksha
chown -R ubuntu:ubuntu /opt/niriksha
touch /var/lib/niriksha-bootstrap-done
