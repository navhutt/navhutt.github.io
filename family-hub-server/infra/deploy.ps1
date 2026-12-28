# Sets up or updates the private Family Hub server from Windows PowerShell 5.1 or later.
# Needs the Azure CLI and Git. It asks for what it needs, shows what will change, and creates nothing until you type "yes".
# Same steps as deploy.sh, which is for Azure Cloud Shell. Keep the two in step.
param(
  [Parameter(Mandatory = $true)][string]$Subscription,
  [string]$Group = 'family-hub',
  [string]$App,
  [string]$Location = 'westus3',
  [ValidateSet('free', 'basic')][string]$Plan = 'free',
  [string]$Members,
  [string]$AlertEmail,
  [ValidateRange(1, 100000)][int]$Budget = 20
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Invoke-Az {
  $output = & az @args
  if ($LASTEXITCODE -ne 0) { throw "Azure refused this step: az $($args[0]) $($args[1]) $($args[2])" }
  ($output | Out-String).Trim()
}

function Read-Answer([string]$Question, [string]$Default) {
  $hint = if ($Default) { " [$Default]" } else { '' }
  do {
    $answer = (Read-Host "$Question$hint").Trim()
    if (-not $answer) { $answer = $Default }
  } until ($answer)
  $answer
}

function Split-Addresses([string]$List) {
  $addresses = @($List.Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
  foreach ($address in $addresses) {
    if ($address -notmatch '^[^\s@]+@[^\s@]+\.[^\s@]+$') { throw "This does not look like an email address: $address" }
  }
  if (-not $addresses) { throw 'At least one email address is needed.' }
  $addresses
}

function New-Secret {
  $bytes = New-Object byte[] 48
  $random = [Security.Cryptography.RandomNumberGenerator]::Create()
  try { $random.GetBytes($bytes) } finally { $random.Dispose() }
  [Convert]::ToBase64String($bytes)
}

$repository = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path

# Every command names the subscription, so changing the default one elsewhere cannot redirect this script.
$account = Invoke-Az account show --subscription $Subscription --output json | ConvertFrom-Json
Write-Host "Subscription: $($account.name)"
Write-Host "Signed in as: $($account.user.name)"
Write-Host ''

if (-not $App) { $App = Read-Answer 'App name (part of the public web address)' 'nava-family-hub' }
if ($App -cnotmatch '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$') { throw 'The app name needs 3 to 40 lowercase letters, digits and dashes.' }

# On an update, keep the saved settings, so nobody has to sign in or reconnect the calendar again.
$saved = @{}
$budgetStart = ''
$groupExists = (Invoke-Az group exists --subscription $Subscription --name $Group) -eq 'true'
if ($groupExists) {
  $Location = (Invoke-Az group show --subscription $Subscription --name $Group --output json | ConvertFrom-Json).location
  $apps = Invoke-Az webapp list --subscription $Subscription --resource-group $Group --output json | ConvertFrom-Json
  if (@($apps | ForEach-Object { $_.name }) -contains $App) {
    $settings = Invoke-Az webapp config appsettings list --subscription $Subscription --resource-group $Group --name $App --output json | ConvertFrom-Json
    $settings | ForEach-Object { $saved[$_.name] = $_.value }
  }
  # A budget cannot move its first month once it exists.
  $budgets = Invoke-Az consumption budget list --subscription $Subscription --resource-group $Group --output json | ConvertFrom-Json
  $current = $budgets | Where-Object { $_.name -eq 'family-hub-monthly' }
  if ($current) { $budgetStart = ([datetime]$current.timePeriod.startDate).ToUniversalTime().ToString('yyyy-MM-01') }
}

if (-not $Members) { $Members = Read-Answer 'Family Google addresses that may sign in, separated by commas' $saved['HUB_MEMBERS'] }
$Members = @(Split-Addresses $Members) -join ','
if (-not $AlertEmail) { $AlertEmail = Read-Answer 'Emails for budget alerts, separated by commas' $account.user.name }
$alertEmails = @(Split-Addresses $AlertEmail)

$hubSecret = if ($saved['HUB_SECRET']) { $saved['HUB_SECRET'] } else { New-Secret }
$clientId = $saved['GOOGLE_CLIENT_ID']
$clientSecret = $saved['GOOGLE_CLIENT_SECRET']
if (-not $clientId -or -not $clientSecret) {
  Write-Host ''
  Write-Host 'In Google Cloud (https://console.cloud.google.com/auth/clients), create a "Web application" client with this'
  Write-Host 'authorized redirect URI, and leave the JavaScript origins empty:'
  Write-Host ''
  Write-Host "  https://$App.azurewebsites.net/auth/callback"
  Write-Host ''
  $clientId = Read-Answer 'Client ID' ''
  $hidden = Read-Host 'Client secret (hidden while you paste)' -AsSecureString
  $clientSecret = (New-Object Management.Automation.PSCredential 'google', $hidden).GetNetworkCredential().Password.Trim()
  if (-not $clientSecret) { throw 'The client secret is needed.' }
}

Write-Host ''
Write-Host 'About to set up:'
Write-Host "  - a web app at https://$App.azurewebsites.net on the $Plan plan"
Write-Host '  - storage for the household record, with 30 days of earlier versions'
Write-Host "  - budget emails to $($alertEmails -join ', ') at 50% and 100% of $Budget a month"
Write-Host "  in resource group ""$Group"" ($Location), subscription ""$($account.name)"""
if ((Read-Host 'Type "yes" to go ahead') -cne 'yes') {
  Write-Host 'Stopped. Nothing was changed.'
  return
}

$work = Join-Path ([IO.Path]::GetTempPath()) "family-hub-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $work | Out-Null
try {
  $values = @{
    location = $Location; appName = $App; plan = $Plan; members = $Members; alertEmails = $alertEmails
    monthlyBudget = $Budget; hubSecret = $hubSecret; googleClientId = $clientId; googleClientSecret = $clientSecret
  }
  if ($budgetStart) { $values.budgetStart = $budgetStart }
  $parameters = @{}
  foreach ($name in $values.Keys) { $parameters[$name] = @{ value = $values[$name] } }
  $document = @{
    '$schema' = 'https://schema.management.azure.com/schemas/2019-04-01/deploymentParameters.json#'
    contentVersion = '1.0.0.0'
    parameters = $parameters
  }
  # Secrets go through a file in the person's own temporary folder, not the command line. It is deleted below.
  $parameterFile = Join-Path $work 'parameters.json'
  [IO.File]::WriteAllText($parameterFile, ($document | ConvertTo-Json -Depth 5))

  # Git writes the forward slashes that Linux needs. Compress-Archive in Windows PowerShell does not.
  $package = Join-Path $work 'app.zip'
  & git -c core.autocrlf=false -c core.eol=lf -C $repository archive --format=zip "--output=$package" HEAD family-hub family-hub-server smart-home road-trip
  if ($LASTEXITCODE -ne 0) { throw 'Git could not package the app.' }

  Write-Host 'Creating the Azure resources. This takes a few minutes.'
  if (-not $groupExists) { Invoke-Az group create --subscription $Subscription --name $Group --location $Location --output none | Out-Null }
  $template = Join-Path $PSScriptRoot 'main.bicep'
  Invoke-Az deployment group create --subscription $Subscription --resource-group $Group --name family-hub --template-file $template --parameters "@$parameterFile" --output none | Out-Null
  Remove-Item -LiteralPath $parameterFile

  Write-Host 'Uploading the app.'
  Invoke-Az webapp deploy --subscription $Subscription --resource-group $Group --name $App --type zip --src-path $package --output none | Out-Null
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force
}

Write-Host 'Waiting for the server to start.'
foreach ($attempt in 1..30) {
  try {
    if ((Invoke-WebRequest "https://$App.azurewebsites.net/healthz" -UseBasicParsing -TimeoutSec 10).Content -eq 'ok') {
      Write-Host "Ready: https://$App.azurewebsites.net"
      return
    }
  } catch {
    # Not answering yet.
  }
  Start-Sleep -Seconds 10
}
throw "It has not answered yet. See the log with: az webapp log tail --subscription ""$Subscription"" --resource-group $Group --name $App"
