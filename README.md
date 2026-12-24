# Mealie AI Connect (2.0.0)

Goldnat Servio sidecar for [Mealie](https://mealie.io) (recipe manager). Read-only free core over Mealie's REST API, OAuth 2 + PKCE through `servio-sidecar-kit`.

## Free core (26 read tools, `mealie.*`)
Recipes (list, search, recent, one recipe, comments, timeline), organizers (categories, tags, tools), foods / units / labels, cookbooks, meal plans (range, today, rules), shopping lists, household / group, statistics, my ratings. Every tool is `required_scope: read`.

## Safety
- Runs as a REGULAR Mealie user; an instance administrator account is refused (probe `GET /api/users/self`). Mealie's own group / household scoping applies.
- GET-only, fixed path allow-list; webhooks, notifier URLs, invitations, API tokens, recipe `extras`, share tokens, AI settings, exports and admin routes are never requested.
- Operator hide-lists `MEALIE_HIDDEN_TAGS` / `MEALIE_HIDDEN_RECIPES` remove recipes everywhere (lists, search, counts, timeline, meal plans, shopping items, ratings); counts are computed here.
- Write tools (recipes, import, meal plans, shopping, comments, ratings) live in `mealie-ai-connect-pro`.

## Run
```
MEALIE_URL=http://127.0.0.1:9000 MEALIE_TOKEN=<api token of a regular user>   # or MEALIE_USERNAME + MEALIE_PASSWORD
[MEALIE_HIDDEN_TAGS=a,b] [MEALIE_HIDDEN_RECIPES=slug1,slug2]
SERVIO_PUBLIC_URL=https://... SERVIO_USERS_FILE=users.json node src/index.js   # 127.0.0.1:${PORT:-4205}
```
Tests: `npm test` (fake Mealie). Live QA plan: `platforms/sidecar-instances/qa/plans/mealie.js`.
