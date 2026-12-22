import { HttpError } from "./auth.js";

/** Minimal IT Glue JSON:API client used by the Worker. */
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

  async getFlexibleAssetType(typeId) {
    const json = await this.request("GET", `/flexible_asset_types/${typeId}`);
    return json.data;
  }

  async listFields(typeId) {
    const json = await this.request(
      "GET",
      `/flexible_asset_types/${typeId}/relationships/flexible_asset_fields?page[size]=250`
    );
    return (json.data || [])
      .map((f) => f.attributes)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  async listAssets(typeId, orgId, maxPages = 10) {
    const out = [];
    let page = 1;
    while (page <= maxPages) {
      const json = await this.request(
        "GET",
        `/flexible_assets?filter[flexible-asset-type-id]=${typeId}&filter[organization-id]=${orgId}` +
          `&sort=-updated_at&page[size]=250&page[number]=${page}`
      );
      for (const a of json.data || []) out.push(a);
      const next = json.meta?.["next-page"] ?? json.meta?.next_page;
      if (!next) break;
      page = next;
    }
    return out;
  }

  async createAsset(typeId, orgId, traits) {
    const json = await this.request("POST", `/flexible_assets`, {
      data: {
        type: "flexible-assets",
        attributes: {
          "organization-id": Number(orgId),
          "flexible-asset-type-id": Number(typeId),
          traits,
        },
      },
    });
    return json.data;
  }

  async deleteAsset(assetId) {
    await this.request("DELETE", `/flexible_assets/${assetId}`);
  }

  async attachFile(assetId, fileName, base64Content) {
    const json = await this.request("POST", `/flexible_assets/${assetId}/relationships/attachments`, {
      data: [
        {
          type: "attachments",
          attributes: {
            attachment: { content: base64Content, file_name: fileName },
          },
        },
      ],
    });
    return json.data;
  }
}

/** Base64-encodes an ArrayBuffer without blowing the call stack on large files. */
export function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
