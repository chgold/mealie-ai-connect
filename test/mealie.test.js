'use strict';
// node --test test/   - unit tests against a fake Mealie (no network). Live run: /workspace/platforms/sidecar-instances/qa/plans/mealie.js
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const kit = require('../src/lib/servio-sidecar-kit');
const { createApp } = require('../src/index');
const { v, cleanUrl } = require('../src/services/mealieApi');
const { tools } = require('../src/tools');
const { testUsers, listen, token, call } = require('./helpers');

const seen = []; const SECRET = 'WEBHOOK-KEY-SECRET-123'; const USER = { id: 'u1', username: 'reader', fullName: 'Reader', admin: false, group: 'Home', household: 'Family', canOrganize: false, canManageHousehold: false, canInvite: false };
const tag = (n) => ({ id: 't' + n, name: n, slug: n });
const R = (i, name, tags = [], extra = {}) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, slug: name.toLowerCase().replace(/\W+/g, '-'), name, description: 'd', tags: tags.map(tag), recipeCategory: [], tools: [], orgURL: `https://x.test/r?token=${SECRET}`, dateAdded: '2026-01-0' + i, ...extra });
const RECIPES = [R(1, 'Pancakes', ['breakfast']), R(2, 'Soup', ['dinner']), R(3, 'Secret Sauce', ['family-secret']), R(4, 'Payroll Menu', [])];
function upstream(opts = {}) {
  const srv = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    const send = (st, body) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const u = new URL(req.url, 'http://x'); const page = (items) => ({ page: 1, per_page: 200, total: items.length, total_pages: 1, items });
    if (u.pathname === '/api/auth/token') return send(200, { access_token: 'jwt-1' });
    if (u.pathname === '/api/app/about') return send(200, { version: 'v3.33.0', production: true, allowSignup: false, brandingName: 'x' });
    if (req.headers.authorization !== 'Bearer jwt-1') return send(401, {});
    if (u.pathname === '/api/users/self') return send(200, { ...USER, admin: !!opts.admin, email: 'a@b.c', tokens: [{ name: 'tok' }] });
    if (u.pathname === '/api/recipes') { const s = u.searchParams.get('search'); return send(200, page(s ? RECIPES.filter((r) => r.name.toLowerCase().includes(s.toLowerCase())) : RECIPES)); }
    let m = /^\/api\/recipes\/([^/]+)$/.exec(u.pathname); if (m) { const r = RECIPES.find((x) => x.slug === m[1]); return r ? send(200, { ...r, extras: { vault: SECRET }, recipeIngredient: [{ quantity: 2, unit: { name: 'cup' }, food: { name: 'flour' }, note: 'n', display: '2 cup flour' }], recipeInstructions: [{ text: 'Mix' }], notes: [] }) : send(404, {}); }
    m = /^\/api\/recipes\/([^/]+)\/comments$/.exec(u.pathname); if (m) return send(200, [{ text: 'nice', user: { fullName: 'A', admin: true } }]);
    if (u.pathname === '/api/organizers/tags') return send(200, page([tag('breakfast'), tag('dinner'), tag('family-secret')]));
    if (u.pathname === '/api/households/self') return send(200, { name: 'Family', slug: 'family', group: 'Home', users: [{ id: 1 }], preferences: { privateHousehold: true }, webhooks: [{ url: `http://hook/?key=${SECRET}` }] });
    if (u.pathname === '/api/households/mealplans') return send(200, page([{ id: 1, date: '2026-12-24', entryType: 'dinner', title: '', recipeId: RECIPES[1].id, recipe: RECIPES[1] }, { id: 2, date: '2026-12-25', entryType: 'dinner', title: '', recipeId: RECIPES[2].id, recipe: RECIPES[2] }]));
    if (u.pathname === '/api/households/shopping/lists') return send(200, page([{ id: '11111111-1111-4111-8111-111111111111', name: 'L' }]));
    if (u.pathname === '/api/households/shopping/lists/11111111-1111-4111-8111-111111111111') return send(200, { id: '11111111-1111-4111-8111-111111111111', name: 'L', listItems: [{ note: 'milk', checked: false }, { note: 'secret thing', recipeReferences: [{ recipeId: RECIPES[2].id }] }] });
    if (u.pathname === '/api/users/self/ratings') return send(200, { ratings: [{ recipeId: RECIPES[0].id, rating: 4, isFavorite: true }, { recipeId: RECIPES[2].id, rating: 5, isFavorite: true }] });
    return send(404, {});
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function setup(extra = {}, opts = {}) {
  const up = await upstream(opts);
  const upstreamEnv = { MEALIE_URL: up.url, MEALIE_USERNAME: 'reader@example.test', MEALIE_PASSWORD: 'pw-XYZ', MEALIE_HIDDEN_TAGS: 'family-secret', MEALIE_HIDDEN_RECIPES: 'payroll-menu', ...extra };
  const app = createApp({ upstreamEnv, env: {}, dataDir: null, users: testUsers(kit), clients: kit.loadClients({}) });
  const s = await listen(app); const tok = await token(s.base, { user: 'reader', scope: 'read' });
  return { up, s, tok, close: () => { s.srv.close(); up.srv.close(); } };
}
const run = async (x, name, body) => { const r = await call(x.s.base, `mealie.${name}`, x.tok, body); return { status: r.status, text: await r.text() }; };
const data = (r) => JSON.parse(r.text).data;

test('manifest: read-only tools, no write tool, every tool read scope', () => {
  const t = tools({});
  assert.ok(t.length >= 20);
  for (const x of t) { assert.strictEqual(x.required_scope, 'read'); assert.strictEqual(x.input_schema.additionalProperties, false); assert.ok(x.annotations.readOnlyHint); assert.ok(/^mealie\.(get|list|search)[A-Z]/.test(x.name), x.name); }
  assert.ok(!t.some((x) => /webhook|notification|invitation|token|admin/i.test(x.name)));
});

test('validation', () => {
  assert.throws(() => v.slug('../x'), /slug/); assert.throws(() => v.uuid('x'), /id/); assert.throws(() => v.date('2026-13-45x', 'd')); assert.strictEqual(cleanUrl('https://a.test/p?token=1#f'), 'https://a.test/p'); assert.strictEqual(cleanUrl('javascript:alert(1)'), undefined);
});

test('no token -> 401; hide-list hides recipes everywhere; secrets never leave', async () => {
  const x = await setup();
  try {
    assert.strictEqual((await call(x.s.base, 'mealie.listRecipes', null, {})).status, 401);
    const l = await run(x, 'listRecipes', {}); assert.strictEqual(l.status, 200); assert.deepStrictEqual(data(l).recipes.map((r) => r.slug).sort(), ['pancakes', 'soup']); assert.strictEqual(data(l).total, 2);
    for (const name of ['getRecipe', 'getRecipeComments']) for (const slug of ['secret-sauce', 'payroll-menu']) assert.strictEqual((await run(x, name, { slug })).status, 404, `${name} ${slug}`);
    const g = await run(x, 'getRecipe', { slug: 'pancakes' }); assert.strictEqual(g.status, 200); assert.ok(!g.text.includes(SECRET)); assert.ok(!/extras|vault/.test(g.text)); assert.strictEqual(data(g).recipe.source_url, 'https://x.test/r');
    const s = await run(x, 'searchRecipes', { query: 'secret' }); assert.strictEqual(data(s).total, 0);
    const t = await run(x, 'listTags', {}); assert.deepStrictEqual(data(t).tags.map((o) => o.slug), ['breakfast', 'dinner']);
    const p = await run(x, 'listMealPlans', { start_date: '2026-12-01', end_date: '2026-12-31' }); assert.strictEqual(data(p).total, 1);
    const sl = await run(x, 'getShoppingList', { id: '11111111-1111-4111-8111-111111111111' }); assert.strictEqual(data(sl).list.item_count, 1);
    const rt = await run(x, 'getMyRatings', {}); assert.strictEqual(data(rt).total, 1);
    const h = await run(x, 'getHousehold', {}); assert.ok(!h.text.includes(SECRET)); assert.ok(!/webhook/i.test(h.text));
    const me = await run(x, 'getMe', {}); assert.ok(!/email|a@b\.c|token/i.test(me.text));
    for (const r of seen) assert.ok(r.method === 'GET' || r.url === '/api/auth/token', `${r.method} ${r.url}`);
  } finally { x.close(); }
});

test('an administrator account is refused (fail closed)', async () => {
  const x = await setup({}, { admin: true });
  try { const r = await run(x, 'listRecipes', {}); assert.notStrictEqual(r.status, 200); assert.ok(/regular user|administrator/i.test(r.text)); } finally { x.close(); }
});

test('validation errors are 422', async () => {
  const x = await setup();
  try {
    for (const [n, b] of [['getRecipe', { slug: '../x' }], ['getRecipe', {}], ['listRecipes', { page: 0 }], ['listRecipes', { page_size: 101 }], ['listRecipes', { order_by: 'x' }], ['listMealPlans', { start_date: 'x' }], ['getShoppingList', { id: 'x' }], ['getServerInfo', { evil: 1 }]]) assert.strictEqual((await run(x, n, b)).status, 422, n);
  } finally { x.close(); }
});
