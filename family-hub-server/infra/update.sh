#!/usr/bin/env bash
# Puts the current code on a Family Hub server that already exists. Asks nothing and changes no settings, plan or budget.
# Run it in Azure Cloud Shell. Another app name can be given: update.sh <app name>. For the first setup, use deploy.sh.
set -euo pipefail

cd "$(dirname "$0")/../.."
app=${1:-nava-family-hub}
[[ $app =~ ^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$ ]] || { echo "That is not an app name."; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

echo "Looking for $app…"
subscription='' group=''
while IFS=$'\t' read -r id name; do
  [[ -n $id ]] || continue
  echo "  checking \"$name\""
  group=$(az webapp list --subscription "$id" --query "[?name=='$app'].resourceGroup | [0]" -o tsv </dev/null || true)
  if [[ -n $group ]]; then subscription=$id; break; fi
done < <(az account list --query "[?state=='Enabled'].[id, name]" -o tsv)

if [[ -z $subscription ]]; then
  echo
  echo "Not found, and nothing was changed. You are signed in as: $(az account show --query user.name -o tsv)"
  echo "Your hub belongs to another Azure account or directory. Sign in to that one with:  az login --use-device-code"
  echo "Then run this again."
  exit 1
fi

echo "Found it in \"$name\". Uploading…"
zip -qr "$work/app.zip" family-hub family-hub-server smart-home -x '*/.data/*' '*/test/*' '*/infra/*'
az webapp deploy --subscription "$subscription" --resource-group "$group" --name "$app" --type zip --src-path "$work/app.zip" --output none

echo "Waiting for the server to start…"
for _ in {1..30}; do
  if [[ $(curl -s -m 10 "https://$app.azurewebsites.net/healthz" || true) == ok ]]; then
    echo "Ready: https://$app.azurewebsites.net"
    exit 0
  fi
  sleep 10
done
echo "It has not answered yet. See the log with: az webapp log tail --subscription $subscription --resource-group $group --name $app"
exit 1
