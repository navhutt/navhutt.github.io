#!/usr/bin/env bash
# Sets up or updates the private Family Hub server. Run it in Azure Cloud Shell (https://shell.azure.com).
# It asks for what it needs, shows what will change, and creates nothing until you type "yes".
set -euo pipefail

cd "$(dirname "$0")/../.."
umask 077
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

ask() { # ask VARIABLE "Question" "default"
  local answer
  read -rp "$2${3:+ [$3]}: " answer
  answer=${answer:-${3:-}}
  [[ -n $answer ]] || { echo "This one is needed."; ask "$@"; return; }
  printf -v "$1" '%s' "$answer"
}

echo "Subscription: $(az account show --query name -o tsv)"
echo "Signed in as: $(az account show --query user.name -o tsv)"
echo "If that is not your personal subscription, press Ctrl+C and run: az account set --subscription \"<name>\""
echo

ask group "Resource group" "family-hub"
ask app "App name (part of the web address, lowercase letters, digits and dashes)"
[[ $app =~ ^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$ ]] || { echo "Use 3 to 40 lowercase letters, digits and dashes."; exit 1; }

# On an update, keep the saved settings, so nobody has to sign in or reconnect the calendar again.
saved='[]'
location=westus3
if [[ $(az group exists --name "$group") == true ]]; then
  location=$(az group show --name "$group" --query location -o tsv)
  if [[ -n $(az webapp list --resource-group "$group" --query "[?name=='$app'].name" -o tsv) ]]; then
    saved=$(az webapp config appsettings list --resource-group "$group" --name "$app" -o json)
  fi
else
  ask location "Region" "$location"
fi
setting() { jq -r --arg name "$1" '.[] | select(.name == $name) | .value' <<<"$saved"; }

ask plan "Plan: free, or basic (always on, billed hourly)" "free"
ask members "Family Google addresses that may sign in, separated by commas" "$(setting HUB_MEMBERS)"
ask emails "Emails for budget alerts, separated by commas" "$(az account show --query user.name -o tsv)"
ask budget "Monthly budget for alerts" "20"

secret=$(setting HUB_SECRET)
[[ -n $secret ]] || secret=$(openssl rand -base64 48 | tr -d '\n')
client_id=$(setting GOOGLE_CLIENT_ID)
client_secret=$(setting GOOGLE_CLIENT_SECRET)
if [[ -z $client_id || -z $client_secret ]]; then
  cat <<TEXT

In Google Cloud (https://console.cloud.google.com/auth/clients), create a "Web application" client with this
authorized redirect URI, and leave the JavaScript origins empty:

  https://$app.azurewebsites.net/auth/callback

TEXT
  ask client_id "Client ID"
  read -rsp "Client secret (hidden while you paste): " client_secret
  echo
  [[ -n $client_secret ]] || { echo "The client secret is needed."; exit 1; }
fi

# Secrets go through a private file, so they do not appear in the shell history or the process list.
export location app plan members emails budget secret client_id client_secret
jq -n '{
  "$schema": "https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#",
  contentVersion: "1.0.0.0",
  parameters: ({
    location: env.location, appName: env.app, plan: env.plan, members: env.members, alertEmails: (env.emails | split(",") | map(gsub("^\\s+|\\s+$"; "")) | map(select(. != ""))),
    monthlyBudget: (env.budget | tonumber), hubSecret: env.secret,
    googleClientId: env.client_id, googleClientSecret: env.client_secret
  } | map_values({value: .}))
}' >"$work/parameters.json"

# A budget cannot move its first month once it exists.
start=$(az consumption budget list --resource-group "$group" --query "[?name=='family-hub-monthly'].timePeriod.startDate" -o tsv 2>/dev/null || true)
if [[ -n $start ]]; then
  jq --arg start "${start:0:10}" '.parameters.budgetStart = {value: $start}' "$work/parameters.json" >"$work/next.json"
  mv "$work/next.json" "$work/parameters.json"
fi

echo
echo "About to set up:"
echo "  - a web app at https://$app.azurewebsites.net on the $plan plan"
echo "  - storage for the household record, with 30 days of earlier versions"
echo "  - budget emails to $emails at 50% and 100% of $budget a month"
echo "  in resource group \"$group\" ($location)"
read -rp 'Type "yes" to go ahead: ' answer
[[ $answer == yes ]] || { echo "Stopped. Nothing was changed."; exit 0; }

az group create --name "$group" --location "$location" --output none
az deployment group create --resource-group "$group" --name family-hub \
  --template-file family-hub-server/infra/main.bicep --parameters "@$work/parameters.json" --output none

zip -qr "$work/app.zip" family-hub family-hub-server smart-home road-trip -x '*/.data/*' '*/test/*' '*/infra/*'
az webapp deploy --resource-group "$group" --name "$app" --type zip --src-path "$work/app.zip" --output none

echo "Waiting for the server to start…"
for _ in {1..30}; do
  if [[ $(curl -s -m 10 "https://$app.azurewebsites.net/healthz" || true) == ok ]]; then
    echo "Ready: https://$app.azurewebsites.net"
    exit 0
  fi
  sleep 10
done
echo "It has not answered yet. See the log with: az webapp log tail --resource-group $group --name $app"
exit 1
