// CF Installer backend — API v1
// Deploys third-party VPN panels onto the caller's own Cloudflare account.
// The caller's Cloudflare API token is the credential for every operation;
// it is used only for the request that carries it and is never stored.

const APP_VERSION = '8.0.0';
const COMPATIBILITY_DATE = '2025-01-01';
const ALLOWED_ORIGINS = new Set([
  'https://arshia8058.github.io',
  'https://arshiyashams675-sudo.github.io',
  'https://idvdjd8388.github.io',
  'http://localhost',
  'http://127.0.0.1',
]);
const PROTECTED_WORKERS = new Set(['cf-installer-backend', 'cf-installer-bot', 'cf_installer']);
const MAX_JSON_BYTES = 64 * 1024;
const MAX_OBFUSCATE_BYTES = 2 * 1024 * 1024;
// String-encoding a multi-megabyte bundle costs more CPU than a free-plan
// Worker request allows, so very large panels deploy unobfuscated instead
// of failing.
const OBFUSCATE_MAX_SOURCE = 1_500_000;

// Panel catalogue. `vars` values are generated per install; `passwordVar`
// names the variable that receives the generated admin password.
const PANELS = {
  nahan:   { repo: 'itsyebekhe/nahan',        file: 'worker.encoded.js', d1: ['IOT_DB'],   kv: [],           path: '' },
  edge:    { repo: 'cmliu/edgetunnel',        file: '_worker.js',        d1: [],           kv: ['KV'],       path: '/admin', passwordVar: 'ADMIN', uuidVar: 'UUID', extraVars: () => ({ OFF_LOG: '1' }) },
  cfnew:   { repo: 'byjoey/cfnew',            file: '明文源吗',           d1: [],           kv: ['C'],        path: null, uuidVar: 'u' },
  nova:    { repo: 'IRNova/NovaWorker',       file: '_worker.js',        d1: [],           kv: ['KV'],       path: '/admin', passwordVar: 'ADMIN', uuidVar: 'UUID', extraVars: () => ({ KEY: randomToken(32), OFF_LOG: '1' }) },
  edgtun:  { repo: '6Kmfi6HP/EDtunnel',       file: '_worker.js',        d1: [],           kv: [],           path: '', uuidVar: 'UUID' },
  fox:     { repo: 'code3-dev/foxcloud',      file: 'worker.js', release: 'v1.0.0', d1: [], kv: [],           path: '/sub', uuidVar: 'UUID', extraVars: () => ({ PROXY_IP: '172.66.45.9:443' }) },
  amcf:    { repo: 'amclubs/am-cf-tunnel',    file: '_worker.js',        d1: [],           kv: ['amclubs'],  path: '/', uuidVar: 'UUID' },
  vtpanel: { repo: 'bayueqi/ZQ-VTPanel',      file: '_worker.js',        d1: [],           kv: ['JKPanel'],  path: '/', passwordVar: 'PASSWORD' },
  v2ray:   { repo: 'vfarid/v2ray-worker',     file: 'worker.js', release: 'v2.4',   d1: [], kv: ['settings'], path: '/' },
};

const PANEL_LOOK = {
  nova:    { name: 'Nova Proxy',    icon: '🚀', path: '/admin' },
  edge:    { name: 'EdgeTunnel',    icon: '🌐', path: '/admin' },
  nahan:   { name: 'Nahan',         icon: '🛡️', path: '/' },
  edgtun:  { name: 'EDtunnel',      icon: '⚡', path: '/' },
  fox:     { name: 'FoxCloud',      icon: '🦊', path: '/sub' },
  amcf:    { name: 'AMCF',          icon: '🔗', path: '/' },
  vtpanel: { name: 'VTPanel',       icon: '📺', path: '/' },
  v2ray:   { name: 'v2ray-worker',  icon: '🔧', path: '/' },
  cfnew:   { name: 'Cfnew',         icon: '🌟', path: '/' },
  unknown: { name: 'Unknown',       icon: '⚙️', path: '/' },
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const origin = requestOrigin(request);
    const cors = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      if (origin && !ALLOWED_ORIGINS.has(origin)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: cors });
    }

    if (url.pathname === '/health' || url.pathname === '/v1/health') {
      return json({ ok: true, ts: Date.now(), version: 'v1', appVersion: APP_VERSION }, 200, cors);
    }

    const legacy = {
      '/deploy': '/v1/deploy',
      '/list-workers': '/v1/list-workers',
      '/delete-worker': '/v1/delete-worker',
      '/get-subdomain': '/v1/get-subdomain',
      '/github': '/v1/github',
      '/cf': '/v1/cf',
    };
    if (legacy[url.pathname]) {
      return Response.redirect(url.origin + legacy[url.pathname] + url.search, 308);
    }

    // CORS is a browser boundary, not authentication: requests without an
    // Origin (curl, install.sh, server-to-server) are allowed through and
    // still need a valid Cloudflare token for anything that matters.
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return json(errorBody('Unauthorized origin', 'UNAUTHORIZED', 'AUTH_ERROR'), 403, cors);
    }

    if (!rateLimit(request, url.pathname)) {
      return json(errorBody('درخواست‌ها بیش از حد مجاز است — کمی صبر کنید', 'RATE_LIMITED', 'RATE_LIMIT_ERROR'), 429, cors);
    }

    try {
      switch (url.pathname) {
        case '/v1/github': return await githubProxy(request, cors);
        case '/v1/cf': return await cfProxy(request, cors);
        case '/v1/obfuscate': return await obfuscateEndpoint(request, cors);
        case '/v1/panel-source': return await panelSource(request, cors);
        case '/v1/deploy': return await deploy(request, cors);
        case '/v1/get-subdomain': return await getSubdomain(request, cors);
        case '/v1/list-workers': return await listWorkers(request, cors);
        case '/v1/delete-worker': return await deleteWorker(request, cors);
        default:
          return json(errorBody('Not found', 'NOT_FOUND', 'NOT_FOUND_ERROR', { path: url.pathname }), 404, cors);
      }
    } catch (e) {
      const cat = classifyError(e, 'SERVER_ERROR');
      return json({ success: false, error: cat.message, code: cat.code, category: cat.category }, 500, cors);
    }
  },
};

// ---------- helpers ----------

function requestOrigin(request) {
  const origin = request.headers.get('Origin');
  if (origin) {
    try { return new URL(origin).origin; } catch { return origin; }
  }
  const referer = request.headers.get('Referer');
  if (referer) {
    try { return new URL(referer).origin; } catch { return null; }
  }
  return null;
}

function corsHeaders(origin) {
  const headers = {
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-CF-Path,X-CF-Method,X-GitHub-Url',
    'Access-Control-Expose-Headers': 'Location',
    Vary: 'Origin',
  };
  if (origin && ALLOWED_ORIGINS.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function json(data, status = 200, cors = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...cors },
  });
}

function errorBody(message, code, category, extra = {}) {
  return { success: false, error: message, code, category, ...extra };
}

// Best-effort per-isolate rate limiting. It blunts casual abuse of the
// public proxy endpoints; it is not a hard quota.
const rateBuckets = new Map();
function rateLimit(request, path) {
  const limits = { '/v1/deploy': 12, '/v1/github': 60, '/v1/cf': 60, '/v1/obfuscate': 30, '/v1/panel-source': 30 };
  const limit = limits[path] ?? 120;
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = `${path}:${ip}`;
  const now = Date.now();
  const bucket = (rateBuckets.get(key) || []).filter((t) => now - t < 60_000);
  if (bucket.length >= limit) { rateBuckets.set(key, bucket); return false; }
  bucket.push(now);
  rateBuckets.set(key, bucket);
  if (rateBuckets.size > 5000) rateBuckets.clear();
  return true;
}

async function readJson(request, maxBytes = MAX_JSON_BYTES) {
  const text = await request.text();
  if (text.length > maxBytes) throw Object.assign(new Error('Request body too large'), { code: 'BODY_TOO_LARGE' });
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { throw Object.assign(new Error('Invalid JSON body'), { code: 'INVALID_JSON' }); }
}

function validToken(token) {
  return typeof token === 'string' && token.length >= 20 && token.length <= 512 && !/\s/.test(token);
}

function randomToken(length) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

function classifyCFError(cfRes) {
  const err = cfRes?.errors?.[0];
  if (!err) return { code: 'UNKNOWN_ERROR', category: 'SERVER_ERROR', message: 'خطای ناشناخته' };
  const code = err.code;
  const msg = err.message || '';
  if (code === 10000 || /authentication/i.test(msg)) return { code: 'AUTH_FAILED', category: 'AUTH_ERROR', message: msg || 'احراز هویت ناموفق' };
  if (code === 10001) return { code: 'INVALID_TOKEN', category: 'AUTH_ERROR', message: msg };
  if (code === 11006 || code === 429) return { code: 'RATE_LIMITED', category: 'RATE_LIMIT_ERROR', message: 'محدودیت نرخ — لطفاً کمی صبر کنید' };
  if (code === 10007 || code === 10005) return { code: 'PERMISSION_DENIED', category: 'AUTH_ERROR', message: 'دسترسی کافی نیست — توکن را با دسترسی‌های لازم بسازید' };
  if (code === 10002) return { code: 'NOT_FOUND', category: 'NOT_FOUND_ERROR', message: msg };
  if (code === 10026) return { code: 'WORKER_LIMIT', category: 'QUOTA_ERROR', message: 'سقف تعداد Worker پر شده' };
  if (code >= 500 && code < 600) return { code: 'CF_SERVER_ERROR', category: 'SERVER_ERROR', message: msg };
  return { code: `CF_${code}`, category: 'SERVER_ERROR', message: msg };
}

function classifyError(e, fallbackCategory) {
  const msg = e?.message || String(e);
  if (e?.code === 'INVALID_JSON' || e?.code === 'BODY_TOO_LARGE') {
    return { code: e.code, category: 'VALIDATION_ERROR', message: msg };
  }
  if (/fetch|network/i.test(msg)) return { code: 'NETWORK_ERROR', category: 'NETWORK_ERROR', message: msg };
  if (/timeout|timed out|aborted/i.test(msg)) return { code: 'TIMEOUT', category: 'NETWORK_ERROR', message: msg };
  return { code: 'INTERNAL_ERROR', category: fallbackCategory || 'SERVER_ERROR', message: msg };
}

// Cloudflare API call. Only idempotent GETs are retried; retrying a create
// could provision duplicate D1/KV resources.
async function cfApi(token, path, method = 'GET', body = null) {
  const attempts = method === 'GET' ? 3 : 1;
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const opts = {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(20_000),
      };
      if (body !== null) opts.body = typeof body === 'string' ? body : JSON.stringify(body);
      const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, opts);
      const text = await r.text();
      let parsed;
      try { parsed = JSON.parse(text); }
      catch { return { success: false, errors: [{ code: r.status, message: text.slice(0, 300) || `HTTP ${r.status}` }] }; }
      const retryable = !parsed.success && parsed.errors?.some((e) => e.code === 429 || (e.code >= 500 && e.code < 600));
      if (retryable && attempt < attempts - 1) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      return parsed;
    } catch (e) {
      lastError = e;
      if (attempt < attempts - 1) await sleep(300 * 2 ** attempt);
    }
  }
  return { success: false, errors: [{ code: 0, message: lastError?.message || 'max retries exceeded' }] };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function resolveAccount(token, accountId) {
  const ar = await cfApi(token, '/accounts?per_page=50');
  if (!ar.success || !ar.result?.length) return { error: ar };
  const acc = accountId ? ar.result.find((a) => a.id === accountId) : ar.result[0];
  if (!acc) return { notFound: true };
  return { account: acc };
}

// ---------- panel source download ----------

function panelSourceUrls(panel) {
  const f = encodeURIComponent(panel.file);
  const urls = [];
  if (panel.release) urls.push(`https://github.com/${panel.repo}/releases/download/${panel.release}/${f}`);
  urls.push(
    `https://raw.githubusercontent.com/${panel.repo}/refs/heads/main/${f}`,
    `https://raw.githubusercontent.com/${panel.repo}/refs/heads/master/${f}`,
    `https://cdn.jsdelivr.net/gh/${panel.repo}@main/${f}`,
    `https://cdn.jsdelivr.net/gh/${panel.repo}@master/${f}`,
  );
  return urls;
}

function looksLikeWorkerCode(code) {
  if (!code || code.length < 200) return false;
  if (/^\s*<!doctype html/i.test(code) || /^\s*<html/i.test(code)) return false;
  // A single-module upload cannot resolve relative imports.
  if (/^\s*import\s[^'"]*['"]\.\.?\//m.test(code) || /^\s*export\s[^'"]*from\s+['"]\.\.?\//m.test(code)) return false;
  // Bundled/obfuscated panels often end with `export { x as default }`
  // (EDtunnel, Nahan, FoxCloud, v2ray-worker) instead of `export default`.
  return /export\s+default|export\s*\{[^}]*\bas\s+default\b|addEventListener\s*\(\s*['"]fetch['"]/.test(code);
}

async function downloadPanelCode(panel) {
  for (const u of panelSourceUrls(panel)) {
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'cf-installer' } });
      if (!r.ok) continue;
      const text = await r.text();
      if (looksLikeWorkerCode(text)) return text;
    } catch { /* try next mirror */ }
  }
  return null;
}

// ---------- endpoints ----------

async function githubProxy(request, cors) {
  const target = request.headers.get('X-GitHub-Url');
  if (!target) return json(errorBody('Missing X-GitHub-Url', 'MISSING_HEADER', 'VALIDATION_ERROR'), 400, cors);
  let u;
  try { u = new URL(target); } catch { return json(errorBody('Invalid X-GitHub-Url', 'INVALID_URL', 'VALIDATION_ERROR'), 400, cors); }
  const allowedHosts = ['github.com', 'raw.githubusercontent.com', 'cdn.jsdelivr.net', 'objects.githubusercontent.com'];
  if (u.protocol !== 'https:' || !allowedHosts.includes(u.hostname)) {
    return json(errorBody(`Host not allowed: ${u.hostname}`, 'HOST_NOT_ALLOWED', 'VALIDATION_ERROR'), 403, cors);
  }
  try {
    const r = await fetch(u.toString(), { signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': 'cf-installer' } });
    // Redirects (release assets) must land on an allowed host too.
    const finalHost = new URL(r.url).hostname;
    if (!allowedHosts.includes(finalHost)) {
      return json(errorBody(`Redirect host not allowed: ${finalHost}`, 'HOST_NOT_ALLOWED', 'VALIDATION_ERROR'), 403, cors);
    }
    const text = await r.text();
    if (text.length > 8 * 1024 * 1024) return json(errorBody('Response too large', 'TOO_LARGE', 'VALIDATION_ERROR'), 502, cors);
    return new Response(text, { status: r.status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...cors } });
  } catch (e) {
    const cat = classifyError(e, 'NETWORK_ERROR');
    return json(errorBody(cat.message, cat.code, cat.category), 502, cors);
  }
}

// Narrow Cloudflare proxy used by the web UI's "update worker" flow: read a
// script's metadata, or upload a new version of a script. Nothing else.
async function cfProxy(request, cors) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!validToken(token)) return json(errorBody('Missing or invalid Authorization', 'MISSING_AUTH', 'AUTH_ERROR'), 401, cors);
  const path = request.headers.get('X-CF-Path') || '';
  const method = (request.headers.get('X-CF-Method') || 'GET').toUpperCase();
  const scriptPath = /^\/accounts\/[0-9a-f]{32}\/workers\/scripts\/[a-z0-9][a-z0-9-]{0,62}$/i;
  const readPaths = [/^\/user\/tokens\/verify$/, /^\/accounts$/, /^\/user$/, scriptPath];
  const allowed = method === 'GET'
    ? readPaths.some((re) => re.test(path))
    : method === 'PUT' && scriptPath.test(path);
  if (!allowed) {
    return json(errorBody(`Path/method not allowed: ${method} ${path}`, 'PATH_NOT_ALLOWED', 'VALIDATION_ERROR'), 403, cors);
  }
  try {
    const opts = { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) };
    if (method !== 'GET') {
      const ct = request.headers.get('Content-Type') || '';
      if (ct.includes('multipart/form-data')) {
        opts.body = await request.formData();
      } else {
        opts.body = await request.text();
        opts.headers['Content-Type'] = 'application/json';
      }
    }
    const r = await fetch(`https://api.cloudflare.com/client/v4${path}`, opts);
    const text = await r.text();
    try {
      const j = JSON.parse(text);
      if (!j.success && j.errors) {
        const cat = classifyCFError(j);
        return json({ ...j, code: cat.code, category: cat.category }, r.status, cors);
      }
    } catch { /* pass through */ }
    return new Response(text, { status: r.status, headers: { 'Content-Type': 'application/json', ...cors } });
  } catch (e) {
    const cat = classifyError(e, 'NETWORK_ERROR');
    return json(errorBody(cat.message, cat.code, cat.category), 502, cors);
  }
}

async function obfuscateEndpoint(request, cors) {
  if (request.method !== 'POST') return json(errorBody('Method not allowed', 'METHOD_NOT_ALLOWED', 'VALIDATION_ERROR'), 405, cors);
  const body = await readJson(request, MAX_OBFUSCATE_BYTES);
  if (typeof body.code !== 'string' || !body.code) {
    return json(errorBody('Missing code', 'MISSING_CODE', 'VALIDATION_ERROR'), 400, cors);
  }
  if (body.code.length > OBFUSCATE_MAX_SOURCE) {
    return json({ success: true, code: body.code, obfuscated: false, reason: 'source-too-large' }, 200, cors);
  }
  const { code, key } = obfuscateCode(body.code);
  return json({ success: true, code, obfuscated: true, obfuscationKey: key }, 200, cors);
}

async function panelSource(request, cors) {
  if (request.method !== 'POST') return json(errorBody('Method not allowed', 'METHOD_NOT_ALLOWED', 'VALIDATION_ERROR'), 405, cors);
  const body = await readJson(request);
  const panel = PANELS[body.panelType];
  if (!panel) return json(errorBody('پنل نامعتبر', 'INVALID_PANEL', 'VALIDATION_ERROR'), 400, cors);
  const code = await downloadPanelCode(panel);
  if (!code) return json(errorBody('کد منبع یافت نشد', 'SOURCE_NOT_FOUND', 'NOT_FOUND_ERROR'), 502, cors);
  return new Response(code, { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...cors } });
}

async function deploy(request, cors) {
  if (request.method !== 'POST') return json(errorBody('Method not allowed', 'METHOD_NOT_ALLOWED', 'VALIDATION_ERROR'), 405, cors);
  const body = await readJson(request);
  const { token, accountId, panelType } = body;
  const installMode = body.installMode === 'obfuscated' ? 'obfuscated' : 'normal';
  const logs = [];
  const log = (msg) => logs.push(msg);

  if (!validToken(token)) {
    return json({ ...errorBody('توکن نامعتبر — توکن را از dashboard.cloudflare.com بگیرید', 'INVALID_TOKEN_FORMAT', 'VALIDATION_ERROR'), logs }, 400, cors);
  }
  if (panelType !== 'validate' && !PANELS[panelType]) {
    return json({ ...errorBody('پنل نامعتبر', 'INVALID_PANEL', 'VALIDATION_ERROR'), logs }, 400, cors);
  }
  if (accountId !== undefined && !/^[0-9a-f]{32}$/i.test(accountId)) {
    return json({ ...errorBody('شناسه حساب نامعتبر', 'INVALID_ACCOUNT_ID', 'VALIDATION_ERROR'), logs }, 400, cors);
  }

  log('شروع استقرار...');
  log('اعتبارسنجی توکن...');
  const vr = await cfApi(token, '/user/tokens/verify');
  if (!vr.success) {
    const cat = classifyCFError(vr);
    return json({ success: false, logs, error: `توکن نامعتبر: ${vr.errors?.[0]?.message || cat.message}`, code: cat.code, category: cat.category }, 200, cors);
  }

  log('دریافت اطلاعات حساب...');
  const resolved = await resolveAccount(token, accountId);
  if (resolved.notFound) {
    return json({ success: false, logs, error: 'حساب یافت نشد', code: 'ACCOUNT_NOT_FOUND', category: 'NOT_FOUND_ERROR' }, 200, cors);
  }
  if (!resolved.account) {
    const cat = classifyCFError(resolved.error);
    return json({ success: false, logs, error: 'حسابی یافت نشد', code: cat.code, category: cat.category }, 200, cors);
  }
  const aid = resolved.account.id;
  log(`حساب: ${resolved.account.name || aid}`);

  if (panelType === 'validate') {
    return json({ success: true, logs, accountName: resolved.account.name, accountId: aid }, 200, cors);
  }

  const panel = PANELS[panelType];
  const suffix = randomToken(8).toLowerCase();
  const workerName = `srv-${suffix}`;

  log('دانلود کد منبع...');
  let code = await downloadPanelCode(panel);
  if (!code) {
    return json({ success: false, logs, error: 'کد منبع یافت نشد', code: 'SOURCE_NOT_FOUND', category: 'NOT_FOUND_ERROR' }, 200, cors);
  }
  log(`کد دانلود شد: ${(code.length / 1024).toFixed(0)}KB`);

  let obfuscationKey = null;
  let effectiveMode = installMode;
  if (installMode === 'obfuscated') {
    if (code.length > OBFUSCATE_MAX_SOURCE) {
      effectiveMode = 'normal';
      log('⚠️ حجم کد پنل زیاد است؛ برای جلوگیری از خطای CPU بدون Obfuscation نصب شد');
    } else {
      const result = obfuscateCode(code);
      code = result.code;
      obfuscationKey = result.key;
      log('🔒 Obfuscation اعمال شد (رمزگذاری رشته‌ها)');
    }
  }

  // Provision bindings. A panel without its D1/KV binding is broken, so a
  // provisioning failure aborts the deploy and cleans up what was created.
  const bindings = [];
  const created = { d1: [], kv: [] };
  const cleanup = async () => {
    for (const id of created.d1) await cfApi(token, `/accounts/${aid}/d1/database/${id}`, 'DELETE');
    for (const id of created.kv) await cfApi(token, `/accounts/${aid}/storage/kv/namespaces/${id}`, 'DELETE');
  };

  for (const name of panel.d1) {
    log(`ساخت D1: ${name}...`);
    const r = await cfApi(token, `/accounts/${aid}/d1/database`, 'POST', { name: `d1-${suffix}` });
    if (!r.success) {
      const cat = classifyCFError(r);
      await cleanup();
      return json({ success: false, logs, error: `خطای ساخت D1: ${cat.message}`, code: cat.code, category: cat.category }, 200, cors);
    }
    created.d1.push(r.result.uuid);
    bindings.push({ name, type: 'd1', id: r.result.uuid });
    log('D1 ساخته شد ✅');
  }
  for (const name of panel.kv) {
    log(`ساخت KV: ${name}...`);
    const r = await cfApi(token, `/accounts/${aid}/storage/kv/namespaces`, 'POST', { title: `kv-${suffix}` });
    if (!r.success || !r.result?.id) {
      const cat = classifyCFError(r);
      await cleanup();
      return json({ success: false, logs, error: `خطای ساخت KV: ${cat.message}`, code: cat.code, category: cat.category }, 200, cors);
    }
    created.kv.push(r.result.id);
    bindings.push({ name, type: 'kv_namespace', namespace_id: r.result.id });
    log('KV ساخته شد ✅');
  }

  const vars = { PANEL_TYPE: panelType, ...(panel.extraVars ? panel.extraVars() : {}) };
  let uuid = null;
  let adminPassword = null;
  if (panel.uuidVar) { uuid = crypto.randomUUID(); vars[panel.uuidVar] = uuid; }
  if (panel.passwordVar) { adminPassword = randomToken(16); vars[panel.passwordVar] = adminPassword; }
  for (const [k, v] of Object.entries(vars)) bindings.push({ name: k, type: 'plain_text', text: v });

  log('استقرار Worker...');
  const metadata = {
    main_module: 'worker.js',
    compatibility_date: COMPATIBILITY_DATE,
    compatibility_flags: ['nodejs_compat'],
    bindings,
    observability: { enabled: true, head_sampling_rate: 1 },
  };
  const boundary = `----CFBoundary${randomToken(16)}`;
  const multipart = [
    `--${boundary}\r\nContent-Disposition: form-data; name="metadata"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(metadata)}`,
    `--${boundary}\r\nContent-Disposition: form-data; name="worker.js"; filename="worker.js"\r\nContent-Type: application/javascript+module\r\n\r\n${code}`,
    `--${boundary}--`,
  ].join('\r\n');
  let upload;
  try {
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${aid}/workers/scripts/${workerName}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body: multipart,
      signal: AbortSignal.timeout(60_000),
    });
    upload = await r.json().catch(() => ({ success: false, errors: [{ code: r.status, message: `HTTP ${r.status}` }] }));
  } catch (e) {
    upload = { success: false, errors: [{ code: 0, message: e.message }] };
  }
  if (!upload.success) {
    const cat = classifyCFError(upload);
    await cleanup();
    return json({ success: false, logs, error: `خطای استقرار: ${upload.errors?.[0]?.message || cat.message}`, code: cat.code, category: cat.category }, 200, cors);
  }
  log('Worker مستقر شد ✅');

  log('فعال‌سازی workers.dev...');
  const enable = await cfApi(token, `/accounts/${aid}/workers/services/${workerName}/environments/production/subdomain`, 'POST', { enabled: true });
  if (!enable.success) log('⚠️ فعال‌سازی workers.dev ناموفق بود');

  const subdomain = await resolveSubdomain(token, aid, log);
  const dashboardURL = `https://dash.cloudflare.com/${aid}/workers-and-pages`;
  const panelPath = panel.path === null ? `/${uuid}` : panel.path;

  if (!subdomain) {
    log('⚠️ ساب‌دامین workers.dev شناسایی نشد — Worker مستقر شد؛ از داشبورد Cloudflare آدرسش را ببینید');
    return json({
      success: true, logs, workerName, panelType, panelPath, dashboardURL,
      panelURL: null, subdomain: null, uuid, adminPassword,
      installMode: effectiveMode, obfuscationKey,
      warning: 'SUBDOMAIN_NOT_FOUND',
    }, 200, cors);
  }

  const panelURL = `https://${workerName}.${subdomain}.workers.dev${panelPath}`;
  log(`آدرس: ${panelURL}`);
  const logsURL = `https://dash.cloudflare.com/${aid}/workers/services/view/${workerName}/production/logs`;
  const health = await checkPanelHealth(panelURL, log);
  return json({
    success: true, logs, panelURL, workerName, panelType, panelPath, dashboardURL, logsURL,
    subdomain, uuid, adminPassword, installMode: effectiveMode, obfuscationKey,
    health,
    ...(health.error1101 ? { warning: 'ERROR_1101' } : {}),
  }, 200, cors);
}

// A freshly deployed panel can still serve Cloudflare error 1101 (the
// Worker threw, or the known plain-text panel code was stopped). Probe the
// panel URL a few times — workers.dev needs a moment to propagate — and
// report honestly instead of claiming success. Any HTTP response that is
// not the 1101 error page counts as alive; panels legitimately answer
// 200/302/401/404 on their root path.
async function checkPanelHealth(panelURL, log = () => {}) {
  let lastStatus = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 2000));
    try {
      const r = await fetch(panelURL, {
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: { 'User-Agent': 'cf-installer-health-check' },
      });
      lastStatus = r.status;
      const text = (await r.text().catch(() => '')).slice(0, 4096);
      if (/error code:\s*1101|Worker threw exception/i.test(text)) {
        log('⚠️ پنل خطای 1101 می‌دهد — نصب در حالت Obfuscated با اسم جدید یا دامنه شخصی را امتحان کنید؛ علت دقیق در لاگ ورکر است');
        return { checked: true, ok: false, status: r.status, error1101: true };
      }
      log(`✅ چک سلامت پنل: پاسخ HTTP ${r.status}`);
      return { checked: true, ok: true, status: r.status, error1101: false };
    } catch {
      // Not propagated yet; retry.
    }
  }
  log('⚠️ چک سلامت پنل پاسخ نگرفت — چند دقیقه دیگر آدرس را باز کنید');
  return { checked: true, ok: false, status: lastStatus, error1101: false, unreachable: true };
}

async function resolveSubdomain(token, aid, log = () => {}) {
  const r = await cfApi(token, `/accounts/${aid}/workers/subdomain`);
  if (r.success && r.result?.subdomain) return String(r.result.subdomain).split('.')[0];
  // Fresh accounts have no workers.dev subdomain yet; register one so the
  // deployed panel is reachable without a dashboard trip.
  const candidate = `cf-${randomToken(8).toLowerCase()}`;
  const put = await cfApi(token, `/accounts/${aid}/workers/subdomain`, 'PUT', { subdomain: candidate });
  if (put.success && put.result?.subdomain) {
    log(`ساب‌دامین workers.dev ساخته شد: ${put.result.subdomain}`);
    return String(put.result.subdomain).split('.')[0];
  }
  return null;
}

async function getSubdomain(request, cors) {
  if (request.method !== 'POST') return json(errorBody('Method not allowed', 'METHOD_NOT_ALLOWED', 'VALIDATION_ERROR'), 405, cors);
  const body = await readJson(request);
  if (!validToken(body.token)) return json(errorBody('توکن نامعتبر', 'INVALID_TOKEN_FORMAT', 'VALIDATION_ERROR'), 400, cors);
  const resolved = await resolveAccount(body.token, body.accountId);
  if (!resolved.account) return json(errorBody('حساب یافت نشد', 'ACCOUNT_NOT_FOUND', 'NOT_FOUND_ERROR'), 200, cors);
  const r = await cfApi(body.token, `/accounts/${resolved.account.id}/workers/subdomain`);
  if (r.success && r.result?.subdomain) {
    return json({ success: true, subdomain: String(r.result.subdomain).split('.')[0] }, 200, cors);
  }
  return json(errorBody('ساب‌دامین یافت نشد', 'SUBDOMAIN_NOT_FOUND', 'NOT_FOUND_ERROR'), 200, cors);
}

function detectPanelType(bindings, name) {
  const plain = bindings.filter((b) => b.type === 'plain_text' || b.type === 'secret_text');
  const declared = plain.find((b) => b.name === 'PANEL_TYPE')?.text;
  if (declared && PANEL_LOOK[declared]) return declared;
  const kv = bindings.filter((b) => b.type === 'kv_namespace').map((b) => b.name);
  const d1 = bindings.filter((b) => b.type === 'd1' || b.type === 'd1_database').map((b) => b.name);
  if (kv.includes('JKPanel') || kv.includes('VTPanel')) return 'vtpanel';
  if (kv.includes('settings')) return 'v2ray';
  if (kv.includes('amclubs')) return 'amcf';
  if (kv.includes('C')) return 'cfnew';
  if (d1.includes('IOT_DB')) return 'nahan';
  if (kv.includes('KV')) return plain.some((b) => b.name === 'KEY') ? 'nova' : 'edge';
  for (const key of Object.keys(PANELS)) if (name.includes(key)) return key;
  return 'unknown';
}

async function listWorkers(request, cors) {
  if (request.method !== 'POST') return json(errorBody('Method not allowed', 'METHOD_NOT_ALLOWED', 'VALIDATION_ERROR'), 405, cors);
  const body = await readJson(request);
  if (!validToken(body.token)) return json(errorBody('توکن نامعتبر', 'INVALID_TOKEN', 'AUTH_ERROR'), 400, cors);
  const resolved = await resolveAccount(body.token, body.accountId);
  if (!resolved.account) {
    const cat = resolved.error ? classifyCFError(resolved.error) : { code: 'ACCOUNT_NOT_FOUND', category: 'NOT_FOUND_ERROR' };
    return json(errorBody('حسابی یافت نشد', cat.code, cat.category), 200, cors);
  }
  const aid = resolved.account.id;
  const [subRes, scriptsRes] = await Promise.all([
    cfApi(body.token, `/accounts/${aid}/workers/subdomain`),
    cfApi(body.token, `/accounts/${aid}/workers/scripts`),
  ]);
  if (!scriptsRes.success) {
    const cat = classifyCFError(scriptsRes);
    return json(errorBody('خطا در دریافت لیست Workerها', cat.code, cat.category), 200, cors);
  }
  const subdomain = subRes.success && subRes.result?.subdomain ? String(subRes.result.subdomain).split('.')[0] : null;
  const scripts = (scriptsRes.result || []).filter((w) => !PROTECTED_WORKERS.has(w.id));

  // One metadata request per worker; cap the fan-out so large accounts do
  // not blow the subrequest budget. Beyond the cap, fall back to the name.
  const META_CAP = 40;
  const workers = await Promise.all(scripts.map(async (w, i) => {
    let bindings = [];
    if (i < META_CAP) {
      const meta = await cfApi(body.token, `/accounts/${aid}/workers/scripts/${encodeURIComponent(w.id)}`);
      if (meta.success) bindings = meta.result?.bindings || [];
    }
    const panelType = detectPanelType(bindings, w.id);
    const look = PANEL_LOOK[panelType] || PANEL_LOOK.unknown;
    return {
      name: w.id,
      panelType,
      panelName: look.name,
      panelIcon: look.icon,
      url: subdomain ? `https://${w.id}.${subdomain}.workers.dev${look.path}` : '',
      desc: look.name,
    };
  }));
  return json({ success: true, workers, subdomain, accountId: aid }, 200, cors);
}

async function deleteWorker(request, cors) {
  if (request.method !== 'POST') return json(errorBody('Method not allowed', 'METHOD_NOT_ALLOWED', 'VALIDATION_ERROR'), 405, cors);
  const body = await readJson(request);
  const { token, workerName, accountId } = body;
  if (!validToken(token)) return json(errorBody('توکن نامعتبر', 'INVALID_TOKEN', 'AUTH_ERROR'), 400, cors);
  if (!workerName) return json(errorBody('نام Worker الزامی است', 'MISSING_WORKER_NAME', 'VALIDATION_ERROR'), 400, cors);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/i.test(workerName)) {
    return json(errorBody('نام Worker نامعتبر', 'INVALID_WORKER_NAME', 'VALIDATION_ERROR'), 400, cors);
  }
  if (PROTECTED_WORKERS.has(workerName)) {
    return json(errorBody('حذف این Worker مجاز نیست', 'PROTECTED_WORKER', 'VALIDATION_ERROR'), 403, cors);
  }
  const resolved = await resolveAccount(token, accountId);
  if (!resolved.account) return json(errorBody('حساب یافت نشد', 'ACCOUNT_NOT_FOUND', 'NOT_FOUND_ERROR'), 404, cors);
  const del = await cfApi(token, `/accounts/${resolved.account.id}/workers/scripts/${encodeURIComponent(workerName)}`, 'DELETE');
  if (!del.success) {
    const cat = classifyCFError(del);
    return json({ success: false, error: del.errors?.[0]?.message || 'حذف ناموفق', code: cat.code, category: cat.category }, 200, cors);
  }
  return json({ success: true, message: `Worker ${workerName} حذف شد`, workerName }, 200, cors);
}

// ---------- obfuscation ----------
//
// The previous design encrypted the panel with AES-GCM and eval()ed it at
// runtime. Cloudflare Workers forbids eval, and the wrapper exported
// nothing, so obfuscated installs never ran. This transform keeps the
// module valid: comments are stripped and every string literal is replaced
// with a call that decodes XOR-encoded code units at runtime. Semantics
// are preserved; only readability is reduced.

function generateObfuscationKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b % 10).join('');
}

function obfuscateCode(code) {
  const key = generateObfuscationKey();
  const xor = 1 + (Array.from(key).reduce((a, c) => a + Number(c), 0) % 255);
  let helper = '_cfd';
  while (code.includes(helper)) helper += '_';
  const header = `const ${helper}=(a)=>{let s='';for(const c of a)s+=String.fromCharCode(c^${xor});return s};\n`;
  return { code: header + transformStrings(code, helper, xor), key };
}

function decodeStringLiteral(raw) {
  // raw includes the surrounding quotes.
  const body = raw.slice(1, -1);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== '\\') { out += ch; continue; }
    const next = body[++i];
    switch (next) {
      case 'n': out += '\n'; break;
      case 'r': out += '\r'; break;
      case 't': out += '\t'; break;
      case 'b': out += '\b'; break;
      case 'f': out += '\f'; break;
      case 'v': out += '\v'; break;
      case '0': out += '\0'; break;
      case 'x': out += String.fromCharCode(parseInt(body.substr(i + 1, 2), 16)); i += 2; break;
      case 'u':
        if (body[i + 1] === '{') {
          const end = body.indexOf('}', i + 2);
          out += String.fromCodePoint(parseInt(body.slice(i + 2, end), 16));
          i = end;
        } else {
          out += String.fromCharCode(parseInt(body.substr(i + 1, 4), 16));
          i += 4;
        }
        break;
      case '\n': break; // line continuation
      case '\r': if (body[i + 1] === '\n') i++; break;
      default: out += next;
    }
  }
  return out;
}

function transformStrings(code, helper, xor) {
  let out = '';
  let i = 0;
  const n = code.length;
  let prevSignificant = ''; // last significant character emitted
  let prevWord = '';        // last identifier/keyword emitted

  const encode = (value) => {
    const codes = [];
    for (let k = 0; k < value.length; k++) codes.push(value.charCodeAt(k) ^ xor);
    return `${helper}([${codes.join(',')}])`;
  };

  while (i < n) {
    const ch = code[i];
    const next = code[i + 1] || '';

    // Comments
    if (ch === '/' && next === '/') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      if (code.slice(i, stop).includes('\n')) out += '\n';
      else out += ' ';
      i = stop;
      continue;
    }

    // String literals
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === ch || code[j] === '\n') break;
        j++;
      }
      const raw = code.slice(i, Math.min(j + 1, n));
      // Look ahead for the next significant character.
      let k = j + 1;
      while (k < n && /\s/.test(code[k])) k++;
      const after = code[k] || '';
      let w = k;
      while (w < n && /[A-Za-z0-9_$]/.test(code[w])) w++;
      const afterWord = code.slice(k, w);
      const isModuleSpecifier = prevWord === 'from' || prevWord === 'as'
        || (prevWord === 'import' && prevSignificant !== '(')
        || afterWord === 'as';
      if (isModuleSpecifier) {
        out += raw;
      } else if ((after === ':' || after === '(' || after === '=')
        && (prevSignificant === '{' || prevSignificant === ',' || prevSignificant === ';'
          || ['get', 'set', 'async', 'static'].includes(prevWord))) {
        // Object/class member name: needs a computed key.
        out += `[${encode(decodeStringLiteral(raw))}]`;
      } else {
        out += encode(decodeStringLiteral(raw));
      }
      prevSignificant = ch;
      prevWord = '';
      i = j + 1;
      continue;
    }

    // Template literals: copy verbatim, tracking ${ } nesting.
    if (ch === '`') {
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue; }
        if (depth === 0 && code[j] === '`') { j++; break; }
        if (code[j] === '$' && code[j + 1] === '{') { depth++; j += 2; continue; }
        if (depth > 0 && code[j] === '{') depth++;
        if (depth > 0 && code[j] === '}') depth--;
        if (depth > 0 && (code[j] === "'" || code[j] === '"' || code[j] === '`')) {
          // Skip nested string/template inside the expression.
          const quote = code[j];
          j++;
          while (j < n && code[j] !== quote) { if (code[j] === '\\') j++; j++; }
        }
        j++;
      }
      out += code.slice(i, j);
      prevSignificant = '`';
      prevWord = '';
      i = j;
      continue;
    }

    // Regex literals vs division.
    if (ch === '/') {
      const regexAllowed = !prevSignificant
        || '([{,;:!&|?+-*%<>^~=\\'.includes(prevSignificant)
        || ['return', 'typeof', 'case', 'delete', 'void', 'in', 'instanceof', 'new', 'do', 'else', 'yield', 'await'].includes(prevWord);
      if (regexAllowed) {
        let j = i + 1;
        let inClass = false;
        while (j < n) {
          if (code[j] === '\\') { j += 2; continue; }
          if (code[j] === '[') inClass = true;
          else if (code[j] === ']') inClass = false;
          else if (code[j] === '/' && !inClass) { j++; break; }
          else if (code[j] === '\n') break;
          j++;
        }
        while (j < n && /[a-z]/i.test(code[j])) j++; // flags
        out += code.slice(i, j);
        prevSignificant = '/';
        prevWord = '';
        i = j;
        continue;
      }
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(code[j])) j++;
      const word = code.slice(i, j);
      out += word;
      prevWord = word;
      prevSignificant = word[word.length - 1];
      i = j;
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) { prevSignificant = ch; prevWord = ''; }
    i++;
  }
  return out;
}
