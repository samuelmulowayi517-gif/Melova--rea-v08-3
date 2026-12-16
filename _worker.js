// MELOVA ENGINE HUB V952 — Cloudflare Pages Advanced Mode
// Compatible avec le téléversement direct : _worker.js remplace le dossier functions/.
const json = (data, status = 200, extraHeaders = {}) => new Response(JSON.stringify(data), {
  status, headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    ...extraHeaders
  }
});
const fail = (message, status = 400) => json({ ok: false, error: message }, status);
async function bodyJson(request, max = 20000) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > max) throw new Error("Payload trop volumineux");
  if (!request.body) throw new Error("Corps de requête manquant");
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        try { await reader.cancel(); } catch {}
        throw new Error("Payload trop volumineux");
      }
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  catch { throw new Error("JSON invalide"); }
}
// Protection des formulaires publics : contrôle d'origine + quota atomique D1.
async function protectPublicSubmission(request, env, url, route, limit = 8) {
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== url.origin) return fail("Origine de requête non autorisée", 403);
    } catch { return fail("En-tête Origin invalide", 403); }
  }
  if ((request.headers.get("sec-fetch-site") || "").toLowerCase() === "cross-site")
    return fail("Soumission intersite refusée", 403);
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("application/json")) return fail("Content-Type application/json requis", 415);
  if (!env.MELOVA_DB) return fail("Base D1 non configurée", 503);
  // V22: HMAC-SHA-256 avec secret dédié. Échec fermé si le secret n'est pas configuré.
  const rateSecret = env.MELOVA_RATE_LIMIT_SECRET;
  if (typeof rateSecret !== "string" || rateSecret.length < 32)
    return fail("Secret de protection anti-abus non configuré", 503);
  const ip = request.headers.get("cf-connecting-ip") || "unknown-client";
  let ipHash;
  try {
    const keyMaterial = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(rateSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const signature = await crypto.subtle.sign("HMAC", keyMaterial, new TextEncoder().encode(ip));
    ipHash = Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return fail("Initialisation de la protection anti-abus impossible", 503);
  }
  const nowMs = Date.now();
  const windowMs = 60_000;
  const windowStart = Math.floor(nowMs / windowMs) * windowMs;
  const key = `${route}:${ipHash}`;
  try {
    const result = await env.MELOVA_DB.prepare(
      "INSERT INTO public_rate_limits (rate_key, window_start, hit_count, updated_at) VALUES (?, ?, 1, ?) " +
      "ON CONFLICT(rate_key) DO UPDATE SET " +
      "hit_count = CASE WHEN public_rate_limits.window_start = excluded.window_start THEN public_rate_limits.hit_count + 1 ELSE 1 END, " +
      "window_start = excluded.window_start, updated_at = excluded.updated_at RETURNING hit_count"
    ).bind(key, windowStart, new Date(nowMs).toISOString()).first();
    // Nettoyage opportuniste à faible fréquence : conserve seulement 48 h de compteurs.
    // L'index updated_at rend la suppression ciblée. Une panne de nettoyage ne bloque pas le dépôt.
    if (Math.random() < 0.01) {
      const cutoff = new Date(nowMs - 48 * 60 * 60 * 1000).toISOString();
      try {
        await env.MELOVA_DB.prepare(
          "DELETE FROM public_rate_limits WHERE updated_at < ?"
        ).bind(cutoff).run();
      } catch { /* Maintenance non critique : le contrôle du quota reste prioritaire. */ }
    }
    if (!result || Number(result.hit_count) > limit) {
      const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000));
      return json({ ok: false, error: "Trop de tentatives. Réessayez dans une minute." }, 429, { "retry-after": String(retryAfter) });
    }
    return null;
  } catch {
    return fail("Protection anti-abus indisponible : soumission temporairement suspendue", 503);
  }
}
// V952 : validation stricte des adresses IPv4 et IPv6 fournies par Cloudflare.
function isValidIPv4(value) {
  const parts = value.split(".");
  return parts.length === 4 && parts.every(part =>
    /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255 &&
    (part === "0" || !part.startsWith("0"))
  );
}
function isValidIPv6(value) {
  if (!value || value.includes("%") || value.includes("[") || value.includes("]")) return false;
  // Un seul séparateur en bordure n'est jamais une compression IPv6 valide.
  // La compression correcte doit être exactement "::".
  if ((value.startsWith(":") && !value.startsWith("::")) ||
      (value.endsWith(":") && !value.endsWith("::"))) return false;
  let address = value;
  if (address.includes(".")) {
    const lastColon = address.lastIndexOf(":");
    if (lastColon < 0 || !isValidIPv4(address.slice(lastColon + 1))) return false;
    const octets = address.slice(lastColon + 1).split(".").map(Number);
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    address = address.slice(0, lastColon + 1) + high + ":" + low;
  }
  if (!/^[0-9a-fA-F:]+$/.test(address) || address.includes(":::")) return false;
  if ((address.match(/::/g) || []).length > 1) return false;
  const compressed = address.includes("::");
  const groups = address.split(":").filter(Boolean);
  if (groups.some(group => !/^[0-9a-fA-F]{1,4}$/.test(group))) return false;
  return compressed ? groups.length < 8 : groups.length === 8;
}
function isValidClientIp(value) {
  if (typeof value !== "string" || value.length > 64 || value !== value.trim()) return false;
  return value.includes(":") ? isValidIPv6(value) : isValidIPv4(value);
}
// V35 : limitation des consultations publiques de suivi et contrôle inter-origines (anti-énumération).
async function protectPublicTracking(request, env, url, route, limit = 30) {
  // V35 : empêcher les sites tiers de consommer le quota de suivi d'un visiteur.
  // Les clients non-navigateurs peuvent omettre Origin ; si Origin est présent, il doit correspondre.
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (new URL(origin).origin !== url.origin) return fail("Origine de consultation non autorisée", 403);
    } catch { return fail("En-tête Origin invalide", 403); }
  }
  if ((request.headers.get("sec-fetch-site") || "").toLowerCase() === "cross-site")
    return fail("Consultation intersite refusée", 403);
  if (!env.MELOVA_DB) return fail("Registre de suivi indisponible", 503);
  const secret = env.MELOVA_RATE_LIMIT_SECRET;
  if (typeof secret !== "string" || secret.length < 32)
    return fail("Protection du suivi non configurée", 503);
  // V36 : ne jamais regrouper les visiteurs sans adresse IP Cloudflare dans un
  // compartiment partagé, qui permettrait à un tiers d'épuiser le quota d'autrui.
  const ip = (request.headers.get("cf-connecting-ip") || "").trim();
  if (!isValidClientIp(ip))
    return fail("Identifiant réseau indisponible : consultation temporairement suspendue", 503);
  try {
    const keyMaterial = await crypto.subtle.importKey(
      "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
    );
    const signature = await crypto.subtle.sign("HMAC", keyMaterial, new TextEncoder().encode(ip));
    const ipHash = Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, "0")).join("");
    const nowMs = Date.now(), windowMs = 60_000;
    const windowStart = Math.floor(nowMs / windowMs) * windowMs;
    const result = await env.MELOVA_DB.prepare(
      "INSERT INTO public_rate_limits (rate_key, window_start, hit_count, updated_at) VALUES (?, ?, 1, ?) " +
      "ON CONFLICT(rate_key) DO UPDATE SET " +
      "hit_count = CASE WHEN public_rate_limits.window_start = excluded.window_start THEN public_rate_limits.hit_count + 1 ELSE 1 END, " +
      "window_start = excluded.window_start, updated_at = excluded.updated_at RETURNING hit_count"
    ).bind(`${route}:${ipHash}`, windowStart, new Date(nowMs).toISOString()).first();
    if (!result || Number(result.hit_count) > limit) {
      const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000));
      return json({ ok: false, error: "Trop de consultations. Réessayez dans une minute." }, 429, { "retry-after": String(retryAfter) });
    }
    return null;
  } catch {
    return fail("Protection du suivi indisponible : consultation temporairement suspendue", 503);
  }
}
function requireJsonContentType(request) {
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return fail("Content-Type application/json requis", 415);
  }
  return null;
}
async function isAdmin(request, env) {
  const expected = env.MELOVA_ADMIN_TOKEN;
  const supplied = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (typeof expected !== "string" || expected.length < 32 || !supplied) return false;
  // Compare fixed-length SHA-256 digests to avoid a character-by-character token comparison.
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
    crypto.subtle.digest("SHA-256", enc.encode(supplied))
  ]);
  const aa = new Uint8Array(a), bb = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < aa.length; i++) diff |= aa[i] ^ bb[i];
  return diff === 0;
}
function normalizeRecord(r) {
  if (!r || typeof r !== "object") throw new Error("Dossier manquant");
  const str = (v, n) => String(v ?? "").trim().slice(0, n);
  const record = {
    reference: str(r.reference, 64).toUpperCase(), sender: str(r.sender, 120),
    email: str(r.email, 160), phone: str(r.phone, 50), messageType: str(r.messageType, 80),
    responsibleService: str(r.responsibleService, 120), subject: str(r.subject, 160),
    message: str(r.message, 5000), status: str(r.status || "Nouveau", 30),
    priority: str(r.priority || "Normale", 20), assignedTo: str(r.assignedTo, 120),
    createdAt: str(r.createdAt || new Date().toISOString(), 40),
    updatedAt: str(r.updatedAt || new Date().toISOString(), 40),
    history: Array.isArray(r.history) ? r.history.slice(-100).map(x => ({
      date: str(x.date, 40), status: str(x.status, 30), note: str(x.note, 2000)
    })) : []
  };
  if (!/^ME-[A-Z0-9-]{8,60}$/.test(record.reference)) throw new Error("Référence invalide");
  if (!record.sender || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email) || !record.subject || !record.message || !record.responsibleService)
    throw new Error("Champs obligatoires ou adresse e-mail invalides");
  if (!["Nouveau", "En cours", "En attente", "Résolu", "Clôturé"].includes(record.status))
    throw new Error("État invalide");
  if (!["Basse", "Normale", "Importante", "Urgente"].includes(record.priority))
    throw new Error("Priorité invalide");
  return record;
}
const parseRecord = row => { try { return JSON.parse(row.record_json); } catch { return null; } };
const ROUTE_METHODS = {
  "/api/version": ["GET"],
  "/api/audio/separate": ["POST"],
  "/api/engines/status": ["GET"],
  "/api/health": ["GET"],
  "/api/services/requests": ["POST"],
  "/api/services/track": ["GET"],
  "/api/admin/services/requests": ["GET"],
  "/api/admin/services/update": ["POST"],
  "/api/admin/services/audit": ["GET"],
  "/api/events": ["POST"],
  "/api/track": ["GET"],
  "/api/admin/records": ["GET"],
  "/api/admin/update": ["POST"]
};
async function api(request, env, url) {
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const allowedMethods = ROUTE_METHODS[path];
  if (allowedMethods && !allowedMethods.includes(request.method)) {
    return json({ ok: false, error: "Méthode HTTP non autorisée pour cette route" }, 405, { allow: allowedMethods.join(", ") });
  }

  // V953 : séparation audio via fal.ai. La clé reste exclusivement côté Worker.
  if (path === "/api/audio/separate" && request.method === "POST") {
    const falKey = env.FAL_KEY;
    if (typeof falKey !== "string" || !falKey.trim()) return fail("Service IA non configuré : secret FAL_KEY absent", 503);
    const contentType = (request.headers.get("content-type") || "").toLowerCase();
    if (!contentType.startsWith("multipart/form-data")) return fail("Envoi multipart/form-data requis", 415);
    let form;
    try { form = await request.formData(); } catch { return fail("Formulaire audio illisible", 400); }
    const file = form.get("file");
    if (!(file instanceof File) || !file.size) return fail("Fichier audio manquant", 400);
    if (file.size > 8 * 1024 * 1024) return fail("Fichier trop volumineux : limite provisoire de 8 Mo", 413);
    const allowed = new Set(["audio/mpeg","audio/mp3","audio/wav","audio/x-wav","audio/mp4","audio/aac","audio/ogg","audio/flac"]);
    if (file.type && !allowed.has(file.type.toLowerCase())) return fail("Format audio non pris en charge", 415);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
      const audioUrl = `data:${file.type || "audio/mpeg"};base64,${btoa(binary)}`;
      const upstream = await fetch("https://fal.run/fal-ai/demucs", {
        method: "POST",
        headers: { "Authorization": `Key ${falKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ audio_url: audioUrl, model: "htdemucs_6s", stems: ["vocals","drums","bass","other","guitar","piano"], output_format: "mp3" })
      });
      const raw = await upstream.text();
      let result; try { result = JSON.parse(raw); } catch { result = null; }
      if (!upstream.ok) {
        const message = result?.detail || result?.error || `fal.ai HTTP ${upstream.status}`;
        return fail(typeof message === "string" ? message.slice(0, 300) : `fal.ai HTTP ${upstream.status}`, 502);
      }
      const stems = {};
      for (const name of ["vocals","drums","bass","other","guitar","piano"]) {
        const item = result?.[name];
        if (item && typeof item.url === "string" && item.url.startsWith("https://"))
          stems[name] = { url: item.url, content_type: item.content_type || "audio/mpeg", file_name: item.file_name || `${name}.mp3` };
      }
      if (!stems.vocals) return fail("fal.ai n'a pas retourné la piste vocale attendue", 502);
      return json({ ok: true, provider: "fal.ai", model: "fal-ai/demucs", stems });
    } catch { return fail("Échec de la séparation audio auprès de fal.ai", 502); }
  }

  if (path === "/api/version" && request.method === "GET") {
    return json({ ok: true, product: "MELOVA", release: "V952", service: "MELOVA_ENGINE_HUB_V952", api: 1, checkedAt: new Date().toISOString() });
  }
  if (path === "/api/engines/status" && request.method === "GET") {
    const dbConfigured = Boolean(env.MELOVA_DB);
    const tables = { ecouteRecords: false, ecouteAudit: false, servicesRequests: false, servicesAudit: false, publicRateLimits: false };
    if (dbConfigured) {
      for (const [key, table] of Object.entries({ ecouteRecords: "ecoute_records", ecouteAudit: "ecoute_audit", servicesRequests: "services_requests", servicesAudit: "services_audit", publicRateLimits: "public_rate_limits" })) {
        try {
          await env.MELOVA_DB.prepare(`SELECT 1 FROM ${table} LIMIT 1`).first();
          tables[key] = true;
        } catch { tables[key] = false; }
      }
    }
    const rateSecretConfigured = typeof env.MELOVA_RATE_LIMIT_SECRET === "string" && env.MELOVA_RATE_LIMIT_SECRET.length >= 32;
    const adminTokenConfigured = typeof env.MELOVA_ADMIN_TOKEN === "string" && env.MELOVA_ADMIN_TOKEN.length >= 32;
    const allTablesReady = dbConfigured && Object.values(tables).every(Boolean);
    // V31 conserve le contrôle strict de disponibilité exige une configuration administrateur exploitable.
    const operationalReady = allTablesReady && rateSecretConfigured && adminTokenConfigured;
    return json({
      ok: operationalReady,
      service: "MELOVA_ENGINE_HUB_V952",
      release: "V952",
      database: !dbConfigured ? "not_configured" : (allTablesReady ? "connected" : "partial_or_schema_incomplete"),
      security: { rateLimitSecretConfigured: rateSecretConfigured, adminTokenConfigured },
      schema: tables,
      missingTables: Object.entries(tables).filter(([, ready]) => !ready).map(([key]) => key),
      integrations: {
        ecouteApi: tables.ecouteRecords,
        ecouteWorkflow: tables.ecouteRecords && tables.ecouteAudit,
        servicesWorkflow: tables.servicesRequests,
        servicesAudit: tables.servicesAudit,
        designEngine: false,
        digitalPipeline: false,
        financeSmsGateway: false,
        securityAdminTokenConfigured: adminTokenConfigured,
        publicSubmissionProtection: tables.publicRateLimits && rateSecretConfigured,
        rateLimitCleanup: tables.publicRateLimits,
        aiAudioSeparation: false,
        videoGeneration: false,
        gsmConnector: false,
        cloudBackup: false
      },
      checkedAt: new Date().toISOString()
    }, operationalReady ? 200 : 503);
  }
  if (path === "/api/health" && request.method === "GET") {
    const service = "MELOVA_ECOSYSTEME_V952";
    const required = {
      ecoute_records: "ecouteRecords",
      ecoute_audit: "ecouteAudit",
      services_requests: "servicesRequests",
      services_audit: "servicesAudit",
      public_rate_limits: "publicRateLimits"
    };
    if (!env.MELOVA_DB) {
      return json({ ok: false, service, database: "not_configured", schemaReady: false,
        configReady: false,
        security: {
          rateLimitSecretConfigured: typeof env.MELOVA_RATE_LIMIT_SECRET === "string" && env.MELOVA_RATE_LIMIT_SECRET.length >= 32,
          adminTokenConfigured: typeof env.MELOVA_ADMIN_TOKEN === "string" && env.MELOVA_ADMIN_TOKEN.length >= 32
        },
        schema: Object.fromEntries(Object.values(required).map(k => [k, false])),
        missingTables: Object.keys(required), checkedAt: new Date().toISOString() }, 503);
    }
    try {
      await env.MELOVA_DB.prepare("SELECT 1").first();
      const schema = {};
      await Promise.all(Object.entries(required).map(async ([table, key]) => {
        try {
          await env.MELOVA_DB.prepare(`SELECT 1 FROM ${table} LIMIT 1`).first();
          schema[key] = true;
        } catch { schema[key] = false; }
      }));
      const missingTables = Object.entries(schema).filter(([, ready]) => !ready)
        .map(([key]) => Object.keys(required).find(table => required[table] === key));
      const schemaReady = missingTables.length === 0;
      const rateLimitSecretConfigured = typeof env.MELOVA_RATE_LIMIT_SECRET === "string" && env.MELOVA_RATE_LIMIT_SECRET.length >= 32;
      const adminTokenConfigured = typeof env.MELOVA_ADMIN_TOKEN === "string" && env.MELOVA_ADMIN_TOKEN.length >= 32;
      const configReady = rateLimitSecretConfigured && adminTokenConfigured;
      return json({ ok: schemaReady && configReady, service, database: "connected", schemaReady,
        configReady, security: { rateLimitSecretConfigured, adminTokenConfigured }, schema, missingTables,
        checkedAt: new Date().toISOString() }, schemaReady && configReady ? 200 : 503);
    } catch {
      return json({ ok: false, service, database: "unavailable", schemaReady: false,
        configReady: false,
        security: {
          rateLimitSecretConfigured: typeof env.MELOVA_RATE_LIMIT_SECRET === "string" && env.MELOVA_RATE_LIMIT_SECRET.length >= 32,
          adminTokenConfigured: typeof env.MELOVA_ADMIN_TOKEN === "string" && env.MELOVA_ADMIN_TOKEN.length >= 32
        },
        schema: Object.fromEntries(Object.values(required).map(k => [k, false])),
        missingTables: Object.keys(required), error: "La base D1 est inaccessible.",
        checkedAt: new Date().toISOString() }, 503);
    }
  }
  if (path === "/api/services/requests" && request.method === "POST") {
    const protection = await protectPublicSubmission(request, env, url, "services", 6);
    if (protection) return protection;
    let input;
    try { input = await bodyJson(request, 12000); } catch (e) { return fail(e.message, 400); }
    const clean = (v, n) => String(v ?? "").trim().slice(0, n);
    const record = {
      reference: "MS-" + crypto.randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase(),
      client: clean(input.client, 120), email: clean(input.email, 160), phone: clean(input.phone, 50),
      category: clean(input.category, 120), subject: clean(input.subject, 160),
      description: clean(input.description, 4000), requestedDate: clean(input.requestedDate, 20),
      indicativeBudget: clean(input.indicativeBudget, 100), status: "Reçue", createdAt: new Date().toISOString()
    };
    const validDate = !record.requestedDate || (() => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(record.requestedDate)) return false;
      const [year, month, day] = record.requestedDate.split("-").map(Number);
      const parsed = new Date(Date.UTC(year, month - 1, day));
      return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
    })();
    if (!record.client || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(record.email) ||
        !record.category || !record.subject || !record.description || !validDate || input.consent !== true)
      return fail("Champs obligatoires, date ou consentement invalides", 400);
    try {
      await env.MELOVA_DB.prepare("INSERT INTO services_requests (reference, status, category, created_at, updated_at, record_json) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(record.reference, record.status, record.category, record.createdAt, record.createdAt, JSON.stringify(record)).run();
      return json({ ok: true, reference: record.reference, createdAt: record.createdAt, stored: true }, 201);
    } catch (e) { return fail("Enregistrement commercial impossible dans D1", 500); }
  }
  if (path === "/api/services/track" && request.method === "GET") {
    const protection = await protectPublicTracking(request, env, url, "services-track", 30);
    if (protection) return protection;
    const ref = (url.searchParams.get("reference") || "").trim().toUpperCase();
    if (!/^MS-[A-F0-9]{16}$/.test(ref)) return fail("Référence invalide");
    try {
      const row = await env.MELOVA_DB.prepare("SELECT status, created_at, updated_at FROM services_requests WHERE reference = ?").bind(ref).first();
      return json({ ok: true, request: row ? { reference: ref, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at } : null });
    } catch { return fail("Lecture du suivi commercial impossible", 500); }
  }
  if (path === "/api/admin/services/requests" && request.method === "GET") {
    if (!(await isAdmin(request, env))) return fail("Authentification administrateur requise", 401);
    if (!env.MELOVA_DB) return fail("Base D1 non configurée", 503);
    try {
      const result = await env.MELOVA_DB.prepare("SELECT record_json, updated_at FROM services_requests ORDER BY created_at DESC LIMIT 500").all();
      return json({ ok: true, requests: (result.results || []).map(row => { try { const record = JSON.parse(row.record_json); record.updatedAt = row.updated_at || record.updatedAt || record.createdAt; return record; } catch { return null; } }).filter(Boolean) });
    } catch { return fail("Lecture des demandes commerciales impossible", 500); }
  }
  if (path === "/api/admin/services/update" && request.method === "POST") {
    if (!(await isAdmin(request, env))) return fail("Authentification administrateur requise", 401);
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;
    if (!env.MELOVA_DB) return fail("Base D1 non configurée", 503);
    let input;
    try { input = await bodyJson(request, 5000); } catch (e) { return fail(e.message, 400); }
    const reference = String(input.reference || "").trim().toUpperCase();
    const status = String(input.status || "").trim();
    const allowed = ["Reçue", "En analyse", "Devis en préparation", "Devis envoyé", "En attente client", "Acceptée", "En production", "Livrée", "Refusée", "Clôturée"];
    if (!/^MS-[A-F0-9]{16}$/.test(reference)) return fail("Référence commerciale invalide");
    if (!allowed.includes(status)) return fail("Statut commercial non autorisé");
    // Jeton opaque : l'UUID empêche deux écritures dans la même milliseconde de partager une version.
    const now = new Date().toISOString() + "#" + crypto.randomUUID();
    try {
      const row = await env.MELOVA_DB.prepare("SELECT record_json, updated_at FROM services_requests WHERE reference = ?").bind(reference).first();
      if (!row) return fail("Demande commerciale introuvable", 404);
      let record;
      try { record = JSON.parse(row.record_json); } catch { return fail("Dossier commercial illisible", 500); }
      const expectedUpdatedAt = String(input.expectedUpdatedAt || "").trim();
      const currentUpdatedAt = String(row.updated_at || record.updatedAt || record.createdAt || "");
      if (!expectedUpdatedAt || !currentUpdatedAt || expectedUpdatedAt !== currentUpdatedAt)
        return fail("Le dossier commercial a changé depuis son chargement. Rechargez les demandes avant de réessayer.", 409);
      const previousStatus = String(record.status || "Reçue");
      record.status = status;
      record.updatedAt = now;
      const updatedJson = JSON.stringify(record);
      const results = await env.MELOVA_DB.batch([
        env.MELOVA_DB.prepare("UPDATE services_requests SET status = ?, updated_at = ?, record_json = ? WHERE reference = ? AND updated_at = ?")
          .bind(status, now, updatedJson, reference, expectedUpdatedAt),
        env.MELOVA_DB.prepare(
          "INSERT INTO services_audit (reference, action, actor, details, created_at) " +
          "SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM services_requests WHERE reference = ? AND updated_at = ? AND record_json = ?)"
        ).bind(reference, "status_changed", "admin", JSON.stringify({ from: previousStatus, to: status }), now,
          reference, now, updatedJson)
      ]);
      if (!results?.[0]?.meta?.changes) return fail("Le dossier commercial a changé entre-temps. Rechargez les demandes avant de réessayer.", 409);
      if (!results?.[1]?.meta?.changes) return fail("Le statut a été modifié, mais le journal d'audit n'a pas confirmé l'opération.", 500);
      return json({ ok: true, reference, status, previousStatus, updatedAt: now, audited: true });
    } catch { return fail("Mise à jour commerciale impossible dans D1", 500); }
  }
  if (path === "/api/admin/services/audit" && request.method === "GET") {
    if (!(await isAdmin(request, env))) return fail("Authentification administrateur requise", 401);
    if (!env.MELOVA_DB) return fail("Base D1 non configurée", 503);
    const reference = (url.searchParams.get("reference") || "").trim().toUpperCase();
    if (reference && !/^MS-[A-F0-9]{16}$/.test(reference)) return fail("Référence commerciale invalide");
    try {
      const query = reference
        ? env.MELOVA_DB.prepare("SELECT reference, action, actor, details, created_at FROM services_audit WHERE reference = ? ORDER BY created_at DESC LIMIT 200").bind(reference)
        : env.MELOVA_DB.prepare("SELECT reference, action, actor, details, created_at FROM services_audit ORDER BY created_at DESC LIMIT 500");
      const result = await query.all();
      return json({ ok: true, audit: result.results || [] });
    } catch { return fail("Lecture du journal commercial impossible", 500); }
  }
  if (path === "/api/events" && request.method === "POST") {
    const protection = await protectPublicSubmission(request, env, url, "ecoute", 8);
    if (protection) return protection;
    let payload, record;
    try {
      payload = await bodyJson(request);
      if (payload.event !== "new_request") return fail("Seule la création publique est autorisée ici", 403);
      record = normalizeRecord(payload.record);
    } catch (e) { return fail(e.message, 400); }
    const now = new Date().toISOString();
    try {
      // D1 batch keeps the request and its audit entry in one atomic operation.
      await env.MELOVA_DB.batch([
        env.MELOVA_DB.prepare(
          "INSERT INTO ecoute_records (reference, status, department, created_at, updated_at, record_json) VALUES (?, ?, ?, ?, ?, ?)"
        ).bind(record.reference, record.status, record.responsibleService, record.createdAt || now, now, JSON.stringify(record)),
        env.MELOVA_DB.prepare(
          "INSERT INTO ecoute_audit (reference, action, actor, details, created_at) VALUES (?, ?, ?, ?, ?)"
        ).bind(record.reference, "created", "public-form", "Nouvelle demande reçue", now)
      ]);
      return json({ ok: true, reference: record.reference, stored: true }, 201);
    } catch (e) {
      if (String(e.message).includes("UNIQUE")) return fail("Cette référence existe déjà. Réessayez.", 409);
      return fail("Enregistrement impossible dans D1", 500);
    }
  }
  if (path === "/api/track" && request.method === "GET") {
    const protection = await protectPublicTracking(request, env, url, "ecoute-track", 30);
    if (protection) return protection;
    const ref = (url.searchParams.get("reference") || "").trim().toUpperCase();
    if (!/^ME-[A-Z0-9-]{8,60}$/.test(ref)) return fail("Référence invalide");
    try {
      const row = await env.MELOVA_DB.prepare("SELECT record_json FROM ecoute_records WHERE reference = ?").bind(ref).first();
      if (!row) return json({ ok: true, record: null });
      const r = parseRecord(row);
      if (!r) return fail("Dossier illisible", 500);
      // Ne jamais exposer le sujet ni le service responsable sur le point public.
      return json({ ok: true, record: {
        reference: r.reference, status: r.status, createdAt: r.createdAt, updatedAt: r.updatedAt
      }});
    } catch { return fail("Lecture du registre impossible", 500); }
  }
  if (path === "/api/admin/records" && request.method === "GET") {
    if (!(await isAdmin(request, env))) return fail("Authentification administrateur requise", 401);
    if (!env.MELOVA_DB) return fail("Base D1 non configurée", 503);
    try {
      const result = await env.MELOVA_DB.prepare("SELECT record_json FROM ecoute_records ORDER BY created_at DESC LIMIT 500").all();
      return json({ ok: true, records: (result.results || []).map(parseRecord).filter(Boolean) });
    } catch { return fail("Lecture du registre impossible", 500); }
  }
  if (path === "/api/admin/update" && request.method === "POST") {
    if (!(await isAdmin(request, env))) return fail("Authentification administrateur requise", 401);
    const contentTypeError = requireJsonContentType(request);
    if (contentTypeError) return contentTypeError;
    if (!env.MELOVA_DB) return fail("Base D1 non configurée", 503);
    let record;
    try { const body = await bodyJson(request); record = normalizeRecord(body.record); }
    catch (e) { return fail(e.message, 400); }
    const now = new Date().toISOString();
    try {
      // V30 : lecture préalable + verrouillage optimiste, conservé en V31 pour éviter l'écrasement
      // silencieux d'une modification concurrente du même dossier.
      const currentRow = await env.MELOVA_DB.prepare(
        "SELECT record_json, updated_at FROM ecoute_records WHERE reference = ?"
      ).bind(record.reference).first();
      if (!currentRow) return fail("Dossier introuvable", 404);
      const currentRecord = parseRecord(currentRow);
      if (!currentRecord) return fail("Dossier existant illisible", 500);
      const expectedUpdatedAt = String(currentRow.updated_at || currentRecord.updatedAt || currentRecord.createdAt || "");
      if (!expectedUpdatedAt) return fail("Version du dossier indisponible. Rechargez le registre.", 409);
      record.updatedAt = now;
      const updatedJson = JSON.stringify(record);
      const results = await env.MELOVA_DB.batch([
        env.MELOVA_DB.prepare(
          "UPDATE ecoute_records SET status = ?, department = ?, updated_at = ?, record_json = ? WHERE reference = ? AND updated_at = ?"
        ).bind(record.status, record.responsibleService, now, updatedJson, record.reference, expectedUpdatedAt),
        env.MELOVA_DB.prepare(
          "INSERT INTO ecoute_audit (reference, action, actor, details, created_at) " +
          "SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM ecoute_records WHERE reference = ? AND updated_at = ? AND record_json = ?)"
        ).bind(record.reference, "updated", "admin",
          JSON.stringify({ fromStatus: currentRecord.status, toStatus: record.status,
            fromDepartment: currentRecord.responsibleService, toDepartment: record.responsibleService }),
          now, record.reference, now, updatedJson)
      ]);
      if (!results?.[0]?.meta?.changes)
        return fail("Le dossier a changé entre-temps. Rechargez le registre avant de réessayer.", 409);
      if (!results?.[1]?.meta?.changes)
        return fail("La modification n'a pas été confirmée dans le journal d'audit.", 500);
      const rows = await env.MELOVA_DB.prepare("SELECT record_json FROM ecoute_records ORDER BY created_at DESC LIMIT 500").all();
      return json({ ok: true, records: (rows.results || []).map(parseRecord).filter(Boolean), audited: true });
    } catch { return fail("Mise à jour du registre impossible", 500); }
  }
  return null;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      const requestId = crypto.randomUUID();
      let response;
      if (!["GET", "POST", "OPTIONS"].includes(request.method)) {
        response = json({ ok: false, error: "Méthode HTTP non autorisée" }, 405, { allow: "GET, POST, OPTIONS" });
      } else if (request.method === "OPTIONS") {
        response = new Response(null, { status: 204 });
      } else {
        try {
          response = await api(request, env, url);
          if (!response) response = fail("Route API introuvable", 404);
        } catch {
          response = fail("Erreur interne du service MELOVA", 500);
        }
      }
      // Identifiant de corrélation non fourni par le client : facilite le support sans exposer de données.
      const headers = new Headers(response.headers);
      headers.set("cache-control", "no-store");
      headers.set("x-content-type-options", "nosniff");
      headers.set("referrer-policy", "no-referrer");
      headers.set("x-frame-options", "DENY");
      headers.set("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
      headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
      headers.set("x-request-id", requestId);
      headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
      headers.set("x-permitted-cross-domain-policies", "none");
      headers.set("cross-origin-resource-policy", "same-origin");
      headers.set("cross-origin-opener-policy", "same-origin");
      if (request.method === "OPTIONS") headers.set("allow", "GET, POST, OPTIONS");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    return env.ASSETS.fetch(request);
  }
};
