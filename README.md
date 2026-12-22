# IT Glue Service Agreements Uploader

A small web app that lets county staff upload signed service agreements into
IT Glue without having IT Glue accounts. Staff sign in with their Microsoft
Entra ID (county) account; the app files the agreement as a **Service
Agreements** flexible asset tagged with their department, with the signed
file attached.

Live address: **https://cs.mowercountymn.gov/service-agreement/**

```
Browser                              Cloudflare Worker (one deployment)                IT Glue
┌───────────────────────────┐        ┌──────────────────────────────────────┐          ┌────────────┐
│ cs.mowercountymn.gov/     │  GET   │ /service-agreement/*  → static web/  │          │            │
│   service-agreement/      │ ─────▶ │ /service-agreement/api/* → API:      │ API key  │ Flexible   │
│ MSAL.js Entra sign-in,    │  JWT + │   validates the Entra token, applies │ ───────▶ │ asset +    │
│ form built from the       │  file  │   department rules, calls IT Glue    │          │ attachment │
│ IT Glue field schema      │ ◀───── │                                      │ ◀─────── │            │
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

### 1. IT Glue (type already created)

1. The **Service Agreements** flexible asset type exists (id `436103`) with the
   fields in [docs/itglue-layout.md](docs/itglue-layout.md). To add a
   department, edit the Department field's options in IT Glue; the app picks it
   up within five minutes.
2. Create an API key: Admin > Settings > API Keys. Keep it for step 3. The key
   inherits the creating user's access, so create it from an account that can
   create flexible assets in the Mower County organization.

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

### 5. Notifications (optional)

When an agreement is uploaded, the Worker can email a notice through
Microsoft Graph using the app's own identity. Three things make it work:

1. **Permission.** Entra admin center > App registrations > ITGlue Service
   Agreements Uploader > API permissions > Add a permission > Microsoft Graph >
   **Application permissions** > `Mail.Send` > Add permissions, then **Grant
   admin consent for Mower County**.
2. **Client secret.** Same app > Certificates & secrets > New client secret
   (name it, pick an expiry, note the date). Copy the *Value* once, into the
   GitHub repository secret `ENTRA_CLIENT_SECRET`. The deploy workflow syncs it
   to the Worker only when it exists, so deploys keep working without it.
3. **Recipients.** Set `NOTIFY_TO` in `worker/wrangler.toml` (comma separated).
   `NOTIFY_FROM` picks the mailbox the notice is sent as; leave it empty to
   send as the person who uploaded.

`Mail.Send` as an application permission can send as any mailbox in the
tenant. To limit it to one sender, create an Exchange Online application
access policy (run in Exchange Online PowerShell as an Exchange admin):

```powershell
New-ApplicationAccessPolicy -AppId 876edddf-cded-47d7-b4bb-c250c34db3da -PolicyScopeGroupId <mail-enabled security group> -AccessRight RestrictAccess -Description "Service Agreements uploader may only send as members of this group"
```

With that policy in place, set `NOTIFY_FROM` to a mailbox in the group.

`GET /api/health` reports `notifications: true` once the secret and
recipients are both configured. A mail failure is logged but never fails the
upload; the upload response carries `notified: true|false`.

### 6. Deploy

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
5. The Worker validates the fields against the live IT Glue schema, creates
   the flexible asset, attaches the file, and deletes the asset again if the
   attachment fails. Uploaded By / Uploaded On are stamped from the token.

## API (served under `/service-agreement`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness and whether `ITGLUE_FLEX_TYPE_ID` is set. No auth. |
| GET | `/api/me` | Signed-in user and allowed departments. |
| GET | `/api/schema` | Flexible asset fields, department list, limits. |
| GET | `/api/agreements?department=` | Existing agreements for a department. |
| POST | `/api/agreements` | Multipart `file` + `traits` JSON. Creates the record and attaches the file. |
