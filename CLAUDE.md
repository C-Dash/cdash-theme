# CDASH 5 — Omeka S theme

Theme for the Cambridge Historical Commission Digital Architectural Survey and
History. It **is `main`**, and since 2026-11-05 it is what production runs at
cdash.cambridgema.gov, as `themes/cdash_5.0.0`. Production is still deployed
by hand, not from GitHub: a commit here reaches it only when it is copied
over. The predecessor is tagged **`v4.1.1`** (with a GitHub release).

**Work directly on `main`.** One developer, a production instance deployed
independently of this repo, and a dev site that serves this working folder
(see *Dev instance*): together they make a branch per task cost more than it
saves. Each task is one or more commits on `main`, made and pushed when asked.
That was tried and dropped after PRs #3 and #4: the dev site can only show
the checked-out branch, so unmerged work on one branch vanished from the site
while another was checked out, which looked like a regression. Use a branch
only for long or experimental work that might be abandoned, and say so first.
The long-lived `v5-persistent-shell` branch was merged as PR #2 and deleted.

**One long-lived branch is open: `omeka-4.2.1`**, created 2026-11-11 for the
Omeka S 4.2.1 upgrade and the newer Mapping module. It is checked out in its
own git worktree, `../cdash_5.0.0-omeka421/`, served by its own dev instance
(see *Dev instances*), so it never displaces `main` on a dev site, which is
what went wrong with PRs #3 and #4. `main` stays what production runs on
Omeka 4.1.1. Fixes for production go on `main` and are merged into
`omeka-4.2.1` from time to time; when the upgrade ships, `omeka-4.2.1` merges
into `main` and the worktree is removed (`git worktree remove`).

**This branch runs Mapping 2.3.0; `main` and production run 1.10.0.** The two
are not interchangeable, so a theme file touching Mapping cannot be merged
across without thought. Upgraded 2026-11-11 (`cde4d21`..`e335ebe`); the
plan is `~/.claude/plans/next-i-think-i-polymorphic-falcon.md`, and the
pre-upgrade backup and baselines are in
`../../docker-persist-421/pre-mapping-2.3/`. What 2.x changed:

- **Storage.** `mapping_marker` (`lat`, `lng` columns) is dropped by the
  upgrade. Features live in `mapping_feature.geography`, a `GEOMETRY` with
  SRID 0, **x = longitude, y = latitude**. Read `ST_Y(geography) AS lat,
  ST_X(geography) AS lng`; write `POINT(lng, lat)`. Filter on
  `ST_GeometryType(geography) = 'POINT'`, since 2.x also stores polygons and
  lines. `places-geojson.php`, `geosync.php` and `geoaudit.php` do all of this.
- **API.** `mapping_markers` is now `mapping_features`. In item JSON-LD,
  `o-module-mapping:marker[].lat/lng` became `o-module-mapping:feature[]`
  with `geography-type` and `geography-coordinates` — **`[lng, lat]`**, the
  reverse order. `../cdash_digester` still reads the old keys (below).
- **Item-page template.** 2.x renders `common/mapping-resource-map` (var
  `$resource`, for items *and* item sets), never `mapping/index/show`. The
  theme's override, `view/common/mapping-resource-map.phtml`, writes the
  hidden `.mapping-marker-popup-content` divs that `updateFeaturedMarker()`
  reads, renders nothing on a Folder, and registers no assets. The resource
  page block key is still `mapping`, so `theme_settings_cdash_5.0.0` is
  unchanged. `#mapping-section` in `print.scss` is still the stock id.
- **Assets.** Mapping's libraries moved from `asset/node_modules/` to
  `asset/vendor/` (Leaflet 1.9.3 → 1.9.4); `layout.phtml` loads the new
  paths. `control.fit-bounds.js` is no longer loaded.

**Not done, outside this repo:** `../cdash_digester/src/cdash_digester/validator.py`
(lines 117–139) reads `o-module-mapping:marker` → `lat`/`lng`. Under 2.x that
key is absent and `_coord` swallows the error, so **every coordinate silently
becomes `None`**. It needs `o-module-mapping:feature[0]["o-module-mapping:geography-coordinates"]`
→ `[lng, lat]`, and `tests/test_validator.py` the same. **Production
sequencing:** upgrading the module there also breaks the `cdash_4.1.1` theme
still installed (it has the 1.x override and the old SQL), and the theme copy
and the module upgrade must ship together, after a database backup — the
upgrade drops `mapping_marker` and cannot be undone. **Then run
`asset/php/cdash_places_view-mapping2.sql` at once:** the database has two
old views, `cdash_places_view` (over `mapping_marker`) and `cdash_docs_view`
(over it), and a view over a dropped table makes `mysqldump` abort with
error 1356 — every later backup fails. Found on dev when the first
post-upgrade dump came out truncated.

**CDASH CSV Import needs no change for 2.x — tested 2026-11-29.** The
coordinate columns are converted by Mapping's own hook
(`Mapping/src/CsvMapping/CsvMapping.php`), which 2.3.0 rewrote to emit
`o-module-mapping:feature` with `[lng, lat]`; CDASH CSV Import has no Mapping
code. The column options and their arg names (`column-map-lat`, `-lng`,
`-latlng`, `-bounds`) are unchanged, so saved import settings files load as
they are. Tested by running `CSVImport\Job\Import` from the CLI in the 4.2.1
container with `../cdash_digester/src/cdash_digester/csv_mappings/stage/stage_create_place_mappings.json`
(test Places created, checked, then deleted):

- **create** stores `POINT(lng lat)`, and the Place shows in
  `places-geojson.php` and on its item page;
- **update** with coordinates *replaces* the item's point: the old feature
  is deleted and a new one created, so feature IDs change (nothing in CDASH
  keys on them);
- **revise** with blank coordinate cells keeps the point. **Replace**
  without coordinate columns deletes it (not run; from the code).

That settings file assigns sites `2,3`; on dev `cdash5` is site 4, and the
Places feed only includes Places in the theme site's item pool. Check
`o:site` in a settings file against the target instance before importing.

## What this theme is

A Leaflet map pane beside an Omeka browse pane. The defining property, and the
reason most of the code looks the way it does:

**The map is built once per session and never torn down.** Navigation swaps only
the browse pane's `#content`; the map, its 23 layers and its ~2000 clustered
markers survive untouched.

Verified by access log, not by inspection: 19 navigations produce exactly one
marker-feed request (`placemarkers.php` POST on `main`; `places-geojson.php` GET
on this branch -- see *The Places feed*).

## The Places feed

On this branch the map's markers come from `asset/php/places-geojson.php`,
which replaced `placemarkers.php` (2026-11-16, phase 1 of the geography plan
in `~/.claude/plans/would-it-be-easy-effervescent-castle.md`). It is also a
**public** feed for GIS tools and other sites, so its format is a contract:
add properties, never rename or remove them.

- **Format.** An RFC 7946 FeatureCollection, `application/geo+json`. One
  Point per public CDASH Place, `id` = item ID, coordinates **`[lng, lat]`**
  to 6 decimals. Properties: `title`, `placetype` (same names as the old
  feed), plus `url`, the absolute item URL. Top-level `metadata`:
  `attribution` ("Cambridge Historical Commission, Digital Architectural
  Survey"), `generated`, `count`. **The licence is undecided** — add
  `license` to `metadata` once chosen. Features are Places only: production
  has ~200,000 items but under 20,000 Places. A `documents` list per Place
  (2026-11-16) was removed on 2026-11-19, before production saw it — at that
  scale it was most of the body. The search page resolves Documents to
  Places itself (see *The map follows the search*).
- **Scope.** Public, in the site's item pool (`item_site`) — which the old
  feed did not check — and Point features only. One feature per Place even if
  it has two points or two placeType values.
- **Parameters**, all optional: `site=<slug>` (default: the site using this
  theme folder; the theme always passes its own), `ids=1,2,3`,
  `placetype=<text>`, `bbox=w,s,e,n`. They narrow the feed, never Omeka's
  search results. Bad input is a 400 with a JSON `error`.
- **HTTP.** GET/HEAD only (POST is 405). `Access-Control-Allow-Origin: *`.
  `ETag` is an md5 of the features (not of `generated`), so an unchanged
  feed answers 304; `Cache-Control: public, max-age=300`. Hashing the body
  rather than using `resource.modified` is deliberate: `geosync.php` moves
  points without touching `modified`.
- **URL is provisional** — it sits under the theme folder, renamed on a version
  bump. A stable route comes with the planned CDASH module; nothing in the
  format changes then.
- **In `cdash-map.js`**, `queryMarkers()` fetches it once and `pushMarkers()`
  builds markers through `L.geoJSON`, filling `cdashMarkersById` (item ID as a
  string → marker). That index is private to the file — the whole of
  `cdash-map.js` runs inside `$(document).ready` — and is what phase 3, the
  map following search results, will dim and restore markers through.
  `marker.item_url` is still built from the theme's `siteUrl`, not the feed's
  `url`, which is derived from the request's Host header.
- **`main` still uses `placemarkers.php`**, against Mapping 1.x's
  `mapping_marker`. This file cannot go to `main` until the Mapping upgrade
  ships.

## The search page and the Filters drawer

On this branch, search is AdvancedSearch's page (slug `search`, config
imported from `config/advancedsearch/search-config-search.yaml`), rendered by
the theme's own `view/search/*.phtml` (phase 2 of the geography plan,
2026-11-16). The Filters drawer holds its facets. **Without the module or
that route** (off, awaiting an upgrade, or refused by a newer Omeka), the
banner box sends the same search to core Omeka's `/item` listing
(`property[0]…`, `resource_template_label=CDASH Place`,
`sort_by=cdash:streetSort`), and the drawer falls back to Omeka's
advanced-search form. There are no facets, the map does not follow the
search, and saved `/search` links are 404s. Verified 2026-11-30 with the
module off on dev: the same 8 Places in the same order for "st", swapped by
htmx without a reload.

- **The banner box** (`view/common/cdash-search-form.phtml`, which replaced
  `common/search-form.phtml` on 2026-11-28) finds Places whose name or
  address contains the text, sorted by street. It does not send `q=`, which
  is full-text and whole-word. It sends a filter
  `filter[0][field]=cdash:placeItem&filter[0][type]=in&filter[0][val]=…`
  (a case-insensitive substring match) plus the ticked facet
  `facet[resource_template_id][]=CDASH Place`. **A Place's title is
  `cdash:placeItem`**, the template's title property, not `dcterms:title`,
  which only Documents carry. The street order is the config's default sort,
  the first `sort_list` entry. Unticking Place in the drawer widens the search
  to Documents: their `cdash:placeItem` links to the Place, and `in` matches
  the linked title.
- **The drawer repeats that text** as "Place name or address contains...",
  the same three `filter[0]` fields; it replaced "Words in the results"
  (`refine=`). `view/common/cdash-place-text.phtml` reads the text from the
  query for both fields. The banner is outside `#content`, so
  `cdash-layout.js` copies the text into `#searchterm` from the facets
  template's `data-cdash-place-text` on every swap and history restore.
- **No filter chips on the search page** (dropped 2026-11-30). They only
  repeated the place text, and relabelling "Place Item contains" took a copy
  of the module's `common/search-filters-links.phtml`, to re-copy on every
  upgrade. `/item` listings keep Omeka's default chips, with or without the
  module (its own template draws them when it is on). Nothing on the search
  page now shows a `q=`, so Apply and "Clear filters" drop it.
- The box is `type="text"` because the nav styles target
  `input[type="text"]`; `type="search"` lost them.

- **The facets live in `#content` and are shown in the drawer.**
  `search.phtml` renders them into `<template id="cdash-facets-source">`;
  `cdash-layout.js` copies that into `#cdash-facets` on every swap and every
  `historyRestore`. That is the point: the drawer is outside `#content` and
  outside htmx's history cache (`#showresult`), so only a copy taken from the
  restored page can keep it right on Back/Forward. A page without the template
  leaves the drawer alone — it keeps the last search's facets, as the map will
  keep the last search's markers. On a non-search page, the whole
  collection's facets are fetched from the drawer's `data-src`, facets only,
  **when the drawer first opens**, never at load and never per swap
  (2026-12-13). Until then, every full load fetched the whole empty search
  page *without* `X-CDASH-Facets-Only`, in the background. On stage
  (production-sized) that is 26 s of database work per visit, opened drawer or
  not; the facets alone take 14 s.
- **Facets-only requests sort by `relevance desc`** (`cdashFacetsOnlyUrl()`
  in `cdash-layout.js`, 2026-12-13): the drawer's default, a scope, a live
  preview. The module runs the sorted results query even when the theme
  answers with the facets alone. The default `cdash:streetSort` joins `value`
  and sorts every match: 5 s of the whole collection's 14 s on stage. With
  no search words, relevance is `ORDER BY id`, with no join. The counts are
  identical. `facets-list.phtml` leaves `sort` out of the drawer's hidden
  inputs and "Clear filters" on such a request, or Apply would carry it into
  the visitor's search. Measured on stage with `performance_schema`
  (`events_statements_summary_by_digest`): the missing-index theory was
  wrong. Common's composite indexes were all there; the cost is the street
  sort and the facet queries, each of which AdvancedSearch builds with every
  matching item ID written into an `IN (…)` list.
- **The whole collection's facets are cached** (2026-12-13; about 9 s to count
  on stage even with the cheap sort). `search.phtml` saves the facets
  template it renders for a facets-only request that is a browse (nothing
  narrows the search) from an **anonymous** visitor. The copy goes through
  `Cdash\FacetsCache` (`asset/php/lib/Cdash/FacetsCache.php`) into
  `sys_get_temp_dir()`, never the theme folder, which dev mounts
  read-only. `asset/php/facets-cache.php?site=<slug>` serves it, or answers
  404 when there is no fresh copy. The layout gives anonymous visitors that
  URL as the drawer's `data-cache-src`; `fetchDefault()` tries it first and
  falls back to `/search`, whose answer saves the next copy. A copy is stale
  when any of these holds:
  - it is over a day old (`TTL`). That is a safety net for value changes
    that touch no `modified`: SQL run by hand, or GeoSync on another
    instance (each has its own `/tmp`). GeoSync itself does not touch
    `modified` either, so `geosync-run.php` clears the copy when it changes
    anything and counts it again at once (below);
  - the item count, the latest item `modified` or the site's item-pool size
    has changed;
  - a template in `view/search/` is newer than it.

  Logged-in users never read or write a copy: they may see private items.
  Verified on dev: a hit takes 18 ms with no search, and each of the three
  invalidations answers 404 until the next count. The copy lives in the
  container's `/tmp`, so a restart just starts cold.
- **"Clear filters" resets the drawer, not the results** (2026-12-13, by
  choice). Following the link ran the search with nothing chosen: 26 s on
  stage for the whole collection (every Place still took 22 s). Now
  `cdash-layout.js` ("Clear filters") loads the facets of the link's own URL
  into the drawer, through `facetsResponse()`. For the whole collection that
  is the saved copy, so it is instant while fresh. A Folder's or Place's
  scope stays ticked. The results, the map and the banner box stay as they
  are until Apply, as with ticks, and the drawer's status line says so. The
  link keeps its `href` with `hx-boost="false"`, so htmx ignores it, and
  without JavaScript it is still the search.
- **Nothing depends on the module's `search.js`**, and no template registers
  it or `search.css` (a swap never brings `<head>`). `search.js` binds to
  `#search-facets` once at load and navigates with `window.location` — a full
  reload that rebuilds the map. So the facets are a plain GET form with an
  explicit `action` (from the drawer the current page may be an item), and
  "Clear filters" is a link, which JavaScript turns into a drawer reset (see
  below). There are no sort or
  per-page selects (removed 2026-11-21, by choice); if they return, their
  options carry `data-url`, to be followed through `htmx.ajax` with the
  controls block as `source` -- **not the select**, whose own name/value htmx
  adds to the request, which sent `sort=` twice.
- **Active facet values**: `getFacetCounts()` has no active flag;
  `getActiveFacets()` is `[name => [values]]` (or `from`/`to` for ranges).
- **Facet value labels** go through `view/search/cdash-facet-value-label.phtml`,
  in the drawer and in print alike. Item type shows "Place" / "Document"; the
  submitted value stays the template name, "CDASH Place", which the module
  filters on.
- **No empty fields in search URLs.** A `configRequest` handler in
  `cdash-layout.js` drops empty parameters from GET requests made by
  `#search-form` and `.cdash-facets-form`. With no place text it also drops
  the filter's hidden `field` and `type`, so an empty search is just every
  Place.
- **Live facet counts — an experiment (2026-11-29), not yet judged.**
  "Update counts as I choose" at the top of the drawer (**off by default
  since 2026-12-13**, after stage timed the whole collection's facets at 14 s;
  `localStorage` `cdash.facetsLive` = `on` turns it on) makes each tick refresh the drawer's
  counts as a *preview*: "Would match N items · counted in M ms". The results
  and the map wait for Apply. `cdash-layout.js` ("Live facet counts") fetches
  the search the form describes, debounced 300 ms with the previous request
  aborted, with the header `X-CDASH-Facets-Only: 1`; `search.phtml` and
  `layout.phtml` then answer with the facets `<template>` alone (7.5 KB
  rather than 72 KB, with no cards and no map-island SQL; the module still runs
  the whole search). It is plain `fetch`, never htmx: no swap, no history.
  **The counts are merged into the drawer, never swapped in**, because a
  combination matching nothing returns *no* facets, ticked ones included,
  leaving nothing to untick. Values are matched by input name + value. One
  the preview lacks shows `(0)`, greyed (`.cdash-facet-zero`) but tickable.
  One it adds is inserted in its order. That is why checkbox ids are
  built from an md5 of the value, not its index, and why each `<details>`
  carries `data-cdash-facet`. Apply is timed in the console too
  (`CDASH search (Apply): N ms`). The counts are OR within a facet and AND
  across facets: ticking Building narrows the other facets, but Place Type
  keeps its own full counts. On dev (29 items) a preview takes 50–80 ms and
  Apply ~150 ms, which says nothing about production. **Pending: timing on a
  production-sized database.** Verified with headless Chrome over CDP: four
  previews for six ticks (three rapid ones debounced into one), history
  unchanged, Apply matched the previewed total, one `places-geojson` request.
- **Filtering within a Folder or a Place** (2026-12-05). A Folder with
  more than one item, and a Place with more than one Document, show a
  "Filter these items" button in the page header (`$scope` of
  `common/cdash-page-header`, from `browse.phtml` and `show.phtml`). It
  opens the drawer on a search limited to that page's contents, with its
  own counts and a ticked "Within Folder: …" / "Within Place: …" box;
  unticking it widens the search to the whole collection, and "Clear filters"
  keeps it. The limit is an ordinary search parameter, so links, history,
  print and the map all follow: a Folder is `item_set_id=<id>`, a Place is
  `filter[1][field]=cdash:placeItem&filter[1][type]=res&filter[1][val]=<id>`
  (its Documents, not the Place; index 1 because 0 is the place text, which
  is type `in`). `search.phtml` reads the scope into `$cdashScope`: the
  header says "Folder: <title> · 6 items", and print lists it.
  `cdash-layout.js` fetches the scope's facets (`X-CDASH-Facets-Only`)
  **only when the drawer opens**, by the button or the tab, and never again
  for a scope already shown. Whether the drawer is open is read from Alpine
  (`Alpine.$data(drawer).collapsed`), not the class, which is unbound
  before Alpine starts. That made a first version fetch twice on every full
  load. `cdashDropEmptySearchParams` now drops every `filter[n]` whose `val`
  is empty or missing, so an unticked Place box takes its hidden field and
  type with it. Without AdvancedSearch there is no button.
- **Results are CDASH cards** (`results.phtml` → `common/cdash-card`, with the
  parent Place's title as prefix, as on the browse page). The page header is
  `common/cdash-page-header`, so the breadcrumb treats `/search` as Search
  Results.
- **Print**: no cards (as for `/item` results); a print-only list
  of the place text and the ticked facets, since the banner and the drawer do
  not print. Pagination is hidden.
- **AdvancedSearch's `map_display` stays off** — it loads Mapping 1.x asset
  paths that 404 under 2.x, and would build a second map.

## The map follows the search

Phase 3 of the geography plan (2026-11-16). A search dims the Places it does
not match, until the visitor presses "Show all".

- **Server.** `view/search/search.phtml` writes
  `<script type="application/json" id="cdash-search-map">` into `#content`:
  `browse` (nothing narrows the search), `url`, `total`, and `places` — the
  Place IDs the search lights, **all pages**: matching Places, plus the
  `cdash:placeItem` targets of matching Documents. Built from
  `$response->getAllResourceIds('items')` by SQL through `lib/bootstrap.php`,
  in chunks of 5,000 IDs, so the island is bounded by the number of Places,
  not items (~200,000 on production). Sent empty when `browse`; not written
  at all if the lookup fails, so the map keeps its last state.
- **Client** (`cdash-map.js`, "The map follows the search"). `followSearch()`
  runs from `refreshFromBrowsePane()`, so on every swap and history restore.
  Listed Places with a marker (`cdashMarkersById`) stay lit; everything else is
  dimmed: `setOpacity(DIMMED_OPACITY)` (0.5; 0.3 vanished into the basemap)
  and a ~60% icon (`cdashIconDim`). **Lit and dimmed never share a cluster**:
  `allMarkers` is an `L.layerGroup` of two cluster groups from
  `makeClusterGroup()`, `litMarkers` and `dimMarkers`, so the overlay menu and
  the hash still toggle one `allMarkers` layer. `dimMarkers` draws its markers
  and smaller, faded clusters in the `cdashDimmed` pane (z-index 590, under
  the marker pane), so lit markers sit on top. `applySearchFilter()` moves
  only markers whose state changed, with the bulk `removeLayers`/`addLayers`,
  setting icon, opacity and `options.pane` while they are out of both groups:
  19,000 of 20,000 synthetic markers move in ~130 ms.
  A Leaflet control, top right, says "Search: N of M places" with a "Show
  all" button; print hides it with the other controls.
- **It persists.** A page without the island leaves the dimming alone; it is
  in `sessionStorage` (`cdash.mapSearch`), so a reload keeps it. It ends with
  "Show all" or a search that narrows nothing.
- **Framing.** A *new* search (a different URL) with no lit Place in view
  fits the map to its Places (`maxZoom: 17`); a shared hash on first load
  wins, as for an item. Back to the same search, a re-sort, or another page of
  it never re-frames.
- **Ordering trap.** The first `refreshFromBrowsePane()` call sits at the
  *end* of that block, not beside the function: `followSearch()` needs the
  block's `var`s assigned, and hoisting declares them earlier as undefined
  (`SEARCH_FILTER_KEY` undefined wrote a sessionStorage key named
  "undefined"). The markers arrive asynchronously, so `pushMarkers()` applies
  any filter that was set before they did.

## How it fits together

| file | role |
|---|---|
| `view/layout/layout.phtml` | the shell: banner, nav, panes, drawers. Carries the `hx-*` attributes that drive everything |
| `view/cdash/layer-registry.php` | **single source of truth for map layers.** One entry per layer; feeds both menus *and* the Leaflet factory |
| `view/cdash/cdash-map-5.phtml` | the `#drawmap` element and a JSON config island. Nothing else |
| `asset/js/cdash-map.js` | the map program — state, layers, markers, featured marker, htmx wiring |
| `asset/js/cdash-layer-factory.js` | turns registry descriptors into Leaflet layers |
| `asset/js/cdash-layout.js` | Alpine components: pane splitter, banner collapse, drawers. Also the breadcrumb, which is not an Alpine component and sits outside `alpine:init` |
| `view/common/cdash-card.phtml` | **one card, rendered by both card grids.** The Document/Place split, the marker variants and the caption rules live here and nowhere else |
| `asset/sass/` | **the stylesheets.** `style.scss` and `print.scss` are the two entry points; everything else is a partial. `_tokens` publishes the palette, `_shell`/`_panes`/`_drawers`/`_tall-case` are the application shell, `_screen`/`_desktop` are Omeka component styling, `_cards` holds the card-grid mixins and `_resource-list` applies them |
| `asset/css/style.css`, `print.css` | **generated.** Do not hand-edit — see *Building the stylesheets* |
| `asset/php/_require-admin.php` | admin guard for the geo tools |

No bundler, and no build step for the JavaScript — Alpine and htmx are vendored
under `asset/vendor/` precisely to avoid one. Sass is the single exception, and
it is dev-time only: nothing the browser loads is bundled or transpiled.

## Decisions worth not relitigating

- **HTML fragments, not JSON.** htmx boosts links and selects `#content` out of
  Omeka's ordinary server-rendered responses. Using the REST API would mean
  reimplementing resource page blocks and media rendering in JavaScript.
- **Map state lives in the URL hash**, `#zoom/lat/lng/layerKeys`. Read once on
  load, written continuously. Makes views shareable; replaced all the
  sessionStorage machinery, which only existed to survive the old page reloads.
- **Marker clicks call `htmx.ajax()`**, passing `mapDiv` as `source` purely so
  htmx resolves the inherited `hx-push-url` and owns history. An earlier attempt
  used a hidden boosted anchor; that cannot work, because htmx reads a boosted
  anchor's href once at process time and closes over it.
- **`hx-history-elt` on `#showresult`.** Without it htmx snapshots
  `document.body`, so Back replaced the whole page and left Leaflet holding a
  detached node.
- **Marker links derive from `currentSite()->url()`**, never a hardcoded
  `/s/<slug>/`, so the theme works under any site slug.
- **The admin user bar is swapped out of band**, via `hx-select-oob="#user-bar"`
  on the shell, emitted only when there is a bar. Omeka builds its View/Edit
  links from the route it renders, so the swap response already holds a correct
  bar; without this the links kept pointing at the last full page load.
  Rewriting hrefs in JavaScript was the alternative and is worse — it would
  have to reimplement item vs item set vs media vs page, the labels, and
  per-resource edit permission. Anything added to the bar must be
  server-rendered, in `view/common/user-bar.phtml`, or the first swap drops it.
- **`scrollIntoViewOnBoost` is off** (`htmx-config` meta in `layout.phtml`).
  Scrolling is the swap spec's job, `scroll:#showresult:top`. htmx's implicit
  `show:top` for boosted links targets the *first* swapped element, and
  `hx-select-oob` swaps run first — so logged in, it scrolled `#user-bar`, at
  the foot of the pane, into view, and every nav click opened at the bottom.
  Invisible when anonymous. **Back/Forward** take no swap spec at all:
  `#showresult` keeps the old page's `scrollTop`, so the scroll memory in
  `cdash-layout.js` sets it on `historyRestore` (see *Still open* #8).
- **Print has a frame, and the printed map is a copy.** The brief is in the
  local `notes/print_styles.md`. Every printed page carries a header,
  title left and URL right, each wrapping in its column, and a one-line footer. Both live in a real `<table>` inside
  `#content` (`layout.phtml`), because a `<thead>` is the only thing browsers
  both repeat on every page and make room for. `position: fixed` content runs
  beneath, and pushed into the page margin it prints once, misplaced. The
  footer text is fixed after all: a `<tfoot>` is a blank spacer, since a text
  one trails the content on the last page. On screen the frame is
  `display: contents`, which is why the sticky header's selector is
  `#content .cdash-page-header`, not `#content >`. Being inside `#content`, the
  header is re-rendered with every swap, so it is always the current page's.

  Item values do not print. A Place prints a band from `show.phtml`
  (print-only markup: Place Type, Neighborhood and Survey Area, plus folders) beside
  the map. A Document prints a two-column head (CDASH Place and Folder left, Survey Area right), then page images in equal
  slots. `cdash-map.js` marks where each printed page starts, and its
  `PRINT_SLOT_*` constants mirror `print.scss`. Search results print the query
  and a count but no cards, because `?per_page=` makes pagination no bound.

  The map: at `beforeprint`, `cdash-map.js` deep-clones `#drawmap` into the
  Place band's empty half, scaled to fit, and removes it at `afterprint`. The live map pane stays
  hidden in print and is never moved: reparenting it would resize it, which
  is the camBase hazard (*Still open* #4). camBase prints blank in the copy
  (a cloned or copied WebGL canvas is empty) and MassGIS shows through, by
  design. This needs Leaflet's CSS on paper, so `leaflet.css` and the
  MarkerCluster sheets are registered `media="all"` in `layout.phtml`. **Do
  not register `leaflet.css` anywhere else:** HeadLink keeps the first
  registration of an href, and a content template renders before the layout,
  so its screen-only copy would win on that page. The footer is
  `position: fixed`, which every browser repeats per page. Headless Chrome
  can check all of this: `chrome --headless=new --print-to-pdf=…
  --virtual-time-budget=15000 <url>`, with a fresh `--user-data-dir` per run,
  since a reused one crashes the renderer.

## The browse pane's furniture

Four things were added to the browse pane after the shell settled. They share
one responsive lever and one rule about where state lives.

- **`@container browse (max-width: 500px)` is the theme's responsive lever**,
  not a media query. The container is declared on
  `.cdash-browse-pane .cdash-pane-content` in `_panes.scss`; the pane is
  resizable, so a phone and a divider dragged halfway across are the same
  problem, and a viewport query answers only the first. Used by the card grids,
  the property list and the sticky header. Reach for this, not `@media`.
- **The sticky page header**, `.cdash-page-header`, is one partial,
  `view/common/cdash-page-header.phtml`, rendered by the item page and both
  listings: breadcrumbs, title, then "Place · 6 documents", "Document · 3
  pp.", "Folder · 42 items", or just "120 items" under "Search Results". Callers
  compute the words and the partial lays them out. A `div`, never a `<header>` —
  `print.scss` hides that element for the banner and would take the title off
  paper with it. Every pixel of it is page that cannot be scrolled to, hence
  the tight type, and why pagination and the filter chips stay out of it.
- **Two links above the title, from different places on purpose.**
  `Place: [title]`, on Documents only, is a fact about the item
  (`cdash:placeItem`), so `show.phtml` passes it to the page header — correct
  on a shared link and with JS off. JS changes only its scrolling: when the
  Document was reached *from* that Place (`cdash.referrer`, per page, so it
  survives Back), the link restores the Place's depth like "Return to:";
  otherwise it opens the Place at the top.
  `Return to: […]` is session state, so `cdash-layout.js` inserts it. (This
  replaced "Visit [Place]", which JS used to *hide* when the return link named
  the same Place — fragile against htmx's history snapshots.)
- **What "Return to:" may offer depends on the page offering it**, as a table,
  `OFFERS` in `cdash-layout.js`:

  | on | offers |
  |---|---|
  | Document | Folder, Search Results |
  | Place | Folder, Search Results |
  | Folder | Place, Document, Search Results |
  | Search Results | Place, Document, Folder |

  The target is the *most recent* page of an offered kind, from a short list
  (`cdash.recent` in `sessionStorage`), not merely the previous page — so a
  Document reached Folder → Place → Document still returns to the Folder, and a
  Document can never be offered its own Place twice. URLs are compared through
  `pageKey()`, path and query only — every URL here carries the map hash, which
  `cdash-map.js` rewrites continuously, so raw string equality silently never
  matches.
- **The card grid is one card.** `view/common/cdash-card.phtml` renders both
  grids; `_cards.scss` holds the mixins both stylesheets include. Neither grid
  renders `ul.resource-list`: inherited rules for that class out-specify any
  class-only rule, so restyling it in place cannot win. The card link is
  `cdash-card-link`, never `resource-link`, for the same reason.

## The recurring hazard

Everything that used to happen once per page now happens **once per swap**.
That is the class of bug to expect here. Four instances have already been fixed:

- An inline `<script>` in `view/common/linked-resources.phtml` declared
  top-level `const`s. Correct in stock Omeka; fatal here, because htmx
  re-executes scripts in swapped content and `const` cannot be redeclared. It is
  wrapped in an IIFE now.
- `htmx:afterSwap` does **not** fire on Back/Forward — that is
  `htmx:historyRestore`. Both are handled.
- **`<body>`'s class is the last full load's, not the current page's.**
  Omeka templates append `item resource show` and the like to `<body>`, but
  only a full load renders `<body>`. Rules keyed to `body.resource` made the
  sticky item header work or not depending on where the session *started* — a
  reload on an item page fixed it, so it looked intermittent. `layout.phtml`
  now copies those classes onto `#content` as `data-cdash-page`; key page-type
  CSS to `#content[data-cdash-page~="…"]`, never to a body class.
- **`<head>` is the last full load's too.** A content template's
  `headLink()->appendStylesheet()` reaches only a full load; a swap brings
  `#content` and nothing else. Omeka's site-page template registers
  `page-blocks.css` that way, so on a visit that started on the map or an item
  page, site pages lost their right- and left-aligned image floats — image
  on the left, text cleared below — until a reload. `layout.phtml` now
  registers `page-blocks.css` and `resource-page-blocks.css` on every page.
  A stylesheet any page needs belongs in the layout, not in a template.
  Verified by driving headless Chrome over its debugging port: load `/item`,
  click a nav link, read the block's computed `float`.

Check this whenever adding a resource page block, template override or
module, and after any Omeka upgrade.

## Dev instances

Two Docker compose projects, one per Omeka version. Each has its own database
and persist volume (only `cdash-scans` is shared), and they use different
ports, so both can run at once. Containers are `restart: always`.

| compose project | config | Omeka | port | serves |
|---|---|---|---|---|
| `cdash-dev-docker` | `../cdash-dev-docker/` | 4.1.1, as production | 80 | `../cdash_5.0.0/`, branch `main` |
| `cdash-dev-421` | `../cdash-dev-docker_dec_4.2.1/` | 4.2.1 | 8081 (Adminer 8082) | `../cdash_5.0.0-omeka421/`, branch `omeka-4.2.1` |

**An instance serves a folder, not a branch.** Whatever is checked out in that
folder is what the site shows, so never switch branches inside either
folder; use the worktree. **Which instances are up varies — run
`docker ps` before using a container name or port.** Container names follow
the project: `cdash-dev-docker-omeka-1`, `cdash-dev-421-omeka-1`.

Sites on both instances:

| site | slug | theme |
|---|---|---|
| 4 | `cdash5` | `cdash_5.0.0` — this one |
| 3 | `cdash` | `cdash_4.1.1` — the predecessor, kept for comparison |

**The slugs have swapped once and may again — check, do not assume.**

Each instance bind-mounts its folder **read-only**, so edits are served with no
deploy step:

```yaml
- ../cdash_5.0.0:/var/www/html/persist/themes/cdash_5.0.0:ro            # 4.1.1
- ../cdash_5.0.0-omeka421:/var/www/html/persist/themes/cdash_5.0.0:ro   # 4.2.1
```

The destination is `cdash_5.0.0` in both, even for the worktree, and must stay
so: item-page blocks are keyed to the theme folder name (see the
`theme_settings_` trap below). Those lines live in the compose files, outside
this repo, so they are not versioned here.

### Traps that have each cost time

- **Stale JavaScript.** Assets are cached at `?v=<theme version>`, which does
  *not* change when a file is edited. Hard reload (Ctrl+Shift+R) after touching
  anything in `asset/js/` or `asset/css/`. This has masqueraded as a map bug.
- **Empty item pool.** A new site — *or any site after items are re-imported* —
  can end up with zero rows in `item_site`. Item pages and the map still work,
  because markers come from direct SQL that bypasses site scoping, but every
  site-scoped listing renders empty until the pool is repopulated in admin.
- **A console error that is not ours.** Clicking a marker in Chrome throws
  `Cannot read properties of undefined (reading 'startTime')`, with a stack
  entirely in `VM…` frames and `reportAllChanges` at the top. That is Chrome
  DevTools' own Live Metrics instrumentation — a web-vitals bundle it injects
  into any page it is attached to — tripping over this app's soft navigations
  (htmx `pushState` per swap, plus continuous `replaceState` for the map hash).
  Ruled out properly: `reportAllChanges` appears nowhere in the theme, its
  vendored libraries, or anywhere under `/var/www/html`; it reproduces with
  extensions disabled; it does not reproduce in Firefox. Nothing to fix. **A
  stack made only of `VM…` frames is injected code, not page code** — worth
  weighting that tell before reaching for extensions, as happened here.
- **Item-page blocks are stored per theme *folder*.** Which resource page
  blocks a site shows, and in which region, is the site setting
  `theme_settings_<theme folder>` — e.g. `theme_settings_cdash_5.0.0`. Switching
  a site to a new theme folder (including a version bump) starts from that
  key, not the old theme's, and a block missing from it simply never renders:
  no error, no markup, and CSS cannot be the cause. It cost a session on
  production, where Folder and Survey Area vanished. Tell: the item-sets
  partial always prints `<!-- CDASH: Added this rule -->`; if a page's HTML
  lacks it, the block is not in the layout. Check with
  `SELECT site_id, value FROM site_setting WHERE id LIKE 'theme_settings_%'`.
- **The "Right sidebar" region is never rendered.** `config/theme.ini`
  declares it for items, but `show.phtml` prints only `main`. A block placed
  there in the admin disappears silently.

## Verifying a change

The map's health is measurable, so measure it:

```bash
# hard reload, click ten markers, then (container per *Dev instances*):
docker logs cdash-dev-docker-omeka-1 --since 5m 2>&1 | grep -cE "placemarkers|places-geojson"
# 1 = correct. ~10 = the map is being rebuilt; the swap is broken.
```

PHP lints via
`MSYS_NO_PATHCONV=1 docker exec <container> php -l /var/www/html/persist/themes/cdash_5.0.0/<path>`.
From Git Bash the prefix is required: without it the container path is
rewritten to `C:/Program Files/Git/var/www/…` and the lint fails with
"Could not open input file". No test
suite exists.

`asset/js/*.js` can be syntax-checked, using the Node below — worth doing after
any edit, since nothing else catches a typo before the browser does:

```bash
ELECTRON_RUN_AS_NODE=1 "$LOCALAPPDATA/Programs/Microsoft VS Code/Code.exe" \
  --check asset/js/cdash-map.js
```

There *is* a JS engine on this machine, contrary to what this file used to say:
VS Code's Electron runs as Node 24, via

```bash
ELECTRON_RUN_AS_NODE=1 "$LOCALAPPDATA/Programs/Microsoft VS Code/Code.exe" -e "…"
```

Standalone `node`/`npm` are still absent, and installing them has failed
repeatedly — but the above works if a Node script is ever genuinely needed.

### Building the stylesheets

`asset/css/style.css` (media=`screen`) and `asset/css/print.css` (media=`print`)
are generated from `asset/sass/`. They are the only stylesheets the theme owns;
there is no hand-written CSS left. Two things compile them and they must agree:

- the VS Code **Live Sass Compiler** extension (`glenn2223.live-sass`), which
  fires only on a save *inside the editor* — it uses `onDidSaveTextDocument`
  and registers no filesystem watcher, so files written by anything else,
  Claude included, never trigger it;
- **Dart Sass standalone 1.97.3**, vendored at `../tools/dart-sass/` — outside
  this repo on purpose, since the theme is published and a 4 MB Windows binary
  does not belong in it:

```bash
../tools/dart-sass/sass.bat asset/sass/style.scss asset/css/style.css --style=expanded
../tools/dart-sass/sass.bat asset/sass/print.scss asset/css/print.css --style=expanded
```

They agree because **autoprefixer is turned off**, in the committed
`.vscode/settings.json` alongside the output format. Left on, its default
browserslist (`"defaults"`) resolves against a caniuse-lite bundled *inside the
extension*, so the emitted prefixes change silently when the extension updates —
and it both adds prefixes and strips hand-written ones. The prefixes that matter
are spelled out in the `.scss` sources instead. If `.vscode/settings.json` does
not take effect, check whether VS Code's workspace root is this directory or its
parent.

One cosmetic difference survives: the two disagree only on how they emit the
trailing `sourceMappingURL` comment — postcss joins it to the preceding `*/`
with no final newline, dart-sass puts it on its own line. So `style.css` can
show a 3-line diff at its tail depending on which compiler ran last. That is
expected noise, not a real change; the 1,268 lines of actual CSS above it are
identical either way.

The build emits no deprecation warnings. It used to emit 14, from `@import`
and the `darken()`/`lighten()` global builtins; the module migration settled
both.

## Still open

1. **CSS split — done.** The theme builds two generated stylesheets,
   `style.css` (media=`screen`) and `print.css` (media=`print`), and owns no
   hand-written CSS. Each of `#banner`, `#navmenu`, `#drawmap`, `#showresult`,
   `#content`, `#overlay-menu` and `#basemap-menu` is declared once: box model
   in the shell partials, colour and typography in `_screen`/`_desktop`.
   `_overrides.scss` is gone.

   The method is worth reusing, because the obvious one is wrong. Commenting
   out an override does not show whether it is needed — it just reveals the
   losing declaration underneath, so everything looks load-bearing. What works
   is deleting the *loser* and verifying the **effective cascade**: for every
   exact selector string, the last value declared for each property. That map
   was identical across both steps (772 → 768 pairs when 23 losing
   declarations went, zero changed values; then 768 → 768, a pure move).
   Watch for two traps it has: a group selector like
   `#overlay-menu, #basemap-menu` is a *different* selector string with the
   same specificity, and a shorthand can silently supply a longhand you
   deleted.

   Three things that were quietly false and are not worth re-deriving:
   `gutter()` had been undefined since susy was dropped, so eleven
   declarations shipped as `padding: 0 gutter()` and were discarded;
   `.property value-content` in the old print CSS matched `value-content` as
   an element, when the markup is `<span class="value-content">`; and
   `#content` takes `max-width` plus auto side margins from `base.container`
   while the shell's `margin: 0` cancels the centring, so it is width-capped
   and left-aligned. The last one is still live — a decision, not a bug.

   `sass-migrator` 2.6.1 is vendored beside dart-sass at
   `../tools/sass-migrator/`.

2. **Item-page centring — resolved.** The featured-marker logic used to pan on
   every navigation, which made the hash near useless: the hash is written from
   `moveend`, so the URL recorded where the *item* was rather than where the
   visitor had put the map, and a shared link could not reproduce its own
   framing — the hash was applied on load and then panned away from.

   Panning is now conditional, in `updateFeaturedMarker()`:

   - **first pass with a hash present** → no pan. The shared view wins, and the
     red circle sits wherever in that frame the item falls.
   - **marker outside the map pane's bounds** → pan to it, or the circle is
     somewhere unseen with nothing to say where. The bounds are the *pane's*,
     so a narrow pane counts less as visible, which is the right answer.
   - **marker already in view** → no pan. This is what keeps the visitor's own
     extent in the URL.

   A bare item URL still centres on its item: no hash means no shared view to
   honour. The marker itself is always drawn at the item's coordinates —
   drawing it and moving the map are separate questions, and conflating them
   was the bug.

   `cdashFirstRefresh` is cleared in `refreshFromBrowsePane()`, not in
   `updateFeaturedMarker()`, which returns early on a page with no
   coordinates — otherwise a first load on a site page leaves the flag standing
   and the next item looks like a fresh arrival.
3. **Real-device phone check.** The `100dvh` fix addresses the collapsing mobile
   URL bar and is desktop-verified only.
4. **Slide-collapse-restore — redesigned.** Panes and
   drawers now collapse to zero (no sliver), show a grip on the open edge and
   a tab on the collapsed one; a tab click reopens to the last size, kept in
   `localStorage` under `cdash.layout`. Snapping is in pixels (`SNAP_PX = 64`
   in `cdash-layout.js`, deliberately above the map's 50px floor). The trap
   below still applies, so the floor stays and the map now has
   `trackResize: false`.

   `camBase` is the only `esriVector` layer in the registry, so the only
   basemap drawn through a WebGL canvas. maplibre sizes its drawing buffer as
   `floor(pixelRatio * width)`, clamping that ratio against a cached
   `_maxCanvasSize`. Resizing the map into a collapsed sliver makes its painter
   report `overLimit`, whereupon maplibre **overwrites that cache from the
   starved context** — `this._maxCanvasSize = [gl.drawingBufferWidth,
   gl.drawingBufferHeight]` — pinning the cap at roughly `[0.6, 0.9]`. Every
   later resize then clamps the ratio to ~0.001 and floors the buffer to 0×0.

   The layer then draws nothing while its CSS box, its transform and its GL
   context all still look correct, which is what makes it confusing: the pane
   is not blank, because the raster `massGIS` ground layer keeps drawing. Only
   `removeLayer` + `addLayer` recovers it, by rebuilding the painter —
   `setPixelRatio`, setting `painter.pixelRatio`, `resize` and `triggerRepaint`
   were each tested and none take. A vendor upgrade does not help either: that
   line is still in maplibre's current `main`, Leaflet plays no part, and
   maplibre is baked into the prebuilt `esri-leaflet-vector` bundle rather than
   separately upgradable.

   Guarded in `asset/js/cdash-map.js` by not propagating a map size below
   `COLLAPSED_MAP_FLOOR_PX` to Leaflet at all. That is **prevention, not
   recovery**. The one other known route — a window resize while the pane
   sits collapsed, via Leaflet's own resize handler — is closed by
   `trackResize: false`; the ResizeObserver covers window resizes instead.
   A canvas poisoned some other way still needs a reload. Collapse-to-zero
   depends on that floor: do not remove it.
5. **Two card blocks, one card — resolved.** The card grid appears twice:
   Linked Resources on a Place page, and search results/folder contents. Both
   now render `view/common/cdash-card.phtml`, so the markup, the Document /
   Place split and the caption rules exist once. `asset/sass/_resource-list.scss`
   styles both; `_linked-resources.scss` and its `<table>` re-flow are gone.

   This was held open for a while in favour of staying close to stock. What
   settled it was a caption: "Exterior View, 3 pp." cannot come from
   `linkPretty()`, which only prints a title, so the template had to build its
   own link — the divergence itself — and the caption logic would otherwise
   have been written twice.

   What is still stock in `linked-resources.phtml` is what actually changes
   between Omeka versions: the pagination setup, the locale filtering, the
   property select, and the `$subjectValues` loop — values *grouped by the
   property pointing at this item*, which is why it iterates groups. Only the
   markup inside that loop is ours.

   Neither template renders `ul.resource-list`, and that is not a style
   choice. `ul.resource-list .resource img` (0,2,2) and
   `#content .resource-link img` (1,1,1) out-specify any class-only rule, so
   restyling that markup in place cannot win regardless of source order. Theme
   class names sidestep all of it — note the card link is `cdash-card-link`,
   never `resource-link`, for exactly that reason. Lists elsewhere that still
   render `ul.resource-list` (site page preview blocks, the item-set index)
   keep the inherited styling untouched.

   One asymmetry in the data, worth knowing before hunting a bug that is not
   there: every resource link points *at* a Place, so only Place pages have a
   Linked Resources block. Document pages have none.
6. **Page thumbnails do not link the original TIF.** The theme's copy of
   `view/common/resource-page-block-layout/media-embeds.phtml` passes
   `['link' => null]` to `$media->render()`, and Omeka's `ThumbnailRenderer`
   then returns the bare `<img>`. That replaced a JS fixup which stripped the
   `href` after every swap, so the anchor is now absent from the markup rather
   than removed from it. What is left undone is in `notes/security.md` (see
   #10).

   Any other media block enabled later — `media-list`, the lightbox pair —
   calls `$media->render()` the same way and will link originals again until
   given the same option.

   **PDFs bypass `$media->render()`** (2026-12-03). PDF Embed (1.3.0) frames
   the raw PDF for the browser's own viewer, which Chrome on Android lacks:
   the frame was blank. `media-embeds.phtml` now renders a PDF as an
   `iframe.cdash-pdf-frame` with **no `src`**, carrying `data-pdf` (the raw
   file) and `data-viewer` (the vendored PDF.js viewer,
   `asset/vendor/pdfjs-6.5.438-legacy/`, trimmed to 9.1 MB; see its README).
   "PDF pages" in `cdash-layout.js` fills it on load, every swap and every
   history restore: the viewer where `navigator.pdfViewerEnabled === false`
   or on a phone or tablet (PDF Embed 1.3.1's test), else the raw PDF, so
   desktop is unchanged. Upgrading PDF Embed to 1.3.1 would not have done:
   its fallback is a link, set in `$(document).ready` from a `headScript`,
   so once per full load (*The recurring hazard*). PDF.js needs the PDF on
   the site's own origin, which `/files/original/` is, and `.mjs` served as
   `text/javascript` (Debian's `mime.types` does). `/media/<id>` pages still
   use PDF Embed's bare frame. The viewer's Download button exposes the
   original, no more than the frame did. Verified as desktop and as an
   emulated Android phone in headless Chrome: swap, Back/Forward and full
   load. Production has ~146 PDFs.
7. **The admin bar — links now follow the page, presentation does not.**
   `e2cb3e5` fixed the stale View/Edit links and that part is confirmed
   working; `a7b2064`, the URL keeping the visitor's map extent rather than the
   item's, is confirmed too.

   - **Who sees it — decided.** Global and Site Administrators only
     (`global_admin`, `site_admin`, the latter labelled "Supervisor" here);
     everyone else, logged out included, gets no output. Checked in the
     template, because Omeka's helper looks only at `show_user_bar` and
     login, and its links need only dashboard access, which every role has.
     The template must stay silent rather than render an empty bar, or the
     shell's `hx-select-oob` is emitted with no target.
   - **Where its links go — decided.** One named tab, `target="omeka_admin"`,
     for every link on the bar, Logout and the user's name included. htmx
     boosts only links with no target or `_self`, so the target alone keeps
     them out of the browse pane. A named tab, not one per click, so a run of
     edits reuses one tab. GeoSync and GeoAudit keep their own windows.
   - **Styling.** Not yet judged. The theme owns
     `view/common/user-bar.phtml` now, so the markup is ours to change, and the
     two CDASH tools carry `class="admin cdash-tool"` if they want
     distinguishing. The bar sits in `#showresult`'s auto row — see the sticky
     footer comment in `_panes.scss` — so its height comes out of the browse
     pane.
8. **Scroll depth on return — done.** Going forward opens at the top, as
   before (`scroll:#showresult:top` in `layout.phtml` and the marker click).
   Going *back* — Back/Forward, or "Return to …" — opens at the depth the
   visitor left. It did not need scrolling taken over, as once assumed: the
   scroll memory in `cdash-layout.js` saves `#showresult.scrollTop` per
   `pageKey()` in `sessionStorage` (`cdash.scroll`), applies it on
   `historyRestore`, and the breadcrumb link carries its own
   `hx-swap="outerHTML"` (no scroll modifier) plus
   `data-cdash-restore-scroll`, which the `afterSettle` handler looks for.
   Recording pauses from `beforeRequest`/`popstate` until the next settle,
   so the departing clamp and the swap's scroll-to-top are never saved
   against the page being left. The position is re-applied as thumbnails
   load, since the page is too short until they do.

   Found on the way: the breadcrumb `render()` builds after a history restore
   was never boosted — htmx had already processed the restored pane — so
   clicking it reloaded the whole page and rebuilt the map. `render()` now
   calls `htmx.process()` on the link.

   Verified with headless Chrome over CDP: listing at 600 → card → Back (600)
   → Forward (item's own 150) → breadcrumb (600) → nav link (0) → Back (600),
   one `placemarkers` request throughout.
9. **The backlog is in `notes/`, which is local only.** Prompts, wishes and
    brainstorming go there, one file per topic; settled decisions move into
    this file. The folder is **git-ignored** (`/notes/` in `.gitignore`), and
    was also removed from the history of `main` and `v5-persistent-shell`
    on 2026-10-11 — a rewrite and force-push, so every commit ID from
    2026-09-26 on changed. A fresh clone has no notes at all: anything a
    future session must know belongs here, not there. GitHub's own refs for
    PR #1 still hold the old commits until GitHub Support purges them. It
    holds the browse-pane and layout wish lists (a Print button in the
    breadcrumb bar, an unfinished "Search Results" section), the prompts
    behind the work above, and `notes/sql/copy_site_page.sql`, the
    page-copy script. The original shell prompts are elsewhere, in the
    separate `../layout/` repo (`layout_prompt.txt`, `overview._prompt.md`).
10. **Open security items are in `notes/security.md`, not here.** This repo
    is public, so anything describing a live weakness of the production site
    goes in that git-ignored file. Read it before touching production,
    `asset/php/`, or media access. A fresh clone lacks it, so ask the
    maintainer. Two items are open as of 2026-11-05, one of them about
    retiring the old theme on production. 4.1.1 stays recoverable as the
    `v4.1.1` tag and release, at `fa36a94`.

Nothing in the theme is installed from npm, so a `package-lock.json`
appearing is worth questioning.

## Longer-term

The scripts in `asset/php/` issue raw SQL against Omeka's EAV schema,
bypassing its ACL and site scoping entirely. That is why `is_public` had to be
filtered by hand. They belong in an Omeka S module with admin-only routes.
Separate project; do not start it inside the styling work.

### The geo tools' shared library (`asset/php/lib/`, this branch)

GeoSync, GeoAudit and the Places feed share one library, built (2026-11-18)
to move into that module with little change. It keeps three concerns apart
that the scripts used to mix in every block:

- **The SQL**, in `lib/Cdash/`: `Schema` resolves property IDs **by term**
  (`prefix:local_name`) and templates by label. Local names alone are
  ambiguous here (`dcterms:title` and `foaf:title`), and the old repeated
  `(SELECT id FROM property WHERE local_name = …)` subqueries break the
  moment a second vocabulary shares a name. `WorkingTables` is the **one**
  definition of `tmp_places`/`tmp_docs` (the two scripts' copies had
  drifted), optionally scoped to some Place IDs. `Sync` and `Audit` describe
  the sync steps and the audit checks as data.
- **Running it**: the `Db` interface (`query`, `scalar`, `execute`,
  `transactional`, `?` placeholders). `MysqliDb` implements it now; the module
  writes a DBAL one over `Omeka\Connection`. No class touches mysqli.
- **HTML**: only in `geosync.php` and `geoaudit.php`, which are now guard,
  call and render. Module routes and views replace them.

`lib/bootstrap.php` (autoloader, `cdash_db()`) answers 404 if requested; the
class files only define classes and print nothing.

What changed in behaviour, deliberately:

- **GeoSync is one transaction**: a failure changes nothing.
- **Inherited values are synced by difference**, not delete-all/insert-all:
  a Document value is removed only if its Place lacks an identical one (type,
  value, lang, uri, linked resource), added only if missing. So an unchanged
  collection reports **0 changes** and value IDs stop churning. Copies keep
  the source value's type, language and visibility; the old script wrote
  `literal`, `lang NULL`, public, which is why its first run rewrote the
  copies of two Places whose values have `lang ''`.
  **The comparison never joins `value` to itself** (2026-12-14). The first
  version did (`DELETE dv … LEFT JOIN value pv … <=>` on every column) and
  ran for hours on stage, where the old delete-all script took 37 s on
  production: one statement alone passed 18 minutes. `Sync::syncInherited()`
  copies each property's Place and Document values into small temporary
  tables keyed by item and an MD5 of the value's parts, and compares those.
  Identical now means byte-identical: the old `<=>` used the column's
  `utf8mb4_unicode_ci` collation, so a copy differing only in case was kept;
  now it is replaced. Checked on copies of the dev database against the
  previous version, with stale copies planted: identical results apart from
  that case-only copy, then 0 changes on a second run.
- **A NULL derivation is not written** (a Place with no streetName, an
  orphan Document): the old script blanked the title.
- **GeoSync can re-index keyword search** (`Omeka\Job\IndexFulltextSearch`),
  but only when `geosync-run.php` is run by hand with `--reindex`
  (2026-12-14, by choice, for now; the page's button never passes it).
  Direct SQL never reaches keyword search, so titles geosync rewrites stay
  indexed under their old text until a re-index, from Admin > Settings
  ("Index full-text search") or that flag. The page says so after a run
  that changed anything.
- **GeoSync runs in the background** (2026-12-13). On stage (production-sized
  data) a run took minutes, and Azure's front end drops a request after
  about 230 s. The page ended in a 504 while PHP carried on unseen, and the
  re-index, queued after the sync, never was. Now `geosync.php` is a status
  page with a "Run GeoSync now" button: a POST, accepted only with a
  same-host `Origin`/`Referer`. The button launches `geosync-run.php`
  detached, as Omeka's `PhpCli` strategy launches jobs, with the same PHP
  (`cli.phpcli_path`, else the one found). The runner does the sync; then,
  if anything changed, it clears the saved facets (`FacetsCache::clear()`)
  of every site using this theme folder and re-counts them by requesting
  the facets-only search as an anonymous visitor from `--base-url`
  (default `http://localhost`, Apache inside the container). If that
  request fails the copy just stays cleared and the next visitor's drawer
  counts it. With `--reindex` it then runs
  the re-index as a real Omeka job record (`Synchronous` strategy, so it
  shows in Admin > Jobs). It reports through `Cdash\BackgroundRun`: a JSON
  state file and an `flock` in `sys_get_temp_dir()`, so two runs never
  overlap. The lock is also what says a run is active, not the pid in the
  state file: pids are reused, and start over after a container restart, so
  a dead run could look alive (2026-12-16). The page refreshes every 5 s
  while a run is active.
  - It is not an Omeka job itself: `perform-job.php` loads only Omeka's and
    modules' classes, and this code is in the theme. The CDASH module would
    make it one.
  - Opening the page no longer starts a sync, so a refresh cannot start a
    second run.
  - `geosync-run.php` answers 404 over the web and runs by hand from the
    container's shell:
    `php geosync-run.php --omeka=/var/www/html/omeka-s [--reindex]`.
- **GeoAudit** resolves the folder template by label (was `8`), links to
  admin pages relatively (was `http://host/s/cdash/…`, a dead slug), escapes
  titles, and its "more than one Place" check counts distinct Places, not
  rows (a Document with two `dcterms:type` values was a false positive).

**Documents inherit** `Sync::DOCUMENT_INHERITS` from their Place:
Neighborhood, Survey Area (`chcDist`) and, since 2026-11-18, **Place Type**.
That is what lets those facets select Documents — a facet counts values on
the items themselves and cannot follow `cdash:placeItem`. (AdvancedSearch's
`resq` query type *can* follow it, "Documents whose Place is a Building", but
only in expert query syntax, never as a facet.) The theme hides `placeType`
among an item's values, so the copy shows nowhere on screen.

Verified by replaying a controlled change to Place 13340 (renumber, rename,
move, a second Neighborhood) through the old script and the new library:
identical data, then 0 changes on a second run. Both tools run from the CLI
for tests: `require 'lib/bootstrap.php'; Cdash\Sync::run(cdash_db(), …)`.

## Also

A fuller architecture review, with the reasoning behind the five findings above,
is at `~/.claude/plans/please-look-at-overview-prompt-md-proud-pretzel.md`.
