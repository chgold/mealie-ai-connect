const express = require('express');
const fetch = require('node-fetch');

/**
 * Mealie sidecar. Auth: Bearer token from Profile → API Tokens.
 * Recipes are addressed by SLUG (URL-safe title), not numeric id.
 *
 * Coverage: 30 read tools — recipes (7), meal plan (3), shopping (3),
 * foods/categories/tags/units (5), cookbooks (2), users/groups (4),
 * households/system (3), notifications/admin (3). Combined with Pro (25) = 55.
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
      Authorization: authHeader(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(opts.headers || {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_e) { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(json?.detail || text?.slice(0, 200) || `Mealie ${res.status}`);
    err.statusCode = res.status;
    err.code = 'mealie_error';
    throw err;
  }
  return json;
}
function qs(params) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach(item => q.append(k, item));
    else q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : '';
}

const tools = [
  // ── Recipes (7) ──────────────────────────────────────────────────
  {
    name: 'mealie.getRecipes',
    description: 'List recipes.',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
        orderBy: { type: 'string' },
        orderDirection: { type: 'string' },
        categories: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        tools: { type: 'array', items: { type: 'string' } },
        foods: { type: 'array', items: { type: 'string' } },
        cookbook: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/recipes${qs(p)}`),
  },
  {
    name: 'mealie.getRecipe',
    description: 'Fetch a recipe by slug.',
    input_schema: {
      type: 'object', required: ['slug'],
      properties: { slug: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/recipes/${encodeURIComponent(p.slug)}`),
  },
  {
    name: 'mealie.searchRecipes',
    description: 'Full-text search recipes.',
    input_schema: {
      type: 'object', required: ['q'],
      properties: {
        q: { type: 'string' },
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/recipes${qs({ search: p.q, page: p.page, perPage: p.perPage })}`),
  },
  {
    name: 'mealie.getRecipeAssets',
    description: 'Assets (images) attached to a recipe.',
    input_schema: {
      type: 'object', required: ['slug'],
      properties: { slug: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const recipe = await ml(`/recipes/${encodeURIComponent(p.slug)}`);
      return { assets: recipe?.assets || [] };
    },
  },
  {
    name: 'mealie.getRecipeTimeline',
    description: 'Recipe timeline events.',
    input_schema: {
      type: 'object', required: ['slug'],
      properties: { slug: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/recipes/timeline/events${qs({ recipe_slug: p.slug })}`),
  },
  {
    name: 'mealie.getRecipeComments',
    description: 'Comments on a recipe.',
    input_schema: {
      type: 'object', required: ['slug'],
      properties: { slug: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => {
      const recipe = await ml(`/recipes/${encodeURIComponent(p.slug)}`);
      return { comments: recipe?.comments || [] };
    },
  },
  {
    name: 'mealie.getRecentRecipes',
    description: 'Convenience: recently added recipes.',
    input_schema: {
      type: 'object',
      properties: { limit: { type: 'integer' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/recipes${qs({ orderBy: 'created_at', orderDirection: 'desc', perPage: p.limit || 20 })}`),
  },

  // ── Meal Plan (3) ────────────────────────────────────────────────
  {
    name: 'mealie.getMealPlan',
    description: 'Current meal plan entries.',
    input_schema: {
      type: 'object',
      properties: {
        start_date: { type: 'string' },
        end_date: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/households/mealplans${qs(p)}`),
  },
  {
    name: 'mealie.getMealPlanForToday',
    description: 'Convenience: meal plan for today.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/households/mealplans/today'),
  },
  {
    name: 'mealie.getMealPlanRules',
    description: 'Meal plan rules (auto-generation).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/households/mealplans/rules'),
  },

  // ── Shopping (3) ─────────────────────────────────────────────────
  {
    name: 'mealie.getShoppingLists',
    description: 'List shopping lists.',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/households/shopping/lists${qs(p)}`),
  },
  {
    name: 'mealie.getShoppingList',
    description: 'Fetch a shopping list by id.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/households/shopping/lists/${encodeURIComponent(p.id)}`),
  },
  {
    name: 'mealie.getShoppingListLabels',
    description: 'Labels used across shopping lists.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/groups/labels'),
  },

  // ── Foods / Categories / Tags / Units (5) ────────────────────────
  {
    name: 'mealie.getFoods',
    description: 'List food items (ingredients).',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
        search: { type: 'string' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/foods${qs(p)}`),
  },
  {
    name: 'mealie.getFood',
    description: 'Fetch a food by id.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/foods/${encodeURIComponent(p.id)}`),
  },
  {
    name: 'mealie.getCategories',
    description: 'List categories.',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/organizers/categories${qs(p)}`),
  },
  {
    name: 'mealie.getTags',
    description: 'List tags.',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/organizers/tags${qs(p)}`),
  },
  {
    name: 'mealie.getUnits',
    description: 'List units of measurement.',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/units${qs(p)}`),
  },

  // ── Cookbooks (2) ────────────────────────────────────────────────
  {
    name: 'mealie.getCookbooks',
    description: 'List cookbooks.',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/households/cookbooks${qs(p)}`),
  },
  {
    name: 'mealie.getCookbook',
    description: 'Fetch a cookbook by slug.',
    input_schema: {
      type: 'object', required: ['slug'],
      properties: { slug: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/households/cookbooks/${encodeURIComponent(p.slug)}`),
  },

  // ── Users / Groups (4) ───────────────────────────────────────────
  {
    name: 'mealie.getMe',
    description: 'Current user.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/users/self'),
  },
  {
    name: 'mealie.getUsers',
    description: 'List users (admin).',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'integer' },
        perPage: { type: 'integer' },
      },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/admin/users${qs(p)}`),
  },
  {
    name: 'mealie.getGroups',
    description: 'List groups (admin).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/admin/groups'),
  },
  {
    name: 'mealie.getGroup',
    description: 'Fetch a group by id.',
    input_schema: {
      type: 'object', required: ['id'],
      properties: { id: { type: 'string' } },
    },
    required_scope: 'read',
    handler: async (p) => ml(`/admin/groups/${encodeURIComponent(p.id)}`),
  },

  // ── Households / System (3) ──────────────────────────────────────
  {
    name: 'mealie.getHouseholds',
    description: 'List households (organizational units within groups).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/admin/households'),
  },
  {
    name: 'mealie.getStatistics',
    description: 'Site statistics.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/groups/statistics'),
  },
  {
    name: 'mealie.getAppInfo',
    description: 'Mealie version + build info.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/app/about'),
  },

  // ── Notifications / Admin (3) ────────────────────────────────────
  {
    name: 'mealie.getNotifications',
    description: 'List event notifiers.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/groups/events/notifications'),
  },
  {
    name: 'mealie.getStorage',
    description: 'Storage usage information (admin).',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/admin/about/statistics'),
  },
  {
    name: 'mealie.getServerTasks',
    description: 'Background server tasks.',
    input_schema: { type: 'object', properties: {} },
    required_scope: 'read',
    handler: async () => ml('/admin/server-tasks'),
  },
];

function loadPro() {
  try {
    const Pro = require('mealie-ai-connect-pro');
    return typeof Pro === 'function' ? Pro({ ml, qs }) : (Array.isArray(Pro) ? Pro : []);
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
module.exports = { createApp, ml, qs, tools };
