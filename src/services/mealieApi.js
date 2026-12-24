'use strict';
/**
 * Mealie upstream client (Mealie v3.x REST API). READ ONLY: GET requests to a fixed allow-list of paths; the only non-GET request this client can send is the service login (POST /api/auth/token).
 *
 * ENV (operator only, never taken from a tool call):
 *   MEALIE_URL              base URL, e.g. http://127.0.0.1:9000
 *   MEALIE_TOKEN            a Mealie API token of a REGULAR user (preferred), OR
 *   MEALIE_USERNAME / MEALIE_PASSWORD   the login of a regular user (JWT kept in memory only, never returned or logged)
 *   MEALIE_HIDDEN_TAGS      optional, comma separated tag slugs: recipes carrying one of them (and the tags themselves, cookbooks that filter on them) are not shown
 *   MEALIE_HIDDEN_RECIPES   optional, comma separated recipe slugs that are not shown
 *
 * ISOLATION: Mealie decides what the sidecar's account may read (group and household scoping, verified live: other group -> 404, other household's shopping lists / meal plans -> 404). The account must be a REGULAR
 * user: an instance administrator is refused (fail closed, a harmless GET /api/users/self probe). Inside a group Mealie shows every recipe to every member; the operator hide-lists above remove recipes everywhere
 * (lists, search, counts, timeline, meal plans, shopping-list items that came from them, ratings; by slug: 404). Counts and statistics are computed here from what is shown, because Mealie's own totals include hidden items.
 * NEVER requested or returned: webhooks (their URLs carry keys), notification (apprise) URLs, invitations, API tokens, recipe `extras`, share tokens, AI provider settings, admin routes, exports / downloads, iCal feeds.
 * Redirects are never followed; answers are size-capped; timeouts everywhere; the account's login never appears in an error text.
 */
const fetch = require('node-fetch');

const TIMEOUT_MS = 20000;
const MAX_BYTES = 12 * 1024 * 1024;
const MAX_ITEMS = 5000;
const fail = (message, code, statusCode) => Object.assign(new Error(message), { code, statusCode });
const bad = (m) => fail(m, 'validation_error', 422);
const notFound = () => fail('Not found', 'not_found', 404);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const v = {
  slug(val, k = 'slug') { if (typeof val !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,199}$/u.test(val)) throw bad(`${k} must be a slug as the list tools return it (letters, digits, - _)`); return val; },
  uuid(val, k = 'id') { if (typeof val !== 'string' || !UUID.test(val)) throw bad(`${k} must be an id as the list tools return it`); return val.toLowerCase(); },
  text(val, k, max = 100, min = 1) {
    if (typeof val !== 'string' || val.length < min || val.length > max) throw bad(`${k} must be a string of ${min} to ${max} characters`);
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(val)) throw bad(`${k} contains control characters`); // eslint-disable-line no-control-regex
    return val;
  },
  int(val, k, min, max) { const n = typeof val === 'string' && /^-?\d{1,9}$/.test(val) ? Number(val) : val; if (!Number.isInteger(n) || n < min || n > max) throw bad(`${k} must be an integer ${min}..${max}`); return n; },
  oneOf(val, k, list) { if (!list.includes(val)) throw bad(`${k} must be one of ${list.join(', ')}`); return val; },
  date(val, k) { if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val) || Number.isNaN(Date.parse(val))) throw bad(`${k} must be a date YYYY-MM-DD`); return val; },
};
const arr = (x) => (Array.isArray(x) ? x : x === undefined || x === null ? [] : [x]);
const cap = (s, n) => (typeof s === 'string' && s.length > n ? s.slice(0, n) + '…' : s);
const lc = (s) => String(s || '').toLowerCase();
/** a source URL cut to scheme://host/path - the query string and fragment (tokens) are dropped, userinfo removed */
const cleanUrl = (s) => { if (typeof s !== 'string' || !s) return undefined; try { const u = new URL(s); if (!/^https?:$/.test(u.protocol)) return undefined; return cap(`${u.protocol}//${u.host}${u.pathname}`, 300); } catch (_e) { return undefined; } };
const org = (o) => (o ? { name: o.name, slug: o.slug } : undefined);
const clean = (o) => { for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null || o[k] === '' || (Array.isArray(o[k]) && !o[k].length)) delete o[k]; return o; };

function createClient(env = process.env) {
  let jwt = null; let me = null; let catalogCache = null;
  const cfg = () => ({
    base: String(env.MEALIE_URL || '').replace(/\/+$/, ''), token: env.MEALIE_TOKEN || '', user: env.MEALIE_USERNAME || '', password: env.MEALIE_PASSWORD || '',
    hiddenTags: new Set(String(env.MEALIE_HIDDEN_TAGS || '').split(',').map((s) => lc(s.trim())).filter(Boolean)),
    hiddenRecipes: new Set(String(env.MEALIE_HIDDEN_RECIPES || '').split(',').map((s) => lc(s.trim())).filter(Boolean)),
  });
  const ALLOWED = [
    /^\/api\/app\/about$/, /^\/api\/users\/self$/, /^\/api\/users\/self\/ratings$/, /^\/api\/recipes$/, /^\/api\/recipes\/[^/?#]+$/, /^\/api\/recipes\/[^/?#]+\/comments$/, /^\/api\/recipes\/timeline\/events$/,
    /^\/api\/organizers\/(categories|tags|tools)$/, /^\/api\/foods$/, /^\/api\/units$/, /^\/api\/groups\/labels$/, /^\/api\/groups\/members$/, /^\/api\/groups\/households$/, /^\/api\/groups\/self$/,
    /^\/api\/households\/self$/, /^\/api\/households\/cookbooks$/, /^\/api\/households\/cookbooks\/[^/?#]+$/, /^\/api\/households\/mealplans$/, /^\/api\/households\/mealplans\/today$/, /^\/api\/households\/mealplans\/rules$/,
    /^\/api\/households\/shopping\/lists$/, /^\/api\/households\/shopping\/lists\/[0-9a-f-]{36}$/,
  ];
  async function send(method, p, query, body, headers) {
    const c = cfg();
    if (!c.base) throw fail('MEALIE_URL is not configured', 'config_error', 500);
    const q = new URLSearchParams();
    for (const [k, val] of Object.entries(query || {})) for (const x of arr(val)) q.append(k, String(x));
    const parsed = new URL(c.base + p + (q.toString() ? `?${q}` : ''));
    const baseUrl = new URL(c.base);
    if (parsed.pathname !== baseUrl.pathname.replace(/\/+$/, '') + p || parsed.origin !== baseUrl.origin) throw bad('refused: the request path would leave the intended API endpoint');
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res;
    try { res = await fetch(parsed.toString(), { method, redirect: 'manual', signal: ctl.signal, headers, body }); } catch (e) { clearTimeout(timer); throw fail(e.name === 'AbortError' ? 'Mealie did not answer in time' : 'Mealie is not reachable', 'mealie_unreachable', 502); }
    try {
      if ([301, 302, 303, 307, 308].includes(res.status)) throw fail(`Mealie answered a redirect (${res.status})`, 'mealie_error', 502);
      const chunks = []; let n = 0; let over = false;
      await new Promise((resolve, reject) => {
        res.body.on('data', (d) => { if (over) return; if (n + d.length > MAX_BYTES) { over = true; res.body.destroy(); reject(fail(`Mealie answer is larger than ${MAX_BYTES} bytes`, 'too_large', 413)); return; } n += d.length; chunks.push(d); });
        res.body.on('end', resolve); res.body.on('close', resolve); res.body.on('error', (e) => (over ? resolve() : reject(e)));
      });
      return { status: res.status, text: Buffer.concat(chunks).toString('utf8') };
    } catch (e) { if (e.code) throw e; throw fail('Mealie answer could not be read', 'mealie_error', 502); } finally { clearTimeout(timer); }
  }
  async function auth() {
    const c = cfg();
    if (c.token) return `Bearer ${c.token}`;
    if (jwt) return `Bearer ${jwt}`;
    if (!c.user || !c.password) throw fail('Mealie credentials are not configured (MEALIE_TOKEN or MEALIE_USERNAME + MEALIE_PASSWORD)', 'config_error', 500);
    const r = await send('POST', '/api/auth/token', null, new URLSearchParams({ username: c.user, password: c.password }).toString(), { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' });
    if (r.status !== 200) throw fail('Mealie refused the service login', 'upstream_auth_error', 502);
    try { jwt = JSON.parse(r.text).access_token; } catch (_e) { jwt = null; }
    if (!jwt) throw fail('Mealie refused the service login', 'upstream_auth_error', 502);
    return `Bearer ${jwt}`;
  }
  async function raw(p, query, retry = true) {
    if (!ALLOWED.some((re) => re.test(p))) throw fail('internal: path not allowed', 'internal_error', 500);
    const r = await send('GET', p, query, undefined, { accept: 'application/json', authorization: await auth() });
    if (r.status === 401 && retry && !cfg().token) { jwt = null; return raw(p, query, false); }
    if (r.status === 401) throw fail('Mealie refused the service login', 'upstream_auth_error', 502);
    if (r.status === 403 || r.status === 404) throw notFound();
    if (r.status === 422 || r.status === 400) throw bad('Mealie refused the parameters');
    if (r.status !== 200) throw fail(`Mealie answered HTTP ${r.status}`, 'mealie_error', 502);
    try { return r.text ? JSON.parse(r.text) : null; } catch (_e) { throw fail('Mealie answered a non-JSON body', 'mealie_error', 502); }
  }
  /** the account must be a regular user: an instance administrator would see more than a member (fail closed). */
  async function self() {
    if (me) return me;
    const u = await raw('/api/users/self');
    if (!u || u.admin === true) throw fail('refused: the Mealie account is an instance administrator - configure a regular user (not admin)', 'config_error', 503);
    me = u; return me;
  }
  const get = async (p, q) => { await self(); return raw(p, q); };
  /** all pages of a paginated Mealie list (perPage 200), capped */
  async function pages(p, query = {}) {
    await self(); const out = []; let page = 1;
    for (;;) {
      const j = await raw(p, { ...query, page, perPage: 200 }); const items = arr(j && j.items); out.push(...items);
      if (!j || page >= (j.total_pages || 1) || out.length >= MAX_ITEMS) break; page += 1;
    }
    return out.slice(0, MAX_ITEMS);
  }
  const isHiddenRecipe = (c, r) => c.hiddenRecipes.has(lc(r.slug)) || arr(r.tags).some((t) => c.hiddenTags.has(lc(t.slug)) || c.hiddenTags.has(lc(t.name)));
  const isHiddenTag = (c, t) => c.hiddenTags.has(lc(t.slug)) || c.hiddenTags.has(lc(t.name));
  const summary = (r) => clean({
    id: r.id, slug: r.slug, name: r.name, description: cap(r.description, 300), rating: r.rating || undefined, servings: r.recipeServings || undefined, yield: r.recipeYield || undefined,
    prep_time: r.prepTime || undefined, cook_time: r.performTime || undefined, total_time: r.totalTime || undefined,
    categories: arr(r.recipeCategory).map(org), tags: arr(r.tags).map(org), tools: arr(r.tools).map(org), source_url: cleanUrl(r.orgURL), date_added: r.dateAdded, date_updated: r.dateUpdated,
  });
  /** every recipe of the account's group Mealie shows, minus the hidden ones (cached 20 s) */
  async function catalog(force) {
    if (!force && catalogCache && Date.now() - catalogCache.at < 20000) return catalogCache.v;
    const c = cfg(); const all = await pages('/api/recipes', { orderBy: 'name', orderDirection: 'asc' });
    const hidden = all.filter((r) => isHiddenRecipe(c, r)); const shown = all.filter((r) => !isHiddenRecipe(c, r));
    const val = { all: shown, hiddenIds: new Set(hidden.map((r) => r.id)), hiddenSlugs: new Set(hidden.map((r) => r.slug)), byId: new Map(shown.map((r) => [r.id, r])) };
    catalogCache = { at: Date.now(), v: val }; return val;
  }
  async function recipeVisible(slug) {
    v.slug(slug); const c = cfg(); await self();
    if (c.hiddenRecipes.has(lc(slug))) throw notFound();
    const r = await raw(`/api/recipes/${encodeURIComponent(slug)}`);
    if (isHiddenRecipe(c, r)) throw notFound();
    return r;
  }
  return { cfg, raw, get, pages, self, catalog, recipeVisible, isHiddenRecipe, isHiddenTag, summary, ping: () => raw('/api/app/about') };
}

module.exports = { createClient, v, fail, bad, notFound, arr, cap, lc, cleanUrl, org, clean, MAX_ITEMS };
