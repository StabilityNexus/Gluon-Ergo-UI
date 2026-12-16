# GitHub Pages Hosting & Operations Guide

## 1. How the Sites Are Published

Upstream (`StabilityNexus/Gluon-Ergo-UI`) holds all shared application code on `main`. Each deployment has its own fork repository that builds and publishes a single static site:

| Deployment | SDK ID | Tokens (Neutron / Proton) | Fork Repository | Custom Domain |
|---|---|---|---|---|
| Gold | `gluon-gold-v3` | `GOLD3` / `GRS` | `StabilityNexus/Gluon-Ergo-UI-Gold` | `https://gold.ergo.gluon.stability.nexus/` |
| Dollar | `gluon-dollar-v3` | `USDG` / `USDRS` | `StabilityNexus/Gluon-Ergo-UI-Dollar` | `https://dollar.ergo.gluon.stability.nexus/` |

A push to a fork's `main` branch runs `.github/workflows/pages.yml`, which type-checks, tests, builds the static Next.js export (`out/`) with the fork's `.env.production`, and deploys it to GitHub Pages. In upstream, `pages.yml` skips its jobs because upstream has no `.env.production` and does not publish a site.

(Without a custom domain, a fork's site is served at `https://stabilitynexus.github.io/<repository>/` and requires `NEXT_PUBLIC_BASE_PATH=/<repository>`.)

---

## 2. Prerequisites

1. **Organization permissions:** Ability to create repositories in `StabilityNexus` and configure Pages/Environments.
2. **Upstream code:** `StabilityNexus/Gluon-Ergo-UI` `main` depends on `@stability-nexus/gluon-ergo-sdk` `2.1.1` (or later) bundling the target deployment. You can print a deployment's reactor address from upstream with:
   ```sh
   node -e "import('@stability-nexus/gluon-ergo-sdk').then(s => console.log(s.getDeployment('gluon-gold-v3').address))"
   ```
3. **CORS-enabled Ergo node:** A node URL for `NEXT_PUBLIC_NODE_URL` passing the checks in [Section 6](#6-check-the-nodes).
4. **DNS access** for `stability.nexus` to add one `CNAME` record per site and a `TXT` record to verify `ergo.gluon.stability.nexus` for the organization.

---

## 3. Create a Fork and Publish Its Site

Repeat these steps for each deployment (`Gluon-Ergo-UI-Gold` and `Gluon-Ergo-UI-Dollar`):

1. **Fork:** On `StabilityNexus/Gluon-Ergo-UI`, select **Fork → Create a new fork** under owner `StabilityNexus`, named `Gluon-Ergo-UI-Gold` or `Gluon-Ergo-UI-Dollar`. Tick **Copy the `main` branch only**.
2. **Enable workflows:** Open the fork's **Actions** tab and click **I understand my workflows, go ahead and enable them**.
3. **Pages source:** Go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
4. **Deployment branch:** Under **Settings → Environments → `github-pages`**, restrict deployment branches to `main` (if the environment does not exist yet, complete this step after the first workflow run).
5. **Commit `.env.production`:** Clone the fork, create `.env.production` (see [Section 5](#5-envproduction-per-fork)), and force-add it since `.gitignore` ignores `.env*` files:
   ```sh
   git add -f .env.production
   git commit -m "chore: add deployment .env.production"
   git push origin main
   ```
6. **Verify workflow run:** In **Actions → Deploy to GitHub Pages**, confirm `build` and `deploy` succeed.
7. **Custom domain & DNS:**
   - Recommended first: in the `StabilityNexus` organization **Settings → Pages → Add a domain**, add `ergo.gluon.stability.nexus` and create the `TXT` record (`_github-pages-challenge-StabilityNexus.ergo.gluon.stability.nexus`) to prevent subdomain takeovers.
   - In the fork's **Settings → Pages → Custom domain**, enter `gold.ergo.gluon.stability.nexus` (or `dollar.ergo.gluon.stability.nexus`) and save.
   - At the DNS provider, add a `CNAME` record pointing that hostname to `stabilitynexus.github.io` (without the repository name).
   - Once GitHub's DNS check passes, enable **Enforce HTTPS**.
8. **Verify live site:** Complete the checklist in [Section 7](#7-verify-a-published-site).

---

## 4. Workflows

Both workflows live in upstream and reach forks via merge:

- **`.github/workflows/ci.yml`** (runs on push and pull request in both upstream and forks):
  - Enforces that upstream (`StabilityNexus/Gluon-Ergo-UI`) never contains `.env.production`.
  - Runs `bun install --frozen-lockfile`, `bun run typecheck`, `bun run lint`, `bun test`, and a build matrix (`bun run build`) for both `gluon-gold-v3` and `gluon-dollar-v3`.
- **`.github/workflows/pages.yml`** (runs on push to `main` or manual dispatch):
  - Skipped in `StabilityNexus/Gluon-Ergo-UI`.
  - In forks, runs `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`, `bun run build` (using the fork's `.env.production`), uploads `out/`, and deploys to GitHub Pages.

---

## 5. `.env.production` per Fork

This file is the **only** difference between each fork and upstream `main`.

**Gold (`StabilityNexus/Gluon-Ergo-UI-Gold`):**
```sh
NEXT_PUBLIC_GLUON_DEPLOYMENT=gluon-gold-v3
NEXT_PUBLIC_NODE_URL=https://node-p2p.ergoplatform.com
NEXT_PUBLIC_SITE_URL=https://gold.ergo.gluon.stability.nexus/
```

**Dollar (`StabilityNexus/Gluon-Ergo-UI-Dollar`):**
```sh
NEXT_PUBLIC_GLUON_DEPLOYMENT=gluon-dollar-v3
NEXT_PUBLIC_NODE_URL=https://node-p2p.ergoplatform.com
NEXT_PUBLIC_SITE_URL=https://dollar.ergo.gluon.stability.nexus/
```

Leave `NEXT_PUBLIC_BASE_PATH` unset when using a custom domain. For a `github.io/<repo>/` fallback, set:
- `NEXT_PUBLIC_BASE_PATH=/Gluon-Ergo-UI-Gold` (or `/Gluon-Ergo-UI-Dollar`)
- `NEXT_PUBLIC_SITE_URL=https://stabilitynexus.github.io/Gluon-Ergo-UI-Gold/`

---

## 6. Check the Nodes

Run these checks against `NEXT_PUBLIC_NODE_URL` and each fallback node (`NEXT_PUBLIC_FALLBACK_NODE_URLS`, or `DEFAULT_FALLBACK_NODE_URLS` in `src/config/env.ts` if it is unset) with `ORIGIN` set to the site's origin (`https://gold.ergo.gluon.stability.nexus` or `https://dollar.ergo.gluon.stability.nexus`):

```sh
NODE=https://node-p2p.ergoplatform.com
ORIGIN=https://gold.ergo.gluon.stability.nexus

# 1. Blockchain index is enabled and in sync (indexedHeight == fullHeight):
curl -s "$NODE/blockchain/indexedHeight"

# 2. Boxes can be looked up by token (some nodes answer /info but fail here; use the deployment's reactor NFT id):
curl -s -o /dev/null -w '%{http_code}\n' "$NODE/blockchain/box/unspent/byTokenId/<reactor NFT id>?includeUnconfirmed=true&excludeMempoolSpent=true"

# 3. CORS preflight for SDK POST requests (/utxo/withPool/byIds):
curl -s -D - -o /dev/null -X OPTIONS "$NODE/utxo/withPool/byIds" \
  -H "Origin: $ORIGIN" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: content-type" \
  | grep -i "^HTTP\|access-control"

# 4. CORS header on plain GET requests:
curl -s -D - -o /dev/null -H "Origin: $ORIGIN" "$NODE/info" \
  | grep -i "^HTTP\|access-control-allow-origin"
```

Expected: `indexedHeight` matches `fullHeight`, the box lookup prints `200`, `HTTP/2 200`, `access-control-allow-origin` is `*` or `$ORIGIN`, and `access-control-allow-headers` includes `Content-Type`.

---

## 7. Verify a Published Site

1. The `Deploy to GitHub Pages` workflow is green and outputs the expected URL.
2. Opening the site shows the deployment's protocol name, colors, favicon, on-chain token tickers, and live dashboard metrics.
3. Page source includes the CSP meta tag, canonical link, and `og:url` matching `NEXT_PUBLIC_SITE_URL`.
4. Browser DevTools Network tab shows requests only to `NEXT_PUBLIC_NODE_URL` (or a fallback node, if the primary fails) and `NEXT_PUBLIC_EXPLORER_API_URL`, with no CORS errors.
5. Direct navigation to `/swap/`, `/reactor/`, and `/history/` loads cleanly; an unknown path renders the 404 page.
6. Connecting Nautilus on a non-mainnet network displays the wallet-network banner.

---

## 8. Keep Forks in Sync & Day-Two Operations

In each fork (once):
```sh
git remote add upstream https://github.com/StabilityNexus/Gluon-Ergo-UI.git
```

To sync upstream changes into a fork:
```sh
git fetch upstream
git switch main
git merge upstream/main
git push origin main
```

- **Conflict-free rule:** never edit shared files directly in a fork. Make all code changes in `StabilityNexus/Gluon-Ergo-UI` first and merge into both forks.
- **Rollback:** `git revert` the merge commit in the fork and push `main`.
- **Add a new v3 deployment:** release the deployment in `@stability-nexus/gluon-ergo-sdk`, add its `Presentation` entry in `src/config/presentation.ts` in upstream, and create a new fork following Section 3.

---

## 9. Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Workflow does not run in a fork | Workflows start disabled in new forks: enable them in the **Actions** tab. |
| `pages.yml` jobs are skipped | Repository is upstream (`StabilityNexus/Gluon-Ergo-UI`). |
| `deploy` job fails | Set **Settings → Pages → Source** to **GitHub Actions** and allow `main` in the `github-pages` environment. |
| Build fails with `Gluon UI configuration error: ...` | `.env.production` is missing or invalid; check the named variable. |
| Assets/chunks return 404 | `NEXT_PUBLIC_BASE_PATH` mismatch; omit for custom domains or set `/<repo>` for `github.io`. |
| Direct deep links return 404 | Confirm `trailingSlash: true` in `next.config.ts` and `out/swap/index.html` exists. |
| Initialization error in browser | Node is unreachable, not indexed, or missing CORS headers (run Section 6). |
