/* global msal */
(function () {
  const cfg = window.APP_CONFIG || {};
  // Default API base: the folder this page is served from, same origin.
  if (!cfg.apiBase) cfg.apiBase = window.location.pathname.replace(/\/[^/]*$/, "");
  cfg.apiBase = cfg.apiBase.replace(/\/+$/, "");
  const SCOPES = [`api://${cfg.clientId}/access_as_user`];

  const $ = (id) => document.getElementById(id);
  const views = { loading: $("view-loading"), signin: $("view-signin"), app: $("view-app") };
  const show = (name) => Object.entries(views).forEach(([k, el]) => (el.hidden = k !== name));

  document.title = cfg.appName || document.title;
  $("app-name").textContent = cfg.appName || "Service Agreements";

  if (!window.msal) {
    show("signin");
    showError("signin-error", "Could not load the Microsoft sign-in library. Check your network and reload.");
    return;
  }

  const pca = new msal.PublicClientApplication({
    auth: {
      clientId: cfg.clientId,
      authority: `https://login.microsoftonline.com/${cfg.tenantId}`,
      redirectUri: window.location.origin + window.location.pathname,
      postLogoutRedirectUri: window.location.origin + window.location.pathname,
    },
    cache: { cacheLocation: "sessionStorage" },
  });

  let schema = null;

  // ---------- auth ----------

  async function init() {
    try {
      await pca.initialize();
      const result = await pca.handleRedirectPromise();
      const account = result?.account || pca.getAllAccounts()[0];
      if (!account) return show("signin");
      pca.setActiveAccount(account);
      $("user-name").textContent = account.name || account.username;
      $("user-area").hidden = false;
      show("app");
      await loadSchema();
    } catch (err) {
      show("signin");
      showError("signin-error", describe(err));
    }
  }

  async function getToken() {
    const account = pca.getActiveAccount();
    try {
      const r = await pca.acquireTokenSilent({ scopes: SCOPES, account });
      return r.accessToken;
    } catch (err) {
      if (err instanceof msal.InteractionRequiredAuthError || err.errorCode === "no_account_error") {
        await pca.acquireTokenRedirect({ scopes: SCOPES, account });
        return null;
      }
      throw err;
    }
  }

  async function api(path, options = {}) {
    const token = await getToken();
    if (!token) throw new Error("Redirecting to sign in…");
    const res = await fetch(cfg.apiBase + path, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      let message = `${res.status} ${res.statusText}`;
      try {
        const body = await res.json();
        message = body.error + (body.detail ? `: ${body.detail}` : "");
      } catch { /* keep default */ }
      throw new Error(message);
    }
    return res.json();
  }

  $("sign-in").addEventListener("click", () => pca.loginRedirect({ scopes: SCOPES }));
  $("sign-out").addEventListener("click", () => pca.logoutRedirect({ account: pca.getActiveAccount() }));

  // ---------- schema and form ----------

  async function loadSchema() {
    setStatus("Loading form…");
    try {
      schema = await api("/api/schema");
    } catch (err) {
      setStatus(describe(err), "error");
      return;
    }
    setStatus("");
    $("max-mb").textContent = schema.maxFileMb;

    const departments = schema.allowedDepartments
      ? schema.departments.filter((d) => schema.allowedDepartments.includes(d))
      : schema.departments;
    const deptSelect = $("department");
    deptSelect.innerHTML = "";
    for (const d of departments) deptSelect.append(new Option(d, d));
    const remembered = safeGet("sa.department");
    if (remembered && departments.includes(remembered)) deptSelect.value = remembered;
    if (!departments.length) setStatus("Your account is not mapped to any department. Contact IT.", "error");

    renderFields();
    deptSelect.addEventListener("change", () => {
      safeSet("sa.department", deptSelect.value);
      loadList();
    });
    $("refresh").addEventListener("click", loadList);
    loadList();
  }

  function renderFields() {
    const host = $("fields");
    host.innerHTML = "";
    for (const f of schema.fields) {
      if (f.auto || f.key === schema.departmentKey) continue;
      const wrap = document.createElement(f.kind === "Checkbox" ? "label" : "label");
      wrap.className = f.kind === "Checkbox" ? "checkbox" : "field";

      let input;
      switch (f.kind) {
        case "Textbox":
          input = document.createElement("textarea");
          break;
        case "Select":
          input = document.createElement("select");
          input.append(new Option(f.required ? "Select…" : "(none)", ""));
          for (const o of f.options || []) input.append(new Option(o, o));
          break;
        case "Date":
          input = document.createElement("input");
          input.type = "date";
          break;
        case "Number":
        case "Percent":
          input = document.createElement("input");
          input.type = "number";
          input.step = f.decimals > 0 ? String(1 / Math.pow(10, f.decimals)) : "1";
          break;
        case "Checkbox":
          input = document.createElement("input");
          input.type = "checkbox";
          break;
        default:
          input = document.createElement("input");
          input.type = "text";
      }
      input.name = f.key;
      input.id = `f-${f.key}`;
      if (f.required) input.required = true;

      const label = document.createElement("span");
      label.className = "label";
      label.innerHTML = escapeHtml(f.name) + (f.required ? ' <span class="req">*</span>' : "");

      if (f.kind === "Checkbox") {
        wrap.append(input, label);
      } else {
        wrap.append(label, input);
        if (f.hint) {
          const hint = document.createElement("span");
          hint.className = "hint";
          hint.textContent = f.hint;
          wrap.append(hint);
        }
      }
      host.append(wrap);
    }
  }

  $("upload-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!schema) return;
    const form = e.currentTarget;
    if (!form.reportValidity()) return;

    const traits = { [schema.departmentKey]: $("department").value };
    for (const f of schema.fields) {
      if (f.auto || f.key === schema.departmentKey) continue;
      const el = form.elements[f.key];
      if (!el) continue;
      traits[f.key] = f.kind === "Checkbox" ? el.checked : el.value;
    }
    const file = $("file").files[0];
    if (!file) return setStatus("Choose the agreement file first.", "error");
    if (file.size > schema.maxFileMb * 1024 * 1024) return setStatus(`File is larger than ${schema.maxFileMb} MB.`, "error");

    const body = new FormData();
    body.append("file", file, file.name);
    body.append("traits", JSON.stringify(traits));

    const btn = $("submit");
    btn.disabled = true;
    setStatus("Uploading to IT Glue…");
    try {
      const created = await api("/api/agreements", { method: "POST", body });
      setStatus("Uploaded.", "ok");
      toast(
        `Saved <strong>${escapeHtml(created.name || "agreement")}</strong> under ${escapeHtml(created.department)}.` +
          (created.url ? ` <a href="${escapeAttr(created.url)}" target="_blank" rel="noopener">Open in IT Glue</a>` : "")
      );
      form.reset();
      loadList();
    } catch (err) {
      setStatus(describe(err), "error");
    } finally {
      btn.disabled = false;
    }
  });

  // ---------- list ----------

  async function loadList() {
    const dept = $("department").value;
    const list = $("list");
    const empty = $("list-empty");
    list.innerHTML = "";
    empty.hidden = true;
    if (!dept) return;
    const loading = document.createElement("li");
    loading.className = "muted";
    loading.textContent = "Loading…";
    list.append(loading);
    try {
      const data = await api(`/api/agreements?department=${encodeURIComponent(dept)}`);
      list.innerHTML = "";
      if (!data.items.length) { empty.hidden = false; return; }
      for (const item of data.items) {
        const li = document.createElement("li");
        const title = document.createElement("div");
        title.className = "title";
        if (item.url) {
          const a = document.createElement("a");
          a.href = item.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = item.name;
          title.append(a);
        } else {
          title.textContent = item.name;
        }
        const meta = document.createElement("div");
        meta.className = "meta";
        meta.textContent = summarize(item.traits);
        li.append(title, meta);
        list.append(li);
      }
    } catch (err) {
      list.innerHTML = "";
      const li = document.createElement("li");
      li.className = "error";
      li.textContent = describe(err);
      list.append(li);
    }
  }

  function summarize(traits) {
    const parts = [];
    for (const f of schema.fields) {
      if (f.key === schema.departmentKey || f.key === schema.titleKey || f.kind === "Textbox") continue;
      const v = traits[f.key];
      if (v === undefined || v === null || v === "" || v === false) continue;
      parts.push(`${f.name}: ${v}`);
    }
    return parts.join(" · ");
  }

  // ---------- utilities ----------

  function setStatus(text, kind) {
    const el = $("submit-status");
    el.textContent = text;
    el.className = "status" + (kind ? ` ${kind}` : "");
  }
  function showError(id, text) { const el = $(id); el.textContent = text; el.hidden = !text; }
  let toastTimer;
  function toast(html) {
    const el = $("toast");
    el.innerHTML = html;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 12000);
  }
  function describe(err) { return (err && err.message) || String(err); }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
  function escapeAttr(s) { return escapeHtml(s); }
  function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

  init();
})();
