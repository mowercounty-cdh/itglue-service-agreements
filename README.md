# IT Glue Service Agreements Uploader

A small web app that lets county staff upload signed service agreements into
IT Glue without having IT Glue accounts. Staff sign in with their Microsoft
Entra ID (county) account; the app files the agreement as a **Service
Agreements** flexible asset tagged with their department, with the signed
file attached.

```
Browser (GitHub Pages)            Cloudflare Worker                 IT Glue
┌───────────────────────┐   JWT   ┌───────────────────────┐  API key ┌────────────┐
│ web/  static SPA      │ ──────▶ │ worker/  validates    │ ───────▶ │ Flexible   │
│ MSAL.js Entra sign-in │  file + │ Entra token, enforces │  create  │ asset +    │
│ form built from the   │  fields │ department rules,     │  attach  │ attachment │
│ IT Glue field schema  │ ◀────── │ calls IT Glue         │ ◀─────── │            │
└───────────────────────┘         └───────────────────────┘          └────────────┘
```

Why this shape: the IT Glue API uses a static account-wide key and sends no
CORS headers, so a browser can never call it directly without handing every
user the key. The Worker is the only place the key exists. Everything a user
touches runs in the browser.

Background on the IT Glue data model and the department link is in
[docs/itglue-layout.md](docs/itglue-layout.md).

## Repository layout

| Path | What |
|---|---|
| `web/` | Static single-page app. No build step. Deployed to GitHub Pages. |
| `web/config.js` | Public config: Entra tenant/client id, Worker URL. |
| `worker/` | Cloudflare Worker (Node-free, bundled by Wrangler). |
| `worker/wrangler.toml` | Worker config and non-secret variables. |
| `.github/workflows/` | Deploys `web/` to Pages and `worker/` to Cloudflare on push to `main`. |
| `docs/` | IT Glue layout findings and the department-linking plan. |

## One-time setup

### 1. IT Glue

1. Create the **Service Agreements** flexible asset type with the fields in
   [docs/itglue-layout.md](docs/itglue-layout.md). The Department field must be
   a Select whose options are the department names.
2. Copy the type id from its URL into `ITGLUE_FLEX_TYPE_ID` in
   `worker/wrangler.toml`.
3. Create an API key: Account > Settings > API Keys. Keep it for step 3. The
   key inherits the creating user's access, so create it from an account that
   can create flexible assets in the Mower County organization.

### 2. Microsoft Entra ID (already done)

An app registration named **ITGlue Service Agreements Uploader** exists in
the Mower County tenant:

| Setting | Value |
|---|---|
| Application (client) id | `876edddf-cded-47d7-b4bb-c250c34db3da` |
| Directory (tenant) id | `1c31326a-04fe-4ef4-b7ce-bdb4eff0dbef` |
| Account types | This organization only |
| Platform | Single-page application |
| Redirect URI | `https://mowercounty-cdh.github.io/itglue-service-agreements/` |
| Exposed scope | `api://876edddf-cded-47d7-b4bb-c250c34db3da/access_as_user` (admins and users can consent) |

Optional follow-ups in the Entra admin center:

- For local testing, add `http://localhost:8080/` as a second SPA redirect URI
  (Authentication > Single-page application > Add URI).
- To limit who can use the app, open Enterprise applications > the app >
  Properties, set **Assignment required** to Yes, then assign users or groups.
- To restrict departments per group (`DEPARTMENT_GROUP_MAP`), add the
  `groups` claim: Token configuration > Add groups claim > Security groups.

### 3. Cloudflare

1. Sign in at dash.cloudflare.com and note the **Account ID** (Workers &
   Pages overview, right-hand column).
2. Create an API token: My Profile > API Tokens > Create Token > use the
   **Edit Cloudflare Workers** template.
3. In the GitHub repository, add these Actions secrets
   (Settings > Secrets and variables > Actions):

   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | the token from step 2 |
   | `CLOUDFLARE_ACCOUNT_ID` | the account id |
   | `ITGLUE_API_KEY` | the IT Glue API key |

   The deploy workflow pushes `ITGLUE_API_KEY` into the Worker as a Worker
   secret on every deploy. To set it by hand instead, run
   `npx wrangler secret put ITGLUE_API_KEY` in `worker/`.

### 4. GitHub Pages

Settings > Pages > Build and deployment > Source: **GitHub Actions**. The
`Deploy web app to GitHub Pages` workflow publishes `web/` on each push to
`main` that touches it.

### 5. Point the app at the Worker

After the first Worker deploy, Wrangler prints the Worker URL
(`https://itglue-service-agreements-api.<subdomain>.workers.dev`). Put it in
`apiBase` in `web/config.js`, and make sure the Pages origin
(`https://mowercounty-cdh.github.io`) is in `ALLOWED_ORIGINS` in
`worker/wrangler.toml`. Commit and push; both workflows redeploy.

## Local development

```powershell
cd worker; npm install; npx wrangler dev
```

Create `worker/.dev.vars` with `ITGLUE_API_KEY=...` so the dev Worker has the
key (the file is git-ignored). The Worker listens on `http://localhost:8787`.

Serve the SPA on port 8080 (any static server works):

```powershell
npx serve web -l 8080
```

Temporarily set `apiBase` in `web/config.js` to `http://localhost:8787`, and
add `http://localhost:8080/` as a SPA redirect URI in Entra.

## How a request is checked

1. The SPA acquires a token for `api://<client-id>/access_as_user` with MSAL.
2. The Worker verifies the signature against the tenant's published keys,
   checks issuer, audience, tenant, expiry and the `access_as_user` scope.
3. If `ALLOWED_GROUP_ID` is set, the user must be in that group.
4. If `DEPARTMENT_GROUP_MAP` is set, the chosen department must be one the
   user's groups map to.
5. The Worker validates the fields against the live IT Glue schema, creates
   the flexible asset, attaches the file, and deletes the asset again if the
   attachment fails. Uploaded By / Uploaded On are stamped from the token.

## API (Worker)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness and whether `ITGLUE_FLEX_TYPE_ID` is set. No auth. |
| GET | `/api/me` | Signed-in user and allowed departments. |
| GET | `/api/schema` | Flexible asset fields, department list, limits. |
| GET | `/api/agreements?department=` | Existing agreements for a department. |
| POST | `/api/agreements` | Multipart `file` + `traits` JSON. Creates the record and attaches the file. |
