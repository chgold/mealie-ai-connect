const express = require('express');
const fetch = require('node-fetch');

/**
 * Mealie sidecar. Auth: API token from Profile → API Tokens
 * (`Authorization: Bearer <token>`). Endpoints live under /api/. Recipes are
 * addressed by SLUG (URL-safe title), not numeric id — that's a Mealie
 * convention that consistently trips up new integrators.
 */
function baseUrl() {
  const u = process.env.MEALIE_BASE_URL;
  if (!u) throw new Error('MEALIE_BASE_URL not set');
  return u.replace(/\/$/, '');
}
function authHeader() {
  const t = process.env.MEALIE_TOKEN;
  if (!t) throw new Error('MEALIE_TOKEN not set');
  return `Bearer ${t}`;
}
async function ml(path, opts = {}) {
  const res = await fetch(`${baseUrl()}/api${path}`, {
    method: opts.method || 'GET',
    headers: {
      'Authorization': authHeader(),
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) {}
  if (!res.ok) {
    const err = new Error(json?.detail || text?.slice(0, 200) || `Mealie API ${res.status}`);
    err.statusCode = res.status;
    err.code = 'mealie_error';
    throw err;
  }
  return json;
}

const tools = [
  {
    name: 'mealie.getMe',
    description: 'Return the user bound to the current token.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/users/self'),
  },
  {
    name: 'mealie.getRecipes',
    description: 'List recipes with filters + pagination. Search + tags + categories all combine.',
    input_schema: {
      type: 'object',
      properties: {
        search: { type: 'string' },
        page: { type: 'integer' },
        perPage: { type: 'integer', description: 'default 50' },
        orderBy: { type: 'string', description: 'e.g. createdAt' },
        orderDirection: { type: 'string', description: 'asc | desc' },
        categories: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        tools: { type: 'array', items: { type: 'string' } },
        foods: { type: 'array', items: { type: 'string' } },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      if (p.search) qs.set('search', p.search);
      if (p.page) qs.set('page', String(p.page));
      qs.set('perPage', String(p.perPage || 50));
      if (p.orderBy) qs.set('orderBy', p.orderBy);
      if (p.orderDirection) qs.set('orderDirection', p.orderDirection);
      for (const k of ['categories', 'tags', 'tools', 'foods']) {
        if (Array.isArray(p[k])) p[k].forEach(v => qs.append(k, v));
      }
      return ml(`/recipes?${qs.toString()}`);
    },
  },
  {
    name: 'mealie.getRecipe',
    description: 'Fetch a recipe by SLUG (URL-safe title). Includes ingredients + instructions.',
    input_schema: {
      type: 'object', required: ['slug'],
      properties: { slug: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/recipes/${encodeURIComponent(p.slug)}`),
  },
  {
    name: 'mealie.getFoods',
    description: 'List food items (ingredient catalog).',
    input_schema: {
      type: 'object',
      properties: {
        search: { type: 'string' },
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      if (p.search) qs.set('search', p.search);
      if (p.page) qs.set('page', String(p.page));
      qs.set('perPage', String(p.perPage || 100));
      return ml(`/foods?${qs.toString()}`);
    },
  },
  {
    name: 'mealie.getCategories',
    description: 'List recipe categories.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/organizers/categories'),
  },
  {
    name: 'mealie.getTags',
    description: 'List recipe tags.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/organizers/tags'),
  },
  {
    name: 'mealie.getMealPlan',
    description: 'Meal plans in a date range.',
    input_schema: {
      type: 'object',
      properties: {
        start_date: { type: 'string', description: 'YYYY-MM-DD (default today)' },
        end_date: { type: 'string', description: 'YYYY-MM-DD (default today + 7)' },
      },
    },
    required_scope: 'read',
    handler: async (p) => {
      const qs = new URLSearchParams();
      if (p.start_date) qs.set('start_date', p.start_date);
      if (p.end_date) qs.set('end_date', p.end_date);
      const q = qs.toString();
      return ml(`/households/mealplans${q ? '?' + q : ''}`);
    },
  },
  {
    name: 'mealie.getShoppingLists',
    description: 'List shopping lists (household-scoped).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/households/shopping/lists'),
  },
  {
    name: 'mealie.getShoppingListItems',
    description: 'List items on a shopping list.',
    input_schema: {
      type: 'object', required: ['list_id'],
      properties: { list_id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/households/shopping/items?queryFilter=shoppingListId%3D${encodeURIComponent(p.list_id)}`),
  },
  {
    name: 'mealie.getCookbooks',
    description: 'List cookbooks (household-scoped).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/households/cookbooks'),
  },
];

function loadPro() {
  try {
    const Pro = require('mealie-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ ml }) : (Array.isArray(Pro) ? Pro : []);
  } catch (_e) { return []; }
}
function buildManifest(all) {
  return {
    protocol: 'servio/1.0',
    plugin: { slug: 'mealie-ai-connect', name: 'Mealie AI Connect', version: require('../package.json').version },
    tools: all.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema, required_scope: t.required_scope })),
  };
}
function createApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  const all = [...tools, ...loadPro()];
  const byName = Object.fromEntries(all.map(t => [t.name, t]));
  app.get('/api/aiconnect-manifest', (req, res) => res.json(buildManifest(all)));
  app.post('/api/aiconnect-tools/:name', async (req, res) => {
    const t = byName[req.params.name];
    if (!t) return res.status(404).json({ success: false, code: 'not_found', error: 'Tool not found' });
    try { res.json({ success: true, data: await t.handler(req.body || {}) }); }
    catch (err) { res.status(err.statusCode || 500).json({ success: false, code: err.code || 'error', error: err.message }); }
  });
  app.get('/health', (req, res) => res.json({ ok: true, tools: all.length }));
  return app;
}
if (require.main === module) {
  const port = Number(process.env.PORT || 3138);
  createApp().listen(port, '0.0.0.0', () => console.log(`Mealie AI Connect on ${port}`));
}
module.exports = { createApp, ml, tools };
