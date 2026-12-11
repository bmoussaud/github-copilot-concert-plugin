#!/bin/sh
# azd preprovision hook. Express pulls private images only with a username and password,
# so the app uses a token that can only read its own repository (the admin user stays
# disabled). The first time, this creates the resource group and registry
# (infra/registry.bicep), the token and its password, and stores the password in the azd
# environment so the main deployment attaches it before any image is rolled out.
# To rotate the password, run `azd env set ACR_PULL_PASSWORD ""` then `azd provision`.
set -eu

if [ -n "${ACR_PULL_PASSWORD:-}" ]; then exit 0; fi

env_name="$AZURE_ENV_NAME"
location="${AZURE_LOCATION:?Set AZURE_LOCATION first, for example: azd env set AZURE_LOCATION francecentral}"
subscription="$AZURE_SUBSCRIPTION_ID"
token='web-pull'

registry=$(az deployment sub create --subscription "$subscription" --location "$location" \
    --name "concert-web-registry-$env_name" --template-file infra/registry.bicep --only-show-errors \
    --parameters environmentName="$env_name" location="$location" \
    --query 'properties.outputs.registryName.value' --output tsv)
if [ -z "$registry" ]; then echo 'Could not create the container registry.' >&2; exit 1; fi

if ! az acr scope-map show --subscription "$subscription" --registry "$registry" --name "$token" --output none 2>/dev/null; then
    az acr scope-map create --subscription "$subscription" --registry "$registry" --name "$token" \
        --repository "concert-playlist-web/web-$env_name" content/read metadata/read \
        --description 'Pull-only access to the web app image' --output none
fi
if ! az acr token show --subscription "$subscription" --registry "$registry" --name "$token" --output none 2>/dev/null; then
    az acr token create --subscription "$subscription" --registry "$registry" --name "$token" --scope-map "$token" --no-passwords --output none
fi

az acr import --subscription "$subscription" --name "$registry" --force --only-show-errors \
    --source mcr.microsoft.com/azuredocs/containerapps-helloworld:latest \
    --image "concert-playlist-web/web-$env_name:placeholder"

expiry=$(date -u -d '+1 year' '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || date -u -v+1y '+%Y-%m-%dT%H:%M:%SZ')
password=$(az acr token credential generate --subscription "$subscription" --registry "$registry" --name "$token" \
    --password1 --expiration "$expiry" --query 'passwords[0].value' --output tsv)
if [ -z "$password" ]; then echo 'Could not create the ACR pull token password.' >&2; exit 1; fi

azd env set ACR_PULL_PASSWORD "$password" >/dev/null
echo "ACR pull token '$token' password created; it expires on $expiry."