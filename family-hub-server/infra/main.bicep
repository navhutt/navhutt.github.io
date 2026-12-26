// Everything the private Family Hub server needs, in one resource group. Deleting the group removes it all.
targetScope = 'resourceGroup'

@description('Region for every resource.')
param location string = resourceGroup().location

@description('The web address becomes https://<appName>.azurewebsites.net, so it must be unused worldwide.')
@minLength(3)
@maxLength(40)
param appName string

@description('free costs nothing but sleeps when idle and has a daily limit. basic is always on and is billed by the hour.')
@allowed(['free', 'basic'])
param plan string = 'free'

@description('Family Google addresses that may sign in, separated by commas.')
param members string

param googleClientId string

@secure()
param googleClientSecret string

@description('Protects sign-in and the saved Google Calendar permission. Keep the same value between deployments.')
@secure()
@minLength(32)
param hubSecret string

@description('Addresses that receive the budget emails.')
@minLength(1)
param alertEmails string[]

@description('Monthly budget for this resource group, in the currency of the subscription. It sends emails and does not stop spending.')
@minValue(1)
param monthlyBudget int = 20

@description('First month of the budget. Azure does not accept a month in the past for a new budget.')
param budgetStart string = utcNow('yyyy-MM-01')

var tags = { app: 'family-hub' }
var blobDataContributor = subscriptionResourceId('Microsoft.Authorization/roleDefinitions', 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'hub${uniqueString(resourceGroup().id)}'
  location: location
  tags: tags
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    accessTier: 'Hot'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'
    properties: {
      // Earlier versions of the household record are the backup.
      isVersioningEnabled: true
      deleteRetentionPolicy: { enabled: true, days: 30 }
      containerDeleteRetentionPolicy: { enabled: true, days: 30 }
    }

    resource household 'containers' = {
      name: 'household'
    }
  }

  resource cleanup 'managementPolicies' = {
    name: 'default'
    dependsOn: [blobs]
    properties: {
      policy: {
        rules: [
          {
            name: 'remove-old-versions'
            enabled: true
            type: 'Lifecycle'
            definition: {
              filters: { blobTypes: ['blockBlob'] }
              actions: { version: { delete: { daysAfterCreationGreaterThan: 30 } } }
            }
          }
        ]
      }
    }
  }
}

resource hosting 'Microsoft.Web/serverfarms@2023-12-01' = {
  name: '${appName}-plan'
  location: location
  tags: tags
  kind: 'linux'
  sku: plan == 'free' ? { name: 'F1', tier: 'Free' } : { name: 'B1', tier: 'Basic' }
  properties: { reserved: true }
}

resource app 'Microsoft.Web/sites@2023-12-01' = {
  name: appName
  location: location
  tags: tags
  kind: 'app,linux'
  identity: { type: 'SystemAssigned' }
  properties: {
    serverFarmId: hosting.id
    httpsOnly: true
    siteConfig: {
      linuxFxVersion: 'NODE|24-lts'
      appCommandLine: 'node family-hub-server/main.mjs'
      alwaysOn: plan != 'free'
      ftpsState: 'Disabled'
      minTlsVersion: '1.2'
      http20Enabled: true
    }
  }

  resource settings 'config' = {
    name: 'appsettings'
    // The server cannot start until it may read the household record.
    dependsOn: [access]
    properties: {
      HUB_ORIGIN: 'https://${app.properties.defaultHostName}'
      HUB_MEMBERS: members
      HUB_SECRET: hubSecret
      HUB_BLOB_URL: '${storage.properties.primaryEndpoints.blob}household/household.json'
      GOOGLE_CLIENT_ID: googleClientId
      GOOGLE_CLIENT_SECRET: googleClientSecret
      SCM_DO_BUILD_DURING_DEPLOYMENT: 'false'
    }
  }

  // Password-based publishing stays off. Deployments use the owner's Azure sign-in.
  resource ftp 'basicPublishingCredentialsPolicies' = {
    name: 'ftp'
    properties: { allow: false }
  }

  resource scm 'basicPublishingCredentialsPolicies' = {
    name: 'scm'
    properties: { allow: false }
  }
}

resource access 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(storage.id, app.id, blobDataContributor)
  scope: storage::blobs::household
  properties: {
    principalId: app.identity.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: blobDataContributor
  }
}

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = {
  name: 'family-hub-monthly'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStart }
    notifications: {
      halfSpent: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 50
        thresholdType: 'Actual'
        contactEmails: alertEmails
      }
      allSpent: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Actual'
        contactEmails: alertEmails
      }
      likelyOver: {
        enabled: true
        operator: 'GreaterThan'
        threshold: 100
        thresholdType: 'Forecasted'
        contactEmails: alertEmails
      }
    }
  }
}

output address string = 'https://${app.properties.defaultHostName}'
