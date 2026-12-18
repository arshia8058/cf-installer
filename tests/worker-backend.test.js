import { describe, it, expect, vi, afterEach } from 'vitest';
import worker from '../worker-backend.js';

const ORIGIN = 'https://arshia8058.github.io';
const TOKEN = 'cfut_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

function req(path, opts = {}) {
  const headers = { Origin: ORIGIN, ...(opts.headers || {}) };
  return new Request(`https://backend.example${path}`, { ...opts, headers });
}

function jsonReq(path, body, opts = {}) {
  return req(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    ...opts,
  });
}

afterEach(() => { vi.restoreAllMocks(); });

describe('health and CORS', () => {
  it('GET /health returns ok with app version', async () => {
    const res = await worker.fetch(req('/health'));
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.ok).toBe(true);
    expect(j.appVersion).toBe('8.0.0');
  });

  it('blocks a disallowed browser origin', async () => {
    const res = await worker.fetch(new Request('https://backend.example/v1/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ token: TOKEN, panelType: 'nova' }),
    }));
    expect(res.status).toBe(403);
    expect((await res.json()).category).toBe('AUTH_ERROR');
  });

  it('allows requests without Origin (curl / install.sh)', async () => {
    const res = await worker.fetch(new Request('https://backend.example/v1/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'short', panelType: 'nova' }),
    }));
    // Reaches validation instead of being rejected for a missing Origin.
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_TOKEN_FORMAT');
  });

  it('answers OPTIONS preflight for allowed origins only', async () => {
    const ok = await worker.fetch(new Request('https://backend.example/v1/deploy', {
      method: 'OPTIONS', headers: { Origin: ORIGIN },
    }));
    expect(ok.status).toBe(204);
    expect(ok.headers.get('Access-Control-Allow-Origin')).toBe(ORIGIN);
    const bad = await worker.fetch(new Request('https://backend.example/v1/deploy', {
      method: 'OPTIONS', headers: { Origin: 'https://evil.example' },
    }));
    expect(bad.status).toBe(403);
  });

  it('redirects legacy paths to /v1', async () => {
    for (const p of ['/deploy', '/list-workers', '/delete-worker']) {
      const res = await worker.fetch(jsonReq(p, { token: TOKEN }));
      expect(res.status).toBe(308);
      expect(res.headers.get('Location')).toContain(`/v1${p}`);
    }
  });
});

describe('validation', () => {
  it('rejects a short token', async () => {
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: 'bad', panelType: 'nova' }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_TOKEN_FORMAT');
  });

  it('rejects an unknown panel before touching Cloudflare', async () => {
    const fetchSpy = vi.fn(async () => { throw new Error('should not be called'); });
    globalThis.fetch = fetchSpy;
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: TOKEN, panelType: 'nope' }));
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('INVALID_PANEL');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('validates delete-worker input and protects installer workers', async () => {
    let res = await worker.fetch(jsonReq('/v1/delete-worker', { token: TOKEN }));
    expect((await res.json()).code).toBe('MISSING_WORKER_NAME');
    res = await worker.fetch(jsonReq('/v1/delete-worker', { token: TOKEN, workerName: '../etc' }));
    expect((await res.json()).code).toBe('INVALID_WORKER_NAME');
    res = await worker.fetch(jsonReq('/v1/delete-worker', { token: TOKEN, workerName: 'cf-installer-backend' }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('PROTECTED_WORKER');
  });

  it('rejects malformed JSON with a categorized error', async () => {
    const res = await worker.fetch(req('/v1/deploy', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops',
    }));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('INVALID_JSON');
  });
});

describe('proxies', () => {
  it('github proxy only allows https on allowlisted hosts', async () => {
    let res = await worker.fetch(req('/v1/github', { headers: { 'X-GitHub-Url': 'http://raw.githubusercontent.com/a/b' } }));
    expect(res.status).toBe(403);
    res = await worker.fetch(req('/v1/github', { headers: { 'X-GitHub-Url': 'https://evil.example/x' } }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('HOST_NOT_ALLOWED');
  });

  it('cf proxy only allows script read/upload paths', async () => {
    const headers = { Authorization: `Bearer ${TOKEN}` };
    let res = await worker.fetch(req('/v1/cf', {
      method: 'POST',
      headers: { ...headers, 'X-CF-Path': '/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/d1/database', 'X-CF-Method': 'DELETE' },
    }));
    expect(res.status).toBe(403);
    res = await worker.fetch(req('/v1/cf', {
      method: 'POST',
      headers: { ...headers, 'X-CF-Path': '/accounts/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/workers/scripts/x/../../d1', 'X-CF-Method': 'GET' },
    }));
    expect(res.status).toBe(403);
  });
});

// A tiny panel exercising strings, templates, regexes and object keys.
const PANEL_CODE = `
import { connect } from 'cloudflare:sockets';
// a comment with 'quotes' and // slashes
const greeting = 'hello \\'world\\'';
const config = { 'panel-name': "nova", path: '/admin' };
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (/^\\/admin/.test(url.pathname)) {
      return new Response(greeting + ' ' + config['panel-name'] + ' ' + env.ADMIN + \` tpl-\${1 + 1}\`);
    }
    return new Response('root:' + (10 / 2) + ':' + "a//b");
  }
};
`;

function mockCloudflare({ panelCode = PANEL_CODE, failKv = false, panelHealth = 'ok' } = {}) {
  const calls = [];
  globalThis.fetch = vi.fn(async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: opts.method || 'GET', body: opts.body });
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    if (u.includes('raw.githubusercontent.com') || u.includes('jsdelivr') || u.includes('github.com/')) {
      return new Response(panelCode, { status: 200 });
    }
    if (u.endsWith('/user/tokens/verify')) return reply({ success: true, result: { status: 'active' } });
    if (u.includes('/accounts?')) return reply({ success: true, result: [{ id: 'a'.repeat(32), name: 'Test Account' }] });
    if (u.endsWith('/workers/subdomain')) return reply({ success: true, result: { subdomain: 'testsub' } });
    if (u.includes('/storage/kv/namespaces')) {
      if (failKv) return reply({ success: false, errors: [{ code: 10026, message: 'kv limit' }] });
      return reply({ success: true, result: { id: 'kv1234567890' } });
    }
    if (u.includes('/d1/database')) return reply({ success: true, result: { uuid: 'd1-uuid-1234' } });
    if (u.includes('/workers/scripts/')) return reply({ success: true, result: { id: 'srv-x' } });
    if (u.includes('/subdomain') && u.includes('/services/')) return reply({ success: true, result: {} });
    if (u.includes('.workers.dev')) {
      if (panelHealth === '1101') {
        return new Response('Error 1101 Worker threw exception\nerror code: 1101', { status: 500 });
      }
      return new Response('panel login', { status: 200 });
    }
    return reply({ success: false, errors: [{ code: 404, message: `unmocked ${u}` }] }, 404);
  });
  return calls;
}

describe('deploy flow (mocked Cloudflare)', () => {
  it('validates a token without deploying', async () => {
    mockCloudflare();
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: TOKEN, panelType: 'validate' }));
    const j = await res.json();
    expect(j.success).toBe(true);
    expect(j.accountName).toBe('Test Account');
  });

  it('deploys nova with KV binding, generated password and panel URL', async () => {
    const calls = mockCloudflare();
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: TOKEN, panelType: 'nova' }));
    const j = await res.json();
    expect(j.success).toBe(true);
    expect(j.panelURL).toMatch(/^https:\/\/srv-[a-z0-9]+\.testsub\.workers\.dev\/admin$/);
    expect(j.adminPassword).toHaveLength(16);
    expect(j.adminPassword).not.toBe('admin');
    expect(j.uuid).toMatch(/^[0-9a-f-]{36}$/);
    const upload = calls.find((c) => c.url.includes('/workers/scripts/srv-'));
    expect(upload.body).toContain('"type":"kv_namespace"');
    expect(upload.body).toContain(j.adminPassword);
    expect(upload.body).not.toContain('"type":"d1"');
    // Anti-1101 hardening: logs on, KV request logging off, health checked.
    expect(upload.body).toContain('"observability":{"enabled":true');
    expect(upload.body).toContain('"name":"OFF_LOG","type":"plain_text","text":"1"');
    expect(j.health).toEqual({ checked: true, ok: true, status: 200, error1101: false });
    expect(j.logsURL).toContain(`/workers/services/view/${j.workerName}/production/logs`);
    expect(j.warning).toBeUndefined();
  });

  it('reports error 1101 honestly when the deployed panel throws', async () => {
    mockCloudflare({ panelHealth: '1101' });
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: TOKEN, panelType: 'nova' }));
    const j = await res.json();
    expect(j.success).toBe(true);
    expect(j.warning).toBe('ERROR_1101');
    expect(j.health.error1101).toBe(true);
    expect(j.health.ok).toBe(false);
    expect(j.logs.some((l) => l.includes('1101'))).toBe(true);
  });

  it('aborts and cleans up when KV provisioning fails', async () => {
    const calls = mockCloudflare({ failKv: true });
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: TOKEN, panelType: 'edge' }));
    const j = await res.json();
    expect(j.success).toBe(false);
    expect(j.category).toBe('QUOTA_ERROR');
    expect(calls.some((c) => c.url.includes('/workers/scripts/srv-'))).toBe(false);
  });

  it('obfuscated deploy uploads a working module with encoded strings', async () => {
    const calls = mockCloudflare();
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: TOKEN, panelType: 'edge', installMode: 'obfuscated' }));
    const j = await res.json();
    expect(j.success).toBe(true);
    expect(j.installMode).toBe('obfuscated');
    expect(j.obfuscationKey).toMatch(/^\d{16}$/);
    const upload = calls.find((c) => c.url.includes('/workers/scripts/srv-'));
    const code = upload.body.split('application/javascript+module\r\n\r\n')[1].split('\r\n--')[0];
    expect(code).not.toContain('hello');
    expect(code).not.toContain('eval');
    // The transformed module must actually run. Strip the cloudflare:
    // import, which Node cannot resolve, then import and exercise it.
    const runnable = code.replace(/import[^;]+from\s+_cfd\w*\([^)]*\)\s*;?/, '')
      .replace(/import\s*\{[^}]*\}\s*from\s*'cloudflare:sockets';?/, '');
    const mod = await import(`data:text/javascript;base64,${Buffer.from(runnable).toString('base64')}`);
    const admin = await mod.default.fetch(new Request('https://x.example/admin'), { ADMIN: 'pw' });
    expect(await admin.text()).toBe("hello 'world' nova pw tpl-2");
    const root = await mod.default.fetch(new Request('https://x.example/'), { ADMIN: 'pw' });
    expect(await root.text()).toBe('root:5:a//b');
  });

  it('categorizes Cloudflare auth failures', async () => {
    globalThis.fetch = vi.fn(async () => new Response(
      JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }),
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    ));
    const res = await worker.fetch(jsonReq('/v1/deploy', { token: TOKEN, panelType: 'nova' }));
    const j = await res.json();
    expect(j.success).toBe(false);
    expect(j.category).toBe('AUTH_ERROR');
  });
});

describe('panel source download', () => {
  it('accepts bundled panels ending in export { x as default }', async () => {
    const bundled = `const handler = { async fetch() { return new Response('${'x'.repeat(220)}'); } };\nexport{handler as default};`;
    mockCloudflare({ panelCode: bundled });
    const res = await worker.fetch(jsonReq('/v1/panel-source', { panelType: 'edgtun' }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(bundled);
  });
});

describe('obfuscate endpoint', () => {
  it('transforms code and preserves behaviour', async () => {
    const res = await worker.fetch(jsonReq('/v1/obfuscate', { code: PANEL_CODE }));
    const j = await res.json();
    expect(j.success).toBe(true);
    expect(j.obfuscated).toBe(true);
    expect(j.code).toContain("'cloudflare:sockets'");
    expect(j.code).not.toContain('greeting = \'hello');
  });
});
