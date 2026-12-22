// Public configuration for the browser app. Nothing here is secret:
// the tenant and client ids identify the Entra app registration, and the
// API key for IT Glue lives only in the Cloudflare Worker.
window.APP_CONFIG = {
  tenantId: "1c31326a-04fe-4ef4-b7ce-bdb4eff0dbef",
  clientId: "876edddf-cded-47d7-b4bb-c250c34db3da",
  // The deployed Worker URL, no trailing slash. Shown by `wrangler deploy`,
  // for example https://itglue-service-agreements-api.<subdomain>.workers.dev
  apiBase: "https://itglue-service-agreements-api.REPLACE-ME.workers.dev",
  appName: "Service Agreements",
};
