import { authenticate, allowedDepartments, HttpError } from "./auth.js";
import { ItGlue, toBase64 } from "./itglue.js";
import { buildSchema } from "./schema.js";

// Agreements are stored as IT Glue Documents:
//   Departments / <Department> / <SUBFOLDER_NAME> / <agreement name>
// with the signed file attached and the form values in the document body.
// Approval and notifications happen inside IT Glue (flag types + workflows),
// so this Worker only authenticates the user and makes the API calls.

const DOC_PREFIX = "Service Agreement - ";
const FOLDER_TTL_MS = 5 * 60 * 1000;
let folderCache = { at: 0, byParent: null };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const base = basePath(env);

    if (base && url.pathname !== base && !url.pathname.startsWith(base + "/")) {
      return new Response("Not found", { status: 404 });
    }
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
    const schema = buildSchema(env);
    return json({
      ok: true,
      storage: "documents",
      configured: Boolean(env.ITGLUE_DEPARTMENTS_FOLDER_ID && schema.departments.length),
      departments: schema.departments.length,
    });
  }
  if (!path.startsWith("/api/")) throw new HttpError(404, "Not found");

  const user = await authenticate(request, env);

  if (request.method === "GET" && path === "/api/me") {
    return json({ name: user.name, upn: user.upn, allowedDepartments: allowedDepartments(user, env) });
  }
  if (request.method === "GET" && path === "/api/schema") {
    const schema = buildSchema(env);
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

// ---------- folders ----------

async function folderIndex(glue, env, force = false) {
  if (!force && folderCache.byParent && Date.now() - folderCache.at < FOLDER_TTL_MS) return folderCache.byParent;
  const folders = await glue.listFolders(env.ITGLUE_ORG_ID);
  const byParent = new Map();
  for (const f of folders) {
    const key = String(f.parentId ?? "root");
    if (!byParent.has(key)) byParent.set(key, new Map());
    byParent.get(key).set(f.name.trim().toLowerCase(), f.id);
  }
  folderCache = { at: Date.now(), byParent };
  return byParent;
}

/** Returns the folder id for Departments/<department>/<SUBFOLDER_NAME>, creating what is missing. */
async function ensureFolder(glue, env, department) {
  const root = Number(env.ITGLUE_DEPARTMENTS_FOLDER_ID);
  if (!root) throw new HttpError(500, "Server misconfigured", "ITGLUE_DEPARTMENTS_FOLDER_ID is empty");
  let index = await folderIndex(glue, env);

  const find = (parentId, name) => index.get(String(parentId))?.get(name.trim().toLowerCase());
  const getOrCreate = async (parentId, name) => {
    let id = find(parentId, name);
    if (id) return id;
    index = await folderIndex(glue, env, true); // another request may have created it
    id = find(parentId, name);
    if (id) return id;
    const created = await glue.createFolder(env.ITGLUE_ORG_ID, name, parentId);
    folderCache = { at: 0, byParent: null };
    return created.id;
  };

  const deptId = await getOrCreate(root, department);
  const sub = String(env.SUBFOLDER_NAME || "").trim();
  return sub ? getOrCreate(deptId, sub) : deptId;
}

// ---------- list ----------

async function listAgreements(url, env, user) {
  const schema = buildSchema(env);
  const department = url.searchParams.get("department") || "";
  if (!schema.departments.includes(department)) throw new HttpError(400, "Unknown department");
  const allowed = allowedDepartments(user, env);
  if (allowed && !allowed.includes(department)) throw new HttpError(403, `You do not have access to ${department}`);

  const glue = new ItGlue(env);
  const folderId = await ensureFolder(glue, env, department);
  const docs = await glue.listDocuments(env.ITGLUE_ORG_ID, folderId);
  const items = docs.map((d) => ({
    id: Number(d.id),
    name: d.attributes?.name || `#${d.id}`,
    url: d.attributes?.["resource-url"] || null,
    publishedAt: d.attributes?.["published-at"] || null,
    updatedAt: d.attributes?.["updated-at"] || null,
  }));
  return json({ department, items });
}

// ---------- create ----------

async function createAgreement(request, env, user) {
  const schema = buildSchema(env);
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

  const values = {};
  const problems = [];
  for (const f of schema.fields) {
    const raw = input[f.key];
    const empty = raw === undefined || raw === null || raw === "";
    if (empty) {
      if (f.required) problems.push(`${f.name} is required`);
      continue;
    }
    switch (f.kind) {
      case "Number": {
        const n = Number(raw);
        if (!Number.isFinite(n)) { problems.push(`${f.name} must be a number`); break; }
        values[f.key] = n.toFixed(f.decimals || 0);
        break;
      }
      case "Date":
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) { problems.push(`${f.name} must be a date (YYYY-MM-DD)`); break; }
        values[f.key] = String(raw);
        break;
      case "Select":
        if (!f.options.includes(String(raw))) { problems.push(`${f.name} must be one of the listed options`); break; }
        values[f.key] = String(raw);
        break;
      default:
        values[f.key] = String(raw).slice(0, f.kind === "Textbox" ? 20000 : 1000);
    }
  }
  if (problems.length) throw new HttpError(400, "Please fix the form", problems.join("; "));

  const department = values.department;
  const allowed = allowedDepartments(user, env);
  if (allowed && !allowed.includes(department)) {
    throw new HttpError(403, `You do not have access to upload for ${department}`);
  }

  const uploader = user.name ? `${user.name} (${user.upn})` : user.upn;
  const today = new Date().toISOString().slice(0, 10);
  // The name prefix is what the IT Glue workflow filters on ("Name starts
  // with Service Agreement -"); keep it in step with the workflow.
  const docName = `${DOC_PREFIX}${String(values.name).trim()}`.slice(0, 100);

  const glue = new ItGlue(env);
  const folderId = await ensureFolder(glue, env, department);
  const doc = await glue.createDocument(env.ITGLUE_ORG_ID, folderId, docName);

  try {
    await glue.attachFile("documents", doc.id, safeFileName(file.name), toBase64(await file.arrayBuffer()));
    await glue.addTextSection(doc.id, renderBody(schema, values, { uploader, today, fileName: file.name, fileSize: file.size }));
    await glue.publishDocument(doc.id);
  } catch (err) {
    // Do not leave a half-made document behind.
    try { await glue.deleteDocument(env.ITGLUE_ORG_ID, doc.id); } catch (e) { console.error("Rollback failed", e); }
    throw err;
  }

  console.log(JSON.stringify({ event: "agreement_uploaded", id: doc.id, department, by: user.upn, file: file.name, size: file.size }));
  return json(
    {
      id: Number(doc.id),
      name: doc.attributes?.name || docName,
      url: doc.attributes?.["resource-url"] || null,
      department,
    },
    201
  );
}

function renderBody(schema, values, meta) {
  const rows = schema.fields
    .filter((f) => f.key !== "name" && values[f.key] !== undefined)
    .map((f) => `<tr><td><strong>${esc(f.name)}</strong></td><td>${esc(values[f.key]).replace(/\n/g, "<br>")}</td></tr>`);
  rows.push(`<tr><td><strong>Uploaded by</strong></td><td>${esc(meta.uploader)}</td></tr>`);
  rows.push(`<tr><td><strong>Uploaded on</strong></td><td>${esc(meta.today)}</td></tr>`);
  rows.push(`<tr><td><strong>File</strong></td><td>${esc(meta.fileName)} (${Math.max(1, Math.round(meta.fileSize / 1024))} KB, attached)</td></tr>`);
  return (
    `<p>Service agreement filed through the Service Agreements uploader. The signed copy is attached to this document.</p>` +
    `<table><tbody>${rows.join("")}</tbody></table>`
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

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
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
