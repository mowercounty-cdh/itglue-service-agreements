import { authenticate, allowedDepartments, HttpError } from "./auth.js";
import { ItGlue, toBase64 } from "./itglue.js";
import { notifyConfigured, notifyAgreementUploaded } from "./notify.js";

const FORM_KINDS = new Set(["Text", "Textbox", "Select", "Date", "Number", "Checkbox", "Percent"]);
const AUTO_FIELDS = { "uploaded-by": "user", "uploaded-on": "date" };
const SCHEMA_TTL_MS = 5 * 60 * 1000;

let schemaCache = { at: 0, value: null };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const base = basePath(env);

    // Everything outside BASE_PATH is not ours (route patterns should already
    // prevent this, but be explicit).
    if (base && url.pathname !== base && !url.pathname.startsWith(base + "/")) {
      return new Response("Not found", { status: 404 });
    }
    // /service-agreement -> /service-agreement/ so relative asset URLs resolve.
    if (base && url.pathname === base) {
      return Response.redirect(url.origin + base + "/" + url.search, 301);
    }

    const path = (base ? url.pathname.slice(base.length) : url.pathname) || "/";

    if (path === "/api" || path.startsWith("/api/")) {
      const cors = corsHeaders(request, env);
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      try {
        const res = await route(request, env, path.replace(/\/+$/, ""), url);
        for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
        return res;
      } catch (err) {
        const status = err instanceof HttpError ? err.status : 500;
        if (status >= 500) console.error("Unhandled error", err);
        return json(
          {
            error: err instanceof HttpError ? err.message : "Internal error",
            detail: err instanceof HttpError ? err.detail : undefined,
          },
          status,
          cors
        );
      }
    }

    // Static web app. Rewrite the URL so the assets binding sees paths
    // relative to the web/ folder.
    if (!env.ASSETS) return new Response("Assets binding not configured", { status: 500 });
    const assetUrl = new URL(url);
    assetUrl.pathname = path;
    const res = await env.ASSETS.fetch(new Request(assetUrl, request));
    if (path === "/" || path === "/index.html") {
      const h = new Headers(res.headers);
      h.set("Cache-Control", "no-cache");
      return new Response(res.body, { status: res.status, headers: h });
    }
    return res;
  },
};

async function route(request, env, path, url) {
  if (request.method === "GET" && path === "/api/health") {
    return json({ ok: true, configured: Boolean(env.ITGLUE_FLEX_TYPE_ID), notifications: notifyConfigured(env) });
  }
  if (!path.startsWith("/api/")) throw new HttpError(404, "Not found");

  const user = await authenticate(request, env);

  if (request.method === "GET" && path === "/api/me") {
    return json({ name: user.name, upn: user.upn, allowedDepartments: allowedDepartments(user, env) });
  }
  if (request.method === "GET" && path === "/api/schema") {
    const schema = await loadSchema(env);
    return json({ ...schema, user: { name: user.name, upn: user.upn }, allowedDepartments: allowedDepartments(user, env), maxFileMb: maxFileMb(env) });
  }
  if (request.method === "GET" && path === "/api/agreements") {
    return listAgreements(url, env, user);
  }
  if (request.method === "POST" && path === "/api/agreements") {
    return createAgreement(request, env, user);
  }
  throw new HttpError(404, "Not found");
}

// ---------- schema ----------

async function loadSchema(env) {
  if (!env.ITGLUE_FLEX_TYPE_ID) {
    throw new HttpError(503, "Not configured yet", "ITGLUE_FLEX_TYPE_ID is empty. Create the Service Agreements flexible asset type in IT Glue and set its id.");
  }
  if (schemaCache.value && Date.now() - schemaCache.at < SCHEMA_TTL_MS) return schemaCache.value;

  const glue = new ItGlue(env);
  const [type, rawFields] = await Promise.all([
    glue.getFlexibleAssetType(env.ITGLUE_FLEX_TYPE_ID),
    glue.listFields(env.ITGLUE_FLEX_TYPE_ID),
  ]);

  const fields = rawFields
    .filter((f) => FORM_KINDS.has(f.kind))
    .map((f) => ({
      key: f["name-key"],
      name: f.name,
      kind: f.kind,
      required: Boolean(f.required),
      hint: f.hint || "",
      useForTitle: Boolean(f["use-for-title"]),
      decimals: f.decimals ?? 0,
      options: f.kind === "Select" ? String(f["default-value"] || "").split("\n").map((s) => s.trim()).filter(Boolean) : undefined,
      auto: AUTO_FIELDS[f["name-key"]] || null,
    }));

  const departmentKey =
    env.DEPARTMENT_FIELD_KEY ||
    fields.find((f) => f.key === "department")?.key ||
    fields.find((f) => f.kind === "Select" && /department/i.test(f.name))?.key;
  if (!departmentKey) {
    throw new HttpError(500, "Server misconfigured", "The flexible asset type has no Department select field");
  }
  const deptField = fields.find((f) => f.key === departmentKey);

  const value = {
    typeId: Number(env.ITGLUE_FLEX_TYPE_ID),
    typeName: type.attributes?.name || "Service Agreements",
    fields,
    departmentKey,
    departments: deptField?.options || [],
    titleKey: fields.find((f) => f.useForTitle)?.key || fields[0]?.key,
  };
  schemaCache = { at: Date.now(), value };
  return value;
}

// ---------- list ----------

async function listAgreements(url, env, user) {
  const schema = await loadSchema(env);
  const department = url.searchParams.get("department") || "";
  const allowed = allowedDepartments(user, env);
  if (department && allowed && !allowed.includes(department)) {
    throw new HttpError(403, `You do not have access to ${department}`);
  }

  const glue = new ItGlue(env);
  const assets = await glue.listAssets(schema.typeId, env.ITGLUE_ORG_ID);
  const items = assets
    .map((a) => ({
      id: Number(a.id),
      name: a.attributes?.name || a.attributes?.traits?.[schema.titleKey] || `#${a.id}`,
      traits: a.attributes?.traits || {},
      updatedAt: a.attributes?.["updated-at"],
      url: a.attributes?.["resource-url"] || null,
    }))
    .filter((a) => !department || String(a.traits[schema.departmentKey] || "") === department)
    .filter((a) => !allowed || allowed.includes(String(a.traits[schema.departmentKey] || "")));

  return json({ department, items });
}

// ---------- create ----------

async function createAgreement(request, env, user) {
  const schema = await loadSchema(env);
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.includes("multipart/form-data")) {
    throw new HttpError(415, "Send multipart/form-data with a file and a traits field");
  }

  const form = await request.formData();
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0) throw new HttpError(400, "An agreement file is required");
  const limit = maxFileMb(env) * 1024 * 1024;
  if (file.size > limit) throw new HttpError(413, `File is larger than ${maxFileMb(env)} MB`);

  let input;
  try {
    input = JSON.parse(String(form.get("traits") || "{}"));
  } catch {
    throw new HttpError(400, "traits must be a JSON object");
  }

  const traits = {};
  const problems = [];
  for (const f of schema.fields) {
    if (f.auto === "user") { traits[f.key] = user.name ? `${user.name} <${user.upn}>` : user.upn; continue; }
    if (f.auto === "date") { traits[f.key] = new Date().toISOString().slice(0, 10); continue; }

    const raw = input[f.key];
    const empty = raw === undefined || raw === null || raw === "";
    if (empty) {
      if (f.required) problems.push(`${f.name} is required`);
      continue;
    }
    switch (f.kind) {
      case "Checkbox":
        traits[f.key] = raw === true || raw === "true" || raw === "on";
        break;
      case "Number":
      case "Percent": {
        const n = Number(raw);
        if (!Number.isFinite(n)) { problems.push(`${f.name} must be a number`); break; }
        traits[f.key] = n;
        break;
      }
      case "Date":
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) { problems.push(`${f.name} must be a date (YYYY-MM-DD)`); break; }
        traits[f.key] = String(raw);
        break;
      case "Select":
        if (!f.options.includes(String(raw))) { problems.push(`${f.name} must be one of the listed options`); break; }
        traits[f.key] = String(raw);
        break;
      default:
        traits[f.key] = String(raw).slice(0, f.kind === "Textbox" ? 20000 : 1000);
    }
  }
  if (problems.length) throw new HttpError(400, "Please fix the form", problems.join("; "));

  const department = traits[schema.departmentKey];
  const allowed = allowedDepartments(user, env);
  if (allowed && !allowed.includes(department)) {
    throw new HttpError(403, `You do not have access to upload for ${department}`);
  }

  const glue = new ItGlue(env);
  const asset = await glue.createAsset(schema.typeId, env.ITGLUE_ORG_ID, traits);

  try {
    const base64 = toBase64(await file.arrayBuffer());
    await glue.attachFile(asset.id, safeFileName(file.name), base64);
  } catch (err) {
    // Do not leave a record without its file behind.
    try { await glue.deleteAsset(asset.id); } catch (e) { console.error("Rollback failed", e); }
    throw err;
  }

  console.log(JSON.stringify({ event: "agreement_uploaded", id: asset.id, department, by: user.upn, file: file.name, size: file.size }));

  // Email the people in NOTIFY_TO. A mail failure never fails the upload.
  let notified = false;
  if (notifyConfigured(env)) {
    try {
      await notifyAgreementUploaded(env, { asset, traits, schema, user, file });
      notified = true;
    } catch (err) {
      console.error("Notification failed", err);
    }
  }
  return json(
    {
      id: Number(asset.id),
      name: asset.attributes?.name || traits[schema.titleKey],
      url: asset.attributes?.["resource-url"] || null,
      department,
      notified,
    },
    201
  );
}

// ---------- helpers ----------

function basePath(env) {
  const b = String(env.BASE_PATH || "").trim().replace(/\/+$/, "");
  return b && !b.startsWith("/") ? "/" + b : b;
}

function maxFileMb(env) {
  const n = Number(env.MAX_FILE_MB);
  return Number.isFinite(n) && n > 0 ? n : 25;
}

function safeFileName(name) {
  const cleaned = String(name || "agreement").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
  return cleaned.slice(0, 200) || "agreement";
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowed.includes(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra },
  });
}
