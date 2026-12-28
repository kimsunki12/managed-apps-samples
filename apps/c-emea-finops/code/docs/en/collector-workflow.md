# FinOps Collector: how the agent flow calls the APIs, collects the data and loads it

This document describes the **FinOps Collector** agent flow in Copilot Studio. Every day the flow collects Microsoft 365 Copilot and Copilot Studio usage and cost data and writes it to the FinOps SharePoint lists.

- **Who it is for:** reviewers who want to check the design against the real Workflow, and readers who only need the big picture. For the big picture, read [Part 1](#part-1--plain-english-overview) only.
- **What it describes:** the flow as published in a small test tenant (35 users, 3 with Copilot usage).
  - Workflow `<workflow id>`, 17 nodes.
  - Office Script `FinOps Collector`, built from `office-scripts/collector-script.ts`.
  - Measured numbers (run time, credits, sizes) come from that test tenant. Your tenant will differ.
- **Diagrams:** [collector-workflow-diagram.html](collector-workflow-diagram.html) shows the same flow as pictures: the overall cycle, the two inner loops, what a "next page" is, the 7 rounds of one real run, and the trim step.
- **Marking:** anything we could not confirm against the flow definition, the script or a real run is marked **⚠ Unverified**. [Section 16](#16-verification-status) lists them all.
- **No secrets:** this document never shows the client secret. IDs are shown as placeholders (for example `<blueprint app id>`).

Contents

- [Part 1 — Plain-English overview](#part-1--plain-english-overview)
- [Part 2 — Technical detail](#part-2--technical-detail)
  - [1. Flow at a glance](#1-flow-at-a-glance)
  - [2. Trigger and schedule](#2-trigger-and-schedule)
  - [3. Variables](#3-variables)
  - [4. Token steps](#4-token-steps)
  - [5. Input (입력)](#5-input-입력)
  - [6. Collect loop, node by node](#6-collect-loop-node-by-node)
  - [7. Check result (결과 확인)](#7-check-result-결과-확인)
  - [8. How the script decides the requests, round by round](#8-how-the-script-decides-the-requests-round-by-round)
  - [9. API inventory](#9-api-inventory)
  - [10. Paging, fallback and 429 retries](#10-paging-fallback-and-429-retries)
  - [11. Size limits and the trim step](#11-size-limits-and-the-trim-step)
  - [12. SharePoint writes with `$batch`](#12-sharepoint-writes-with-batch)
  - [13. Failure handling](#13-failure-handling)
  - [14. Measured run time and credits](#14-measured-run-time-and-credits)
  - [15. Moving to another tenant](#15-moving-to-another-tenant)
  - [16. Verification status](#16-verification-status)
  - [17. Sources](#17-sources)

---

## Part 1 — Plain-English overview

### What the flow does

Once a day the flow does four things:

1. **Signs in** as the FinOps agent and gets two access tokens:
   - one for Microsoft Graph (Copilot usage, users, groups, SharePoint);
   - one for Azure (subscriptions, cost, reservations).
2. **Collects** the data it needs:
   - Copilot credit usage per user for the last two days;
   - the Copilot spending policies and their groups;
   - the Azure cost of Copilot Studio per subscription, and Azure reservations;
   - the Copilot credit list price;
   - the entity table (`FinOps_Entities`: entity codes, mail domains, subscription IDs);
   - the rows that are already in SharePoint.
3. **Calculates** the numbers for each entity configured in the `FinOps_Entities` list (for example ENT08, ENT05, ENT18, …) and for the whole organization (`ALL`).
4. **Loads** the result into SharePoint. It writes only rows that are new or changed. Unchanged rows are not touched.

### Three roles

The flow has three parts that work together:

| Role | What it is | What it does |
|---|---|---|
| **The script** | An Office Script in Excel, run by the *Run script* action | Decides **which API calls are needed**. Later it **calculates** the result and **prepares the SharePoint writes**. It never calls an API itself. |
| **The HTTP call** | The flow's built-in *HTTP* action, inside two loops | **Makes the calls** the script asked for, exactly as given, including all result pages. |
| **The response store** | A flow variable called `responses` | **Keeps every response**. It is never cleared. The whole store is passed back to the script each time. |

### The daily cycle

The flow repeats one cycle until the script says it is finished:

1. The flow runs the script and passes it everything in the response store.
2. The script checks what it already has. If something is missing, it returns a list of API calls to make (`status = needs`).
3. The flow makes those calls one by one and adds every response to the store.
4. Back to step 1.

The flow cannot know in advance which calls are needed, because later calls depend on earlier answers. For example, the flow can only ask for a spending policy's groups after it knows the policy IDs. So the script decides one round at a time.

Once all the reads are done, the script calculates the result. Its next lists contain **SharePoint write requests** instead of reads, and the flow sends them the same way. When nothing is left to do, the script returns `status = done` with a report, and the run ends successfully.

- A normal day takes **5 rounds**: 4 read rounds, then done.
- A day with changes takes **7 rounds**: 2 more for writing.

### Key numbers (measured in the test tenant)

| | Scheduled run 06:00 UTC | Manual run 02:58 UTC |
|---|---|---|
| Run time | 1,102 s (≈ 18.4 min) | 1,178 s (≈ 19.6 min) |
| Copilot credits | 44.33 | 46.41 |
| Script rounds | 5 (nothing to write) | 7 (2 write rounds) |
| HTTP calls | 63, all succeeded | 65, all succeeded |
| Retries after Azure Cost throttling (429) | 14 | 13 |

Most of the run time is spent waiting. The Azure Cost Management API limits how often it can be called, so the flow waits and retries.

### Limitations to know

- **Secret in the flow.** The first token step contains an app client secret in clear text. This is acceptable only for testing and must be replaced before production use (see [4. Token steps](#4-token-steps)).
- **Data size.** Every round passes all the responses collected so far to the script. The Excel *Run script* action accepts at most about 28.6 MB of input.
  - With the trim step, this is enough for about **11,400 Copilot users** at month end.
  - That figure was measured with synthetic data. The real limit may be about 10,000–10,500.
- **Credits.** The flow uses Copilot Studio capacity. If the environment has no credits left, new runs are blocked.
- **Not yet seen in a real run:** multi-page results, the usage fallback request, and failure paths. The test tenant is small (35 users), so every result fit in one page and every call succeeded.
- **Moving to another tenant** has not been tested (see [15](#15-moving-to-another-tenant)).

---

## Part 2 — Technical detail

Each node has an English name, with the **actual Korean node name in parentheses** so you can find it in the Copilot Studio designer. In expressions, the designer replaces the spaces in node names with `_` (for example, `토큰 T1` becomes `body('토큰_T1')`).

### 1. Flow at a glance

```mermaid
flowchart LR
  R["Recurrence<br/>daily 06:00 UTC"] --> V["Initialize variables<br/>(변수 만들기)"]
  V --> T1["Token T1<br/>(토큰 T1)"] --> T2["Token T2<br/>(토큰 T2)"] --> TG["Token Graph<br/>(토큰 Graph)"] --> TA["Token ARM<br/>(토큰 ARM)"]
  TA --> I["Input<br/>(입력)"] --> L
  subgraph L["Collect loop (수집 반복) — until status ≠ needs"]
    S["Run script<br/>(스크립트 실행)"] --> RR["Read result<br/>(결과 읽기)"] --> F
    subgraph F["Request loop (요청 반복) — for each need"]
      subgraph P["Page loop (페이지 반복) — until pageUrl is empty"]
        H["HTTP call<br/>(HTTP 호출)"] --> TR["Trim responses<br/>(응답 줄이기)"] --> K["Keep response<br/>(응답 담기)"]
      end
    end
  end
  L --> C["Check result<br/>(결과 확인)"]
```

| # | English name | Korean node name | Type | Purpose |
|---:|---|---|---|---|
| 1 | Recurrence trigger | `Recurrence` | Trigger | Starts the run daily at 06:00 UTC |
| 2 | Initialize variables | 변수 만들기 | Variables | Creates `out`, `responses`, `pageUrl` |
| 3–6 | Token T1, Token T2, Token Graph, Token ARM | 토큰 T1, 토큰 T2, 토큰 Graph, 토큰 ARM | HTTP | Get the Graph and Azure access tokens |
| 7 | Input | 입력 | Compose | Today's date, collection window, site URL |
| 8 | Collect loop | 수집 반복 | Do until | Repeats rounds until the script stops asking |
| 9 | Run script | 스크립트 실행 | Excel Online (Business): Run script | Runs the Office Script with the input and all responses |
| 10 | Read result | 결과 읽기 | Set variable | Parses the script result into `out` |
| 11 | Request loop | 요청 반복 | Apply to each (sequential) | One iteration per requested call (`out.needs`) |
| 12 | Page loop | 페이지 반복 | Do until | Follows next-page links for one call |
| 13 | HTTP call | HTTP 호출 | HTTP | Sends one request |
| 14 | Trim responses | 응답 줄이기 | Select | Shrinks successful write responses |
| 15 | Keep response | 응답 담기 | Set variable (2 assignments) | Stores the response and sets the next page URL |
| 16 | Check result | 결과 확인 | Compose | Fails the run unless the script said `done` |
| — | Canvas note "Flow description and operating settings" | 흐름 설명과 운영 설정 | Note | Short description and operating notes (not an action) |

### 2. Trigger and schedule

- **Type:** Recurrence. Frequency `Day`, interval `1`, at hour `6`, minute `0`.
- **Time zone:** none is set, so the time is **UTC**. Adjust the hour (or set a time zone) to fit your region.
- **Why 06:00 UTC:** the previous UTC day's data is final by then (schedule proposal in `docs/collector.md`).
- **Month close:** on the 2nd of each month the Input node asks for 3 months instead of 2, to correct the month close (see [5](#5-input-입력)).

### 3. Variables

**Initialize variables (변수 만들기)** creates three variables:

| Variable | Type | Start value | Meaning |
|---|---|---|---|
| `out` | Object | `{}` | The script's last result (`status`, `needs`, …) |
| `responses` | Array | `[]` | The response store: one entry per HTTP response. **Never cleared.** |
| `pageUrl` | String | `''` | Next page URL for the call in progress. Empty means "no more pages". |

### 4. Token steps

The flow signs in with **Microsoft Entra Agent ID**. Three identities are involved:

- an *agent identity blueprint* (an app registration);
- an *agent identity* created from the blueprint;
- an *agent user* that the agent acts as.

Four HTTP calls in a row get the tokens. All four are `POST https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token` with `Content-Type: application/x-www-form-urlencoded`.

| Node | `client_id` | `grant_type` | Proof of identity | `scope` | Result |
|---|---|---|---|---|---|
| **Token T1** (토큰 T1) | Blueprint app `<blueprint app id>` | `client_credentials` | `client_secret` of the blueprint (**secret, not shown**) and `fmi_path=<agent identity id>` | `api://AzureADTokenExchange/.default` | Exchange token for the agent identity |
| **Token T2** (토큰 T2) | Agent identity `<agent identity id>` | `client_credentials` | `client_assertion` = T1 (`client_assertion_type` = JWT bearer) | `api://AzureADTokenExchange/.default` | Agent identity token, used as the agent user's credential |
| **Token Graph** (토큰 Graph) | Agent identity | `user_fic` | `client_assertion` = T1, `user_id=<agent user id>`, `user_federated_identity_credential` = T2 | `https://graph.microsoft.com/.default` | **Delegated** Graph token, acting as the agent user |
| **Token ARM** (토큰 ARM) | Agent identity | `client_credentials` | `client_assertion` = T1 | `https://management.azure.com/.default` | **App-only** Azure Resource Manager token for the agent identity |

- **Why delegated for Graph:** the Copilot cost APIs (`/beta/copilot/costManagement/…`) support delegated permissions only (`docs/collector.md`, "인증 방식"). The agent user gives the flow a user context without a person signing in.
- **How the tokens are used:** the **HTTP call** node adds `Authorization: Bearer <token>`.
  - `auth = arm` → the ARM token.
  - `auth = graph` → the Graph token.
  - `auth = none` → no header (the public price API).
- **Token lifetime:** tokens are requested once, at the start of a run, and are not refreshed. Runs so far took about 20 minutes. **⚠ Unverified:** what happens if a run lasts longer than the token lifetime (the loop allows up to 3 hours).

Security settings and notes:

- In the flow definition, every HTTP node has **secure inputs** on. The four token nodes also have **secure outputs** on, so their values should be hidden in the run history.
- The flow's own canvas note, however, says the secret and tokens are visible in the test tenant's run history. **⚠ Unverified:** which one is true for the published flow.
- The secret is pasted directly into the Token T1 body. This is **for testing only** and must be changed before production, because it is a leak risk.
- The flow is generated by a script (`gen_flow.py`) that writes a placeholder instead of the secret. **Regenerating the flow removes the secret**, so it must be put back.

### 5. Input (입력)

**Input (입력)** is a Compose action. Here Compose accepts only a string (the designer says "Inputs must be string"). So the value is JSON text with expressions inside, and later steps read it with `json(outputs('입력'))`.

```text
{
  "today": "@{formatDateTime(utcNow(),'yyyy-MM-dd')}",
  "days": 2,
  "months": @{if(equals(dayOfMonth(utcNow()),2),3,2)},
  "azure": true,
  "directory": "needed",
  "site": { "siteUrl": "https://<tenant>.sharepoint.com/sites/<site>" },
  "tables": {}
}
```

| Field | Value | Meaning |
|---|---|---|
| `today` | Run date in UTC | The script's reference date |
| `days` | `2` | Collect the last 2 full days again. A run on 11-16 collected 11-14 and 11-15. |
| `months` | `3` on the 2nd of the month, else `2` | Monthly values for the current month and the month(s) before. A run on 11-16 used 2026-10 and 2026-11. |
| `azure` | `true` | Also collect Azure cost and reservations |
| `directory` | `needed` | Look up only the users who have usage or an existing row, not the whole tenant directory (see [11](#11-size-limits-and-the-trim-step)) |
| `site.siteUrl` | Your site | The SharePoint site that holds the lists |
| `tables` | `{}` | No overrides. The script reads the entity table (codes, mail domains, subscription IDs) from the site's `FinOps_Entities` list. `domainTable` / `subscriptionTable` are for tests only. |

`maxWriteBytes` is not set, so the script uses its default of 4,000,000 bytes (see [12](#12-sharepoint-writes-with-batch)).

### 6. Collect loop, node by node

#### 6.1 Collect loop (수집 반복): Do until

- **Stops when:** `@not(equals(variables('out')?['status'],'needs'))`, that is, when the script returns `done` or `error`.
- **Limits:** 60 iterations, timeout `PT3H` (3 hours).
- A normal run needs 5–7 iterations.

#### 6.2 Run script (스크립트 실행): Excel Online (Business) "Run script"

- **What it runs:** the Office Script **`FinOps Collector`** (source `office-scripts/collector-script.ts`) against an Excel workbook in OneDrive. The workbook is only a host: the script does not read or write any cells (file header comment).
- **Parameters in the definition:**
  - location `me` (OneDrive of the connection's account);
  - a drive ID and a file ID for the workbook;
  - `scriptId` = `ms-officescript://onedrive_business_itemlink/<item id>` (the script file in OneDrive);
  - connection reference `shared_excelonlinebusiness`.
- **Input (`ScriptParameters/input`):** the Input node plus the whole response store:

  ```text
  @{string(union(json(outputs('입력')),
       json(concat('{"responses":', string(variables('responses')), '}'))))}
  ```

- **Output:** one JSON text in `result`, in one of three shapes:

  | `status` | Other fields | Meaning |
  |---|---|---|
  | `needs` | `stage` (`read` or `write`), `window` (days and months), `needs[]`, optional `deferred` | Make these calls and run the script again |
  | `done` | `window`, `reports`, `steps`, `warnings`, `checks` | Finished. `checks` has `posts`, `patches`, `unchanged`, `emea` (the `FinOps_AllOrg` writes; the field name is kept for compatibility), `failed`, credits per entity, … |
  | `error` | `error` | The script could not continue (for example, the site could not be opened) |

- The script **never throws**: any error becomes `status = error` (function `run`).
- The script **calculates everything again from the start every round**. The stored responses work as a cache: once a request's key is in the store, it is never asked for again.
- This is why the store must never be cleared. If write responses were removed, the script would send those writes again.

#### 6.3 Read result (결과 읽기): Set variable

- `out = @json(string(body('스크립트_실행')?['result']))`

#### 6.4 Request loop (요청 반복): Apply to each

- **Items:** `@coalesce(variables('out')?['needs'], json('[]'))`. When the script returns `done` there are no needs, so the loop is skipped.
- **Sequential** (concurrency off): calls are made one at a time, in the order the script gave.
- Each item is a **need**:

  | Field | Meaning |
  |---|---|
  | `key` | Unique name of the request, for example `userUsage\|2026-11-15`. Responses are stored under this key. |
  | `call` | Request type (`users`, `costQuery`, `items`, `batch`, …) |
  | `method` | `GET` or `POST` (default `GET`) |
  | `url` | Full request URL |
  | `fallbackUrl` | Optional second URL, tried once if the first call returns 400 |
  | `headers` | Request headers, without `Authorization` |
  | `body` | Request body for `POST` |
  | `auth` | `graph`, `arm` or `none`: which token to add |
  | `paging` | `odata`, `cost` or `none`: where the next-page link is |
  | `list`, `month`, `site` | Extra context for SharePoint requests |

#### 6.5 Page loop (페이지 반복): Do until

- **Stops when:** `@empty(variables('pageUrl'))`.
- **Limits:** 100 iterations, timeout `PT1H`.
- A Do until runs its body at least once, so every need gets at least one call. The first iteration uses `need.url`; later iterations use `pageUrl`.
- With `$top=999` per page, 100 pages is about 99,900 rows for one request.

#### 6.6 HTTP call (HTTP 호출): HTTP

| Setting | Expression (simplified) |
|---|---|
| Method | `coalesce(need.method, 'GET')` |
| URI | first page iteration ? `need.url` : `pageUrl` |
| Headers | `need.headers`, plus `Authorization: Bearer <ARM token if auth = arm, else Graph token>`. No `Authorization` when `auth = none`. |
| Body | `need.body` (the same body is sent again for every page) |

- No retry policy is set in the definition, so the platform's **default retry policy** applies (see [10](#10-paging-fallback-and-429-retries)).

#### 6.7 Trim responses (응답 줄이기): Select

- **Runs after** HTTP call has Succeeded, Failed or TimedOut.
- **From:** the `responses` array inside the body, **only if** `need.call = 'batch'` (a SharePoint write) and the HTTP status is 200. Otherwise an empty array.
- **Map:** for each sub-response:
  - `status < 300` → keep only `{"id": …, "status": …}`;
  - otherwise → keep the sub-response unchanged, so the script can read the error.
- **Why:** a successful SharePoint write returns the whole row (about 1 KB), but the script needs only `id` and `status`. See [11](#11-size-limits-and-the-trim-step).

#### 6.8 Keep response (응답 담기): Set variable (two assignments)

- **Runs after** Trim responses has Succeeded, Failed or TimedOut.
- **Assignment 1, `pageUrl`** (decides whether the page loop goes on):
  1. First page iteration, status 400, and the need has a `fallbackUrl` → `pageUrl = fallbackUrl`.
  2. Else, status 2xx → the next-page link from the body:
     - `paging = none` → `''`
     - `paging = cost` → `properties.nextLink`
     - `paging = odata` → `@odata.nextLink`, or `nextLink`, or `NextPageLink`
  3. Otherwise → `''` (stop).
- **Assignment 2, append to `responses`:**

  ```text
  { "key":  <need.key>, plus "|400" for the first call of a fallback,
    "page": { "statusCode": <HTTP status, or 599 if there is none>,
              "body": <{"responses":[…]} trimmed, for a trimmed write; else the original body> } }
  ```

- The body is parsed as JSON only if it starts with `{`; otherwise `{}` is used for finding the next link.
- Entries with the same key are the pages of one request, in order. The script joins them.

### 7. Check result (결과 확인)

- **Runs after** Collect loop has Succeeded, Failed or TimedOut.
- **Expression:** `@json(if(equals(variables('out')?['status'],'done'), string(variables('out')), concat('수집이 끝나지 않음: ', string(variables('out')))))`
  - The Korean text means "collection did not finish:".
- **When the status is `done`:** the action outputs the script's report.
- **In every other case:** `json()` gets text that is not JSON, so **the action fails and the run fails**. The error shows the script's last result, for example its `error` text.
- After a successful run, look at `checks.failed`. If it is above 0, the `reports` show which list and which rows failed.

### 8. How the script decides the requests, round by round

Every round, the script runs the full collection logic against the stored responses:

- Each time it needs data that is not in the store yet, it adds a need and goes on with what it has.
- At the end of the round it returns all the needs at once.
- Calls that depend on unknown data come in a later round. For example, a policy's groups can only be asked for once the policy ID is known.

Once nothing is missing, the script:

1. calculates the result;
2. compares it with the rows read from SharePoint;
3. returns `$batch` write requests (`stage = write`).

The script writes the **entity lists first**. It then calculates **FinOps_AllOrg** from the actual write results and writes it in the next round.

**Example: a manual run in the test tenant at 02:58 UTC** (source: run history; also section 4 of the diagram page)

| Round | Stage | Requests sent | Of which | Needs data from | Script input | Stored responses after |
|---:|---|---:|---|---|---:|---:|
| 1 | read | **8** | user count 1, Copilot usage 2 (one per day), spending policies 1, Azure subscriptions 1, retail price 1, reservations 1, site ID 1 | nothing (the store is empty) | 745 B | 8 |
| 2 | read | **12** | list IDs 1, policy groups 3, cost queries 8 | site ID, policies, subscriptions | 96,186 B | 20 |
| 3 | read | **42** | existing list rows (entity lists + `FinOps_AllOrg`) × 2 months, group members 4 | list IDs, policy groups | 116,248 B | 62 |
| 4 | read | **1** | user lookup `$batch` (3 of the tenant's 35 users) | usage and existing rows | 192,321 B | 63 |
| 5 | write | **1** | `$batch` to FinOps_ENT08 (1 row). Trim: 2,283 B → 25 B | all reads | 193,428 B | 64 |
| 6 | write | **1** | `$batch` to FinOps_AllOrg (2 rows). Trim: 3,249 B → 49 B | entity write results | 193,550 B | 65 |
| 7 | done | 0 | — | — | 193,703 B | **65** |

- **Existing-row reads** = (entities + 1) lists × months: one `FinOps_<Code>` list per entity plus `FinOps_AllOrg`.
- **⚠ Unverified:** this run was measured before the entity table moved to `FinOps_Entities`. Now the script first reads `items|FinOps_Entities` (once the list IDs are known), and the reads that depend on entity codes, domains or subscriptions follow it, so expect one more request and possibly one more read round.
- **8 cost queries:** each subscription gets 2 queries per period. One is grouped by pricing model and charge type, the other by resource. **⚠ Unverified:** how the 8 split between subscriptions and months. The run history shows only the total.
- **SharePoint changes in this run** (3 updates):
  - FinOps_ENT08: one row's `DailyCredits` for day 15, 170.3 → 170.4.
  - FinOps_AllOrg row `2026-11|ENT08`: 170.3 → 170.4.
  - FinOps_AllOrg row `2026-11|ALL`: 784.352 → 784.452.
  - Nothing was left to write afterwards.
- The scheduled run at 06:00 UTC the same day found nothing to change. It had only rounds 1–4 and then done: 5 rounds, 63 responses.

### 9. API inventory

- **Base URLs:** Graph `https://graph.microsoft.com`, ARM `https://management.azure.com`, Prices `https://prices.azure.com`. Copilot cost base: `https://graph.microsoft.com/beta/copilot/costManagement`.
- **Source:** `NEEDS`, `itemsNeed`, `siteNeed`, `listsNeed`, `batchNeed`, `usersByIdNeed` and `corpUserCountNeed` in `office-scripts/collector-script.ts`.

| Key (request type) | Method and endpoint | Auth | Paging | Notes |
|---|---|---|---|---|
| `userCount` | `GET /v1.0/users?$select=id&$top=1&$count=true` | graph | none | Header `ConsistencyLevel: eventual`. Used with `directory = needed`. |
| `users` | `GET /v1.0/users?$select=id,displayName,mail,userPrincipalName,department&$top=999` | graph | odata | Only with `directory = all` (not used now) |
| `usersById\|<first id>\|<attempt>` | `POST /v1.0/$batch` | graph | none | Up to 20 sub-requests `GET /users?$filter=id in (…up to 15 ids…)&$select=id,displayName,mail,userPrincipalName,department`. Not trimmed, because the script needs the user fields. |
| `corpUserCount\|<first sub-request id>\|<attempt>` | `POST /v1.0/$batch` | graph | none | Used with `directory = needed`, every run. Two sub-requests per confirmed entity domain: `GET /users?$filter=endswith(mail,'@<domain>')&$count=true&$top=1&$select=id` and the same with `mail eq null and endswith(userPrincipalName,'@<domain>')`. Each sub-request carries `ConsistencyLevel: eventual` inside the body. Only `@odata.count` is used (ConfiguredUsers of an all-users policy). Not trimmed (`call` is not `batch`); the generic HTTP node handles it, so no workflow change. |
| `userUsage\|<day>` | `GET {copilot cost}/usageReports/userUsageRecords?startDate=<day>&endDate=<day+1>` | graph | odata | `fallbackUrl` with `endDate=<day>` if the first call returns 400 |
| `policies` | `GET {copilot cost}/spendingPolicies` | graph | odata | |
| `assignedGroups\|<policy id>` | `GET {copilot cost}/spendingPolicies/<id>/microsoft.graph.selectedGroupsSpendingPolicy/assignedGroups` | graph | odata | |
| `groupMemberIds\|<group id>` | `GET /v1.0/groups/<id>/transitiveMembers/microsoft.graph.user?$select=id,mail,userPrincipalName&$top=999` | graph | odata | Mail and UPN give each member's entity (ConfiguredUsers) |
| `subscriptions` | `GET {ARM}/subscriptions?api-version=2022-12-01` | arm | odata | |
| `costQuery\|<sub>\|<from>\|<to>\|<grouping>` | `POST {ARM}/subscriptions/<id>/providers/Microsoft.CostManagement/query?api-version=2026-06-01` | arm | cost | Body: `AmortizedCost`, `Daily`, filter `MeterCategory = Microsoft Copilot Studio`. Two groupings: `PricingModel` + `ChargeType` (sums `Cost` and `CostUSD`, key ends in `\|usd`), and `ResourceId` (sums `Cost`). When the billing currency is EUR, `Cost ÷ CostUSD` is the Azure billing exchange rate, stored as `BillingEurPerUsd` on each entity summary row. If the billing account rejects `CostUSD`, the script asks again with `Cost` only (key without `\|usd`). |
| `retailPrices` | `GET {Prices}/api/retail/prices?currencyCode='USD'&$filter=meterName eq 'Pay As You Go Copilot Credit'` | none | odata | Public API, no token |
| `reservations` | `GET {ARM}/providers/Microsoft.Capacity/reservations?api-version=2022-11-01` | arm | odata | |
| `reservationSummaries\|<order>\|<reservation>` | `GET {ARM}/providers/Microsoft.Capacity/reservationorders/<o>/reservations/<r>/providers/Microsoft.Consumption/reservationSummaries?grain=monthly&api-version=2026-06-01` | arm | odata | Only for matching reservations (none in the test tenant) |
| `site` | `GET /v1.0/sites/<host>:<path>` | graph | none | Site ID from the site URL |
| `lists` | `GET /v1.0/sites/<site id>/lists?$select=id,displayName&$top=200` | graph | odata | List IDs by name |
| `items\|FinOps_Entities` | `GET /v1.0/sites/<site id>/lists/<list id>/items?$select=id,lastModifiedDateTime&$expand=fields($select=…)&$top=999` | graph | odata | The entity table (all rows, no month filter). Skipped when `tables.domainTable` is given. If the list is missing, the script returns `error` (run the app's Setup first). |
| `items\|<list>\|<YYYY-MM>` | `GET /v1.0/sites/<site id>/lists/<list id>/items?$select=id,lastModifiedDateTime&$expand=fields($select=…)&$top=999&$filter=fields/Month eq '<YYYY-MM>'` | graph | odata | Header `Prefer: HonorNonIndexedQueriesWarningMayFailRandomly` |
| `write\|<list>\|<chunk>\|<attempt>` | `POST /v1.0/$batch` | graph | none | Up to 20 SharePoint writes. See [12](#12-sharepoint-writes-with-batch). |

- All requests also send `Accept: application/json`.
- The permissions and roles these APIs need are listed in `docs/collector.md` ("인증 방식"). That list was written for the command-line collector with a signed-in user.
- **Department needs `User.Read.All`.** `department` is not in the basic user profile, so with only `User.ReadBasic.All` Graph returns it as `null` (no error) and the Department column stays empty. Grant `User.Read.All` (admin consent) to the agent identity / agent user before expecting departments.
- **⚠ Unverified:** which grants the test tenant's agent identity and agent user actually have. This document does not cover it.

### 10. Paging, fallback and 429 retries

**Paging (next page)**

- Large results come back in pages. The server adds a link to the next page. The flow calls that link exactly as given and never builds page URLs itself.
- The page loop handles this for each request: HTTP call → store the page → if there is a next-page link, call it; if not, stop.
- Where the link is:

  | Paging | Requests | Next-page field | How the next page is called |
  |---|---|---|---|
  | `odata` | Graph reads, SharePoint rows, ARM lists, retail prices | `@odata.nextLink`, `nextLink` or `NextPageLink` | Same method (GET) and headers |
  | `cost` | Azure cost queries | `properties.nextLink` | `POST` with the **same body** |
  | `none` | site, user count, `$batch` writes and lookups | — | Called once |

- The script checks that results are complete. If the last stored page of a request still has a next-page link (for example, because the 100-page limit was hit), it reports that request as incomplete instead of using partial data.
- **⚠ Unverified in a real run:** The test tenant is small, so every request so far has returned a single page.

**Fallback on 400 (usage only)**

- `userUsage` asks for one day with `endDate = day + 1`. If the first call returns **400**, the page loop calls `fallbackUrl` (`endDate = day`) once.
- The 400 response is stored under `<key>|400`, as a record only; the script does not read it. The fallback response is stored under the normal key.
- **⚠ Unverified in a real run:** no 400 has happened yet.

**429 (too many requests) and other temporary errors**

- **Reads:** handled by the **HTTP call node's own retry policy**, not by the loops.
  - No retry policy is set in the definition, so the platform default applies.
  - The retries happen inside one HTTP call action, so the loops and the store see only the final response.
- **Observed in real runs:** all 429s came from the Azure **Cost Management query** in round 2.
  - 06:00 UTC run: 14 retries on 4 calls (7, 3, 3 and 1). The call with 7 retries took about 13 minutes (06:01:06 → 06:14:21 UTC) before it succeeded.
  - 02:58 UTC run: 13 retries; the longest call took 600.9 s.
- **⚠ Unverified:** the exact default policy for agent flows (number of retries, wait times, use of `Retry-After`).
  - For Azure Logic Apps, the documented default is up to 4 retries at exponential intervals ([Microsoft Learn](https://learn.microsoft.com/en-us/azure/logic-apps/error-exception-handling#retry-policies)).
  - We saw 7 retries on one call, so the agent-flow default seems to be different.
- **Writes and user lookups (`$batch`):** the `$batch` call itself usually returns 200 even when some sub-requests are throttled.
  - Sub-requests that return **429, 503 or 504** are retried **by the script** in the next round, under a new key (`attempt + 1`).
  - Up to **6 attempts** (`WRITE_ATTEMPTS = 6`). After that the script reports "still throttled after retries".

### 11. Size limits and the trim step

**Limits of the Excel "Run script" action** ([Office Scripts platform limits](https://learn.microsoft.com/office/dev/scripts/testing/platform-limits), summarised in `docs/collector-office-script.md`):

| Limit | Value | Measured in the test tenant |
|---|---|---|
| Script input (parameter) | 30,000,000 bytes (≈ 28.6 MB) | max 193,703 B |
| Script output | 5 MB | max 33,908 B (writes are capped at 4 MB per round, see [12](#12-sharepoint-writes-with-batch)) |
| Run time per call | 120 s | max 33.6 s (first call); usually 10–15 s |
| Calls per user per day | 1,600 | 5–7 per run |

**The input grows every round**, because the whole response store is passed in again. The last round of a month-end run is the largest.

**How many users fit** at month end, in the last round. These numbers were measured with **synthetic data** using the Node benchmark in `docs/collector-office-script.md`:

| Other users in the tenant | `directory = all` | `directory = needed` | `directory = needed` + **trim** (current) |
|---:|---:|---:|---:|
| 0 | ≈ 8,400 | ≈ 8,400 | **≈ 11,400** |
| 20,000 | ≈ 7,400 | ≈ 8,400 | **≈ 11,400** |
| 100,000 | ≈ 3,600 | ≈ 8,400 | **≈ 11,400** |

- "Users" here means Copilot users who used credits that month. "Other users" are tenant users who do not use Copilot.
- 10,000 Copilot users at month end: 34.1 MB without trim (over the limit) → 25.0 MB with trim.
- Real Graph list items carry extra fields (for example `@odata.etag`, about 0.2 KB per row), so the real limit may be about **10,000–10,500** users. **⚠ Unverified** with a real large tenant.
- With `directory = needed`, the script does not read the whole user directory. It reads only the total user count, and looks up just the users who appear in usage or in existing rows (3 of 35 in the test tenant).
- With `directory = all`, the user list is read 999 users per page, so a tenant of about 99,900 users would hit the page-loop limit of 100.

**Trim responses (응답 줄이기)**

- A successful SharePoint write returns the whole row: about 1 KB per row.
- The script needs to know only that the write succeeded (`id` and `status`). It uses this to avoid writing the row again and to calculate FinOps_AllOrg from the entity results.
- The trim step therefore keeps only `{"id","status"}` for successful write sub-responses: about 1 KB → about 40 B per row.

| Response | Stored as |
|---|---|
| SharePoint write sub-response, success (`status < 300`) | `{"id","status"}` only |
| SharePoint write sub-response, failure | Unchanged (the script reads the error and decides whether to retry) |
| `$batch` that did not return 200 | Unchanged |
| All reads, including the user lookup `$batch` | Unchanged (the script needs the content) |
| Trim step itself failed | The original response |

- Measured in the 02:58 UTC run: FinOps_ENT08 write 2,283 B → 25 B; FinOps_AllOrg write 3,249 B → 49 B.

### 12. SharePoint writes with `$batch`

- The script compares the calculated rows with the rows read in round 3 and plans **only changes**:
  - new row → `POST /sites/<site>/lists/<list>/items` with `{"fields": {…}}`;
  - changed row → `PATCH /sites/<site>/lists/<list>/items/<id>/fields` with the changed fields only;
  - unchanged rows are not written, and rows are never deleted.
- **Batch size:** up to **20 requests per `$batch`** (`BATCH_SIZE = 20`, the Graph limit). The sub-request `id` is the sequence number in that list's write plan.
- **Order:** all entity lists first, with all their chunks in the same round. Then **FinOps_AllOrg** in the next round, calculated from the actual entity results.
- **Output size cap:** `maxWriteBytes` (default 4,000,000 bytes) per round keeps the script output under 5 MB.
  - Each write takes about 0.7 KB of output, so about 5,500 writes fit in one round.
  - When the next write would go over the cap, it and all later writes are **deferred** to the next round (`deferred` in the output).
  - The first write of a round is always sent.
- **Throttling:** sub-requests that return 429, 503 or 504 are retried by the script (see [10](#10-paging-fallback-and-429-retries)).
- **Running again is safe:** writes are compared with the current rows, so a second run on the same day writes nothing unless the data changed. The 06:00 UTC run after the 02:58 UTC run wrote 0 rows.

### 13. Failure handling

| What fails | What happens | Effect on data |
|---|---|---|
| A token step | The token node fails. The next nodes do not run (default run-after), and the run fails. | Nothing is written |
| A read call (not 2xx after retries) | Trim and Keep still run (they also run after Failed or TimedOut). The response is stored with its status, or 599 if there is none. The script reports that step as failed. | That day, month or source is **not written as 0**. Existing values are kept, and the report says so. |
| Reading an entity list's existing rows | That list is not written. Its FinOps_AllOrg row keeps the old value, with a note. | No partial write for that list |
| A `$batch` call that does not return 200 | All requests in that chunk count as failed | Those rows are not written |
| A `$batch` sub-request returning 429, 503 or 504 | Retried by the script, up to 6 attempts | Written later in the same run if a retry succeeds |
| A `$batch` sub-request returning another error | Counted in `checks.failed`, with the error in `reports` | That row is not written |
| Site or list IDs cannot be read | The script returns `status = error` | Nothing is written |
| The script returns `error`, or the loop ends without `done` (60 rounds or 3 hours) | **Check result fails the run** | Writes already sent stay. The next run starts from the current SharePoint state. |
| No Copilot credits in the environment | The platform blocks new runs | No run |

- **⚠ Unverified in a real run:** none of these failure paths has happened in a real run yet; every call succeeded after retries.
- In particular, it is not confirmed how a failed HTTP call inside the nested loops affects the loops' status. The definition is designed so that every response, including failures, is stored and the script decides what to do.

### 14. Measured run time and credits

All measured on one day in the test tenant (35 users; 3 users with Copilot usage).

| | Scheduled run (06:00 UTC) | Manual run (02:58 UTC) |
|---|---|---|
| Start → end (UTC) | 06:00:06 → 06:18:28 | 02:58:19 → 03:17:57 |
| Duration | **1,102 s (≈ 18.4 min)** | **1,178 s (≈ 19.6 min)** |
| Result | Succeeded | Succeeded |
| Copilot credits | **44.33** | **46.41** |
| Script rounds | 5 (read 8 / 12 / 42 / 1, done) | 7 (read 8 / 12 / 42 / 1, write 1 / 1, done) |
| HTTP calls | 63, all 200 | 65, all 200 |
| 429 retries | 14, all on round-2 cost queries | 13, all on round-2 cost queries |
| Script time per round | 33.6 s, 10.5 s, 11.7 s, 11.6 s, 10.4 s | max 14.4 s |
| Largest script input / output | 193,435 B / 33,908 B | 193,703 B / 33,908 B |

- **Where the time goes:** most of the ~18 minutes is waiting for Azure Cost Management throttling. One cost query took about 13 minutes including retries. Script time is about 1.3 minutes in total.
- **Credits:** agent flow actions are billed at 13 Copilot Credits per 100 actions ([Microsoft Learn: billing rates](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-messages-management)). So 44.33 credits means roughly 340 billed actions. **⚠ Unverified:** this is a derived number, not checked against a per-action billing report.
- **Per day:** if every day looks like these runs, one run per day costs about 44–47 credits (about 1,300–1,400 per 30 days). Days with many writes, and larger tenants with more rows and pages, need more actions and so more credits.
- **Earlier run:** an earlier run the same day (before `directory = needed` was used) took 4 min 19 s with 65 HTTP calls. Run time depends mostly on how long Azure Cost throttling lasts.

### 15. Moving to another tenant

This is a short list of what is tenant-specific. For the deployment steps see [deploy-production.md](../deploy-production.md) (Korean).

**Tenant-specific items in the flow**

- **The client secret in Token T1.** It belongs to the test tenant's blueprint app and must never be reused. The target tenant needs its own credential, and should not keep a secret in clear text in the flow.
- **The tenant ID** in the four token URLs.
- **The Agent ID values:** the blueprint app ID (Token T1), the agent identity ID (all token steps) and the agent user ID (Token Graph).
- **The Office Script file reference.** The Run script action points to files in one account's OneDrive: the workbook (drive ID and file ID) and the script (`scriptId` is a OneDrive item link). These IDs do not exist in another tenant, and the Excel connection belongs to one account.
- **The SharePoint site URL** in the Input node. The target site needs the same lists (create them with the app's Setup tab) and its own `FinOps_Entities` rows.
- **The schedule** (06:00 UTC). Check it against the target's time zone and data timing.
- **Copilot Studio capacity.** The target environment needs Copilot Credits (or pay-as-you-go billing) for the flow to run.
- **Permissions and roles** for the agent identity and agent user in the target tenant (see [9](#9-api-inventory)).

**Packaging**

- Agent flows can be added to a **Power Platform solution**, then exported and imported to another environment ([Microsoft Learn: Agent flows overview, "Work with agent flows in solutions"](https://learn.microsoft.com/en-us/microsoft-copilot-studio/flows-overview)).
- **⚠ Not tested** for this flow yet. Even with a solution, the connection reference, the OneDrive script reference and the token credential would still need to be set in the target.

### 16. Verification status

**Checked against the flow definition (`gen_flow.py`), the script (`collector-script.ts`) and real run history:**

- Node structure, names, expressions, loop limits, run-after settings and the trigger schedule.
- Token request parameters, except the secret value, which was not opened.
- The request types, URLs, auth and paging in [9](#9-api-inventory).
- The round-by-round counts (8 / 12 / 42 / 1 / write / write / done = 65), and the sizes, durations and credits of the 02:58 UTC and 06:00 UTC runs.
- The trim effect on the two real write responses.

**⚠ Unverified**

1. **Retry policy details** of the HTTP call node: the number of retries, the intervals and whether `Retry-After` is used by the agent-flow default. We saw up to 7 retries on one call.
2. **Paging and fallback** in a real run: no request has returned more than one page, and no usage call has returned 400.
3. **Failure paths** in a real run, including how a failed HTTP call affects the nested loops' status, and what happens at the 60-round, 3-hour or 100-page limits or when a token expires.
4. **Whether the run history shows the secret and tokens:** secure inputs and outputs are on in the definition, but the canvas note says they are visible.
5. **User limit at scale:** the ≈ 11,400 users figure comes from synthetic data in a Node benchmark, not from a real Excel run on a large tenant.
6. **Credits:** "≈ 340 billed actions" is derived from 13 credits per 100 actions.
7. **Solution export/import** of this flow has not been tested.
8. **How the 8 cost queries split** between subscriptions and months.
9. **Permissions** actually granted to the test tenant's agent identity and agent user.
10. **Owner of the Excel connection** (which account's OneDrive holds the workbook and script).

### 17. Sources

- The flow definition generator `gen_flow.py` (`FLOW`, `collect_loop`) and its template `flow_clientdata_v1.json`. These are working files of the deployment session; the published flow can be checked in the Copilot Studio designer.
- `office-scripts/collector-script.ts`: `NEEDS`, `itemsNeed`, `siteNeed`, `listsNeed`, `batchNeed`, `BATCH_SIZE`, `WRITE_ATTEMPTS`, `DEFAULT_MAX_WRITE_BYTES`, `LOOKUP_IDS`, `usersByIdNeed`, `Replay`, `ReplaySink`, `collectorScript`, `run`.
- `docs/collector-office-script.md` (Korean): workflow flow, needs and keys, batch writes, size limits, the user-limit table, remaining risks.
- `docs/collector.md` (Korean): authentication and permissions, schedule proposal.
- Run history in the test tenant: the manual run (02:58 UTC), the scheduled run (06:00 UTC) and an earlier first run of the same day.
- Microsoft Learn:
  - [Agent flows overview](https://learn.microsoft.com/en-us/microsoft-copilot-studio/flows-overview)
  - [Copilot Studio billing rates](https://learn.microsoft.com/en-us/microsoft-copilot-studio/requirements-messages-management)
  - [Office Scripts platform limits](https://learn.microsoft.com/office/dev/scripts/testing/platform-limits)
  - [Logic Apps retry policies](https://learn.microsoft.com/en-us/azure/logic-apps/error-exception-handling#retry-policies)
