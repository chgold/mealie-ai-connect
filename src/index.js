'use strict';
/**
 * Mealie AI Connect - Servio sidecar for Mealie (recipe manager), over its REST API (v3.x).
 *
 * 2.0.0 is a rewrite (Deep Research, 2026-12-24). 1.x had no inbound auth (anyone who reached the port ran every tool with the service token), listened on 0.0.0.0 and returned raw Mealie answers (webhook URLs, notification URLs). Now:
 *   - inbound: OAuth 2 + PKCE, scope check, per-user rate limit, 127.0.0.1 bind (servio-sidecar-kit 1.2.0, vendored in src/lib);
 *   - upstream: src/services/mealieApi.js - GET only, fixed path allow-list, the account must be a regular user (admin refused), timeouts, size caps, operator hide-list, answers projected field by field;
 *   - core = read tools (src/tools.js). Write tools (recipes, meal plans, shopping lists, import from URL, comments, ratings): mealie-ai-connect-pro.
 * Run: MEALIE_URL=... MEALIE_TOKEN=... (or MEALIE_USERNAME + MEALIE_PASSWORD) [MEALIE_HIDDEN_TAGS=a,b] [MEALIE_HIDDEN_RECIPES=slug1,slug2] SERVIO_PUBLIC_URL=https://... SERVIO_USERS_FILE=... node src/index.js   (listens on 127.0.0.1:${PORT:-4205})
  */
const express = require('express');
const { createServio, listen } = require('./lib/servio-sidecar-kit');
const { createClient } = require('./services/mealieApi');
const { tools } = require('./tools');

const PORT = 4205;

function createApp(opts = {}) {
  const api = opts.api || createClient(opts.upstreamEnv || process.env);
  const servio = createServio({
    slug: 'mealie-ai-connect',
    name: 'Mealie AI Connect',
    version: require('../package.json').version,
    description: 'Mealie recipes, meal plans, shopping lists, organizers and household info as read-only Servio tools',
    tools: tools(api),
    port: PORT,
    env: opts.env,
    dataDir: opts.dataDir,
    users: opts.users,
    clients: opts.clients,
    execute: async (tool, params) => tool.handler(params || {}),
  });
  return servio.mount(express(), express);
}

if (require.main === module) {
  listen(createApp(), { port: Number(process.env.PORT || PORT), label: 'Mealie AI Connect' });
}

module.exports = { createApp };
