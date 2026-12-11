targetScope = 'subscription'

@minLength(1)
@maxLength(40)
@description('azd environment name, used for the resource group and resource names. Keep it stable: it fixes the app URL and the Spotify redirect URI.')
param environmentName string

@description('Azure region. Container Apps express must be available there.')
param location string = 'francecentral'

@secure()
@description('setlist.fm API key (azd env SETLISTFM_API_KEY).')
param setlistApiKey string

@secure()
@description('At least 32 random bytes, base64 or hex (azd env SESSION_SECRET).')
param sessionSecret string

@description('Spotify app Client ID (azd env SPOTIFY_CLIENT_ID).')
param spotifyClientId string

@description('Daily setlist.fm request ceiling per replica. Keep maxReplicas x this value under the key quota.')
param setlistDailyBudget int = 650

@description('setlist.fm requests per session per hour.')
param setlistSessionHourly int = 60

@description('setlist.fm requests per session per day.')
param setlistSessionDaily int = 200

@description('setlist.fm requests per client IP per day.')
param setlistIpDaily int = 300

@description('Spotify searches per session per minute.')
param spotifySearchPerMinute int = 60

@description('Image deployed by azd (SERVICE_WEB_IMAGE_NAME), kept when provisioning runs again.')
param webImageName string = ''

@secure()
@description('Password of the pull-only ACR token (azd env ACR_PULL_PASSWORD), created by the preprovision hook.')
param acrPullPassword string = ''

var tags = { 'azd-env-name': environmentName }

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module resources 'resources.bicep' = {
  name: 'concert-web-resources'
  scope: rg
  params: {
    environmentName: environmentName
    location: location
    resourceToken: uniqueString(subscription().id, environmentName)
    tags: tags
    setlistApiKey: setlistApiKey
    sessionSecret: sessionSecret
    spotifyClientId: spotifyClientId
    setlistDailyBudget: setlistDailyBudget
    setlistSessionHourly: setlistSessionHourly
    setlistSessionDaily: setlistSessionDaily
    setlistIpDaily: setlistIpDaily
    spotifySearchPerMinute: spotifySearchPerMinute
    webImageName: webImageName
    acrPullPassword: acrPullPassword
  }
}

output AZURE_LOCATION string = location
output AZURE_RESOURCE_GROUP string = rg.name
output AZURE_CONTAINER_REGISTRY_ENDPOINT string = resources.outputs.registryLoginServer
output AZURE_CONTAINER_REGISTRY_NAME string = resources.outputs.registryName
output SERVICE_WEB_NAME string = resources.outputs.appName
output ACR_PULL_TOKEN_NAME string = resources.outputs.pullTokenName
output ACR_PULL_REPOSITORY string = resources.outputs.pullRepository
output WEB_URL string = resources.outputs.publicBaseUrl
output SPOTIFY_REDIRECT_URI string = '${resources.outputs.publicBaseUrl}/auth/callback'
