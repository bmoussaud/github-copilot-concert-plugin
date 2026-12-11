# azd preprovision hook. Express pulls private images only with a username and password,
# so the app uses a token that can only read its own repository (the admin user stays
# disabled). The first time, this creates the resource group and registry
# (infra/registry.bicep), the token and its password, and stores the password in the azd
# environment so the main deployment attaches it before any image is rolled out.
# To rotate the password, run `azd env set ACR_PULL_PASSWORD ""` then `azd provision`.
# Native az warnings on stderr must not abort the hook; exit codes are checked instead.
$ErrorActionPreference = 'Continue'

if ($env:ACR_PULL_PASSWORD) { return }

$envName = $env:AZURE_ENV_NAME
$location = $env:AZURE_LOCATION
$subscription = $env:AZURE_SUBSCRIPTION_ID
if (-not $location) { throw 'Set AZURE_LOCATION first, for example: azd env set AZURE_LOCATION francecentral' }
$token = 'web-pull'

$registry = az deployment sub create --subscription $subscription --location $location `
    --name "concert-web-registry-$envName" --template-file infra/registry.bicep --only-show-errors `
    --parameters environmentName=$envName location=$location `
    --query 'properties.outputs.registryName.value' --output tsv
if ($LASTEXITCODE -ne 0 -or -not $registry) { throw 'Could not create the container registry.' }

az acr scope-map show --subscription $subscription --registry $registry --name $token --output none 2>$null
if ($LASTEXITCODE -ne 0) {
    az acr scope-map create --subscription $subscription --registry $registry --name $token `
        --repository "concert-playlist-web/web-$envName" content/read metadata/read `
        --description 'Pull-only access to the web app image' --output none
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the ACR scope map.' }
}
az acr token show --subscription $subscription --registry $registry --name $token --output none 2>$null
if ($LASTEXITCODE -ne 0) {
    az acr token create --subscription $subscription --registry $registry --name $token --scope-map $token --no-passwords --output none
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the ACR pull token.' }
}

az acr import --subscription $subscription --name $registry --force --only-show-errors `
    --source mcr.microsoft.com/azuredocs/containerapps-helloworld:latest `
    --image "concert-playlist-web/web-${envName}:placeholder"
if ($LASTEXITCODE -ne 0) { throw 'Could not copy the placeholder image into the registry.' }

$expiry = [DateTime]::UtcNow.AddYears(1).ToString('yyyy-MM-ddTHH:mm:ssZ')
$password = az acr token credential generate --subscription $subscription --registry $registry --name $token `
    --password1 --expiration $expiry --query 'passwords[0].value' --output tsv
if ($LASTEXITCODE -ne 0 -or -not $password) { throw 'Could not create the ACR pull token password.' }

azd env set ACR_PULL_PASSWORD $password | Out-Null
Write-Host "ACR pull token '$token' password created; it expires on $expiry."