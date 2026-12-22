// Public configuration for the browser app. Nothing here is secret:
// the tenant and client ids identify the Entra app registration, and the
// API key for IT Glue lives only in the Cloudflare Worker.
window.APP_CONFIG = {
  tenantId: "1c31326a-04fe-4ef4-b7ce-bdb4eff0dbef",
  clientId: "876edddf-cded-47d7-b4bb-c250c34db3da",
  // Same origin as the page: the Worker serves both. Leave empty to use the
  // folder the page is served from (e.g. /service-agreement). Set a full URL
  // only when the API runs elsewhere, such as http://localhost:8787 in dev.
  apiBase: "",
  appName: "Service Agreements",
};
