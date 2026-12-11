// Creates only the resource group and the container registry. The preprovision hook
// runs it first so the pull token exists before the main deployment configures the app.
targetScope = 'subscription'

param environmentName string
param location string

var tags = { 'azd-env-name': environmentName }

resource rg 'Microsoft.Resources/resourceGroups@2024-03-01' = {
  name: 'rg-${environmentName}'
  location: location
  tags: tags
}

module registry 'modules/registry.bicep' = {
  name: 'concert-web-registry'
  scope: rg
  params: {
    name: 'cr${uniqueString(subscription().id, environmentName)}'
    location: location
    tags: tags
  }
}

output registryName string = registry.outputs.name
