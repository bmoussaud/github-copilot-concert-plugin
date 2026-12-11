param environmentName string
param location string
@minLength(13)
param resourceToken string
param tags object
@secure()
param setlistApiKey string
@secure()
param sessionSecret string
param spotifyClientId string
param setlistDailyBudget int
param setlistSessionHourly int
param setlistSessionDaily int
param setlistIpDaily int
param spotifySearchPerMinute int
@description('Image deployed by azd (SERVICE_WEB_IMAGE_NAME); empty before the first deploy.')
param webImageName string
@secure()
@description('Password of the pull-only ACR token, created by the preprovision hook.')
param acrPullPassword string

var appName = 'ca-web-${resourceToken}'
var placeholderImage = 'mcr.microsoft.com/azuredocs/containerapps-helloworld:latest'
var pullTokenName = 'web-pull'
var repositoryName = 'concert-playlist-web/web-${environmentName}'
var canPull = !empty(acrPullPassword)

module registry 'modules/registry.bicep' = {
  name: 'concert-web-registry'
  params: {
    name: 'cr${resourceToken}'
    location: location
    tags: tags
  }
}

// Express pulls private images only with username/password credentials, so the app
// uses a token limited to reading its own repository instead of the admin account.
// The preprovision hook creates the token and its password once: redeploying a token
// resource from Bicep would invalidate the password.

resource environment 'Microsoft.App/managedEnvironments@2026-07-01' = {
  name: 'cae-${resourceToken}'
  location: location
  tags: tags
  properties: {
    environmentMode: 'Express'
  }
}

// Re-provisioning keeps the image azd deployed last. Before the first deploy, the app
// runs the placeholder the preprovision hook copied into its own repository: Express
// drops registry credentials that the current image does not use, and the next deploy
// would then fail to pull the private image.
var appImage = canPull && !empty(webImageName)
var image = appImage ? webImageName : canPull ? '${registry.outputs.loginServer}/${repositoryName}:placeholder' : placeholderImage
var publicBaseUrl = 'https://${appName}.${environment.properties.defaultDomain}'

resource web 'Microsoft.App/containerApps@2026-07-01' = {
  name: appName
  location: location
  tags: union(tags, { 'azd-service-name': 'web' })
  properties: {
    environmentId: environment.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 8080
        transport: 'http'
        allowInsecure: false
      }
      registries: canPull ? [
        {
          server: registry.outputs.loginServer
          username: pullTokenName
          passwordSecretRef: 'acr-pull-password'
        }
      ] : []
      secrets: concat([
        { name: 'setlistfm-api-key', value: setlistApiKey }
        { name: 'session-secret', value: sessionSecret }
      ], canPull ? [
        { name: 'acr-pull-password', value: acrPullPassword }
      ] : [])
    }
    template: {
      containers: [
        {
          name: 'web'
          image: image
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: [
            { name: 'SETLISTFM_API_KEY', secretRef: 'setlistfm-api-key' }
            { name: 'SESSION_SECRET', secretRef: 'session-secret' }
            { name: 'SPOTIFY_CLIENT_ID', value: spotifyClientId }
            { name: 'PUBLIC_BASE_URL', value: publicBaseUrl }
            { name: 'PORT', value: '8080' }
            { name: 'SETLIST_DAILY_BUDGET', value: string(setlistDailyBudget) }
            { name: 'SETLIST_SESSION_HOURLY', value: string(setlistSessionHourly) }
            { name: 'SETLIST_SESSION_DAILY', value: string(setlistSessionDaily) }
            { name: 'SETLIST_IP_DAILY', value: string(setlistIpDaily) }
            { name: 'SPOTIFY_SEARCH_PER_MINUTE', value: string(spotifySearchPerMinute) }
          ]
          probes: appImage ? [
            {
              type: 'Liveness'
              httpGet: { path: '/healthz', port: 8080 }
              periodSeconds: 30
            }
            {
              type: 'Readiness'
              httpGet: { path: '/healthz', port: 8080 }
              periodSeconds: 10
            }
          ] : []
        }
      ]
      scale: {
        minReplicas: 0
        maxReplicas: 2
      }
    }
  }
}

output appName string = web.name
output publicBaseUrl string = publicBaseUrl
output registryLoginServer string = registry.outputs.loginServer
output registryName string = registry.outputs.name
output environmentName string = environmentName
output pullTokenName string = pullTokenName
output pullRepository string = repositoryName
