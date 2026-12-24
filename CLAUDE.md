# CDASH 5 — Omeka S theme

Theme for the Cambridge Historical Commission Digital Architectural Survey and
History. Production (cdash.cambridgema.gov) runs Omeka S 4.2.1 and this theme,
version 5.5.0, as **`themes/cdash5.5`** (confirmed 2026-12-24), **deployed by
hand**: a commit reaches production only when it is copied over. Its database
was written back from stage, so its settings should be stage's. The dev
instances still mount the theme as `cdash_5.0.0`. The 4.1.1-era predecessor is
tagged **`v4.1.1`** (`fa36a94`, with a GitHub release).

**Work directly on `main`**, one or more commits per task, made and pushed
only when asked. No branch per task: the dev site shows only what is checked
out in its folder, so unmerged work on one branch vanished while another was
checked out and looked like a regression (PRs #3, #4). Use a branch only for
long or experimental work, and say so first.

**The Omeka S 4.2.1 upgrade is merged into `main`** (2026-12-24), so `main` is
what production runs. It was developed on the branch `omeka-4.2.1`, in its own
worktree, `../cdash_5.0.0-omeka421/`, which still exists because the 4.2.1 dev
instance serves that folder: point the instance at `../cdash_5.0.0/` before
removing it (`git worktree remove`; copy its git-ignored `notes/` out first).
Until then keep the two branches level. The last commit for Omeka 4.1.1 and
Mapping 1.10.0 is `d3db682`.

## Mapping 2.3.0 (from 1.10.0)

The theme needs Mapping 2.x: under 1.x the map gets no Places. Pre-upgrade backup and baselines:
`../../docker-persist-421/pre-mapping-2.3/`.

- **Storage.** `mapping_marker` (`lat`, `lng`) is dropped by the upgrade.
  Features live in `mapping_feature.geography`, a `GEOMETRY`, SRID 0,
  **x = longitude, y = latitude**. Read `ST_Y(geography) AS lat,
  ST_X(geography) AS lng`; write `POINT(lng, lat)`; filter on
  `ST_GeometryType(geography) = 'POINT'` (2.x also stores polygons and lines).
- **API.** `mapping_markers` is now `mapping_features`. In item JSON-LD,
  `o-module-mapping:marker[].lat/lng` became `o-module-mapping:feature[]` with
  `geography-type` and `geography-coordinates` — **`[lng, lat]`**.
- **Item-page template.** 2.x renders `common/mapping-resource-map` (var
  `$resource`, items *and* item sets), never `mapping/index/show`. The theme's
  override, `view/common/mapping-resource-map.phtml`, writes the hidden
  `.mapping-marker-popup-content` divs that `updateFeaturedMarker()` reads,
  renders nothing on a Folder, and registers no assets. The block key is still
  `mapping`, so `theme_settings_cdash_5.0.0` is unchanged.
- **Assets** moved from `asset/node_modules/` to `asset/vendor/` (Leaflet
  1.9.4); `layout.phtml` loads the new paths. `control.fit-bounds.js` is gone.

**Not done, outside this repo:** `../cdash_digester/src/cdash_digester/validator.py`
(lines 117–139) and `tests/test_validator.py` read `o-module-mapping:marker`
→ `lat`/`lng`. Under 2.x that key is absent and `_coord` swallows the error,
so **every coordinate silently becomes `None`**. It needs
`o-module-mapping:feature[0]["o-module-mapping:geography-coordinates"]` →
`[lng, lat]`.

**Production sequencing** (shipped by 2026-12-24; kept for any other
instance). Upgrading the module also breaks the `cdash_4.1.1`
theme still installed there. Ship the theme copy and the module upgrade
together, **after a database backup** (the upgrade drops `mapping_marker` and
cannot be undone), **then run `asset/php/cdash_places_view-mapping2.sql` at
once**: the old views `cdash_places_view` and `cdash_docs_view` sit over
`mapping_marker`, and a view over a dropped table makes `mysqldump` abort with
error 1356, so every later backup fails.

**CDASH CSV Import needs no change for 2.x** (tested 2026-11-29). Mapping's
own `CsvMapping` hook converts the coordinate columns and emits
`[lng, lat]`; the column options (`column-map-lat`, `-lng`, `-latlng`,
`-bounds`) are unchanged, so saved settings files still load. Create stores
the point; update with coordinates *replaces* it (feature IDs change; nothing
keys on them); revise with blank cells keeps it; replace without coordinate
columns deletes it. **Check `o:site` in a settings file against the target
instance before importing**: the Places feed and every public listing include
only items in the site's pool.

## What this theme is

A Leaflet map pane beside an Omeka browse pane. **The map is built once per
session and never torn down.** Navigation swaps only the browse pane's
`#content`; the map, its 23 layers and its ~2000 clustered markers survive.
One marker-feed request per session, however many navigations (see
*Verifying a change*).

## The Places feed

`asset/php/places-geojson.php` (replaced `placemarkers.php`, which read
`mapping_marker`). It is also a **public** feed for
GIS tools, so its format is a contract: **add properties, never rename or
remove them.**

- **Format.** RFC 7946 FeatureCollection, `application/geo+json`. One Point
  per public CDASH Place, `id` = item ID, coordinates **`[lng, lat]`** to 6
  decimals. Properties: `title`, `placetype`, `url` (absolute item URL).
  Top-level `metadata`: `attribution` ("Cambridge Historical Commission,
  Digital Architectural Survey"), `generated`, `count`. **Licence undecided**;
  add `license` to `metadata` once chosen. Places only: production has
  ~200,000 items but under 20,000 Places, so nothing per-Document goes in.
- **Scope.** Public, in the site's item pool (`item_site`), Point features
  only, one feature per Place.
- **Parameters**, all optional: `site=<slug>` (default: the site using this
  theme folder), `ids=1,2,3`, `placetype=<text>`, `bbox=w,s,e,n`. Bad input is
  a 400 with a JSON `error`.
- **HTTP.** GET/HEAD only (POST 405). `Access-Control-Allow-Origin: *`. `ETag`
  is an md5 of the features, not of `generated` and not of
  `resource.modified` (`geosync.php` moves points without touching
  `modified`); unchanged answers 304. `Cache-Control: public, max-age=300`.
- **URL is provisional** (under the theme folder, renamed on a version bump).
  A stable route comes with the planned CDASH module.
- **In `cdash-map.js`**, `queryMarkers()` fetches it once and `pushMarkers()`
  builds markers via `L.geoJSON`, filling `cdashMarkersById` (item ID string →
  marker), private to the file (all of it runs inside `$(document).ready`).
  `marker.item_url` is built from the theme's `siteUrl`, not the feed's `url`,
  which follows the request's Host header.

## The search page and the Filters drawer

Search is AdvancedSearch's page (slug `search`, config imported from
`config/advancedsearch/search-config-search.yaml`), rendered by the theme's
`view/search/*.phtml`. The Filters drawer holds its facets.

**Without the module or that route**, the banner box sends the same search to
core Omeka's `/item` (`property[0]…`, `resource_template_label=CDASH Place`,
`sort_by=cdash:streetSort`) and the drawer falls back to Omeka's
advanced-search form: no facets, the map does not follow, saved `/search`
links 404. No "Filter these items" button either.

- **The banner box** (`view/common/cdash-search-form.phtml`) finds Places
  whose name or address contains the text, sorted by street (the config's
  first `sort_list` entry). It does **not** send `q=` (full-text, whole-word).
  It sends `filter[0][field]=cdash:placeItem&filter[0][type]=in&filter[0][val]=…`
  (case-insensitive substring) plus `facet[resource_template_id][]=CDASH Place`.
  **A Place's title is `cdash:placeItem`**, not `dcterms:title` (only
  Documents carry that). Unticking Place widens to Documents, whose
  `cdash:placeItem` links to the Place; `in` matches the linked title.
  The box is `type="text"`: the nav styles target `input[type="text"]`.
- **The drawer repeats that text** ("Place name or address contains...", the
  same `filter[0]` fields); `view/common/cdash-place-text.phtml` reads it for
  both. The banner is outside `#content`, so `cdash-layout.js` copies the text
  into `#searchterm` from the facets template's `data-cdash-place-text` on
  every swap and history restore.
- **No filter chips on the search page** (by choice; relabelling them meant
  copying the module's template). `/item` listings keep Omeka's chips. Nothing
  on the search page shows a `q=`, so Apply and "Clear filters" drop it.
- **The facets live in `#content` and are shown in the drawer.**
  `search.phtml` renders them into `<template id="cdash-facets-source">`;
  `cdash-layout.js` copies it into `#cdash-facets` on every swap and
  `historyRestore`. The drawer is outside `#content` and outside htmx's history
  cache (`#showresult`), so only a copy from the restored page keeps it right
  on Back/Forward. A page without the template leaves the drawer alone. On a
  non-search page the whole collection's facets are fetched from the drawer's
  `data-src` **only when the drawer first opens** — never at load or per swap
  (on stage, the whole empty search costs 26 s of database work).
- **Facets-only requests** (header `X-CDASH-Facets-Only: 1`; `search.phtml`
  and `layout.phtml` then answer with the facets `<template>` alone) **sort by
  `relevance desc`** (`cdashFacetsOnlyUrl()`): the module still runs the
  sorted results query, and the default street sort is 5 s of 14 s on stage;
  counts are identical. `facets-list.phtml` then leaves `sort` out of the
  hidden inputs and "Clear filters", or Apply would carry it into the
  visitor's search. The cost on stage was the street sort and the facet
  queries (AdvancedSearch writes every matching ID into an `IN (…)`).
  **One missing index did matter** (found 2026-12-20, after that
  measurement): `value (resource_id, property_id)`, see *Rebuilding or
  upgrading an instance*.
- **The whole collection's facets are cached**, for everyone.
  `search.phtml` saves the template from a facets-only browse (nothing
  narrows it) through `Cdash\FacetsCache`
  (`asset/php/lib/Cdash/FacetsCache.php`) into Omeka's
  **`files/cdash-cache/`** (`cdash_facets_cache()` in `lib/bootstrap.php`),
  on the persist volume in CDASH's containers, so a restart keeps it. Never
  the theme folder, which dev mounts read-only. `files/` is web-served, so
  the folder gets an `.htaccess` denying all access (made with the folder,
  mode 0777 so a root GeoSync run cannot lock the web server out).
  `asset/php/facets-cache.php?site=<slug>` serves it or 404s; the layout gives
  everyone that URL as `data-cache-src`, and `fetchDefault()` tries it before
  `/search`. Stale when: over a week old (safety net for SQL by hand); the
  item count, latest item `modified` or item-pool size changed; or a
  `view/search/` template is newer. `geosync-run.php` clears and recounts it
  after any change. **No distinction between logged-in users and visitors**
  (2026-12-20, by decision): everyone reads it and anyone's count is saved,
  because **nothing in CDASH is private** — no item, media or value. A
  private value is a data error to fix (five stray private House Numbers
  were found on stage). If private content is ever wanted, this must change,
  or a logged-in count would show visitors private totals.
- **"Clear filters" resets the drawer, not the results** (by choice; running
  the empty search took 26 s on stage). JS loads the facets of the link's URL
  into the drawer via `facetsResponse()`; results, map and banner wait for
  Apply, and the status line says so. A Folder/Place scope stays ticked. The
  link keeps its `href` with `hx-boost="false"`, so without JS it is still
  the search.
- **Nothing depends on the module's `search.js`/`search.css`** (no template
  registers them; a swap never brings `<head>`; `search.js` binds once and
  navigates with `window.location`, rebuilding the map). Facets are a plain
  GET form with an explicit `action`. No sort or per-page selects (removed by
  choice); if they return, their options carry `data-url`, followed through
  `htmx.ajax` with the controls block as `source` — **not the select**, whose
  own name/value htmx adds, sending `sort=` twice.
- **Facet API:** `getFacetCounts()` has no active flag; `getActiveFacets()` is
  `[name => [values]]` (or `from`/`to` for ranges). Value labels go through
  `view/search/cdash-facet-value-label.phtml` (drawer and print): "Place" /
  "Document", while the submitted value stays "CDASH Place".
- **No empty fields in search URLs.** A `configRequest` handler in
  `cdash-layout.js` drops empty GET parameters from `#search-form` and
  `.cdash-facets-form`, every `filter[n]` whose `val` is empty or missing
  (with its `field` and `type`), so an empty search is just every Place.
- **Live facet counts — an experiment, not yet judged, off by default**
  (`localStorage` `cdash.facetsLive` = `on`). Each tick fetches the
  facets-only search (plain `fetch`, debounced 300 ms, previous aborted; no
  swap, no history) and shows a preview, "Would match N items · counted in M
  ms"; results and map wait for Apply. **Counts are merged into the drawer,
  never swapped in**: a combination matching nothing returns *no* facets,
  ticked ones included. Values match by input name + value; missing ones show
  `(0)` greyed (`.cdash-facet-zero`) but tickable; hence checkbox ids from an
  md5 of the value, and `data-cdash-facet` on each `<details>`. Counts are OR
  within a facet, AND across. **Pending: timing on a production-sized
  database.**
- **Filtering within a Folder or a Place.** A Folder with more than one item,
  or a Place with more than one Document, shows "Filter these items" in the
  page header (`$scope` of `common/cdash-page-header`, from `browse.phtml` and
  `show.phtml`). It opens the drawer on a search limited to that page, with a
  ticked "Within Folder: …" / "Within Place: …" box; unticking widens to the
  whole collection. The limit is an ordinary search parameter: a Folder is
  `item_set_id=<id>`; a Place is
  `filter[1][field]=cdash:placeItem&filter[1][type]=res&filter[1][val]=<id>`
  (its Documents; index 1 because 0 is the place text). `search.phtml` reads it
  into `$cdashScope` for the header and print. Scope facets are fetched only
  when the drawer opens, once per scope. Whether the drawer is open is read
  from Alpine (`Alpine.$data(drawer).collapsed`), not the class, which is
  unbound before Alpine starts.
- **Results are CDASH cards** (`results.phtml` → `common/cdash-card`, parent
  Place's title as prefix). The header is `common/cdash-page-header`, so the
  breadcrumb treats `/search` as Search Results.
- **Print:** no cards; a print-only list of the place text and ticked facets.
  Pagination hidden.
- **AdvancedSearch's `map_display` stays off** — it loads Mapping 1.x paths
  that 404 under 2.x and would build a second map.
- **AdvancedSearch's resource navigation must be off** (site settings,
  `advancedsearch_resource_nav_limit` 0 or no `advancedsearch_resource_nav_types`).
  It is on by default, and on every search page (`view.browse.after`) it runs
  the whole search a second time, sort and facets included, to keep 25 IDs in
  the session for previous/next links that CDASH never shows. It also starts a
  PHP session for every anonymous searcher. Off on stage since 2026-12-20;
  production has stage's
  database, so should match (not checked). Still on for all sites on the dev
  instance.

## The map follows the search

A search dims the Places it does not match, until "Show all".

- **Server.** `view/search/search.phtml` writes
  `<script type="application/json" id="cdash-search-map">` into `#content`:
  `browse`, `url`, `total`, `places` — the Place IDs lit, **all pages**:
  matching Places plus the `cdash:placeItem` targets of matching Documents,
  from `$response->getAllResourceIds('items')` by SQL (`lib/bootstrap.php`), in
  chunks of 5,000, so bounded by Places, not items. Empty when `browse`; not
  written if the lookup fails (the map keeps its last state).
- **Page turns skip the lookup** (2026-12-20). `getAllResourceIds()` reruns
  the whole search *with its street sort*, on every page. The island carries
  a `key`: an md5 of the site, the user and the query without `page`,
  `per_page` or sort parameters. `cdash-map.js` sends the key it holds as
  `X-CDASH-Map-Search` on every htmx request; when it matches, the island is
  `same: true` with no `places`, and the client writes its own Places back
  into the island so htmx's history copy is complete. Only a request carrying
  the header can get `same`, so full loads and shared links always get the
  list. Verified with the general log: the street-sorted all-IDs query is gone
  from page 2. On stage, a page turn of a 1,457-item search went from 11 s to
  6 s (with resource navigation already off, below).
- **Client** (`cdash-map.js`). `followSearch()` runs from
  `refreshFromBrowsePane()`, on every swap and history restore. Unlisted
  markers are dimmed: `setOpacity(DIMMED_OPACITY)` (0.5; 0.3 vanished) and a
  ~60% icon (`cdashIconDim`). **Lit and dimmed never share a cluster**:
  `allMarkers` is an `L.layerGroup` of two cluster groups from
  `makeClusterGroup()`, `litMarkers` and `dimMarkers`, so the overlay menu and
  hash still toggle one layer. `dimMarkers` draws in the `cdashDimmed` pane
  (z-index 590). `applySearchFilter()` moves only changed markers, in bulk
  `removeLayers`/`addLayers`, setting icon, opacity and `options.pane` while
  they are out of both groups. A control, top right, says "Search: N of M
  places" with "Show all"; print hides it.
- **Persists** in `sessionStorage` (`cdash.mapSearch`); a page without the
  island leaves it alone. Ends with "Show all" or a search narrowing nothing.
- **Framing** (2026-12-22). Every *new* search (Apply, the banner box,
  Back/Forward to another search) fits to all its lit Places, even if some
  were in view: `fitToPlaces()`, a margin of 10% of the map per side (at
  least 40 px), plus the search control's height at the top and an open
  Layers drawer's width on the left, measured from their rectangles;
  `maxZoom: 17`. A shared hash on first load wins. The same search key (another
  page, a re-sort, Back from an item) never re-frames.
- **Ordering trap.** The first `refreshFromBrowsePane()` call sits at the
  *end* of that block: `followSearch()` needs the block's `var`s assigned, and
  hoisting leaves them undefined earlier. Markers arrive asynchronously, so
  `pushMarkers()` applies any filter set before they did.
- **Places and Folders follow it too** (2026-12-20, `cdash-layout.js`, "A
  Place or Folder through the active search"). While a search is active, a
  *lit* Place, or any Folder, with a "Filter these items" oval opens showing
  only its matching items: the active search (`cdash.mapSearch` `url`) with
  this page's limit instead of its own (`filter[1]` res / `item_set_id`),
  fetched with `X-CDASH-Results-Only: place|folder`; `search.phtml` answers
  with cards, `data-total` and the facets template, no island, no
  `view.browse` events. The page's `[data-cdash-scope-list]` is hidden, not
  removed; the header says "5 of 6 documents match your filters" and the oval
  "Show all" (this page only). The drawer gets the narrowed facets. Unlit
  Place, no matches, or all matching: the page as rendered, no change. The
  state is in the page (`data-cdash-scope-state` loading/filtered/all,
  `-key`), so history restores it; a restored page whose search ended or
  changed starts over. The map's "Show all" dispatches
  `cdash:mapSearchChanged` and the page shows everything. Up to 100 matches
  (the config's largest `per_page`), then "See all N in Search Results".
  Shared links have no active search and show the whole page.

## How it fits together

| file | role |
|---|---|
| `view/layout/layout.phtml` | the shell: banner, nav, panes, drawers. Carries the `hx-*` attributes that drive everything |
| `view/cdash/layer-registry.php` | **single source of truth for map layers.** One entry per layer; feeds both menus *and* the Leaflet factory |
| `view/cdash/cdash-map-5.phtml` | the `#drawmap` element and a JSON config island. Nothing else |
| `asset/js/cdash-map.js` | the map program — state, layers, markers, featured marker, htmx wiring |
| `asset/js/cdash-layer-factory.js` | turns registry descriptors into Leaflet layers |
| `asset/js/cdash-layout.js` | Alpine components: pane splitter, banner collapse, drawers. Also the breadcrumb (outside `alpine:init`), facets, scroll memory, PDF frames |
| `view/common/cdash-card.phtml` | **one card, rendered by both card grids.** The Document/Place split, marker variants and caption rules live here only |
| `asset/sass/` | **the stylesheets.** Entry points `style.scss` and `print.scss`; the rest are partials. `_tokens` palette; `_shell`/`_panes`/`_drawers`/`_tall-case` the shell; `_screen`/`_desktop` Omeka components; `_cards` mixins, applied by `_resource-list` |
| `asset/css/style.css`, `print.css` | **generated.** Never hand-edit — see *Building the stylesheets* |
| `asset/php/_require-admin.php` | admin guard for the geo tools |

No bundler and no JS build step — Alpine and htmx are vendored under
`asset/vendor/` to avoid one. Sass is the one exception, dev-time only.
Nothing is installed from npm, so a `package-lock.json` appearing is worth
questioning.

## Decisions worth not relitigating

- **HTML fragments, not JSON.** htmx boosts links and selects `#content` out
  of Omeka's server-rendered responses. The REST API would mean reimplementing
  page blocks and media rendering in JS.
- **Map state lives in the URL hash**, `#zoom/lat/lng/layerKeys`, read once on
  load, written continuously.
- **Marker clicks call `htmx.ajax()`** with `mapDiv` as `source`, so htmx
  resolves the inherited `hx-push-url` and owns history. A hidden boosted
  anchor cannot work: htmx reads its href once at process time.
- **`hx-history-elt` on `#showresult`.** Otherwise htmx snapshots `body`, and
  Back leaves Leaflet holding a detached node.
- **Marker links derive from `currentSite()->url()`**, never a hardcoded
  `/s/<slug>/`.
- **The admin user bar is swapped out of band** (`hx-select-oob="#user-bar"`,
  emitted only when there is a bar), because Omeka builds View/Edit links from
  the route it renders. Anything added to the bar must be server-rendered in
  `view/common/user-bar.phtml`. Shown to `global_admin` and `site_admin`
  ("Supervisor") only; anyone else gets **no output at all**, not an empty bar,
  or the oob swap has no target. All its links use `target="omeka_admin"`
  (htmx boosts only no-target/`_self` links). Its styling is not yet judged;
  the two CDASH tools carry `class="admin cdash-tool"`.
- **`scrollIntoViewOnBoost` is off** (`htmx-config` meta). Scrolling is the swap
  spec's job, `scroll:#showresult:top`; htmx's implicit `show:top` targets the
  first swapped element, which the oob user bar beats, so logged-in pages
  opened at the bottom.
- **Scroll depth on return.** Forward opens at the top. Back/Forward and
  "Return to …" restore depth: `cdash-layout.js` saves `#showresult.scrollTop`
  per `pageKey()` in `sessionStorage` (`cdash.scroll`), applies it on
  `historyRestore`, and the breadcrumb link carries `hx-swap="outerHTML"` plus
  `data-cdash-restore-scroll`. Recording pauses from `beforeRequest`/`popstate`
  until the next settle; the position is re-applied as thumbnails load. The
  breadcrumb `render()` calls `htmx.process()` on its link, or after a history
  restore it is unboosted and reloads the page.
- **Item-page panning** (`updateFeaturedMarker()`): first pass with a hash →
  no pan (the shared view wins); marker outside the map pane's bounds → pan;
  already in view → no pan, so the visitor's extent stays in the URL. A bare
  item URL centres on its item. The marker is always drawn.
  `cdashFirstRefresh` is cleared in `refreshFromBrowsePane()`, not in
  `updateFeaturedMarker()`, which returns early on pages without coordinates.
- **Print has a frame, and the printed map is a copy.** Every printed page has
  a header (title left, URL right) and a one-line footer, in a real `<table>`
  inside `#content` (`layout.phtml`): a `<thead>` is the only thing browsers
  both repeat per page and make room for. The `<tfoot>` is a blank spacer; the
  footer text is `position: fixed`. On screen the frame is `display: contents`,
  hence the sticky header selector `#content .cdash-page-header`, not
  `#content >`. Item values do not print: a Place prints a band from
  `show.phtml` (Place Type, Neighborhood, Survey Area, folders) beside the map;
  a Document prints a two-column head, then page images in equal slots
  (`PRINT_SLOT_*` in `cdash-map.js` mirror `print.scss`). Search results print
  query and count, no cards. At `beforeprint` `cdash-map.js` deep-clones
  `#drawmap` into the Place band, removed at `afterprint`; the live map is
  never moved (resizing it is the camBase hazard). camBase prints blank in the
  copy (WebGL) and MassGIS shows through, by design. **Register `leaflet.css`
  and the MarkerCluster sheets only in `layout.phtml`, `media="all"`:**
  HeadLink keeps the first registration, and a content template renders first.
  Check with `chrome --headless=new --print-to-pdf=… --virtual-time-budget=15000
  <url>`, a fresh `--user-data-dir` per run.
- **Page thumbnails do not link the original TIF.** The theme's
  `view/common/resource-page-block-layout/media-embeds.phtml` passes
  `['link' => null]` to `$media->render()`. Any other media block enabled
  later (`media-list`, the lightbox pair) will link originals until given the
  same option. Remaining work is in `notes/security.md`.
- **PDFs bypass `$media->render()`.** PDF Embed frames the raw PDF, blank on
  Chrome for Android. `media-embeds.phtml` renders `iframe.cdash-pdf-frame`
  with **no `src`**, carrying `data-pdf` and `data-viewer` (vendored PDF.js,
  `asset/vendor/pdfjs-6.5.438-legacy/`, see its README). "PDF pages" in
  `cdash-layout.js` fills it on load, swap and history restore: the viewer
  where `navigator.pdfViewerEnabled === false` or on a phone/tablet, else the
  raw PDF. PDF Embed 1.3.1's own fallback runs once per full load, so it would
  not do. Needs the PDF on the site's origin and `.mjs` served as
  `text/javascript`. `/media/<id>` pages still use PDF Embed.

## The browse pane's furniture

- **`@container browse (max-width: 500px)` is the theme's responsive lever**,
  not `@media`. Declared on `.cdash-browse-pane .cdash-pane-content` in
  `_panes.scss`; the pane is resizable, so a phone and a narrow pane are the
  same problem.
- **The open Filters drawer pushes the results aside** while two card
  columns still fit beside it (`PUSH_ON_PX` 500 / `PUSH_OFF_PX` 475 left
  over, in `cdash-layout.js` `updatePush()`); otherwise it floats over them.
  Pushing shrinks the browse pane's `.cdash-pane-content` by the drawer's
  width plus the edge strip's 8 px overhang (`cdash-filters-pushed`,
  `--cdash-filters-push`), so the container query and the grid react; the
  pane itself, and so the map, never changes size. An unsized drawer opens
  at 320 px where that pushes, else 50%. **The Layers drawer never pushes**
  (it would resize the map: the camBase hazard). Needs a browse pane of
  about 830 px, so not at a 50/50 split on a laptop.
- **The sticky page header**, `.cdash-page-header`, is one partial,
  `view/common/cdash-page-header.phtml` (item page, both listings, search):
  breadcrumbs, title, then "Place · 6 documents" and the like. Callers compute
  the words. A `div`, never a `<header>` (`print.scss` hides that element).
  Keep it tight; pagination and chips stay out of it.
- **`Place: [title]`** above a Document's title comes from `show.phtml`
  (`cdash:placeItem`), so it works on shared links and without JS. JS changes
  only its scrolling (`cdash.referrer`).
- **`Return to: […]`** is session state, inserted by `cdash-layout.js` from
  `OFFERS`:

  | on | offers |
  |---|---|
  | Document | Folder, Search Results |
  | Place | Folder, Search Results |
  | Folder | Place, Document, Search Results |
  | Search Results | Place, Document, Folder |

  The target is the most recent page of an offered kind (`cdash.recent` in
  `sessionStorage`). URLs are compared through `pageKey()`, path and query
  only, since every URL carries the continuously rewritten map hash.
  **A return link goes back when it can** (2026-12-20): when its target is
  earlier in this tab's history, a click on any `a[data-cdash-restore-scroll]`
  is `history.go(-n)`, so htmx shows its saved copy instead of re-running the
  page (a large search: 9 s on stage → instant). Each entry carries
  `cdashNav: {sid, pos}` in `history.state`; `cdash.nav` in
  `sessionStorage` maps positions to page keys; a full load that is not a
  reload starts a new `sid`. htmx resets an entry's state to `{htmx: true}`
  when leaving it, so `history.replaceState` is wrapped to keep `cdashNav`.
  Otherwise the link is ordinary. Forward afterwards leads into the skipped
  pages, as after pressing Back.
- **The card grid is one card.** `view/common/cdash-card.phtml` renders both
  grids (Linked Resources on a Place page; search results and folder
  contents); `_resource-list.scss` styles both. **Neither renders
  `ul.resource-list`, and the card link is `cdash-card-link`, never
  `resource-link`:** `ul.resource-list .resource img` (0,2,2) and
  `#content .resource-link img` (1,1,1) out-specify any class-only rule. What
  stays stock in `linked-resources.phtml` is what changes between Omeka
  versions (pagination, locale filtering, the property select, the
  `$subjectValues` loop); only the markup inside the loop is ours. Only Place
  pages have Linked Resources: every resource link points *at* a Place.

## The recurring hazard

Everything that used to happen once per page now happens **once per swap**.
Check for it whenever adding a resource page block, template override or
module, and after any Omeka upgrade.

- **Inline scripts are re-executed on every swap.** Top-level `const`/`let`
  are fatal on the second run; wrap them in an IIFE (as in
  `view/common/linked-resources.phtml`).
- **`htmx:afterSwap` does not fire on Back/Forward** — that is
  `htmx:historyRestore`. Handle both.
- **`<body>`'s class is the last full load's.** `layout.phtml` copies Omeka's
  page classes onto `#content` as `data-cdash-page`; key page-type CSS to
  `#content[data-cdash-page~="…"]`, never to a body class.
- **`<head>` is the last full load's.** A template's
  `headLink()->appendStylesheet()` reaches only full loads. A stylesheet any
  page needs belongs in the layout (as `page-blocks.css` and
  `resource-page-blocks.css` now are).

## Dev instances

| compose project | config | Omeka | port | serves |
|---|---|---|---|---|
| `cdash-dev-docker` | `../cdash-dev-docker/` | 4.1.1, Mapping 1.x: since the merge **`/s/cdash5` answers 500** (`invalid_omeka_version`: `theme.ini` requires ^4.2.1); admin and `/s/cdash` still work | 80 | `../cdash_5.0.0/`, branch `main` |
| `cdash-dev-421` | `../cdash-dev-docker_dec_4.2.1/` | 4.2.1 | 8081 (Adminer 8082) | `../cdash_5.0.0-omeka421/`, branch `omeka-4.2.1` |

Separate databases and persist volumes (only `cdash-scans` is shared);
`restart: always`. **An instance serves a folder, not a branch:** never switch
branches inside either folder. **Run `docker ps` before using a container name
or port.** Containers: `cdash-dev-docker-omeka-1`, `cdash-dev-421-omeka-1`.
The 4.2.1 stack is backed up nightly to `../../docker-persist-421/` by
`../cdash-dev-docker_dec_4.2.1/backup-421.sh`.

Sites on both: 4 = `cdash5` (this theme), 3 = `cdash` (`cdash_4.1.1`, kept for
comparison). **Slugs have swapped before — check.** Production differs: there
the live site is 4 = `cdash`.

Each instance bind-mounts its folder **read-only** at
`/var/www/html/persist/themes/cdash_5.0.0` (also for the worktree — the folder
name must stay `cdash_5.0.0`, see the `theme_settings_` trap). Edits are served
with no deploy step. The mounts live in the compose files, outside this repo.

### Traps that have each cost time

- **Stale JavaScript.** Assets are cached at `?v=<theme version>`, which does
  not change on edit. Hard reload (Ctrl+Shift+R) after touching `asset/js/` or
  `asset/css/`.
- **Empty item pool.** A new site, or any site after re-import, can have zero
  rows in `item_site`: item pages work, site-scoped listings and the Places
  feed are empty until the pool is repopulated in admin.
- **A console error that is not ours.** Chrome's `Cannot read properties of
  undefined (reading 'startTime')` on marker clicks, with `reportAllChanges`
  and only `VM…` frames, is DevTools' Live Metrics tripping over soft
  navigations. Nothing to fix. **A stack of only `VM…` frames is injected
  code, not page code.**
- **Item-page blocks are stored per theme *folder*** (site setting
  `theme_settings_<folder>`). A new folder name starts empty and missing
  blocks just don't render. Tell: the item-sets partial always prints
  `<!-- CDASH: Added this rule -->`. Check with
  `SELECT site_id, value FROM site_setting WHERE id LIKE 'theme_settings_%'`.
- **The "Right sidebar" region is never rendered** (`show.phtml` prints only
  `main`); blocks placed there vanish.

## Rebuilding or upgrading an instance: settings outside this repo

The theme depends on settings that live in Omeka's database, its config or the
web server, not in this repo. **Copying the theme carries none of them.** Go
through this list after a fresh install, a database restore or re-import, a new
site, or an Omeka or module upgrade. Check
each instance live: site IDs and slugs differ (production's live site is 4 =
`cdash`; dev's is 4 = `cdash5`) and have swapped before.

**Site settings** (Admin > Sites > *site* > Settings, unless noted):

- **Theme folder `cdash_5.0.0`, and its item-page blocks.** Blocks are stored
  per *folder* in `theme_settings_<folder>`; a new folder name starts empty
  (see *Traps*). Blocks go in the `main` region only. The Mapping block key is
  `mapping` under both Mapping 1.x and 2.x.
- **Item pool.** After a new site or a re-import, repopulate it: with an
  empty `item_site`, listings, search, the Places feed and the saved facets
  are all empty.
- **Item browse defaults: sort by `cdash:streetSort`, ascending**
  (`browse_defaults_public_items`). Folder pages and `/item` listings set no
  sort of their own and use this. Descending (found on dev site 4,
  2026-12-20) puts each Place after its Documents and lists streets Z→A.
  Search results send their own ascending sort and are unaffected.
- **AdvancedSearch resource navigation: off**
  (`advancedsearch_resource_nav_limit` 0). On by default; doubles the cost of
  every search page (see *The search page*). Off on stage;
  production has stage's database, so should match (not checked); still on for
  the dev instance.

**Database:**

- **Index `idx_resource_property` on `value (resource_id, property_id)`**:
  `CREATE INDEX idx_resource_property ON value (resource_id, property_id);`
  Neither Omeka nor module Common creates it (Common adds
  `(property_id, value)` and `(property_id, value_resource_id)`). Without it
  every "this item's value of property X" join (filters, street sort, facets,
  counts) reads all ~15 values of the item through the `resource_id` index,
  or MySQL intersects the `property_id` index with the `is_public` one and
  reads ~2 M entries. On stage (2.37 M values) it built online in 12 s and
  halved search times: the Harvard / Exterior + Detail View page turn went
  from 12 s to 7 s (database 9.96 s → ~4.3 s); a no-text Exterior View
  results page from 3.1 s to 1.4 s. On stage and the 4.2.1 dev instance
  since 2026-12-20. Production has stage's database, so should have it
  (not checked). Undo:
  `DROP INDEX idx_resource_property ON value;`

**Modules:**

- **AdvancedSearch:** a search page with slug `search`, its config imported
  from `config/advancedsearch/search-config-search.yaml`. `map_display` off.
  Without that route the theme falls back to core search (no facets, the map
  does not follow).
- **Mapping 1.x → 2.3:** database backup first, then upgrade module and theme
  together, **then run `asset/php/cdash_places_view-mapping2.sql` at once**,
  or every later `mysqldump` fails (see *Mapping 2.3.0*).
- **CDASH CSV Import:** check `o:site` in a settings file against the target
  instance before importing (see *Mapping 2.3.0*): Documents imported with
  the wrong site IDs are missing from the public site.

**After loading data by SQL, import or GeoSync:**

- **Run GeoSync**, so derived values (street-sort keys with the document type,
  inherited Neighborhood, Survey Area, Place Type) are filled. Until then
  Documents can share their Place's sort key and the folder order among them
  is undefined.
- **Re-index full-text search** (Admin > Settings, or
  `geosync-run.php --reindex`). Direct SQL never updates it.

**Omeka config and the server:**

- **`cli.phpcli_path`** in Omeka's `config/local.config.php`, if the PHP that
  launches GeoSync in the background cannot be found on its own.
- **GeoSync's `--base-url`** (default `http://localhost`) must reach the site
  from inside the server, or the saved facets are cleared but not recounted.
- **`.mjs` served as `text/javascript`**, or the vendored PDF.js viewer fails
  (phones and tablets, and browsers without a built-in PDF viewer). PDFs must
  be on the site's own origin.
- **The saved facets live in Omeka's `files/cdash-cache/`**, which must be
  writable by the web server (it is on the persist volume in CDASH's
  containers, so a restart keeps it). If the folder cannot be made, nothing
  is saved and every first drawer opening pays the full count. GeoSync's run
  state and lock stay in `/tmp` (file locks are unreliable on network
  shares).

**After an Omeka or module upgrade, check the theme's overrides** against the
new stock templates: `view/common/linked-resources.phtml` (the stock parts
are listed in *The browse pane's furniture*), `view/common/mapping-resource-map.phtml`,
`view/common/resource-page-block-layout/media-embeds.phtml`, the
`view/search/*.phtml` set, and *The recurring hazard* for anything new.

## Verifying a change

The map's health is measurable:

```bash
# hard reload, click ten markers, then (container per *Dev instances*):
docker logs cdash-dev-421-omeka-1 --since 5m 2>&1 | grep -cE "placemarkers|places-geojson"
# 1 = correct. ~10 = the map is being rebuilt; the swap is broken.
```

PHP lints via
`MSYS_NO_PATHCONV=1 docker exec <container> php -l /var/www/html/persist/themes/cdash_5.0.0/<path>`
(from Git Bash the prefix is required, or the path is rewritten to
`C:/Program Files/Git/var/www/…`). No test suite exists.

JavaScript: standalone `node`/`npm` are absent and installing them has failed,
but VS Code's Electron runs as Node 24. Syntax-check after any JS edit:

```bash
ELECTRON_RUN_AS_NODE=1 "$LOCALAPPDATA/Programs/Microsoft VS Code/Code.exe" \
  --check asset/js/cdash-map.js
```

Browser behaviour is best checked with headless Chrome over its debugging
port (CDP): swaps, Back/Forward, computed styles, request counts.

### Building the stylesheets

`asset/css/style.css` (screen) and `print.css` (print) are generated from
`asset/sass/`; the theme has no hand-written CSS. Two compilers must agree:

- the VS Code **Live Sass Compiler** (`glenn2223.live-sass`), which fires
  only on a save *inside the editor* — files written by anything else, Claude
  included, never trigger it;
- **Dart Sass 1.97.3**, vendored outside the repo at `../tools/dart-sass/`:

```bash
../tools/dart-sass/sass.bat asset/sass/style.scss asset/css/style.css --style=expanded
../tools/dart-sass/sass.bat asset/sass/print.scss asset/css/print.css --style=expanded
```

They agree because **autoprefixer is off** in the committed
`.vscode/settings.json` (its prefixes drift with the extension's bundled
caniuse-lite). Needed prefixes are written in the `.scss`. If the settings
don't take effect, check whether VS Code's workspace root is this folder or its
parent. The only expected difference is the trailing `sourceMappingURL`
comment: a 3-line diff at the tail of `style.css`, which is noise. The build
emits no deprecation warnings. `sass-migrator` 2.6.1 is at
`../tools/sass-migrator/`.

**Refactoring CSS:** commenting out an override does not show whether it is
needed (it reveals the loser underneath). Delete the *loser* and compare the
**effective cascade** — for each exact selector string, the last value per
property — before and after. Watch for group selectors (a different selector
string, same specificity) and shorthands supplying deleted longhands.
`#content` takes `max-width` from `base.container` while the shell's
`margin: 0` cancels centring: width-capped and left-aligned, by decision.

## Still open

1. **Real-device phone check.** The `100dvh` fix (collapsing mobile URL bar)
   is desktop-verified only.
2. **The camBase hazard — do not remove `COLLAPSED_MAP_FLOOR_PX`.** Panes and
   drawers collapse to zero (grip on the open edge, tab on the collapsed one;
   sizes in `localStorage` `cdash.layout`; `SNAP_PX = 64`). `camBase`, the one
   `esriVector` layer, draws through maplibre's WebGL canvas. Resizing the map
   to a sliver makes maplibre overwrite its cached `_maxCanvasSize` from the
   starved context, and every later resize floors the buffer to 0×0: the layer
   draws nothing while everything looks correct (MassGIS keeps drawing under
   it). Only `removeLayer` + `addLayer` recovers; no maplibre or plugin upgrade
   fixes it. `cdash-map.js` prevents it by never propagating a size below
   `COLLAPSED_MAP_FLOOR_PX` to Leaflet, and `trackResize: false` closes the
   window-resize route (a ResizeObserver covers resizes instead).
3. **`notes/` is local only** (git-ignored, and purged from history on
   2026-10-11, a rewrite that changed every commit ID from 2026-09-26 on;
   GitHub's refs for PR #1 still hold the old commits until GitHub Support
   purges them). Backlog, wishes and prompts go there, one file per topic;
   settled decisions move here. Anything a future session must know belongs
   here, not there. **Each folder has its own `notes/`:** this worktree's
   holds the 4.2.1 work (`cdash_geography.md`, `cdash_search.md`,
   `sticky_filters.md`); everything older, including `security.md`,
   `print_styles.md` and `sql/copy_site_page.sql`, is in
   `../cdash_5.0.0/notes/`. The original shell prompts are in `../layout/`.
4. **Security items are in `notes/security.md`** (in `../cdash_5.0.0/notes/`),
   because this repo is public. Read it before touching production,
   `asset/php/`, or media access. A fresh clone lacks it: ask the maintainer.

## Longer-term: the geo tools and a CDASH module

The scripts in `asset/php/` issue raw SQL against Omeka's EAV schema,
bypassing its ACL and site scoping (hence `is_public` filtered by hand). They
belong in an Omeka S module with admin-only routes. Separate project; do not
start it inside other work.

### The shared library (`asset/php/lib/`)

GeoSync, GeoAudit and the Places feed share one library, built to move into
that module with little change:

- **SQL** in `lib/Cdash/`: `Schema` resolves properties **by term**
  (`prefix:local_name`; local names alone are ambiguous, e.g. `dcterms:title`
  vs `foaf:title`) and templates by label. `WorkingTables` is the one
  definition of `tmp_places`/`tmp_docs`. `Sync` and `Audit` describe the sync
  steps and audit checks as data.
- **Running it:** the `Db` interface (`query`, `scalar`, `execute`,
  `transactional`, `?` placeholders); `MysqliDb` now, a DBAL one over
  `Omeka\Connection` in the module. No class touches mysqli.
- **HTML** only in `geosync.php` and `geoaudit.php` (guard, call, render).
- `lib/bootstrap.php` (autoloader, `cdash_db()`, reading Omeka's own database
  config) answers 404 if requested. Tests from the CLI:
  `require 'lib/bootstrap.php'; Cdash\Sync::run(cdash_db(), …)`.

Behaviour:

- **GeoSync is one transaction**: a failure changes nothing.
- **Inherited values are synced by difference.** A Document value is removed
  only if its Place lacks an identical one (type, value, lang, uri, linked
  resource), added only if missing; an unchanged collection reports **0
  changes**. Copies keep the source's type, language and visibility.
  **Never join `value` to itself** — that ran for hours on stage.
  `Sync::syncInherited()` copies each property's values into small temporary
  tables keyed by item and an MD5 of the value's parts. Identical means
  byte-identical (a case-only difference is replaced).
- **A NULL derivation is not written** (a Place with no streetName, an orphan
  Document).
- **Documents inherit** `Sync::DOCUMENT_INHERITS` from their Place:
  Neighborhood, Survey Area (`chcDist`) and **Place Type** — what lets those
  facets select Documents, since a facet counts values on the items themselves.
  The theme hides `placeType` among an item's values.
- **Keyword search is not updated by direct SQL.** Re-index from Admin >
  Settings, or run `geosync-run.php --reindex` by hand (the page's button never
  passes it, by choice). The page says so after a run that changed anything.
- **GeoSync runs in the background** (Azure's front end drops requests after
  ~230 s). `geosync.php` is a status page with a "Run GeoSync now" POST
  (same-host `Origin`/`Referer` only), which launches `geosync-run.php`
  detached with the same PHP (`cli.phpcli_path`, else the one found). After a
  change it clears the saved facets of every site using this theme folder and
  recounts them by requesting the facets-only search anonymously from
  `--base-url` (default `http://localhost`). With `--reindex` it runs
  `Omeka\Job\IndexFulltextSearch` as a real job record (visible in Admin >
  Jobs). `Cdash\BackgroundRun` reports through a JSON state file and an
  `flock` in `sys_get_temp_dir()`; **the lock, not the pid, says a run is
  active** (pids are reused). The page refreshes every 5 s during a run.
  It is not an Omeka job itself (`perform-job.php` loads only Omeka's and
  modules' classes). Over the web `geosync-run.php` answers 404; by hand:
  `php geosync-run.php --omeka=/var/www/html/omeka-s [--reindex]`.
- **`_require-admin.php` turns `display_errors` off**: errors in the admin
  tools go to the server log, never the page.
- **GeoAudit** resolves the folder template by label, links to admin pages
  relatively, escapes titles, and counts distinct Places for "more than one
  Place". It reads the database only (12 s on production). **Do not count the
  stored files in it**: over production's Azure Files (`cifs`) mount even `ls`
  listed nothing of one ~140,000-file folder in 60 s. The page says to check
  with Azure Storage Explorer instead.
