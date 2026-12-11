# Local SEO maps

Local SEO uses [OpenFreeMap](https://openfreemap.org/) by default. You can
open maps in the app and in interactive reports without a Google key.
The browser requests map data from `tiles.openfreemap.org` for the viewed
area. It needs WebGL and a network connection. If the background fails,
you can still read the positions on the grid. Print and PDF use the static grid.

DataForSEO supplies the Google Maps rankings independently. Running a check
uses DataForSEO credits. Viewing saved positions does not run a check.

## Optional Google Maps basemap

To use Google for the map background, set `VITE_LOCAL_MAP_PROVIDER=google`
in the Vite build environment, rebuild the app and configure the server
key below. Only the provider choice goes in the browser build. Never put
your API key in a `VITE_` variable. The remaining setup applies to this
optional provider.

## Create the Google Cloud key

1. Select or create a project in [Google Cloud Console](https://console.cloud.google.com/).
2. [Enable billing](https://developers.google.com/maps/documentation/tile/usage-and-billing)
   for that project, then enable **Map Tiles API** in the API Library.
3. In **APIs & Services > Credentials**, create an API key.
4. Set its API restriction to **Map Tiles API** only and save it.
5. If your server has fixed outbound IP addresses, use the **IP addresses**
   application restriction to allow those addresses. Website referrer
   restrictions do not apply to this server integration. Cloudflare Workers
   do not provide a fixed outbound IP by default, so do not enter your app's
   domain or its inbound IP address here.
6. Set a daily tile-request quota in **Google Maps Platform > Quotas** that
   fits your usage. Use separate keys for development, previews, and production
   to keep their usage separate.

OpenSEO's server requests Google sessions, tiles, and viewport copyright
information. The browser loads tiles through an authenticated OpenSEO route;
the Google key and session tokens stay on the server. Follow Google's
[API-key security guidance](https://developers.google.com/maps/api-security-best-practices)
when setting restrictions. You only need Map Tiles API for the basemap.

## Configure OpenSEO

Add the key as `GOOGLE_MAPS_API_KEY` in the environment file for your app:

- Local development: `.env.local`.
- Hosted production: `.env.production`.
- Alchemy self-hosting: `.env.selfhost`.
- Preview deployments: `.env.preview`.

Set the variable to the key you created. It is a server secret and is not
included in the client build. The Google
OAuth client ID and secret used for Search Console are separate credentials.

Restart the development process after changing the key:

```sh
pnpm dev:agents
```

For Cloudflare deployments, the Alchemy deploy commands read the respective
environment file and install the key as a Worker secret. For deployments
managed outside Alchemy, set `GOOGLE_MAPS_API_KEY` as a runtime secret on the
app Worker. Docker reads it from `.env` when the container starts. Restart
or redeploy the server after changing the key; it does not need to be in the
Vite build environment.

Open **SEO local** in a project and select an office. Preview the grid
before running any checks. With the optional Google provider you should see
Google Maps branding, copyright information and grid markers.

## Maps in Local SEO reports

The same key draws the rank grid in Local SEO agent reports as a live map,
including for anyone you share a report link with. Those readers are not
signed in, so each report carries a link that loads tiles only for the area
around its own grid and expires after a day. Each time someone opens a report
with a map, it requests Google tiles. Without a key, reports show the grid as
a drawing instead.

## Missing maps

- **Google Maps is not configured:** set the server key and restart or
  redeploy the app.
- **Request failed (403):** check billing, Map Tiles API enablement, and the
  key's API and server IP restrictions.
- **Request failed (429):** check the project's Maps quotas and usage.
- **Tiles could not load:** inspect requests to `/api/local-seo/maps/` in the
  browser's Network panel. Check that you are signed in and can access the
  project, then check server connectivity, key configuration, and quotas.
  Use the map's retry button after correcting the issue.

OpenSEO renews
Google's session tokens and displays Google's attribution for the current
viewport. It streams tiles without storing them for offline use. Browser
caching follows Google's response headers; the proxy does not create a
shared tile cache.

## Billing and attribution

Google bills tile requests, and one map view makes several of them. Check Google's
[current pricing](https://developers.google.com/maps/billing-and-pricing/pricing)
and [Map Tiles API policies](https://developers.google.com/maps/documentation/tile/policies).
Keep the Google Maps logo and data copyright visible when customizing the
map. The bundled Google Maps logo comes unchanged from Google's official
attribution assets linked in those policies.
