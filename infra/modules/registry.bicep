@description('Registry name.')
param name string
param location string
param tags object

// Admin user stays disabled; the app pulls with a repository-scoped token.
resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: name
  location: location
  tags: tags
  sku: { name: 'Basic' }
  properties: { adminUserEnabled: false }
}

output name string = registry.name
output loginServer string = registry.properties.loginServer
