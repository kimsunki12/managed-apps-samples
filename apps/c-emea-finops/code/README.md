# Consumption Central App (FinOps app)

A Microsoft Copilot Managed Runtime app that shows Microsoft 365 Copilot credit consumption, budgets and P3 (pre-purchase) planning **per entity** (subsidiary, business unit, country - any grouping you define). Data lives in SharePoint lists on one site; a daily **FinOps Collector** (Power Automate workflow + Excel Office Script) fills them.

Nothing about your organization is hard-coded: entities, their e-mail domains and Azure subscriptions are kept in the SharePoint list **`FinOps_Entities`**, which the admin edits in the app's **Setup** tab.

| Tab | What it shows |
| --- | --- |
| **Consumption** | Credits used, estimated/actual cost, budget burn, P3 credits, active users, monthly/weekly charts, top departments/users, policy/entity/user tables. Month or date range. Currency USD / EUR (rate stored in the inputs lists). |
| **Budget Planning** | Per-entity annual budget, P3 plan, PAYG unit price and a **PAYG vs P3 simulator** (3-month average and budget based). Changes are saved only by users who can edit that entity's inputs list. |
| **Setup** | Always visible. Site URL, the **Entities** table (code, display name, e-mail domains, Azure subscription IDs) and *Run setup*, which creates/updates all lists, columns and indexes. Anyone can run *Check* (read-only); creating lists or editing entities needs SharePoint **site owner** rights. |
| Chargeback (hidden) | Code kept; set `SHOW_CHARGEBACK = true` in `src/App.tsx` to show it. |

> No sample or fallback data is shown in production. Empty lists show a "No data - waiting for the collector" page listing which lists were read. Demo data is available only with `?demo=1` (Setup -> *Use sample entities*).

## Architecture

```
Copilot / Graph / Azure APIs --(FinOps Collector: workflow + Office Script, daily)--> SharePoint site
     FinOps_Entities (entity table)        FinOps_<Code> x N        FinOps_Inputs_<Code> x N
     FinOps_AllOrg (all-entity totals)     FinOps_Inputs_AllOrg (All Org budget, shared P3 plan)
                                     |  SharePoint connector (sharepointonline, SSO)
                                     v
     Managed Runtime app: reads list rows -> prices, budgets, P3, chargeback computed in the browser
```

- **Lists = entities x 2 + 3.** Per entity: `FinOps_<Code>` (usage data) and `FinOps_Inputs_<Code>` (entity inputs). Shared: `FinOps_AllOrg` (one row per entity per month plus the all-entity total row `YYYY-MM|ALL`; central team only), `FinOps_Inputs_AllOrg` (All Org budget and shared P3 plan) and `FinOps_Entities`. The three shared lists stay separate because they need different permissions than the per-entity lists.
- **Entity of a user** = their mail (or UPN) matched against `FinOps_Entities.EmailDomains`. A value containing `@` is an exact address and wins over a domain. Unmatched users are counted in the collector log but not written anywhere.
- **Entity of an Azure subscription** = `FinOps_Entities.SubscriptionIds`. Without subscriptions, cost and P3 values stay empty.
- **Who sees what** = SharePoint permissions. A user sees the entities whose `FinOps_<Code>` list they can read, can edit inputs where they can edit `FinOps_Inputs_<Code>`, and is in the **central team** (all-entity view) if they can read `FinOps_AllOrg`. There is no separate viewer list.
- **Site URL**: build-time `VITE_FINOPS_SP_SITE` (see `.env`), else `?site=<url>` in the app URL, else the value saved in the browser from the Setup tab.
- Column reference: `list-reference/Lists-reference.md` in the delivery package. Code source of truth: `src/data/schema.ts`.

## Install (customer IT, no vendor involvement)

1. **Create the app** in your Copilot Managed Runtime environment. Either attach this source as a zip in Microsoft 365 Copilot **Cowork** and ask it to publish it as a managed app named "Consumption Central App" with the SharePoint connector (single sign-on), or use the `ms` CLI in the unzipped folder:
   ```powershell
   ms auth login
   git init; git add -A; git commit -m "Consumption Central App"
   ms app init --display-name "Consumption Central App" --environment-id <your-environment-id> --repo native
   ms app add data-source --connector sharepointonline --as action --use-sso
   git add -A; git commit -m "Add SharePoint data source"
   git push --force -u origin HEAD:main                                          # replaces the placeholder README in the new app repository
   ms app deploy                                                                 # builds and deploys HEAD
   ms app info                                                                   # shows the play URL
   ```
2. **Create a SharePoint site** (any team/communication site) for the lists. Optionally set `VITE_FINOPS_SP_SITE` in `.env` before deploying.
3. **Open the app -> Setup**: enter the site URL, add your entities (Code, Display name, E-mail domains, Subscription IDs), then *Run setup*. It creates `entities x 2 + 3` lists. Re-running is safe (idempotent).
   Do **not** create the lists with SharePoint "From CSV" / "Import spreadsheet": imported lists get internal column names `field_1`, `field_2`, ... (and the key forced into `Title`), which the app and collector cannot use. Without Setup, create a blank list, add the columns by name with *Add column* (see `list-reference/Lists-reference.md` in the delivery package), then use *New list > From existing list* for the others.
4. **Permissions**: in SharePoint give each entity's people read on `FinOps_<Code>` (and edit on `FinOps_Inputs_<Code>` for entity admins); give the central team read on `FinOps_AllOrg` and edit on `FinOps_Inputs_AllOrg`.
5. **Collector**: import the workflow solution, paste the Office Script, fill the workflow input, enable *Secure inputs/outputs* on the token nodes and schedule it daily (see the delivery package README and its `docs/` folder).
6. Open the app and press *Refresh* after the first collector run.

## Develop

```powershell
npm ci
ms app dev                     # local Managed Runtime play URL
npm run build                  # tsc -b && vite build -> dist/
npm test                       # node --test, fixtures only (no network)
npm run lint
npm run build:office-scripts   # regenerate office-scripts/collector-script.ts (first: npm run setup:office-scripts)
npm run check:office-scripts   # verify the generated script is up to date
npm run collect                # local collector runner (plan only; --dry-run / --execute need your tenant/app IDs)
```

`ms.config.json` holds the app/environment/connection IDs of **your** app; `ms app init` writes them. `generated/` is produced by the `ms` CLI - do not edit by hand.

## Layout

```
src/
  config/     countries (runtime entity registry: setEntities / validateEntities), viewers (permission-based scope), p3Tiers, apiMap
  data/       schema (list names, columns, row types, listCountFor), siteConfig, sharepoint/ (connector adapter, Setup), inputsStore
  domain/     services, billing, consumption / budgets / chargeback models, calc, periods, format
  components/ ui, DataTable, charts, DataStatus
  tabs/       ConsumptionTab, BudgetsTab, ChargebackTab, SetupTab
collector/    collector pipeline (transform, collect, SharePoint REST, Office Script build); fixtures are test-only
office-scripts/collector-script.ts   generated Excel Office Script used by the workflow
tests/        node:test suites; tests/support/entities.ts registers the fixture entities
```

## Assumptions

1. P3 tier prices come from the Microsoft price table in `src/config/p3Tiers.ts` (monthly = annual / 12).
2. One entity-month (users x policies + policy rows + summary row) must stay under 5,000 rows (one connector `GetItems` call).
3. User names are masked until the entity enables `ShowUserNames` in its inputs list.
4. If `UnitPrice` is missing, the list price $0.01 per credit is used with a warning.
