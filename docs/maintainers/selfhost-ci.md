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

## Enable AI visibility explanations

The tracker can ask each selected ChatGPT, Gemini or Google AI Mode session a follow-up after the original prompt. Project settings remain opt-in. The application Worker reads the optional provider credentials and per-unit USD rates listed in [the self-host environment template](../../deploy/.env.selfhost.example). Set them in `SELFHOST_ENV` on this installation. Standalone reads the equivalent settings in [its environment template](../../deploy/standalone/.env.example).

Leave `AI_FOLLOWUP_MARKETS` empty until the credentials, prices and both turns have been verified against the real providers. Validate a synthetic continuation and a representative prompt in each market before allowing its entry. Supported entries are `ES:es`, `DE:de`, `CH:de`, `GB:en`, `AU:en` and `US:en`. Use a comma-separated list. A project's administrator or collaborator can then approve an estimated per-run limit in tracking settings.

To suspend collection for a market, remove it from `AI_FOLLOWUP_MARKETS`. A project's users can also disable explanations in tracking settings. Existing evidence stays readable. If a conversation needs reconciliation, compare the run and its usage with the provider's history before starting another paid check. The estimated equivalent of plan units and a confirmed provider invoice amount are distinct. DataForSEO engines without explanations continue on the previous measurement path.

## Enable the Gemini API pilot

The Gemini API switch in tracking settings uses the installation's existing OpenRouter connection. It is available for Spain in Spanish and is off by default. Existing Gemini web observations continue to come from DataForSEO. The API series is available through the Gemini API result filter and is excluded from default visibility rates.

Before enabling a project, validate the pinned Gemini snapshot and Google AI Studio route with the operator's OpenRouter account. Run one synthetic pair whose follow-up must recover a detail from the first answer, then one representative pair. Check the returned model and provider on both turns, the initial search citations, and the billed usage. The search allowance in OpenSEO is an estimate because Google can make multiple native queries in one turn.

Approve the Gemini API maximum in the tracker settings before enabling the pilot. Use the mixed quote for manual checks. Verify the first result and its provider usage through the MCP. If verification fails or spend is unexpected, turn off the pilot in the tracker. Existing results remain readable, and the web schedule continues.
