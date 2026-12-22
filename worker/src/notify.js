// Emails a notice when an agreement is uploaded, via Microsoft Graph with the
// app's own identity (client credentials). Requires on the Entra app:
//   - Microsoft Graph > Application permission Mail.Send, admin consented
//   - a client secret, stored as the Worker secret ENTRA_CLIENT_SECRET
// Configure NOTIFY_TO (comma separated). NOTIFY_FROM is the mailbox the mail
// is sent as; when unset, it is sent as the person who uploaded.

export function notifyConfigured(env) {
  return Boolean(env.NOTIFY_TO && env.ENTRA_CLIENT_SECRET);
}

export async function notifyAgreementUploaded(env, { asset, traits, schema, user, file }) {
  const to = String(env.NOTIFY_TO).split(",").map((s) => s.trim()).filter(Boolean);
  if (!to.length) return;
  const from = env.NOTIFY_FROM || user.upn;
  const name = asset.attributes?.name || traits[schema.titleKey] || `#${asset.id}`;
  const department = traits[schema.departmentKey] || "";
  const url = asset.attributes?.["resource-url"] || "";
  const uploader = user.name ? `${user.name} (${user.upn})` : user.upn;

  const rows = schema.fields
    .filter((f) => f.key !== schema.titleKey && !f.auto)
    .map((f) => [f.name, traits[f.key]])
    .filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== false)
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#5c5c5c;white-space:nowrap">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`)
    .join("");

  const html = `<!doctype html><html><body style="font-family:Segoe UI,Arial,sans-serif;color:#383838;font-size:15px">
<p style="margin:0 0 12px"><strong>${esc(uploader)}</strong> uploaded a new service agreement for <strong>${esc(department)}</strong>.</p>
<p style="margin:0 0 16px;font-size:18px"><a href="${esc(url)}" style="color:#607649">${esc(name)}</a></p>
<table style="border-collapse:collapse;font-size:14px">${rows}
<tr><td style="padding:4px 12px 4px 0;color:#5c5c5c">File</td><td style="padding:4px 0">${esc(file.name)} (${Math.max(1, Math.round(file.size / 1024))} KB)</td></tr></table>
<p style="margin:16px 0 0;font-size:13px;color:#5c5c5c">Sent by the Service Agreements uploader at cs.mowercountymn.gov. The record and its attachment are in IT Glue.</p>
</body></html>`;

  const token = await graphToken(env);
  const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(from)}/sendMail`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: {
        subject: `New service agreement: ${name} (${department})`,
        body: { contentType: "HTML", content: html },
        toRecipients: to.map((address) => ({ emailAddress: { address } })),
      },
      saveToSentItems: false,
    }),
  });
  if (!res.ok) throw new Error(`Graph sendMail failed: ${res.status} ${await res.text()}`);
}

async function graphToken(env) {
  const body = new URLSearchParams({
    client_id: env.ENTRA_CLIENT_ID,
    client_secret: env.ENTRA_CLIENT_SECRET,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  });
  const res = await fetch(`https://login.microsoftonline.com/${env.ENTRA_TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) throw new Error(`Graph token failed: ${res.status} ${await res.text()}`);
  return (await res.json()).access_token;
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
