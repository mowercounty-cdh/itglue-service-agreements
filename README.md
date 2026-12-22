# IT Glue Service Agreements Uploader

A small web app that lets county staff upload signed service agreements into
IT Glue without having IT Glue accounts. Staff sign in with their Microsoft
Entra ID (county) account; the app files the agreement as an IT Glue
**Document** in the department's folder, with the signed file attached. IT
Glue's own flags and workflows then run the approval: the new document is
flagged *Pending IT approval*, IT is emailed, and when IT changes the flag to
*IT approved* the agreement's owner is emailed.

Live address: **https://cs.mowercountymn.gov/service-agreement/**

```
Browser                              Cloudflare Worker (one deployment)                IT Glue
┌───────────────────────────┐        ┌──────────────────────────────────────┐          ┌────────────┐
│ cs.mowercountymn.gov/     │  GET   │ /service-agreement/*  → static web/  │          │ Document   │
│   service-agreement/      │ ─────▶ │ /service-agreement/api/* → API:      │ API key  │ in dept    │
│ MSAL.js Entra sign-in,    │  JWT + │   validates the Entra token, applies │ ───────▶ │ folder +   │
│ upload form               │  file  │   department rules, calls IT Glue    │          │ attachment │
│                           │ ◀───── │                                      │ ◀─────── │ flags →    │
│                           │        │                                      │          │ workflows  │
└───────────────────────────┘        └──────────────────────────────────────┘          └────────────┘
```

Why this shape: the IT Glue API uses a static account-wide key and sends no
CORS headers, so a browser can never call it directly without handing every
user the key. The Worker is the only place the key exists. The same Worker
also serves the static web app, so page and API share one origin and one
deployment.

Background on the IT Glue data model and the department link is in
[docs/itglue-layout.md](docs/itglue-layout.md).

## Repository layout

| Path | What |
|---|---|
| `web/` | Static single-page app, no build step. Served by the Worker as static assets. |
| `web/config.js` | Public config: Entra tenant and client id, API base path. |
| `worker/` | Cloudflare Worker: static assets plus the `/api` routes. |
| `worker/wrangler.toml` | Worker config: route, assets folder, non-secret variables. |
| `.github/workflows/deploy.yml` | Deploys the Worker (and with it the web app) on push to `main`. |
| `docs/` | IT Glue layout findings and the department-linking plan. |

## One-time setup

### 1. IT Glue

Agreements are stored as Documents at
**Departments / \<Department\> / Service Agreements / \<agreement name\>** in
the Mower County organization. The Worker creates the department and
"Service Agreements" folders the first time they are needed, so only the
**Departments** folder (id `7152007`) has to exist. The department list is
`DEPARTMENTS` in `worker/wrangler.toml`; edit it there to add one.

Approval runs on IT Glue's flags and workflows (Admin > Flag Types, Admin >
Workflows):

| Flag type | Colour | Role |
|---|---|---|
| **Pending IT approval** | orange | Marked *default*. IT Glue preselects it for documents people create in the web UI, but does **not** apply it to documents created through the API, so the Worker's documents start with no flag. |
| **IT approved** | green | IT swaps the pending flag for this one after reviewing the document. |
| **Rejected** | red | IT uses this instead when the agreement is not accepted. |

| Workflow | Trigger | Filter | Action |
|---|---|---|---|
| Service agreement filed - needs IT approval | Document published or updated | Name starts with `Service Agreement -` | Email IT with the document link |
| Service agreement approved | Flag added | flag type is *IT approved* | Email the agreements owner (Ashley Lunt) with the document link |
| Service agreement rejected | Flag added | flag type is *Rejected* | Email IT and the agreements owner |

Every document the Worker creates is named `Service Agreement - <name>`; that
prefix is what the first workflow filters on, so keep the two in step.

An API key is needed too: Admin > Settings > API Keys. The key inherits the
creating user's access, so create it from an account that can create
documents and folders in the Mower County organization.

### 2. Microsoft Entra ID (already done)

An app registration named **ITGlue Service Agreements Uploader** exists in
the Mower County tenant:

| Setting | Value |
|---|---|
| Application (client) id | `876edddf-cded-47d7-b4bb-c250c34db3da` |
| Directory (tenant) id | `1c31326a-04fe-4ef4-b7ce-bdb4eff0dbef` |
| Account types | This organization only |
| Platform | Single-page application |
| Redirect URI | `https://cs.mowercountymn.gov/service-agreement/` |
| Exposed scope | `api://876edddf-cded-47d7-b4bb-c250c34db3da/access_as_user` (admins and users can consent) |

Optional follow-ups in the Entra admin center:

- For local testing, add `http://localhost:8080/` as a second SPA redirect URI
  (Authentication > Single-page application > Add URI).
- To limit who can use the app, open Enterprise applications > the app >
  Properties, set **Assignment required** to Yes, then assign users or groups.
- To restrict departments per group (`DEPARTMENT_GROUP_MAP`), add the
  `groups` claim: Token configuration > Add groups claim > Security groups.

### 3. Cloudflare account, token and GitHub secrets

The `mowercountymn.gov` zone must be in the same Cloudflare account that
runs the Worker (its public nameservers are already Cloudflare's).

1. In dash.cloudflare.com note the **Account ID** (Workers & Pages overview,
   right-hand column).
2. Create an API token: My Profile > API Tokens > Create Token > **Edit
   Cloudflare Workers** template. Under Zone Resources include
   `mowercountymn.gov` so the token may create the route.
3. In the GitHub repository add these Actions secrets
   (Settings > Secrets and variables > Actions):

   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | the token from step 2 |
   | `CLOUDFLARE_ACCOUNT_ID` | the account id |
   | `ITGLUE_API_KEY` | the IT Glue API key |

   The deploy workflow pushes `ITGLUE_API_KEY` into the Worker as a Worker
   secret on every deploy. To set it by hand instead, run
   `npx wrangler secret put ITGLUE_API_KEY` in `worker/`.

### 4. DNS for cs.mowercountymn.gov

The Worker route `cs.mowercountymn.gov/service-agreement*` only receives
traffic if the hostname resolves to Cloudflare. The county uses split DNS, so
the record is needed in two places:

| Where | Record |
|---|---|
| Cloudflare DNS (public zone) | `cs` **AAAA** `100::` with the proxy (orange cloud) **on**. The address is a placeholder; Cloudflare answers with its own edge IPs because the record is proxied. |
| Internal AD DNS (`mowercountymn.gov` zone on the domain controllers) | `cs` **CNAME** `cs.mowercountymn.gov.cdn.cloudflare.net` so inside users reach the same Cloudflare edge. |

Other paths on `cs.mowercountymn.gov` stay free for other apps; this Worker
only answers under `/service-agreement`.

### 5. Deploy

Push to `main` (or run the **Deploy to Cloudflare** workflow by hand). It
installs Wrangler, uploads the Worker with the `web/` folder as static assets,
and attaches the route. The first deploy will fail until the three required secrets
exist.

## Local development

```powershell
cd worker; npm install; npx wrangler dev
```

Create `worker/.dev.vars` with `ITGLUE_API_KEY=...` so the dev Worker has the
key (the file is git-ignored). Wrangler serves both the web app and the API on
`http://localhost:8787/service-agreement/`. For sign-in to work locally add
`http://localhost:8787/service-agreement/` as a SPA redirect URI in Entra.

## How a request is checked

1. The SPA acquires a token for `api://<client-id>/access_as_user` with MSAL.
2. The Worker verifies the signature against the tenant's published keys,
   checks issuer, audience, tenant, expiry and the `access_as_user` scope.
3. If `ALLOWED_GROUP_ID` is set, the user must be in that group.
4. If `DEPARTMENT_GROUP_MAP` is set, the chosen department must be one the
   user's groups map to.
5. The Worker validates the fields, finds or creates the department's
   *Service Agreements* folder, creates the document, attaches the file,
   writes the form values and uploader into the document body, publishes it,
   and deletes the document again if any later step fails. IT Glue then
   applies the default flag and its workflows take over.

## API (served under `/service-agreement`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness and whether the Departments folder and department list are set. No auth. |
| GET | `/api/me` | Signed-in user and allowed departments. |
| GET | `/api/schema` | Form fields, department list, limits. |
| GET | `/api/agreements?department=` | Existing agreements for a department. |
| POST | `/api/agreements` | Multipart `file` + `traits` JSON. Creates the document, attaches the file, publishes. |
