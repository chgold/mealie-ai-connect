'use strict';
/**
 * Mealie AI Connect - core (free) tools. READ ONLY: every tool has required_scope 'read'. Creating / changing / deleting recipes, meal plans and shopping lists, importing recipes from URLs, comments, ratings
 * and everything else that writes belong to the Pro package (separate; user confirmation there). Built against Mealie v3.33.0 - Deep Research; every route was called live as a regular user (curl-verify file).
 * ISOLATION (verified live): Mealie scopes data to the account's group and household; the account must be a regular user (an administrator is refused). Inside the group every recipe is visible to every member,
 * so the operator lists MEALIE_HIDDEN_TAGS / MEALIE_HIDDEN_RECIPES hide recipes completely (lists, search, counts, timeline, meal plans, shopping items that came from them, ratings; by slug: 404).
 * Counts are computed here from what is shown. NOT offered: webhooks, notification URLs, invitations, API tokens, recipe extras, share tokens, AI provider settings, exports, iCal, every admin route.
 */
const { v, bad, arr, cap, lc, cleanUrl, org, clean } = require('./services/mealieApi');

const intIn = (p, k, def, min, max) => (p[k] === undefined || p[k] === null || p[k] === '' ? def : v.int(p[k], k, min, max));
const S = {
  page: { type: 'integer', description: 'page number, 1-based (default 1)' },
  pageSize: (def, max = 100) => ({ type: 'integer', description: `rows per page (default ${def}, max ${max})` }),
  slug: { type: 'string', description: 'recipe slug exactly as listRecipes returns it' },
};
const ORDER = { name: 'name', created_at: 'createdAt', updated_at: 'updatedAt', rating: 'rating' };

function tools(api) {
  const T = [];
  const add = (name, description, properties, required, handler) => T.push({
    name: `mealie.${name}`, description, required_scope: 'read',
    input_schema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false },
    handler: async (params) => {
      const p = params || {};
      for (const k of Object.keys(p)) if (!Object.prototype.hasOwnProperty.call(properties, k) && k !== 'confirmation_id') throw bad(`unknown parameter: ${k}`);
      return handler(p);
    },
  });
  const req = (p, k) => { if (p[k] === undefined || p[k] === null || p[k] === '') throw bad(`${k} is required`); return p[k]; };
  const opt = (p, k) => (p[k] === undefined || p[k] === null || p[k] === '' ? null : p[k]);
  const paging = (p, def = 25) => ({ page: intIn(p, 'page', 1, 1, 100000), size: intIn(p, 'page_size', def, 1, 100) });
  const slice = (rows, { page, size }) => rows.slice((page - 1) * size, page * size);
  const shape = (rows, pg, key) => ({ page: pg.page, page_size: pg.size, total: rows.length, count: slice(rows, pg).length, [key]: slice(rows, pg) });

  /** visible recipes, optionally narrowed (all filtering is done here, on the summaries, so hidden recipes never reach a count) */
  async function recipes(p, extra = {}) {
    const cat = await api.catalog(); let rows = cat.all;
    const search = opt(p, 'query') !== null ? lc(v.text(p.query, 'query', 100)) : null;
    if (search !== null) {
      // Mealie's own search decides the matches (name, description, ingredients); we only keep the visible ones
      const hits = new Set((await api.pages('/api/recipes', { search: p.query })).map((r) => r.id));
      rows = rows.filter((r) => hits.has(r.id));
    }
    for (const [k, field] of [['category', 'recipeCategory'], ['tag', 'tags'], ['tool', 'tools']]) {
      if (opt(p, k) !== null) { const s = lc(v.slug(p[k], k)); rows = rows.filter((r) => arr(r[field]).some((o) => lc(o.slug) === s)); }
    }
    if (extra.order) { const key = ORDER[extra.order]; rows = [...rows].sort((a, b) => (key === 'name' ? String(a.name).localeCompare(String(b.name)) : String(b[key] || '').localeCompare(String(a[key] || '')))); }
    return rows;
  }

  add('getServerInfo', 'Check that Mealie answers and report its version and the account the sidecar uses (a regular user: name, group, household). Settings, branding, sign-in and storage details are not returned.', {}, [], async () => {
    const [about, me] = await Promise.all([api.ping(), api.self()]);
    return clean({ reachable: true, version: about.version, production: !!about.production, demo: !!about.demoStatus, signup_enabled: !!about.allowSignup, account: clean({ username: me.username, name: me.fullName, group: me.group, household: me.household }) });
  });

  add('getMe', 'The Mealie account the sidecar reads as: username, display name, group, household and the permissions it has there (organize, manage household, invite). No email, no tokens.', {}, [], async () => {
    const me = await api.self();
    return { user: clean({ username: me.username, name: me.fullName, group: me.group, household: me.household, can_organize: !!me.canOrganize, can_manage_household: !!me.canManageHousehold, can_invite: !!me.canInvite }) };
  });

  const listArgs = {
    category: { type: 'string', description: 'only recipes in this category (slug as listCategories returns it)' }, tag: { type: 'string', description: 'only recipes with this tag (slug as listTags returns it)' },
    tool: { type: 'string', description: 'only recipes using this tool (slug as listTools returns it)' }, order_by: { type: 'string', enum: Object.keys(ORDER), description: 'name (A-Z, default), created_at / updated_at / rating (highest or newest first)' },
    page: S.page, page_size: S.pageSize(25),
  };
  add('listRecipes', 'List the recipes the account may see, in pages: name, slug, short description, times, servings, rating, categories, tags, tools. Optionally only one category, tag or tool, and an order. Hidden recipes are not listed.', listArgs, [], async (p) => {
    const pg = paging(p); const order = p.order_by ? v.oneOf(p.order_by, 'order_by', Object.keys(ORDER)) : 'name';
    return shape((await recipes(p, { order })).map(api.summary), pg, 'recipes');
  });

  add('searchRecipes', 'Search recipes by text (Mealie searches name, description and ingredients), in pages. Hidden recipes never match.', { query: { type: 'string', description: 'text to look for (1-100 characters)' }, page: S.page, page_size: S.pageSize(25) }, ['query'], async (p) => {
    req(p, 'query'); const pg = paging(p); return shape((await recipes(p, {})).map(api.summary), pg, 'recipes');
  });

  add('getRecentRecipes', 'The most recently added recipes (newest first).', { limit: { type: 'integer', description: 'how many (default 10, max 50)' } }, [], async (p) => {
    const limit = intIn(p, 'limit', 10, 1, 50); const rows = (await recipes({}, { order: 'created_at' })).slice(0, limit);
    return { count: rows.length, recipes: rows.map(api.summary) };
  });

  add('getRecipe', 'One recipe by slug: description, times, servings, ingredients (quantity, unit, food, note), instructions, notes, nutrition, categories, tags, tools. Extras and internal ids of other users are not returned. A hidden or unknown slug answers not found.', { slug: S.slug }, ['slug'], async (p) => {
    const r = await api.recipeVisible(req(p, 'slug'));
    const out = api.summary(r);
    out.ingredients = arr(r.recipeIngredient).map((i) => clean({ section: i.title || undefined, quantity: i.quantity || undefined, unit: i.unit && (i.unit.name || undefined), food: i.food && (i.food.name || undefined), note: cap(i.note, 300), text: cap(i.display, 300) }));
    out.instructions = arr(r.recipeInstructions).map((s) => clean({ title: s.title || undefined, text: cap(s.text, 2000) }));
    out.notes = arr(r.notes).map((n) => clean({ title: n.title || undefined, text: cap(n.text, 1000) }));
    if (r.nutrition && typeof r.nutrition === 'object') { const n = clean({ ...r.nutrition }); if (Object.keys(n).length) out.nutrition = n; }
    out.is_favorite = undefined;
    return { recipe: clean(out) };
  });

  add('getRecipeComments', 'The comments on one recipe (author name and text, newest last). A hidden or unknown slug answers not found.', { slug: S.slug }, ['slug'], async (p) => {
    const r = await api.recipeVisible(req(p, 'slug')); const list = arr(await api.get(`/api/recipes/${encodeURIComponent(r.slug)}/comments`));
    return { slug: r.slug, count: list.length, comments: list.slice(0, 200).map((c) => clean({ author: c.user && (c.user.fullName || c.user.username), text: cap(c.text, 1000), created_at: c.createdAt })) };
  });

  add('getRecipeTimeline', 'The timeline of recipe events (created, made, edited) newest first, in pages. Events of hidden recipes are not listed. Optionally only one recipe.', { slug: { type: 'string', description: 'only the events of this recipe (slug)' }, page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); const cat = await api.catalog(); let only = null;
    if (opt(p, 'slug') !== null) { only = (await api.recipeVisible(p.slug)).id; }
    const rows = arr(await api.pages('/api/recipes/timeline/events', { orderBy: 'timestamp', orderDirection: 'desc' })).filter((e) => !cat.hiddenIds.has(e.recipeId) && (only === null || e.recipeId === only))
      .map((e) => { const r = cat.byId.get(e.recipeId); return clean({ timestamp: e.timestamp, type: e.eventType, subject: cap(e.subject, 200), message: cap(e.eventMessage, 300), recipe: r ? { name: r.name, slug: r.slug } : undefined }); });
    return shape(rows, pg, 'events');
  });

  const organizer = (kind, plural, what) => add(`list${plural}`, `List the ${what} the account may see with the number of visible recipes in each (computed here), in pages. Hidden tags are not listed.`, { page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50); const c = api.cfg(); const cat = await api.catalog(); const field = { categories: 'recipeCategory', tags: 'tags', tools: 'tools' }[kind];
    const rows = arr(await api.pages(`/api/organizers/${kind}`)).filter((o) => kind !== 'tags' || !api.isHiddenTag(c, o))
      .map((o) => ({ name: o.name, slug: o.slug, recipe_count: cat.all.filter((r) => arr(r[field]).some((x) => x.slug === o.slug)).length })).sort((a, b) => a.name.localeCompare(b.name));
    return shape(rows, pg, kind);
  });
  organizer('categories', 'Categories', 'recipe categories');
  organizer('tags', 'Tags', 'recipe tags');
  organizer('tools', 'Tools', 'kitchen tools');

  add('listFoods', 'List the foods of the group (name, plural, description, shopping label), in pages. Optionally only those whose name contains the text.', { query: { type: 'string', description: 'only foods whose name contains this text' }, page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50); const q = opt(p, 'query') !== null ? lc(v.text(p.query, 'query', 100)) : null;
    const rows = arr(await api.pages('/api/foods')).filter((f) => q === null || lc(f.name).includes(q) || lc(f.pluralName).includes(q)).map((f) => clean({ id: f.id, name: f.name, plural_name: f.pluralName || undefined, description: cap(f.description, 200), label: f.label && f.label.name }));
    return shape(rows, pg, 'foods');
  });

  add('listUnits', 'List the measuring units of the group (name, abbreviation), in pages.', { page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50);
    return shape(arr(await api.pages('/api/units')).map((u) => clean({ id: u.id, name: u.name, plural_name: u.pluralName || undefined, abbreviation: u.abbreviation || undefined, description: cap(u.description, 200) })), pg, 'units');
  });

  add('listLabels', 'List the shopping-list labels of the group (name, colour), in pages.', { page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50); return shape(arr(await api.pages('/api/groups/labels')).map((l) => ({ id: l.id, name: l.name, color: l.color })), pg, 'labels');
  });

  async function cookbooks() {
    const c = api.cfg(); const hide = [...c.hiddenTags, ...c.hiddenRecipes];
    return arr(await api.pages('/api/households/cookbooks')).filter((b) => !hide.some((h) => lc(b.queryFilterString).includes(h)))
      .map((b) => clean({ name: b.name, slug: b.slug, description: cap(b.description, 300), filter: cap(b.queryFilterString, 300), household: b.household && b.household.name, public: !!b.public }));
  }
  add('listCookbooks', 'List the cookbooks (named recipe filters) the account may see: name, slug, description, filter, household. Cookbooks that filter on a hidden tag or recipe are not listed.', { page: S.page, page_size: S.pageSize(50) }, [], async (p) => shape(await cookbooks(), paging(p, 50), 'cookbooks'));

  add('getCookbookRecipes', 'The recipes of one cookbook (its filter applied by Mealie, hidden recipes removed), in pages.', { slug: { type: 'string', description: 'cookbook slug as listCookbooks returns it' }, page: S.page, page_size: S.pageSize(25) }, ['slug'], async (p) => {
    const slug = v.slug(req(p, 'slug')); const pg = paging(p); const cb = (await cookbooks()).find((b) => b.slug === slug); if (!cb) throw require('./services/mealieApi').notFound();
    const hits = new Set((await api.pages('/api/recipes', { cookbook: slug })).map((r) => r.id)); const cat = await api.catalog();
    return { cookbook: { name: cb.name, slug }, ...shape(cat.all.filter((r) => hits.has(r.id)).map(api.summary), pg, 'recipes') };
  });

  const planOut = (e, cat) => clean({ id: e.id, date: e.date, end_date: e.endDate || undefined, meal: e.entryType, title: cap(e.title, 200), text: cap(e.text, 500), recipe: e.recipe && !cat.hiddenIds.has(e.recipeId) ? { name: e.recipe.name, slug: e.recipe.slug } : undefined });
  const visiblePlan = async (rows) => { const cat = await api.catalog(); return arr(rows).filter((e) => !cat.hiddenIds.has(e.recipeId)).map((e) => planOut(e, cat)); };
  add('listMealPlans', 'The meal plan of the account\'s household between two dates (default: today to 14 days ahead), in pages. Entries that use a hidden recipe are not listed.', { start_date: { type: 'string', description: 'first day, YYYY-MM-DD (default today)' }, end_date: { type: 'string', description: 'last day, YYYY-MM-DD (default 14 days after the start)' }, page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50); const start = opt(p, 'start_date') ? v.date(p.start_date, 'start_date') : new Date().toISOString().slice(0, 10);
    const end = opt(p, 'end_date') ? v.date(p.end_date, 'end_date') : new Date(Date.parse(start) + 14 * 86400000).toISOString().slice(0, 10);
    if (Date.parse(end) < Date.parse(start) || Date.parse(end) - Date.parse(start) > 366 * 86400000) throw bad('end_date must be on or after start_date, at most 366 days later');
    return { start_date: start, end_date: end, ...shape(await visiblePlan(await api.pages('/api/households/mealplans', { start_date: start, end_date: end, orderBy: 'date', orderDirection: 'asc' })), pg, 'entries') };
  });
  add('getMealPlanToday', 'What the household plans to eat today (entries that use a hidden recipe are left out).', {}, [], async () => { const rows = await visiblePlan(await api.get('/api/households/mealplans/today')); return { count: rows.length, entries: rows }; });
  add('listMealPlanRules', 'The automatic meal-plan rules of the household (day, meal type, and the category / tag filter), in pages.', { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); const c = api.cfg();
    const rows = arr(await api.pages('/api/households/mealplans/rules')).filter((r) => !arr(r.tags).some((t) => api.isHiddenTag(c, t)))
      .map((r) => clean({ id: r.id, day: r.day, meal: r.entryType, categories: arr(r.categories).map(org), tags: arr(r.tags).map(org) }));
    return shape(rows, pg, 'rules');
  });

  add('listShoppingLists', 'List the shopping lists of the account\'s household: id, name, last change, in pages.', { page: S.page, page_size: S.pageSize(25) }, [], async (p) => {
    const pg = paging(p); return shape(arr(await api.pages('/api/households/shopping/lists')).map((l) => ({ id: l.id, name: l.name, updated_at: l.updatedAt })), pg, 'lists');
  });
  add('getShoppingList', 'One shopping list with its items (note, quantity, unit, food, label, checked or not). Items that came from a hidden recipe are left out and not counted. An unknown id (also another household\'s list) answers not found.', { id: { type: 'string', description: 'list id as listShoppingLists returns it' } }, ['id'], async (p) => {
    const id = v.uuid(req(p, 'id')); const l = await api.get(`/api/households/shopping/lists/${id}`); const cat = await api.catalog();
    const items = arr(l.listItems).filter((i) => !arr(i.recipeReferences).some((r) => cat.hiddenIds.has(r.recipeId)))
      .map((i) => clean({ note: cap(i.note, 300), text: cap(i.display, 300), quantity: i.quantity || undefined, unit: i.unit && i.unit.name, food: i.food && i.food.name, label: i.label && i.label.name, checked: !!i.checked }));
    return { list: { id: l.id, name: l.name, updated_at: l.updatedAt, item_count: items.length, checked_count: items.filter((i) => i.checked).length, items } };
  });

  add('getHousehold', 'The account\'s household: name, slug, group and the household preferences that matter for reading (private household, first day of week, public recipes). Webhooks and their URLs are never returned.', {}, [], async () => {
    const h = await api.get('/api/households/self'); const pr = h.preferences || {};
    return { household: clean({ name: h.name, slug: h.slug, group: h.group, member_count: arr(h.users).length, private_household: !!pr.privateHousehold, first_day_of_week: pr.firstDayOfWeek, public_recipes: !!pr.recipePublic }) };
  });
  add('listHouseholds', 'The households of the account\'s group (name and slug), in pages.', { page: S.page, page_size: S.pageSize(50) }, [], async (p) => shape(arr(await api.pages('/api/groups/households')).map((h) => ({ name: h.name, slug: h.slug })), paging(p, 50), 'households'));
  add('listGroupMembers', 'The members of the account\'s group (username, display name, household), in pages. No emails.', { page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50); const hh = new Map(arr(await api.pages('/api/groups/households')).map((h) => [h.id, h.name]));
    return shape(arr(await api.pages('/api/groups/members')).map((m) => clean({ username: m.username, name: m.fullName, household: hh.get(m.householdId) })), pg, 'members');
  });

  add('getStatistics', 'Totals computed from what the account may see: recipes, categories, tags, tools, foods, units, cookbooks, households, group members, shopping lists. Hidden recipes and tags are not counted (Mealie\'s own totals would count them).', {}, [], async () => {
    const c = api.cfg(); const cat = await api.catalog();
    const n = async (path, f) => arr(await api.pages(path)).filter(f || (() => true)).length;
    const [categories, tags, tools, foods, units, cookbooksN, households, members, lists] = await Promise.all([
      n('/api/organizers/categories'), n('/api/organizers/tags', (t) => !api.isHiddenTag(c, t)), n('/api/organizers/tools'), n('/api/foods'), n('/api/units'), cookbooks().then((x) => x.length),
      n('/api/groups/households'), n('/api/groups/members'), n('/api/households/shopping/lists')]);
    return { recipes: cat.all.length, categories, tags, tools, foods, units, cookbooks: cookbooksN, households, group_members: members, shopping_lists: lists };
  });

  add('getMyRatings', 'The ratings and favourites of the account (recipe name, slug, rating, favourite or not). Hidden recipes are not listed.', { favorites_only: { type: 'boolean', description: 'only the favourites' }, page: S.page, page_size: S.pageSize(50) }, [], async (p) => {
    const pg = paging(p, 50); const cat = await api.catalog(); const j = await api.get('/api/users/self/ratings');
    const rows = arr(j && j.ratings).filter((r) => cat.byId.has(r.recipeId) && (p.favorites_only !== true || r.isFavorite)).map((r) => ({ name: cat.byId.get(r.recipeId).name, slug: cat.byId.get(r.recipeId).slug, rating: r.rating || undefined, favorite: !!r.isFavorite }));
    return shape(rows, pg, 'ratings');
  });

  return T.map((t) => ({ ...t, description: cap(t.description, 600) }));
}

module.exports = { tools };
