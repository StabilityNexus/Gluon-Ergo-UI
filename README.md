<!-- Don't delete it -->
<div name="readme-top"></div>

<!-- Organization Logo -->
<div align="center" style="display: flex; align-items: center; justify-content: center; gap: 16px;">
  <img alt="Stability Nexus" src="public/logo/StabilityNexus.svg" width="175">
  <img alt="Gluon" src="public/logo/gluon.png" width="175" />
</div>

&nbsp;

<!-- Deployed Sites -->
<div align="center">

[![Gluon Gold](https://img.shields.io/badge/Gluon_Gold-gold.ergo.gluon.stability.nexus-228B22?style=for-the-badge&labelColor=FFC517)](https://gold.ergo.gluon.stability.nexus/)
&nbsp;
[![Gluon Dollar](https://img.shields.io/badge/Gluon_Dollar-dollar.ergo.gluon.stability.nexus-228B22?style=for-the-badge&labelColor=10B981)](https://dollar.ergo.gluon.stability.nexus/)

</div>

<!-- Organization/Project Social Handles -->
<p align="center">
<!-- Telegram -->
<a href="https://t.me/StabilityNexus">
<img src="https://img.shields.io/badge/Telegram-black?style=flat&logo=telegram&logoColor=white&logoSize=auto&color=24A1DE" alt="Telegram Badge"/></a>
&nbsp;&nbsp;
<!-- X (formerly Twitter) -->
<a href="https://x.com/StabilityNexus">
<img src="https://img.shields.io/twitter/follow/StabilityNexus" alt="X (formerly Twitter) Badge"/></a>
&nbsp;&nbsp;
<!-- Discord -->
<a href="https://discord.gg/YzDKeEfWtS">
<img src="https://img.shields.io/discord/995968619034984528?style=flat&logo=discord&logoColor=white&logoSize=auto&label=Discord&labelColor=5865F2&color=57F287" alt="Discord Badge"/></a>
&nbsp;&nbsp;
<!-- Medium -->
<a href="https://news.stability.nexus/">
  <img src="https://img.shields.io/badge/Medium-black?style=flat&logo=medium&logoColor=black&logoSize=auto&color=white" alt="Medium Badge"></a>
&nbsp;&nbsp;
<!-- LinkedIn -->
<a href="https://linkedin.com/company/stability-nexus">
  <img src="https://img.shields.io/badge/LinkedIn-black?style=flat&logo=LinkedIn&logoColor=white&logoSize=auto&color=0A66C2" alt="LinkedIn Badge"></a>
&nbsp;&nbsp;
<!-- Youtube -->
<a href="https://www.youtube.com/@StabilityNexus">
  <img src="https://img.shields.io/youtube/channel/subscribers/UCZOG4YhFQdlGaLugr_e5BKw?style=flat&logo=youtube&logoColor=white&logoSize=auto&labelColor=FF0000&color=FF0000" alt="Youtube Badge"></a>
</p>

---

<div align="center">
<h1>Gluon Ergo UI</h1>
</div>

Gluon is an autonomous crypto-backed stablecoin protocol on Ergo.

This repository holds the static Next.js web interface for v3 Gluon reactors, powered by `@stability-nexus/gluon-ergo-sdk` (`>= 2.1.1`) and the Nautilus browser wallet. It runs entirely in the browser—reading chain state directly from a CORS-enabled Ergo node and historical data from Ergo Explorer—with no backend server, API routes, or secret keys.

## Deployments & Fork Model

One build serves **one** v3 deployment chosen at build time via `NEXT_PUBLIC_GLUON_DEPLOYMENT`:

| Deployment | SDK ID | Tokens (Neutron / Proton) | Repository (fork of upstream) | Live Site |
|---|---|---|---|---|
| **Gluon Gold** | `gluon-gold-v3` | `GOLD3` / `GRS` | `StabilityNexus/Gluon-Ergo-UI-Gold` | https://gold.ergo.gluon.stability.nexus/ |
| **Gluon Dollar** | `gluon-dollar-v3` | `USDG` / `USDRS` | `StabilityNexus/Gluon-Ergo-UI-Dollar` | https://dollar.ergo.gluon.stability.nexus/ |

- **Upstream (`StabilityNexus/Gluon-Ergo-UI`)** holds all shared application code on `main`. It contains `.env.example` and no `.env.production`, and does not publish a site.
- **Deployment forks** track upstream `main` and add only a committed `.env.production` file (plus GitHub Pages settings). Each push to a fork's `main` builds the static export (`out/`) and deploys it to GitHub Pages. See [docs/github-pages.md](docs/github-pages.md) for the full hosting and operations guide.

## Configuration

All configuration is public (`NEXT_PUBLIC_*`) and baked into the static bundle at build time:

| Variable | Required | Description |
|---|---|---|
| `NEXT_PUBLIC_GLUON_DEPLOYMENT` | Yes | Deployment key from the SDK's `DEPLOYMENTS` (e.g. `gluon-gold-v3` or `gluon-dollar-v3`). |
| `NEXT_PUBLIC_NODE_URL` | Yes | HTTPS URL of the primary Ergo node with blockchain index API (`/blockchain/...`) and browser CORS enabled (`http://localhost...` allowed in dev). |
| `NEXT_PUBLIC_FALLBACK_NODE_URLS` | No | Comma-separated nodes used, in order, when the primary fails, with the same requirements. Unset: the public nodes in `DEFAULT_FALLBACK_NODE_URLS` (`src/config/env.ts`), or none if the primary is a local node. Empty: no fallbacks. |
| `NEXT_PUBLIC_SITE_URL` | Recommended | Public site URL including base path and trailing slash (e.g. `https://gold.ergo.gluon.stability.nexus/`), used for canonical links and SEO tags. |
| `NEXT_PUBLIC_BASE_PATH` | No | Subpath prefix (e.g. `/Gluon-Ergo-UI-Gold`) when served from `github.io/<repo>/`. Leave empty for a custom domain. |
| `NEXT_PUBLIC_EXPLORER_URL` | No | Ergo Explorer web base URL for transaction links (default `https://explorer.ergoplatform.com`). |
| `NEXT_PUBLIC_EXPLORER_API_URL` | No | Ergo Explorer API base URL for history/fee charts (default `https://api.ergoplatform.com/api/v1`). |
| `NEXT_PUBLIC_YIELD_CHART_MIN_APY` | No | Optional minimum measured fee-yield percentage below which the yield chart hides. |

`src/config/env.ts` validates these variables at startup and build time, failing fast with `Gluon UI configuration error: ...` if required values are missing or malformed.

### Node failover

The reactor state is read entirely from one node, because nodes' mempools differ. If that node is unreachable, too slow, missing a protocol box, or out of date, the app tries the next one. A failed node is tried last for 5 minutes, after which the configured order applies again. Protocol conditions such as a stale oracle do not trigger failover. Wallets submit transactions through their own node.

## Running Locally

1. Install [Bun](https://bun.sh/docs/installation) and project dependencies:

   ```bash
   bun install
   ```

2. Create `.env.local` from the example template:

   ```bash
   cp .env.example .env.local
   ```

   Edit `.env.local` if you want to point to a different deployment (`gluon-gold-v3` or `gluon-dollar-v3`) or node URL.

3. Start the development server:

   ```bash
   bun dev
   ```

4. Run checks and build the static export (`out/`):

   ```bash
   bun run typecheck
   bun run lint
   bun test
   bun run build
   ```

   To preview the exported static site locally:

   ```bash
   bunx serve out
   ```

## Protocol Actions & Adjust Peg

Users can perform four core actions from `/swap/`:
- **Fission**: split ERG into neutron (stable) + proton (leveraged) tokens.
- **Fusion**: merge neutron + proton tokens back into ERG.
- **Transmute (Neutron → Proton)** and **Transmute (Proton → Neutron)**: swap directly between the two reactor tokens within the healthy range.

**Adjust Peg:** A reactor operates normally while its fusion ratio $q$ stays within the healthy band (`50%–98%`). If a large oracle price move pushes $q$ outside that range, protocol swaps pause and an **Adjust peg** card appears on `/swap/` and `/reactor/`. Its button builds an Adjust Peg transaction with the SDK, asks the connected wallet to sign it, and submits it; each transaction moves the peg factor by 1 %, and the card shows how many steps are needed at the current price.

For testing, add `?forceAdjustPeg=true` to either page's URL. The card then shows while the reactor is healthy too, and the button builds and submits the transaction anyway (the contract is expected to reject it). `?pretendUnhealthy=true` does the same, but the card's text reads as if the reactor were outside its healthy range, to preview that text.

---

For questions or discussions, join the [Stability Nexus Discord](https://discord.gg/YzDKeEfWtS).
