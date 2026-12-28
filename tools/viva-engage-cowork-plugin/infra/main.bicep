// Azure Container Apps deployment for the Viva Engage MCP server.
// az deployment group create -g <rg> -f infra/main.bicep -p infra/main.parameters.example.json
targetScope = 'resourceGroup'

@description('Base name for resources.')
param name string = 'viva-engage-mcp'

param location string = resourceGroup().location

@description('Container image, e.g. myregistry.azurecr.io/viva-engage-mcp:1.0.0')
param image string

@description('Optional ACR login server (uses admin-less managed identity pull if set).')
param acrServer string = ''

@description('Optional user-assigned managed identity resource ID with AcrPull on acrServer (avoids the system-identity chicken-and-egg on first deploy).')
param acrPullIdentityId string = ''

@description('Entra app (client) ID of the MCP server app registration.')
param entraClientId string

@secure()
@description('Client secret of the Entra app (used for the OBO exchange).')
param entraClientSecret string

@description('Comma-separated tenant IDs allowed to call the server. Empty = any tenant.')
param allowedTenantIds string = ''

@description('Expose write tools (create_conversation, reply_in_thread, upload_attachment, add_message_reaction).')
param enableWriteTools bool = false

param minReplicas int = 1
param maxReplicas int = 5

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: '${name}-logs'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource env 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: '${name}-env'
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

resource app 'Microsoft.App/containerApps@2024-03-01' = {
  name: name
  location: location
  identity: empty(acrPullIdentityId) ? { type: 'SystemAssigned' } : {
    type: 'SystemAssigned,UserAssigned'
    userAssignedIdentities: { '${acrPullIdentityId}': {} }
  }
  properties: {
    managedEnvironmentId: env.id
    configuration: {
      ingress: {
        external: true
        targetPort: 3000
        transport: 'http'
        allowInsecure: false
      }
      secrets: [
        { name: 'entra-client-secret', value: entraClientSecret }
      ]
      registries: empty(acrServer) ? [] : [
        { server: acrServer, identity: empty(acrPullIdentityId) ? 'system' : acrPullIdentityId }
      ]
    }
    template: {
      containers: [
        {
          name: 'mcp'
          image: image
          resources: { cpu: json('0.5'), memory: '1Gi' }
          env: [
            { name: 'PORT', value: '3000' }
            { name: 'ENTRA_CLIENT_ID', value: entraClientId }
            { name: 'ENTRA_CLIENT_SECRET', secretRef: 'entra-client-secret' }
            { name: 'ENTRA_ALLOWED_TENANT_IDS', value: allowedTenantIds }
            { name: 'ENABLE_WRITE_TOOLS', value: string(enableWriteTools) }
            { name: 'PUBLIC_BASE_URL', value: 'https://${name}.${env.properties.defaultDomain}' }
          ]
          probes: [
            { type: 'Liveness', httpGet: { path: '/healthz', port: 3000 } }
            { type: 'Readiness', httpGet: { path: '/healthz', port: 3000 } }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
        rules: [
          { name: 'http', http: { metadata: { concurrentRequests: '50' } } }
        ]
      }
    }
  }
}

@description('Use this as MCP_SERVER_URL when building the plugin package.')
output mcpServerUrl string = 'https://${app.properties.configuration.ingress.fqdn}/mcp'
output principalId string = app.identity.principalId
