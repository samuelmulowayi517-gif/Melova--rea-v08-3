import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const root = new URL('../', import.meta.url).pathname;
const html = fs.readFileSync(root + 'index.html', 'utf8');
const workerText = fs.readFileSync(root + '_worker.js', 'utf8');
for (const file of ['_headers', 'schema.sql', 'migrations/0001_initial.sql',
  'migrations/0002_services_audit.sql', 'migrations/0003_public_rate_limits.sql',
  'migrations/0004_rate_limit_maintenance.sql', 'migrations/0005_services_optimistic_concurrency.sql']) {
  assert.ok(fs.existsSync(root + file), `Missing deployment/migration file: ${file}`);
}


// Validate every inline JavaScript block independently.
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).filter(s => s.trim());
for (let i = 0; i < scripts.length; i++) new vm.Script(scripts[i], { filename: `index-inline-${i + 1}.js` });
assert.ok(scripts.length >= 20, `Expected many app modules; found ${scripts.length}`);
const staticHeaders = fs.readFileSync(root + '_headers', 'utf8');
assert.match(staticHeaders, /Content-Security-Policy:/, 'Static assets must define a CSP');
assert.match(staticHeaders, /object-src 'none'/, 'Static CSP must disable plugins/objects');

// Validate HTML IDs are unique.
const ids = [...html.matchAll(/\bid=["']([^"']+)["']/g)].map(m => m[1]);
assert.equal(ids.length, new Set(ids).size, 'Duplicate HTML id detected');

// Validate Worker syntax and V952 release markers.
execFileSync(process.execPath, ['--check', root + '_worker.js']);
assert.match(workerText, /MELOVA_ENGINE_HUB_V952/);
assert.match(workerText, /MELOVA_ECOSYSTEME_V952/);
assert.match(workerText, /\/api\/version/);
assert.match(workerText, /MELOVA_RATE_LIMIT_SECRET/);
assert.match(workerText, /HMAC/);
assert.match(workerText, /WHERE reference = \? AND updated_at = \?/,
  'V31 Écoute updates must use optimistic concurrency');
assert.match(workerText, /new Date\(\)\.toISOString\(\) \+ "#" \+ crypto\.randomUUID\(\)/,
  'V32 SERVICES version tokens must remain unique within the same millisecond');
assert.match(workerText, /La modification n'a pas été confirmée dans le journal d'audit/,
  'V31 Écoute updates must verify the audit write');
assert.match(workerText, /fromStatus: currentRecord.status/,
  'V31 audit details must retain the previous and new status');
assert.match(html, /version:'V952'/);
assert.match(workerText, /x-request-id/);
assert.match(workerText, /strict-transport-security/);
assert.match(workerText, /cross-origin-resource-policy/);
assert.match(html, /maximum 100 Mo/);
assert.match(workerText, /request\.body\.getReader\(\)/, 'Request bodies must be read with a bounded stream');
assert.match(workerText, /ROUTE_METHODS/, 'Known API routes must declare allowed methods');
const routeBlock = workerText.match(/const ROUTE_METHODS = \{([\s\S]*?)\n\};/);
assert.ok(routeBlock, 'ROUTE_METHODS block must be parseable');
const routeMethods = [...routeBlock[1].matchAll(/['"]([^'"]+)['"]\s*:\s*\[([^\]]+)\]/g)];
assert.ok(routeMethods.length >= 10, 'Expected the documented API route allowlist');
for (const [, route, methods] of routeMethods) {
  assert.match(route, /^\/api\//);
  assert.ok(methods.split(',').every(m => /GET|POST/.test(m)), `Unexpected method on ${route}`);
}


// Run the Cloudflare Worker in a minimal Node-compatible harness.
const workerModule = await import('data:text/javascript;base64,' + Buffer.from(workerText).toString('base64'));
const env = { ASSETS: { fetch: async () => new Response('asset') } };
const version = await workerModule.default.fetch(new Request('https://melova.test/api/version'), env);
assert.equal(version.status, 200);
const versionJson = await version.json();
assert.equal(versionJson.release, 'V952');
assert.match(version.headers.get('x-request-id') || '', /^[0-9a-f-]{36}$/i);
assert.equal(version.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');
assert.equal(version.headers.get('cache-control'), 'no-store');
assert.equal(version.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
const health = await workerModule.default.fetch(new Request('https://melova.test/api/health'), env);
assert.equal(health.status, 503, 'Health must fail closed without D1 configuration');
const unsupported = await workerModule.default.fetch(new Request('https://melova.test/api/version', { method: 'POST' }), env);
assert.equal(unsupported.status, 405);
assert.equal(unsupported.headers.get('allow'), 'GET');
assert.equal(unsupported.headers.get('cache-control'), 'no-store');
assert.equal(unsupported.headers.get('x-content-type-options'), 'nosniff');

const unknown = await workerModule.default.fetch(new Request('https://melova.test/api/not-found'), env);
assert.equal(unknown.status, 404);
assert.equal(unknown.headers.get('x-content-type-options'), 'nosniff');
const options = await workerModule.default.fetch(new Request('https://melova.test/api/version', { method: 'OPTIONS' }), env);
assert.equal(options.status, 204);


// OPTIONS responses must carry the API security headers too.
const optionsSecurity = await workerModule.default.fetch(new Request('https://melova.test/api/version', { method: 'OPTIONS' }), env);
assert.equal(optionsSecurity.status, 204);
assert.equal(optionsSecurity.headers.get('cache-control'), 'no-store');
assert.equal(optionsSecurity.headers.get('x-content-type-options'), 'nosniff');
assert.equal(optionsSecurity.headers.get('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
assert.match(optionsSecurity.headers.get('x-request-id') || '', /^[0-9a-f-]{36}$/i);
assert.equal(optionsSecurity.headers.get('strict-transport-security'), 'max-age=31536000; includeSubDomains');

// Exercise streamed request-size enforcement without relying on Content-Length.
const rateDb = {
  prepare() {
    return { bind() { return { first: async () => ({ hit_count: 1 }), run: async () => ({ success: true }) }; } };
  }
};
const protectedEnv = { ...env, MELOVA_DB: rateDb, MELOVA_RATE_LIMIT_SECRET: 'x'.repeat(32) };
const oversizedBody = JSON.stringify({ event: 'new_request', record: {}, padding: 'x'.repeat(21000) });
const oversizedRequest = new Request('https://melova.test/api/events', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: oversizedBody
});
const oversizedResponse = await workerModule.default.fetch(oversizedRequest, protectedEnv);
assert.equal(oversizedResponse.status, 400);
assert.match((await oversizedResponse.json()).error, /Payload trop volumineux/);

const malformedRequest = new Request('https://melova.test/api/events', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: '{invalid'
});
const malformedResponse = await workerModule.default.fetch(malformedRequest, protectedEnv);
assert.equal(malformedResponse.status, 400);

const adminNoToken = await workerModule.default.fetch(new Request('https://melova.test/api/admin/records'), env);
assert.equal(adminNoToken.status, 401);

// Additional V29 form/API checks with a deterministic D1 adapter.
const storedServices = new Map();
const fakeDb = {
  prepare(sql) {
    let params = [];
    return {
      bind(...values) { params = values; return this; },
      async first() {
        if (sql.includes('INSERT INTO public_rate_limits')) return { hit_count: 1 };
        if (sql.includes('SELECT record_json, updated_at FROM services_requests WHERE reference')) {
          const row = storedServices.get(params[0]);
          return row ? { record_json: row.record_json, updated_at: row.updated_at } : null;
        }
        if (sql.includes('SELECT record_json, updated_at FROM services_requests ORDER BY')) {
          return { results: [...storedServices.values()].map(row => ({ record_json: row.record_json, updated_at: row.updated_at })) };
        }
        if (sql.includes('SELECT status, created_at, updated_at FROM services_requests')) {
          const row = storedServices.get(params[0]);
          return row ? { status: row.status, category: row.category, created_at: row.created_at, updated_at: row.updated_at } : null;
        }
        if (sql.includes('SELECT 1')) return { ok: 1 };
        return null;
      },
      async run() {
        if (sql.includes('INSERT INTO services_requests')) {
          storedServices.set(params[0], { reference: params[0], status: params[1], category: params[2], created_at: params[3], updated_at: params[4], record_json: params[5] });
        }
        return { success: true, meta: { changes: 1 } };
      },
      async all() { return { results: sql.includes('SELECT record_json, updated_at FROM services_requests ORDER BY') ? [...storedServices.values()].map(row => ({ record_json: row.record_json, updated_at: row.updated_at })) : [] }; }
    };
  },
  async batch() { return [{ meta: { changes: 1 } }, { meta: { changes: 1 } }]; }
};
const v28Env = { ...env, MELOVA_DB: fakeDb, MELOVA_RATE_LIMIT_SECRET: 'r'.repeat(40), MELOVA_ADMIN_TOKEN: 'a'.repeat(40) };
// V29 readiness must fail closed if either required server secret is missing.
const statusWithoutAdmin = await workerModule.default.fetch(
  new Request('https://melova.test/api/engines/status'),
  { ...v28Env, MELOVA_ADMIN_TOKEN: undefined }
);
assert.equal(statusWithoutAdmin.status, 503, 'Global readiness must fail without the admin token');
assert.equal((await statusWithoutAdmin.json()).security.adminTokenConfigured, false);
const statusReady = await workerModule.default.fetch(
  new Request('https://melova.test/api/engines/status'), v28Env
);
assert.equal(statusReady.status, 200, 'Global readiness should pass with D1 schema and both secrets');
assert.equal((await statusReady.json()).ok, true);
const healthWithoutAdmin = await workerModule.default.fetch(
  new Request('https://melova.test/api/health'),
  { ...v28Env, MELOVA_ADMIN_TOKEN: undefined }
);
assert.equal(healthWithoutAdmin.status, 503, 'Health must fail without the admin token');
assert.equal((await healthWithoutAdmin.json()).configReady, false);
const healthReady = await workerModule.default.fetch(
  new Request('https://melova.test/api/health'), v28Env
);
assert.equal(healthReady.status, 200, 'Health should pass with both required secrets');

const postJson = (url, payload, headers = {}) => new Request(url, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload)
});
const invalidOrigin = await workerModule.default.fetch(postJson('https://melova.test/api/services/requests', {
  client: 'Test', email: 'test@example.com', category: 'Design', subject: 'Logo', description: 'Brief', consent: true
}, { origin: 'https://attacker.example' }), v28Env);
assert.equal(invalidOrigin.status, 403, 'Cross-origin public submission must be rejected');
const wrongContentType = await workerModule.default.fetch(new Request('https://melova.test/api/services/requests', {
  method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello'
}), v28Env);
assert.equal(wrongContentType.status, 415, 'Public submission must require JSON');
const noConsent = await workerModule.default.fetch(postJson('https://melova.test/api/services/requests', {
  client: 'Test', email: 'test@example.com', category: 'Design', subject: 'Logo', description: 'Brief', consent: false
}), v28Env);
assert.equal(noConsent.status, 400, 'Services request must require consent');
assert.equal(storedServices.size, 0, 'Invalid requests must not be stored');
const validService = await workerModule.default.fetch(postJson('https://melova.test/api/services/requests', {
  client: 'Test Client', email: 'test@example.com', category: 'Design', subject: 'Logo', description: 'Create a visual identity', consent: true
}), v28Env);
assert.equal(validService.status, 201, 'Valid Services request should be accepted');
const createdService = await validService.json();
assert.match(createdService.reference, /^MS-[A-F0-9]{16}$/);
assert.equal(storedServices.size, 1);
assert.match(workerText, /protectPublicTracking/, 'Public tracking endpoints must use anti-enumeration rate limiting');
assert.match(workerText, /Ne jamais exposer le sujet ni le service responsable/, 'Écoute public tracking must not expose private case details');
// V36: les consultations de suivi ne peuvent pas être déclenchées depuis une origine tierce.
const crossOriginServicesTrack = await workerModule.default.fetch(new Request(
  `https://melova.test/api/services/track?reference=${createdService.reference}`,
  { headers: { origin: 'https://attacker.example' } }
), v28Env);
assert.equal(crossOriginServicesTrack.status, 403, 'Cross-origin tracking must be rejected before consuming quota');
const fetchSiteEcouteTrack = await workerModule.default.fetch(new Request(
  'https://melova.test/api/track?reference=ME-ABCDEFGH',
  { headers: { 'sec-fetch-site': 'cross-site' } }
), v28Env);
assert.equal(fetchSiteEcouteTrack.status, 403, 'Cross-site Écoute tracking must be rejected');

// V36 : le quota public de suivi exige une adresse réseau Cloudflare exploitable.
const missingTrackingIp = await workerModule.default.fetch(new Request(
  `https://melova.test/api/services/track?reference=${createdService.reference}`
), v28Env);
assert.equal(missingTrackingIp.status, 503, 'Tracking must fail closed when the Cloudflare client IP is missing');
const malformedTrackingIp = await workerModule.default.fetch(new Request(
  `https://melova.test/api/services/track?reference=${createdService.reference}`,
  { headers: { 'cf-connecting-ip': 'not-an-ip' } }
), v28Env);
assert.equal(malformedTrackingIp.status, 503, 'Tracking must reject malformed client IP metadata');

// V952 : validation stricte des formats IPv4/IPv6.
for (const invalidIp of ['256.1.2.3', '192.168.001.1', '1.2.3', '2001:::1',
  '2001:db8::gggg', '2001:db8:0:0:0:0:0:0:1', 'fe80::1%eth0',
  ':2001:db8:0:0:0:0:0:1', '2001:db8:0:0:0:0:0:1:']) {
  const response = await workerModule.default.fetch(new Request(
    `https://melova.test/api/services/track?reference=${createdService.reference}`,
    { headers: { 'cf-connecting-ip': invalidIp } }
  ), v28Env);
  assert.equal(response.status, 503, `Tracking must reject invalid IP: ${invalidIp}`);
}
for (const validIp of ['203.0.113.8', '2001:db8::1', '::1', '::ffff:192.0.2.128']) {
  const response = await workerModule.default.fetch(new Request(
    `https://melova.test/api/services/track?reference=${createdService.reference}`,
    { headers: { 'cf-connecting-ip': validIp } }
  ), v28Env);
  assert.equal(response.status, 200, `Tracking must accept valid IP: ${validIp}`);
}
const serviceTrack = await workerModule.default.fetch(new Request(
  `https://melova.test/api/services/track?reference=${createdService.reference}`,
  { headers: { 'cf-connecting-ip': '203.0.113.8' } }
), v28Env);
assert.equal(serviceTrack.status, 200);
const serviceTrackJson = await serviceTrack.json();
assert.equal(serviceTrackJson.request.status, 'Reçue');
assert.equal(Object.hasOwn(serviceTrackJson.request, 'category'), false, 'Public Services tracking must not expose commercial category');
assert.equal(Object.hasOwn(serviceTrackJson.request, 'updatedAt'), true, 'Public tracking must expose last update time');
assert.equal(serviceTrack.headers.get('cache-control'), 'no-store');
const adminBadToken = await workerModule.default.fetch(new Request('https://melova.test/api/admin/services/requests', {
  headers: { authorization: 'Bearer wrong-token' }
}), v28Env);
assert.equal(adminBadToken.status, 401, 'Invalid admin token must be rejected');


// V29: privileged write endpoints reject non-JSON payloads even after authentication.
const adminHeaders = { authorization: `Bearer ${'a'.repeat(40)}` };

// V31: SERVICES returns an optimistic-concurrency token and rejects stale/missing versions.
const serviceAdminList = await workerModule.default.fetch(new Request('https://melova.test/api/admin/services/requests', { headers: adminHeaders }), v28Env);
assert.equal(serviceAdminList.status, 200);
const listedService = (await serviceAdminList.json()).requests[0];
assert.ok(listedService.updatedAt, 'Services admin list must expose its version token');
const missingVersionUpdate = await workerModule.default.fetch(postJson('https://melova.test/api/admin/services/update', { reference: createdService.reference, status: 'En analyse' }, adminHeaders), v28Env);
assert.equal(missingVersionUpdate.status, 409, 'Services updates without the loaded version must be rejected');


const adminWrongType = await workerModule.default.fetch(new Request('https://melova.test/api/admin/services/update', {
  method: 'POST', headers: { ...adminHeaders, 'content-type': 'text/plain' }, body: 'status=Livrée'
}), v28Env);
assert.equal(adminWrongType.status, 415, 'Admin Services update must require JSON');
const adminEcouteWrongType = await workerModule.default.fetch(new Request('https://melova.test/api/admin/update', {
  method: 'POST', headers: { ...adminHeaders, 'content-type': 'text/plain' }, body: 'record=invalid'
}), v28Env);
assert.equal(adminEcouteWrongType.status, 415, 'Admin Écoute update must require JSON');

// V29: the public submission limit must stop a request after its configured threshold.
const limitedDb = {
  prepare() {
    return { bind() { return { first: async () => ({ hit_count: 7 }), run: async () => ({ success: true }) }; } };
  }
};
const limitedEnv = { ...v28Env, MELOVA_DB: limitedDb };
const overLimit = await workerModule.default.fetch(postJson('https://melova.test/api/services/requests', {
  client: 'Test Client', email: 'test@example.com', category: 'Design', subject: 'Logo',
  description: 'Create a visual identity', consent: true
}), limitedEnv);
assert.equal(overLimit.status, 429, 'Public Services submissions must enforce the configured limit');
assert.equal(overLimit.headers.get('retry-after') !== null, true, 'Rate limit response must provide Retry-After');

console.log(JSON.stringify({
  inlineScripts: scripts.length,
  htmlIds: ids.length,
  uniqueHtmlIds: new Set(ids).size,
  workerSyntax: 'OK',
  versionEndpoint: 'OK',
  requestCorrelationIds: 'OK',
  uniformApiSecurityHeaders: 'OK',
  securityHeaders: 'OK',
  routeMethodAllowlist: 'OK',
  apiNotFound: 'OK',
  optionsPreflight: 'OK',
  healthFailsClosedWithoutD1: 'OK',
  optionsSecurityHeaders: 'OK',
  streamedBodyLimit: 'OK',
  malformedJsonRejected: 'OK',
  adminAuthenticationRequired: 'OK',
  unsupportedMethodRejected: 'OK',
  crossOriginRejected: 'OK',
  jsonContentTypeRequired: 'OK',
  servicesConsentRequired: 'OK',
  servicesCreateAndTrackWithMockD1: 'OK',
  invalidAdminTokenRejected: 'OK',
  globalReadinessRequiresAdminSecret: 'OK',
  healthRequiresBothSecrets: 'OK',
  adminServicesJsonContentType: 'OK',
  adminEcouteJsonContentType: 'OK',
  servicesOptimisticConcurrencyToken: 'OK',
  ecouteOptimisticConcurrency: 'OK',
  ecouteAuditWriteVerification: 'OK',
  publicSubmissionRateLimit: 'OK',
  publicTrackingRateLimit: 'OK',
  publicTrackingOriginProtection: 'OK',
  publicTrackingRequiresValidClientIp: 'OK',
  publicTrackingDataMinimization: 'OK',
  staticContentSecurityPolicy: 'OK'
}, null, 2));
