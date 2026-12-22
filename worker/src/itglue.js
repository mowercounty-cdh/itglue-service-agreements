import { HttpError } from "./auth.js";

/** Minimal IT Glue JSON:API client used by the Worker (documents, folders, attachments). */
export class ItGlue {
  constructor(env) {
    if (!env.ITGLUE_API_KEY) throw new HttpError(500, "Server misconfigured", "ITGLUE_API_KEY secret not set");
    this.base = (env.ITGLUE_API_URL || "https://api.itglue.com").replace(/\/$/, "");
    this.key = env.ITGLUE_API_KEY;
  }

  async request(method, path, body) {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        "x-api-key": this.key,
        "Content-Type": "application/vnd.api+json",
        Accept: "application/vnd.api+json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    if (!res.ok) {
      const detail = json?.errors?.map((e) => e.detail || e.title).join("; ") || text.slice(0, 300);
      throw new HttpError(502, `IT Glue request failed (${res.status})`, detail);
    }
    return json;
  }

  // ---- folders ----

  async listFolders(orgId) {
    const out = [];
    let page = 1;
    while (page <= 10) {
      const json = await this.request(
        "GET",
        `/organizations/${orgId}/relationships/document_folders?page[size]=250&page[number]=${page}`
      );
      for (const f of json.data || []) out.push({ id: Number(f.id), name: f.attributes?.name || "", parentId: f.attributes?.["parent-id"] ?? null });
      const next = json.meta?.["next-page"] ?? json.meta?.next_page;
      if (!next) break;
      page = next;
    }
    return out;
  }

  async createFolder(orgId, name, parentId) {
    const json = await this.request("POST", `/organizations/${orgId}/relationships/document_folders`, {
      data: { type: "document-folders", attributes: { name, "parent-id": parentId ?? null } },
    });
    return { id: Number(json.data.id), name, parentId: parentId ?? null };
  }

  // ---- documents ----

  async createDocument(orgId, folderId, name) {
    const json = await this.request("POST", `/organizations/${orgId}/relationships/documents`, {
      data: {
        type: "documents",
        attributes: { name, "document-folder-id": Number(folderId), "is-uploaded": false },
      },
    });
    return json.data;
  }

  async addTextSection(docId, html, sort = 1) {
    const json = await this.request("POST", `/documents/${docId}/relationships/sections`, {
      data: { type: "document-sections", attributes: { "resource-type": "Document::Text", content: html, sort } },
    });
    return json.data;
  }

  async publishDocument(docId) {
    const json = await this.request("PATCH", `/documents/${docId}/publish`);
    return json?.data;
  }

  async deleteDocument(orgId, docId) {
    await this.request("DELETE", `/organizations/${orgId}/relationships/documents`, {
      data: [{ type: "documents", attributes: { id: Number(docId) } }],
    });
  }

  async listDocuments(orgId, folderId) {
    const json = await this.request(
      "GET",
      `/organizations/${orgId}/relationships/documents?filter[document_folder_id]=${folderId}&page[size]=250&sort=-updated_at`
    );
    return json.data || [];
  }

  // ---- attachments (any resource) ----

  async attachFile(resourceType, resourceId, fileName, base64Content) {
    const json = await this.request("POST", `/${resourceType}/${resourceId}/relationships/attachments`, {
      data: [
        { type: "attachments", attributes: { attachment: { content: base64Content, file_name: fileName } } },
      ],
    });
    return json.data;
  }
}

/** Base64-encodes an ArrayBuffer without blowing the call stack on large files. */
export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
