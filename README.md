# Mealie AI Connect

Sidecar exposing Mealie REST as Servio-Protocol tools.

## Free
- `mealie.getMe`
- `mealie.getRecipes`, `getRecipe` (by slug), `getFoods`
- `mealie.getCategories`, `getTags`, `getCookbooks`
- `mealie.getMealPlan`, `getShoppingLists`, `getShoppingListItems`

## Pro (`mealie-ai-connect-pro`)
- `mealie_pro.createRecipe`, `updateRecipe`, `deleteRecipe`
- `mealie_pro.importRecipeFromUrl` (scraper)
- `mealie_pro.rateRecipe`, `addComment`
- `mealie_pro.createMealPlan`, `deleteMealPlan`
- `mealie_pro.addToShoppingList`, `checkOffShoppingItem`, `addRecipeToShoppingList`

## Config
```
MEALIE_BASE_URL=https://mealie.example.com
MEALIE_TOKEN=<from Profile → API Tokens>
PORT=3138
```

## Run
```
npm install && npm start
```
