[CmdletBinding()]
param(
  [string]$VpsHost = "139.99.155.137",
  [string]$SshUser = "ubuntu",
  [string]$IdentityFile = "$HOME\.ssh\ovh_build_together",
  [string]$ControlDomain = "build.yathuarul.xyz",
  [string]$LiveDomain = "live.yathuarul.xyz",
  [string]$AppEnvFile = ""
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
if (-not $AppEnvFile) {
  $AppEnvFile = Join-Path $projectRoot ".env"
}

foreach ($value in @($VpsHost, $SshUser, $ControlDomain, $LiveDomain)) {
  if ($value -notmatch '^[a-zA-Z0-9.-]+$') {
    throw "Deployment values may contain only letters, numbers, dots, and hyphens."
  }
}
if (-not (Test-Path -LiteralPath $IdentityFile -PathType Leaf)) {
  throw "SSH identity file not found: $IdentityFile"
}
if (-not (Test-Path -LiteralPath $AppEnvFile -PathType Leaf)) {
  throw "Application environment file not found: $AppEnvFile"
}

$temporaryDirectory = Join-Path ([System.IO.Path]::GetTempPath()) "build-together-deploy"
$archive = Join-Path $temporaryDirectory "release.tar.gz"
New-Item -ItemType Directory -Force -Path $temporaryDirectory | Out-Null

try {
  & git -C $projectRoot archive --format=tar.gz --output=$archive HEAD
  if ($LASTEXITCODE -ne 0) {
    throw "Could not package the current Git commit."
  }

  $remote = "${SshUser}@${VpsHost}"
  & ssh -i $IdentityFile -o BatchMode=yes $remote `
    "umask 077; : > /home/$SshUser/.build-together-app.env"
  if ($LASTEXITCODE -ne 0) {
    throw "Could not prepare the secure environment upload."
  }

  & scp -i $IdentityFile $archive "${remote}:/home/$SshUser/build-together-release.tar.gz"
  if ($LASTEXITCODE -ne 0) {
    throw "Could not upload the application archive."
  }
  & scp -i $IdentityFile $AppEnvFile "${remote}:/home/$SshUser/.build-together-app.env"
  if ($LASTEXITCODE -ne 0) {
    throw "Could not upload the application environment."
  }

  $remoteScript = @'
set -euo pipefail

vps_ip="$1"
control_domain="$2"
live_domain="$3"
ssh_user="$4"
archive="/home/${ssh_user}/build-together-release.tar.gz"
uploaded_env="/home/${ssh_user}/.build-together-app.env"
app_root="/opt/build-a-website-together"
runtime_root="/srv/build-a-website-together/runtime"
configuration_root="/etc/build-a-website-together"
release="${app_root}/releases/$(date -u +%Y%m%d%H%M%S)"

sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  ca-certificates \
  curl \
  docker.io \
  docker-compose-v2 \
  ufw
sudo systemctl enable --now docker

sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable

sudo mkdir -p "${app_root}/releases" "${runtime_root}" "${configuration_root}" "${release}"
sudo chown -R 1000:1000 "${runtime_root}"
sudo tar -xzf "${archive}" --no-same-owner -C "${release}"
sudo ln -sfn "${release}" "${app_root}/current"
sudo install -o root -g root -m 600 "${uploaded_env}" "${configuration_root}/app.env"

docker_gid="$(stat -c '%g' /var/run/docker.sock)"
sudo tee "${configuration_root}/compose.env" >/dev/null <<EOF
HOST_RUNTIME_DIR=${runtime_root}
APP_ENV_FILE=${configuration_root}/app.env
DOCKER_GID=${docker_gid}
CONTROL_DOMAIN=${control_domain}
LIVE_DOMAIN=${live_domain}
VPS_IP=${vps_ip}
EOF
sudo chmod 600 "${configuration_root}/compose.env"

sudo docker pull node:22-bookworm-slim
sudo docker compose \
  --env-file "${configuration_root}/compose.env" \
  -f "${app_root}/current/deploy/compose.yaml" \
  up -d --build --remove-orphans

ready=0
for attempt in $(seq 1 30); do
  if curl --fail --silent --show-error \
    --header "Host: ${vps_ip}" \
    "http://127.0.0.1/health" >/dev/null; then
    ready=1
    break
  fi
  sleep 2
done
if [ "${ready}" -ne 1 ]; then
  sudo docker compose \
    --env-file "${configuration_root}/compose.env" \
    -f "${app_root}/current/deploy/compose.yaml" \
    ps
  sudo docker compose \
    --env-file "${configuration_root}/compose.env" \
    -f "${app_root}/current/deploy/compose.yaml" \
    logs --tail 100
  exit 1
fi

sudo find "${app_root}/releases" -mindepth 1 -maxdepth 1 -type d \
  -printf '%T@ %p\n' | sort -nr | awk 'NR > 5 { print $2 }' | xargs -r sudo rm -rf
sudo docker image prune -f >/dev/null
rm -f "${archive}" "${uploaded_env}"

echo "Deployment is healthy."
'@

  $invocation = "bash -s -- '$VpsHost' '$ControlDomain' '$LiveDomain' '$SshUser'"
  $remoteScript | & ssh -i $IdentityFile -o BatchMode=yes $remote $invocation
  if ($LASTEXITCODE -ne 0) {
    throw "The VPS deployment did not become healthy."
  }

  Write-Host "Control plane: https://$ControlDomain"
  Write-Host "Generated site: https://$LiveDomain"
} finally {
  Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue
}
