# Cloudflare self-host deployment from GitHub Actions

The `deploy-selfhost` job in [CI](../../.github/workflows/ci.yml) publishes `open-seo-selfhost` at `https://openseo.ighenatt.es`. It deploys on pushes to `main` in `elugon/open-seo` after the app and website checks and both container builds pass. A manual run of CI from `main` generates the Alchemy plan. Both actions use the latest commit on `main`.

## Configure and enable

1. Protect `main` with required pull requests and the `ci`, `docker-build`, and `standalone-image` checks. Require maintainer review for `.github/` changes. Configure the `selfhost-production` GitHub environment to allow deployments from `main` only.
2. In that environment, add the `CLOUDFLARE_ACCOUNT_ID` variable for the existing deployment and the `CLOUDFLARE_API_TOKEN` secret. Use an account-scoped deployment token. See the [Alchemy token permissions](production-deployment.md#secrets) for the shared requirements and include Access write permission if Alchemy manages the Access application.
3. Store the deployment configuration in the `SELFHOST_ENV` environment secret. Keep `AUTH_MODE=cloudflare_access`, `CUSTOM_DOMAIN=openseo.ighenatt.es`, and the provider and integration settings there. Set the separate `SELFHOST_ADMIN_EMAILS` secret in `selfhost-production` to a comma-separated list. Verify the Access policy admits every address. This secret can be added to an existing installation while preserving its `SELFHOST_ENV` value. A legacy `SELFHOST_ADMIN_EMAIL` in `SELFHOST_ENV` still works when the list is omitted.
4. Back up the live D1 database. Under **Actions → CI**, select **Run workflow** on `main`. CI builds the Worker and runs `alchemy plan` using the production configuration. The account-limit check briefly uploads and removes a temporary Worker. Confirm that the plan retains the existing database, Access application, and custom domain. Resolve any unexpected replacement before deploying.
5. Set the repository Actions variable `ENABLE_SELFHOST_DEPLOY` to `true`. The next push to `main` can deploy once CI passes. To deploy the current tip after planning, rerun its push CI run. Check the workflow result, then sign in at `https://openseo.ighenatt.es` to verify the live app with an authorized account.

## Configure OpenRouter

Store the production OpenRouter API key as `OPENROUTER_API_KEY` in the `selfhost-production` GitHub environment. CI uses it for the default OpenRouter API. It takes precedence over an OpenRouter key in the `SELFHOST_ENV` secret, so you can rotate it independently. Keep keys for a custom OpenAI-compatible endpoint in `SELFHOST_ENV` alongside their base URL.

A manual CI plan validates the separate key against OpenRouter without running inference. After the plan passes, deploy the current `main` commit and verify that SAM can respond inside OpenSEO.

## Stop or roll back

Set `ENABLE_SELFHOST_DEPLOY` to `false` to stop scheduling new automatic deploys. Let an active migration finish. Review the Cloudflare deployment and the Alchemy state before retrying. A [Worker rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) changes the Worker version but leaves D1 migrations and data in place. Check schema compatibility before reverting code.

Before upgrading an existing deployment to the version with project permissions, configure the administrator emails, back up D1, and check the Alchemy plan as above. After deployment, sign in as an administrator and grant the planned assignments under **Settings → Users and permissions**. Verify an assigned and an unassigned project with a regular Access account.

Before rolling back to a Worker version without project permissions, restrict the Cloudflare Access policy to the administrator. Earlier Worker versions give every admitted user access to the shared workspace. Keep the additive permissions table and its assignments in D1 so they are available when the new version is restored.

## AI visibility diagnostics

On self-hosted installations, the Gemini API and OpenAI API series use the existing OpenRouter connection for Spanish tracking in Spain. Both are off by default. Users with permission to edit the tracker can quote and approve each recurring series separately. On a shared Cloudflare Access installation, the one-off MCP diagnostic requires the workspace `owner` role as well as project access. The default visibility report measures the regular tracker engines through DataForSEO.

Call `openrouter_api_diagnostic` with `projectId`, `engine`, a fresh UUIDv7 `requestId`, and the saved prompt ID as `quotePromptId`. This is a free quote. After the operator approves the budget, use the same project, engine and request ID with `start: { promptId, maxCostUsd }` in place of `quotePromptId`. To read the result, send only the same `projectId`, `engine` and `requestId`.

Check both snapshots and routes, the synthetic continuity check, the representative prompt's native search and citations, and each confirmed charge. The search allowance is an estimate because a provider may make multiple queries in one turn.

Approve a per-run cap for each series in tracking settings. Verify the first scheduled run and its provider usage through MCP. Disable the affected series in the tracker if verification fails or spend is unexpected. Results and billing history remain readable.

## Retired web conversation providers

OpenSEO no longer starts Bright Data, Apify or SerpApi conversations or retrieves receipts from those providers. The app, MCP and private exports can still read stored answers, explanations, sources and costs. When a provider has both confirmed and unconfirmed charges in a run, the confirmed subtotal is shown separately and the total stays unconfirmed. Regular checks use DataForSEO. An existing recurring web cap applies until the project clears the legacy setting with `save_ai_visibility_tracker` and `followupsEnabled: false`.

Before upgrading an installation that still has receipt readers, inventory active runs and operations for these three methodologies. Count unfinished rows with and without receipts. Give each accepted operation a result, a terminal outcome or an outstanding reconciliation record with an owner. Keep credentials and receipt values out of the report. Remove provider credentials from deployment configuration once reconciliation is closed and you have verified that no other service uses them.

Before rolling back to a Worker that can buy web conversations, clear the legacy setting on every affected tracker while the current version is active. Verify each setting with `get_ai_visibility_tracker` before restoring the older version.
