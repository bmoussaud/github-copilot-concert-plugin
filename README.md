# Concert playlist plugin

Prepare a private Spotify playlist for an upcoming concert without revealing
the order in which songs were played. This GitHub Copilot plugin includes a
local canvas for the GitHub Copilot App.

The canvas searches setlist.fm for an artist and recent concerts, collects
distinct songs, and lets you choose their Spotify versions. The preview groups
tracks by album, from newest to oldest, with cover songs at the end. You can create
a new private playlist.
Nothing is written to Spotify until you confirm.

## Requirements

- A GitHub Copilot App installation that supports canvas extensions, and a
  local session on the computer where the browser runs.
- A [setlist.fm API key](https://www.setlist.fm/settings/api). Sign in or
  [create an account](https://www.setlist.fm/signup) first. See the
  [API documentation](https://api.setlist.fm/docs/1.0/index.html) for terms.
- A Spotify account and a Spotify developer application. For an application in
  development mode, Spotify requires the **app owner** to have Premium and
  limits access to up to five authorized users. See
  [Spotify quota modes](https://developer.spotify.com/documentation/web-api/concepts/quota-modes).
- Internet access and local port `43821` available for the Spotify callback.
  No Azure resources or hosting are required.

## Install from the marketplace

The repository includes an Agent Plugins 1.0 plugin and a GitHub-hosted
marketplace catalog. Once these files are published to the repository's default
branch, install it in GitHub Copilot App:

1. Open **Customize** and choose the marketplace settings beside the marketplace
   selector.
2. Add `bmoussaud/github-copilot-concert-plugin`.
3. Browse for **concert-playlist** and select **Install**.
4. Configure the setlist.fm and Spotify credentials below, then restart Copilot
   App and start a new local session. Approve the extension and environment
   variable permission if prompted.

The marketplace catalog is `.github/plugin/marketplace.json`; the plugin
manifest is `plugin.json`. The canvas implementation is bundled under
`com.github.copilot/extensions/concert-playlist-canvas`. The whole repository
is the plugin source, so no separate hosting or `npm install` is needed.

Copilot CLI can also install the plugin from the same marketplace:

```powershell
copilot plugin marketplace add bmoussaud/github-copilot-concert-plugin
copilot plugin install concert-playlist@concert-tools
```

The canvas UI requires a canvas-capable host such as GitHub Copilot App; CLI
installation alone does not provide a graphical canvas.

## Configure setlist.fm and Spotify

1. Apply for a [setlist.fm API key](https://www.setlist.fm/settings/api).
2. Sign in to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)
   and create an application, or use an existing one.
3. In the Spotify application's settings, add this exact redirect URI and save:

   ```text
   http://127.0.0.1:43821/callback
   ```

   Use `127.0.0.1`, not `localhost`. The port and path must match. See
   [Spotify redirect URI requirements](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri).
4. Copy the Spotify application's **Client ID**. This extension uses OAuth
   authorization code with PKCE and does **not** require a Client Secret.
   If another Spotify account will use a development-mode app, add it under
   **Settings > Users Management** in the Spotify dashboard.
5. On Windows, search for **Edit environment variables for your account**.
   Add these user variables with your own values:

   | Variable | Value |
   | --- | --- |
   | `SETLISTFM_API_KEY` | Your setlist.fm API key |
   | `SPOTIFY_CLIENT_ID` | Your Spotify application's Client ID |

6. Quit GitHub Copilot App completely, reopen it, and start a new local session
   so the plugin inherits the variables. If Copilot asks permission to pass
   `SETLISTFM_API_KEY` to the extension, approve it.

On other platforms, make both variables available to the process launching
Copilot App. A graphical app may not inherit variables from shell startup files.

Do not put the key in the repository or paste it into chat. To check that the
Windows user variables exist without displaying their values:

```powershell
foreach ($name in 'SETLISTFM_API_KEY', 'SPOTIFY_CLIENT_ID') {
    $value = [Environment]::GetEnvironmentVariable($name, 'User')
    Write-Output ("{0}: {1}" -f $name, (-not [string]::IsNullOrWhiteSpace($value)))
}
```

## Create a playlist

1. In a local Copilot App session where the extension is installed, ask:
   **“Open the Spoiler-free playlist canvas.”**
2. Under **Source**, search for the artist and select the correct result.
   The MusicBrainz identifier is retrieved automatically. Choose the **Number of
   concerts** (1 to 25, default 5), then load the setlists;
   if coverage is incomplete, choose whether to expand the search or continue.
   Each selected concert links to setlist.fm; opening it can reveal the concert order.
3. Under **Connect**, sign in to Spotify and grant the requested permissions.
4. Under **Selection**, check the proposed versions, edit a search title if
   necessary, or exclude a song. Missing matches are highlighted. Spotify album
   artwork is shown in the version menu when available. Covers are searched by
   their original artist when known, or by title alone otherwise.
5. Under **Preview**, review the album-sorted tracks.
6. Under **Confirmation**, optionally add today's local date (`YYYYMMDD`) to a
   new playlist's name, then explicitly confirm the Spotify write. Choose **Start a new preparation** to
   return to Source without writing; your Spotify connection remains available.

The source uses up to your selected number of recent documented concerts,
preferring the latest tour when it has enough; otherwise it uses the most recent
concerts. If fewer are available, expanding to older concerts or continuing with
incomplete coverage requires your choice. Changing the count clears the previous
source so you can reload it. A version
appearing most often among this preparation's search results is preselected,
with Spotify's first result breaking ties. Verify matches yourself: the
original studio version cannot be guaranteed.

## Privacy and troubleshooting

- Spotify authorization uses a browser and the loopback callback. Tokens are
  kept in the extension process's memory, not persisted; reconnect after an
  extension or app restart. In-progress canvas selections can also be lost
  when the canvas reloads.
- Spotify search results and playlists remain in the local canvas and extension
  process; the extension's agent action does not return their contents to
  Copilot. Artist and track searches are still sent to setlist.fm and Spotify,
  respectively, and artwork is loaded from Spotify's image service.
- **Canvas not found:** confirm the marketplace plugin is installed and enabled,
  restart the app, and use a local session.
- **Missing key or Client ID:** check the user variables, approve any extension
  permission prompt, and restart the app. A variable set in a different
  process may not be inherited by an already-running app.
- **Spotify authorization fails:** check the exact redirect URI, that port
  `43821` is free, and the development-mode Premium and user-allowlist rules.
- **Write interrupted:** an empty or incomplete playlist may have been created.
  Check it in Spotify before retrying.

For canvas details, see the
[GitHub Copilot App canvas documentation](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-canvas-extensions).
For marketplace publishing details, see the
[GitHub plugin marketplace documentation](https://docs.github.com/en/copilot/how-tos/copilot-on-github/customize-copilot/create-and-share-plugin-marketplaces).

## Web app on Azure

The same interface can also run as a standalone web app on an Azure HTTPS URL,
with no Copilot App or local service. It reuses the canvas UI (`app.html`),
the setlist.fm logic and the shared API core (`concert-core.mjs`); the web host
lives in `web/` and is deployed to
[Azure Container Apps express](https://learn.microsoft.com/azure/container-apps/express-overview)
with the Azure Developer CLI (`azd`) and Bicep (`infra/`).

On the web, each person signs in with their own Spotify account **before**
searching setlist.fm, and playlists are created in that account. Track titles
and setlist details are never logged by the app.

### Prerequisites

- An Azure subscription and an Azure account backed by Microsoft Entra ID
  (required by Container Apps express).
- [Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) with the
  `containerapp` extension 1.3.0b4 or later:
  `az extension add -n containerapp --upgrade --allow-preview true`.
- [Azure Developer CLI](https://learn.microsoft.com/azure/developer/azure-developer-cli/install-azd)
  1.35 or later (tested with 1.40.2). Docker is optional: the image is built remotely in Azure
  Container Registry.
- The setlist.fm API key and Spotify application described above. The
  setlist.fm key is for non-commercial use; every web user shares it.

### Spotify limits

The web app uses the same Spotify application as the canvas. In development
mode (Personal tier), the **owner must keep Premium** and **at most five
Spotify accounts** can sign in; add each one under **Settings > Users
Management**. Other accounts see "This Spotify account is not authorized for
this app." Opening the app to everyone requires Spotify's Business tier; see
issue [#6](https://github.com/bmoussaud/github-copilot-concert-plugin/issues/6).
Spotify sign-ins expire six months after authorization; users are then asked
to sign in again.

### Deploy

From the repository root:

```powershell
azd auth login
azd env new concert-web            # keep this name stable: it fixes the URL
azd env set AZURE_LOCATION francecentral
azd env set SETLISTFM_API_KEY "<your setlist.fm key>"
azd env set SPOTIFY_CLIENT_ID "<your Spotify Client ID>"
azd env set SESSION_SECRET ([Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)))
azd up
```

On macOS or Linux, generate the session secret with `openssl rand -base64 32`.
Never generate it with `Get-Random`. The values are stored only in the local
`.azure/` folder, which is ignored by git, and become Container Apps secrets.

`azd up` creates the resource group `rg-<environment>`, an Azure Container
Registry (Basic, admin user disabled), a Container Apps express environment and
the `web` container app, then builds the image in the registry and deploys it.
It prints `WEB_URL` and `SPOTIFY_REDIRECT_URI`.

Container Apps express pulls private images only with a user name and password,
not with a managed identity. Before provisioning, the `preprovision` hook
(`infra/hooks/ensure-pull-token.ps1` or `.sh`) therefore creates the registry,
an ACR token named `web-pull` that can only read the app repository, and a
password valid for one year, stored as `ACR_PULL_PASSWORD` in the azd
environment and as a Container Apps secret. It also copies a placeholder image
into that repository so the app uses the registry from its first revision.

Then:

1. Check that the URL is the real app address:
   `az containerapp show -g rg-<environment> -n <SERVICE_WEB_NAME> --query properties.configuration.ingress.fqdn -o tsv`
   must match `WEB_URL` (read the values with `azd env get-values`).
2. In the Spotify dashboard, add `SPOTIFY_REDIRECT_URI`
   (`https://<fqdn>/auth/callback`) **next to** the existing
   `http://127.0.0.1:43821/callback` URI, and save.
3. Open `WEB_URL`, sign in with an allowlisted account and prepare a playlist.

Register the redirect URI only after the final deployment, and do not recreate
the environment afterwards: each new Container Apps express environment gets a
random domain, so `azd down` followed by `azd up` changes the URL, and Spotify
sign-in fails until the new redirect URI is registered. `azd provision` and
`azd deploy` keep the URL. Container Apps express does not support custom
domains.

### Configuration and operations

| Setting | Where | Purpose |
| --- | --- | --- |
| `SETLISTFM_API_KEY` | secret | setlist.fm key, used only by the server |
| `SESSION_SECRET` | secret | Encrypts session cookies (32+ random bytes) |
| `SPOTIFY_CLIENT_ID` | env | Spotify application (PKCE, no Client Secret) |
| `PUBLIC_BASE_URL` | env, set by Bicep | Public origin; the redirect URI is `<origin>/auth/callback` |
| `SETLIST_DAILY_BUDGET` | azd env (default 650) | setlist.fm requests per replica per day |
| `SETLIST_SESSION_HOURLY` / `SETLIST_SESSION_DAILY` / `SETLIST_IP_DAILY` | azd env (60 / 200 / 300) | setlist.fm requests per session and per client IP |
| `SPOTIFY_SEARCH_PER_MINUTE` | azd env (60) | Spotify searches per session |

- **Sessions** are encrypted, `HttpOnly`, `Secure` cookies; nothing is stored
  on the server, so scale to zero and restarts keep users signed in. A session
  ends after 7 days without use. Sign out deletes the cookie in that browser,
  but a copied cookie stays valid until it expires: the only way to revoke all
  sessions earlier is to rotate `SESSION_SECRET`.
- **Rotate a secret:** `azd env set SESSION_SECRET (...)` or
  `azd env set SETLISTFM_API_KEY ...`, then `azd provision`. Rotating
  `SESSION_SECRET` signs everyone out.
- **Rotate the registry password** (it expires after one year):
  `azd env set ACR_PULL_PASSWORD ""`, then `azd provision`; the hook creates a
  new password.
- **Limits:** limits are kept in memory per replica (at most 2). The defaults
  keep two replicas below the roughly 1,440 requests per day of a standard
  setlist.fm key. Requests over a limit get HTTP 429 with `Retry-After`. To
  change a limit, run for example `azd env set SETLIST_SESSION_HOURLY 120`,
  then `azd provision`.
- **Logs:** each request logs only its route, status and duration. Titles,
  artists, playlist names, tokens, cookies and query strings are never logged.
  Stream logs with
  `az containerapp logs show -g rg-<environment> -n <SERVICE_WEB_NAME> --follow`.
  No Log Analytics workspace is created by default.
- **Update:** `azd deploy` builds and rolls out a new image. Express keeps a
  single revision, so there is no traffic split.
- **Roll back:** list the images with
  `az acr repository show-tags -n <AZURE_CONTAINER_REGISTRY_NAME> --repository <repository>`,
  then `az containerapp update -g rg-<environment> -n <SERVICE_WEB_NAME> --image <registry>/<repository>:<previous-tag>`.
- **Costs:** the app scales to zero (0.25 vCPU, 0.5 GiB, at most 2 replicas)
  and is billed by consumption, with the Container Apps monthly free grant.
  Azure Container Registry Basic has a fixed daily charge. See
  [Container Apps pricing](https://azure.microsoft.com/pricing/details/container-apps/)
  and [Container Registry pricing](https://azure.microsoft.com/pricing/details/container-registry/).
- **Tear down:** `azd down --purge` deletes the resource group and everything
  in it. Remove the HTTPS redirect URI from the Spotify app afterwards. Before
  running `azd up` again in the same environment, reset the values that
  pointed to the deleted resources:
  `azd env set AZURE_LOCATION francecentral`, `azd env set ACR_PULL_PASSWORD ""`
  and `azd env set SERVICE_WEB_IMAGE_NAME ""`.

### Troubleshooting the web app

- **"Spotify sign-in is not configured":** `SPOTIFY_CLIENT_ID` is empty; set it
  and run `azd provision`.
- **Spotify reports an invalid redirect URI:** the registered URI must equal
  `SPOTIFY_REDIRECT_URI` exactly.
- **"Not authorized for this app":** add the account to Users Management.
- **Deployment fails with "Authentication failed when pulling container
  image":** the registry password is missing or expired; reset it with
  `azd env set ACR_PULL_PASSWORD ""` and run `azd up`.
- **"Too many setlist.fm requests":** wait for the time given by `Retry-After`
  or raise the limits if the setlist.fm quota allows it.

### Run the web app locally

```powershell
$env:SETLISTFM_API_KEY = "<key>"
$env:SPOTIFY_CLIENT_ID = "<client id>"
$env:SESSION_SECRET = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:PUBLIC_BASE_URL = "http://127.0.0.1:8080"
node web/server.mjs
```

`PUBLIC_BASE_URL` must be `https://` except for `localhost` or `127.0.0.1`.
To sign in locally, open `http://127.0.0.1:8080` and add
`http://127.0.0.1:8080/auth/callback` to the Spotify app's redirect URIs
(Spotify accepts HTTP only for loopback addresses, not `localhost`).

## Development

To run the local tests from the repository root, install Node.js 22 and run:

```powershell
node --test "tests/*.test.mjs"
```

The tests cover the canvas, the shared core and the web server. GitHub Actions
runs them, and builds the container image, on every push and pull request.
