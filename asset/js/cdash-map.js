/**
 * The CDASH map.
 *
 * Builds the Leaflet map once per session and keeps it alive for the life of
 * the page: navigation swaps only the browse pane, so nothing here is ever torn
 * down and rebuilt. Responsibilities, in order:
 *
 *   - read map state from the URL hash and write it back as the map moves
 *   - build every layer from the registry via cdash-layer-factory.js
 *   - fetch the marker feed once and cluster it
 *   - turn a marker click into an htmx swap of the browse pane
 *   - keep the featured marker in step with whatever the browse pane shows
 *
 * Everything the server has to supply comes from the JSON island rendered by
 * view/cdash/cdash-map-5.phtml; see CDASH_CONFIG below. This file was inline in
 * that template until it reached 480 lines, which meant it could not be linted,
 * could not be cached, and had to be checked by extracting rendered output and
 * counting delimiters. A real marker-click bug survived two review passes that
 * way.
 *
 * Loaded with defer from layout.phtml, after Leaflet, its plugins and
 * cdash-layer-factory.js, all of which this calls into.
 */

function isIE() {
  ua = navigator.userAgent;
  /* MSIE used to detect old browsers and Trident used to newer ones*/
  var is_ie = ua.indexOf("MSIE ") > -1 || ua.indexOf("Trident/") > -1;
  
  return is_ie; 
}
/* Create an alert to show if the browser is IE or not */
if (isIE()){
    alert('CDASH Map will not display in Internet Explorer (latest update in 2013).  Please use a modern browser.');
}else{
    //alert('It is NOT InternetExplorer');
}

// Provides contnt for the CDASH Split map  form. 
$(document).ready(function(){

// Everything PHP has to supply arrives through one JSON island rendered by
// view/cdash/cdash-map-5.phtml: layer definitions, the site URL, asset paths
// for the marker icons, and the marker feed endpoint. Nothing else in this file
// depends on the server.
const CDASH_CONFIG = JSON.parse(
  document.getElementById('cdash-map-config').textContent
);

// Layer definitions live in view/cdash/layer-registry.php -- one entry per layer,
// shared with the overlay and basemap menus so the two can never drift apart.
// asset/js/cdash-layer-factory.js turns each descriptor into a Leaflet layer.
const CDASH_LAYERS = CDASH_CONFIG.layers;

// Marker links are built from whichever site is actually rendering, rather than
// a hardcoded "/s/cdash". 4.1.1 hardcoded the slug, so renaming a site silently
// pointed its markers at a different site.
const CDASH_SITE_URL = CDASH_CONFIG.siteUrl;

// The marker cluster is the one layer the factory cannot build by itself: its
// contents arrive asynchronously from places-geojson.php, so it is constructed
// here and handed to the factory below as a prebuilt layer.
  // Two cluster groups, so a cluster never mixes Places a search matched with
  // ones it did not (see "The map follows the search"): lit markers cluster
  // in litMarkers, dimmed ones in dimMarkers, which draws its clusters and
  // markers in the 'cdashDimmed' pane beneath the lit ones. With no search,
  // dimMarkers is empty. One layer, allMarkers, holds both, so the overlay
  // menu's "All CDASH locations" and the hash's allMarkers key toggle both.
  function makeClusterGroup(dim) {
    return L.markerClusterGroup({
      showCoverageOnHover: false,
      clusterPane: dim ? 'cdashDimmed' : L.Marker.prototype.options.pane,
      maxClusterRadius: function (mapZoom) {
        return mapZoom > 17 ? 18 : 32;
      },
      iconCreateFunction: function (cluster) {
        var count = cluster.getChildCount();
        var medium = count >= 3;
        // Dimmed clusters are smaller as well as faded, like their markers.
        var size = dim ? (medium ? 30 : 26) : (medium ? 40 : 35);
        return new L.DivIcon({
          html: '<div><span>' + count + '</span></div>',
          className: 'marker-cluster marker-cluster-' + (medium ? 'medium' : 'small') + (dim ? ' cdash-cluster-dim' : ''),
          iconSize: new L.Point(size, size)
        });
      }
    });
  }
  let litMarkers = makeClusterGroup(false);
  let dimMarkers = makeClusterGroup(true);
  let allMarkers = L.layerGroup([litMarkers, dimMarkers]);
    queryMarkers(litMarkers);

// Every other layer is built from the registry.
  let overlayMaps = cdashBuildLayers(CDASH_LAYERS, { allMarkers: allMarkers });

  

// ===========================================================================
// Map state lives in the URL hash:  #zoom/lat/lng/layerKey,layerKey
//
// 4.1.1 kept zoom, centre and layer checkboxes in sessionStorage, but only
// because every click reloaded the document and the map had to be reassembled
// to look like the one just destroyed. Nothing is destroyed now, so that
// storage has no job left -- and putting the state in the URL instead buys
// something sessionStorage never could: a map view you can bookmark, share or
// send to a colleague. "Here is this block in 1947" becomes a link.
//
// Read once, on load. Written continuously thereafter.
//
// Deliberately NOT re-read on Back/Forward: after a history restore the
// featured-marker logic already pans to whatever item was restored, and
// applying an older hash on top of that would mean two things fighting over
// where the map should sit. The restore pans to the item, the resulting
// moveend rewrites the hash, and the URL stays truthful.
// ===========================================================================

const CDASH_DEFAULT_CENTER = [42.377, -71.11];   // Full Cambridge
const CDASH_DEFAULT_ZOOM   = 13.45;

// Only keys the registry actually defines may come out of a hash. A pasted or
// hand-edited URL is untrusted input; an unknown key would otherwise reach
// overlayMaps[key] as undefined and throw inside Leaflet.
const CDASH_LAYER_KEYS  = CDASH_LAYERS.map(function (d) { return d.key; });
const CDASH_BASEMAP_KEYS = CDASH_LAYERS
      .filter(function (d) { return d.group === 'basemap'; })
      .map(function (d) { return d.key; });

function cdashDefaultLayerKeys() {
  return CDASH_LAYERS
    .filter(function (d) { return d.defaultOn; })
    .map(function (d) { return d.key; });
}

function parseMapHash() {
  var raw = window.location.hash.replace(/^#/, '');
  if (!raw) return null;

  var parts = raw.split('/');
  if (parts.length < 3) return null;

  var zoom = parseFloat(parts[0]);
  var lat  = parseFloat(parts[1]);
  var lng  = parseFloat(parts[2]);
  if (!isFinite(zoom) || !isFinite(lat) || !isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;

  // A missing fourth segment means "no opinion about layers" -> use defaults.
  // A present but empty one means "explicitly no layers" -> honour it.
  var layers;
  if (parts.length < 4) {
    layers = cdashDefaultLayerKeys();
  } else {
    layers = parts[3].split(',').filter(function (k) {
      return k && CDASH_LAYER_KEYS.indexOf(k) !== -1;
    });
  }

  return { zoom: zoom, center: [lat, lng], layers: layers };
}

var cdashInitialState = parseMapHash();
var mapCenter    = cdashInitialState ? cdashInitialState.center : CDASH_DEFAULT_CENTER;
var mapZoom      = cdashInitialState ? cdashInitialState.zoom   : CDASH_DEFAULT_ZOOM;
var initialLayers = cdashInitialState ? cdashInitialState.layers : cdashDefaultLayerKeys();

const mapDiv = document.getElementById("drawmap");
// trackResize:false because Leaflet's own window-resize handler calls
// invalidateSize directly, bypassing the COLLAPSED_MAP_FLOOR_PX guard below --
// a window resize while the map pane was collapsed was the one remaining way
// to break camBase. Nothing is lost: the ResizeObserver below sees every
// window resize too, since the pane resizes with the window.
const map = L.map(mapDiv, { center: mapCenter, zoom: mapZoom, maxZoom: 19, trackResize: false });
// Beneath the marker pane (600), for the markers and clusters a search dimmed.
map.createPane('cdashDimmed').style.zIndex = 590;
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(map);

// Everything in this file lives inside a $(document).ready closure, so none of
// it is reachable from the browser console. Publishing the map and the state it
// was built from makes the console useful for diagnosis:
//
//     CDASH_MAP.getZoom()        what the map actually did
//     CDASH_MAP_INIT             what the hash asked for
//
// Read-only convenience; nothing here depends on these.
window.CDASH_MAP = map;
window.CDASH_MAP_INIT = {
  hash: window.location.hash,
  parsed: cdashInitialState,
  requestedZoom: mapZoom,
  requestedCenter: mapCenter,
};

/**
 * Keeps Leaflet's idea of the map size in step with the pane.
 *
 * The floor is not an optimisation. Below it the pane is collapsed -- to 0, or
 * mid-drag on its way there -- and telling Leaflet the map is that small is
 * what breaks the camBase basemap: the one esriVector layer in the registry,
 * and so the only one rendering through a WebGL canvas. An open pane never
 * sits below it, because SNAP_PX in cdash-layout.js is larger.
 *
 * maplibre sizes its drawing buffer as floor(pixelRatio * width), where that
 * ratio is clamped against a cached _maxCanvasSize. Resizing into the
 * collapsed sliver makes its painter report overLimit, and maplibre then
 * *overwrites* that cache from the starved context:
 *
 *     this._maxCanvasSize = [gl.drawingBufferWidth, gl.drawingBufferHeight];
 *
 * which pins the cap at roughly [0.6, 0.9]. Every later resize then clamps the
 * ratio to ~0.001 and floors the buffer to 0x0, so the layer draws nothing
 * while its CSS box, its transform and its GL context all still look correct.
 * Nothing recovers it -- not setPixelRatio, not resize, not triggerRepaint;
 * only removing and re-adding the layer, which rebuilds the painter. That line
 * is still in maplibre's current main, so a vendor upgrade would not help.
 *
 * Leaflet caches _size and re-reads it only when invalidateSize sets
 * _sizeChanged, so skipping the call keeps the last good size rather than
 * deferring the problem. Both axes are guarded because the tall-case layout
 * collapses the pane by height rather than width.
 *
 * This is prevention, not recovery: a poisoned canvas still needs a reload.
 * The collapse redesign kept it rather than detect-and-rebuild -- a pane that
 * collapses to 0 needs it more, not less, so do not delete it.
 */
const COLLAPSED_MAP_FLOOR_PX = 50;

const resizeObserver = new ResizeObserver(() => {
  if (mapDiv.clientWidth < COLLAPSED_MAP_FLOOR_PX ||
      mapDiv.clientHeight < COLLAPSED_MAP_FLOOR_PX) {
    return;
  }
  map.invalidateSize();
});
resizeObserver.observe(mapDiv);

/**
 * The map on paper: a still copy, not the map itself.
 *
 * A Place prints a band on page 1: its facts on the left, the map on the
 * right (show.phtml renders the band, print-only, with the right half empty).
 * A Document prints no map. The map has to sit inside #content to land in
 * that band, and the live map cannot be moved there: reparenting #drawmap
 * resizes it, which is the camBase hazard described above, and Leaflet could
 * not lay out new tiles in the time a print dialog allows anyway. So
 * beforeprint puts a deep copy of the map's DOM -- tiles, overlays, markers
 * and the featured circle, all positioned by inline styles -- scaled to fit,
 * into the band's empty half, and afterprint takes it away. The live map is
 * never touched; print.scss keeps hiding its pane.
 *
 * camBase does not survive the copy, and is not meant to: a cloned canvas is
 * blank, and copying a WebGL canvas's pixels gives blank too, since maplibre
 * does not preserve its drawing buffer. MassGIS, the ground layer, is loaded
 * underneath it and prints in its place. Other canvases (2D) are copied.
 *
 * Printed as it is shown: the visitor's own extent, at most the band's map
 * half, 3.9in by 3in (.cdash-print-place in print.scss). Never scaled up: a
 * small pane prints small rather than blurred.
 */
const PRINT_MAP_MAX_W_PX = 374;   // 3.9in at 96 CSS px per inch
const PRINT_MAP_MAX_H_PX = 288;   // 3in

/**
 * A Document's page images on paper: equal slots, small ones sharing.
 *
 * Every printed page gives a page image the same slot, PRINT_SLOT_H_IN tall:
 * page 1 spends the head of the page on its two-column head (CDASH Place
 * and Folder, then Survey Area), and every later
 * page leaves that same space blank, so a letter-sized scan prints at one
 * size throughout. Images that are short at full width -- a landscape photo,
 * a clipping -- stack on one page while they fit.
 *
 * CSS cannot pack like that, so this decides where each page starts and
 * marks it, from each image's natural aspect ratio, and print.scss turns the
 * mark into a page break plus the blank head. An image not yet loaded has no
 * natural size and gets a page to itself.
 *
 * The slot also shrinks by a line for each further line the printed header
 * wraps to, since every page repeats it -- see printHeaderLines().
 *
 * Mirrors print.scss: $content-w, $header-h and $slot-h. Change them
 * together.
 */
const PRINT_SLOT_W_IN = 7.5;
const PRINT_SLOT_H_IN = 8.75;          // with a one-line header
const PRINT_HEADER_LINE_IN = 0.2;

/**
 * How many lines the printed header will take: the title wraps by word in
 * the left half, less its 0.15in padding, and the URL by character in the
 * right half (#print-header in print.scss). The print layout cannot be
 * measured before it exists, so this measures the text with a canvas in the
 * same font instead, and widens each measurement by 5%. Overestimating costs
 * a sliver of each page image; underestimating would push a full-height
 * image off its page.
 */
const PRINT_TITLE_COL_PX = (PRINT_SLOT_W_IN * 0.5 - 0.15) * 96;
const PRINT_URL_COL_PX = PRINT_SLOT_W_IN * 0.5 * 96;

function countLines(ctx, pieces, separator, widthPx) {
  let lines = 1;
  let line = '';
  pieces.forEach(function (piece) {
    const candidate = line ? line + separator + piece : piece;
    if (line && ctx.measureText(candidate).width * 1.05 > widthPx) {
      lines++;
      line = piece;
    } else {
      line = candidate;
    }
  });
  return lines;
}

function printHeaderLines(content) {
  const title = content.querySelector('#print-header .cdash-print-title');
  const url = content.querySelector('#print-header .cdash-print-url');
  if (!title || !url) return 1;
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = 'bold 11pt Arial, Helvetica, sans-serif';
  const titleLines = countLines(ctx, title.textContent.trim().split(/\s+/), ' ', PRINT_TITLE_COL_PX);
  ctx.font = '11pt Arial, Helvetica, sans-serif';
  const urlLines = countLines(ctx, Array.from(url.textContent.trim()), '', PRINT_URL_COL_PX);
  return Math.max(titleLines, urlLines);
}

function paginatePageImages(content, slotH) {
  let used = slotH;   // so the first image never starts a sheet
  let first = true;
  content.querySelectorAll('.media-embeds .media-render').forEach(function (render) {
    const img = render.querySelector('img');
    const h = (img && img.naturalWidth)
      ? Math.min(slotH, PRINT_SLOT_W_IN * img.naturalHeight / img.naturalWidth)
      : slotH;
    if (first) {
      used = h;
      first = false;
    } else if (used + h <= slotH) {
      used += h;
    } else {
      render.classList.add('cdash-print-sheet-start');
      used = h;
    }
  });
}

let printMapEl = null;

function cleanUpPrint() {
  if (printMapEl) {
    printMapEl.remove();
    printMapEl = null;
  }
  document.querySelectorAll('.cdash-print-sheet-start').forEach(function (el) {
    el.classList.remove('cdash-print-sheet-start');
  });
  const content = document.getElementById('content');
  if (content) content.style.removeProperty('--cdash-header-lines');
}

window.addEventListener('beforeprint', function () {
  cleanUpPrint();

  // #content's data-cdash-page, not <body>'s class -- see CLAUDE.md.
  const content = document.getElementById('content');
  if (!content || !content.matches('[data-cdash-page~="item"][data-cdash-page~="show"]')) return;

  // print.scss reads the line count to size the images; this uses it to
  // decide which share a page. The two must agree.
  const headerLines = printHeaderLines(content);
  content.style.setProperty('--cdash-header-lines', headerLines);
  paginatePageImages(content, PRINT_SLOT_H_IN - (headerLines - 1) * PRINT_HEADER_LINE_IN);

  // Only a Place has a band to put the map in.
  const slot = content.querySelector('.cdash-print-place-map');
  if (!slot) return;

  // A collapsed map pane prints no map rather than a sliver.
  const w = mapDiv.clientWidth;
  const h = mapDiv.clientHeight;
  if (w < COLLAPSED_MAP_FLOOR_PX || h < COLLAPSED_MAP_FLOOR_PX) return;

  const scale = Math.min(1, PRINT_MAP_MAX_W_PX / w, PRINT_MAP_MAX_H_PX / h);

  const copy = mapDiv.cloneNode(true);
  copy.removeAttribute('id');
  copy.classList.add('cdash-print-map-copy');
  copy.style.width = w + 'px';
  copy.style.height = h + 'px';
  copy.style.transform = 'scale(' + scale + ')';

  const liveCanvases = mapDiv.querySelectorAll('canvas');
  const copyCanvases = copy.querySelectorAll('canvas');
  liveCanvases.forEach(function (canvas, i) {
    if (canvas.classList.contains('maplibregl-canvas')) return;
    try {
      copyCanvases[i].getContext('2d').drawImage(canvas, 0, 0);
    } catch (err) {
      // Left blank; the layers beneath still print.
    }
  });

  printMapEl = document.createElement('div');
  printMapEl.className = 'cdash-print-map';
  printMapEl.style.width = Math.round(w * scale) + 'px';
  printMapEl.style.height = Math.round(h * scale) + 'px';
  printMapEl.appendChild(copy);
  slot.appendChild(printMapEl);
});

window.addEventListener('afterprint', cleanUpPrint);

// Always-on ground layer, pinned beneath everything else. Not a hash token --
// it is never switchable, so there is nothing to record.
map.addLayer(overlayMaps.massGIS);
overlayMaps.massGIS.setZIndex(0);

let $layerPickers = $("#overlay-menu :checkbox, #basemap-menu :radio");

function activeLayerKeys() {
  var keys = [];
  $layerPickers.each(function () {
    if (this.checked) keys.push(this.id);
  });
  return keys;
}

/**
 * Drives both the controls and the map from a list of keys.
 *
 * Leaflet's addLayer/removeLayer are idempotent, so this can be applied
 * wholesale without diffing against the previous state the way 4.1.1 did --
 * which is also what makes basemap switching fall out for free: the browser
 * unchecks the sibling radio, and the now-unchecked layer gets removed on the
 * same pass that adds the newly checked one.
 */
function applyLayerState(keys) {
  // Guard against a hand-edited URL naming two basemaps. The radios can only
  // represent one, so honour the first and drop the rest -- otherwise the map
  // would show two while the controls showed one.
  var seenBasemap = false;
  var wanted = keys.filter(function (k) {
    if (CDASH_BASEMAP_KEYS.indexOf(k) === -1) return true;
    if (seenBasemap) return false;
    seenBasemap = true;
    return true;
  });

  $layerPickers.each(function () {
    var on = wanted.indexOf(this.id) !== -1;
    this.checked = on;

    var layer = overlayMaps[this.id];
    if (!layer) return;
    if (on) {
      map.addLayer(layer);
    } else {
      map.removeLayer(layer);
    }
  });
}

function writeMapHash() {
  var c = map.getCenter();
  var hash = '#' + map.getZoom().toFixed(2)
           + '/' + c.lat.toFixed(5)
           + '/' + c.lng.toFixed(5)
           + '/' + activeLayerKeys().join(',');

  // replaceState, not pushState: panning the map must not pile up history
  // entries. Back should step through items, not through every mouse drag.
  //
  // history.state is passed through untouched -- htmx keeps its restore
  // information there, and dropping it would break Back after a swap.
  history.replaceState(
    history.state,
    '',
    window.location.pathname + window.location.search + hash
  );
}

/**
 * Coalesces bursts of hash writes.
 *
 * Dragging the pane divider resizes #drawmap, the ResizeObserver calls
 * invalidateSize on every frame, and Leaflet fires moveend from every
 * invalidateSize where the size actually changed -- so a two-second drag would
 * otherwise issue well over a hundred replaceState calls. Safari and Firefox
 * both rate-limit the history API and start dropping or throwing at that
 * volume. Only the settled position is worth recording, so wait for the burst
 * to stop before writing once.
 */
var cdashHashTimer = null;
function scheduleMapHashWrite() {
  if (cdashHashTimer) clearTimeout(cdashHashTimer);
  cdashHashTimer = setTimeout(function () {
    cdashHashTimer = null;
    writeMapHash();
  }, 250);
}

applyLayerState(initialLayers);

$layerPickers.on("change", function () {
  applyLayerState(activeLayerKeys());
  writeMapHash();
});

// Keep the URL in step with the map. moveend also fires after a programmatic
// panTo, so the featured-marker pan updates the hash too, with no extra wiring.
// Debounced -- these arrive in bursts during a drag; see scheduleMapHashWrite.
map.on('moveend', scheduleMapHashWrite);
map.on('zoomend', scheduleMapHashWrite);

// htmx rewrites the URL on every swap, and it pushes the request path only --
// no fragment -- so the map hash would be dropped on each navigation. Put it
// back once htmx has finished writing history. Written immediately rather than
// debounced: this fires once per navigation, and leaving the URL fragment-less
// for even a moment means a copied link loses the map view.
document.body.addEventListener('htmx:pushedIntoHistory', writeMapHash);
document.body.addEventListener('htmx:replacedInHistory', writeMapHash);


// ---------------------------------------------------------------------------
// Find my location.
//
// The button is always on the map, GPS or not. Anything that stops it working
// is explained when it is tapped, not by hiding it: a browser with no
// geolocation, or a page that is not secure (geolocation is refused there),
// gets a message straight away; a refused permission or a GPS that is off
// surfaces as a locationerror, which gets one too.
//
// It used to be touch-only, because desktop positions come from Wi-Fi and are
// often hundreds of metres out. That is shown honestly rather than avoided:
// the accuracy circle is drawn at its true size, and centring fits the map to
// that circle, so a rough fix arrives as a large circle at a modest zoom, not
// a confident dot at survey zoom.
//
// One tap starts watching and centres on the first fix. The dot then follows
// the device but the map does not, so the user can browse around it. Tap again
// to re-centre; tap while already centred to stop -- the Google/Apple Maps
// idiom. Nothing is stored and there is no hash token; centring fires moveend,
// which writes the hash like any other move.
// ---------------------------------------------------------------------------
var CDASH_LOCATE_MAX_ZOOM = 18;

// Magnetic declination for Cambridge, east-positive: magnetic north is about
// 14 degrees west of true north here, and the basemaps are true-north, so a
// raw compass heading would point the cone at the wrong side of the street.
// One constant is enough for a single-city site.
var CDASH_MAGNETIC_DECLINATION = -14;

// A compass reading older than this is stale, and GPS course-over-ground may
// stand in for it -- see the heading fallback in locationfound.
var CDASH_COMPASS_STALE_MS = 2000;

// Fraction of the remaining angle closed per frame. Compass readings jitter by
// several degrees; easing toward them costs a little lag and buys a cone that
// does not twitch while the phone is held still.
var CDASH_HEADING_EASE = 0.25;

function cdashNormalizeDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

// Which way the page is rotated inside the device. Compass readings are
// relative to the device's own top edge, so without this the cone is 90 degrees
// out as soon as the phone is turned landscape.
function cdashScreenAngle() {
  if (window.screen && window.screen.orientation && typeof window.screen.orientation.angle === 'number') {
    return window.screen.orientation.angle;
  }
  return typeof window.orientation === 'number' ? window.orientation : 0;
}

// Whether location can work here at all. It no longer decides whether the
// button is shown, only what a tap does.
var cdashGeoAvailable = 'geolocation' in navigator && window.isSecureContext;

var LocateControl = L.Control.extend({
  options: { position: 'topleft' },

  onAdd: function (map) {
    var container = L.DomUtil.create('div', 'leaflet-bar cdash-locate');
    var button = L.DomUtil.create('button', 'cdash-locate-button', container);
    button.type = 'button';
    button.title = 'Show my location';
    button.setAttribute('aria-label', 'Show my location');
    button.setAttribute('aria-pressed', 'false');

    var message = L.DomUtil.create('div', 'cdash-locate-message', container);
    message.setAttribute('role', 'status');
    message.hidden = true;

    L.DomEvent.disableClickPropagation(container);

    // The dot is a divIcon rather than a circleMarker so the heading cone can
    // sit in the same element and be turned with a CSS transform: an SVG
    // circleMarker cannot be rotated, and re-drawing a wedge polygon on every
    // compass reading would mean recomputing geometry many times a second.
    //
    // The cone points up (north) at rotation 0, which is also the map's
    // orientation -- Leaflet never rotates the map, so a heading in degrees
    // is the rotation in degrees, with nothing to convert.
    var dot = L.marker([0, 0], {
      interactive: false,
      keyboard: false,
      zIndexOffset: 1000,
      icon: L.divIcon({
        className: 'cdash-locate-marker',
        iconSize: [80, 80],
        iconAnchor: [40, 40],
        html:
          '<div class="cdash-locate-cone" hidden>' +
            '<svg viewBox="0 0 100 100" aria-hidden="true">' +
              '<defs><radialGradient id="cdash-cone-fade">' +
                '<stop offset="0" stop-color="#1a73e8" stop-opacity="0.5"/>' +
                '<stop offset="1" stop-color="#1a73e8" stop-opacity="0"/>' +
              '</radialGradient></defs>' +
              // A 60-degree wedge from the centre, opening upward.
              '<path d="M50,50 L25,6.7 A50,50 0 0,1 75,6.7 Z" fill="url(#cdash-cone-fade)"/>' +
            '</svg>' +
          '</div>' +
          '<div class="cdash-locate-dot"></div>',
      }),
    });
    var accuracy = L.circle([0, 0], {
      radius: 0, weight: 1, color: '#1a73e8', fillColor: '#1a73e8', fillOpacity: 0.12,
      interactive: false,
    });
    var marks = L.layerGroup([accuracy, dot]);

    var active = false;     // watching the device position
    var following = false;  // map is centred on the latest fix
    var lastFix = null;
    var messageTimer = null;

    var headingDeg = null;    // what the cone is showing
    var targetHeading = null; // what the sensor last said
    var headingFrame = null;
    var compassEvent = null;  // the event actually subscribed to, if any
    var lastCompassAt = 0;

    function setState() {
      L.DomUtil[active ? 'addClass' : 'removeClass'](button, 'is-active');
      L.DomUtil[following ? 'addClass' : 'removeClass'](button, 'is-following');
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    function showMessage(text) {
      message.textContent = text;
      message.hidden = false;
      clearTimeout(messageTimer);
      messageTimer = setTimeout(function () { message.hidden = true; }, 6000);
    }

    // ---- Heading cone ----

    // The icon's elements exist only while the marker is on the map, so they
    // are looked up per paint rather than held.
    function coneElement() {
      var el = dot.getElement();
      return el ? el.querySelector('.cdash-locate-cone') : null;
    }

    function paintHeading() {
      var cone = coneElement();
      if (!cone || headingDeg === null) return;
      cone.style.transform = 'rotate(' + headingDeg.toFixed(1) + 'deg)';
      cone.hidden = false;
    }

    // Eases toward the newest reading, the short way round, so crossing north
    // does not spin the cone the long way. Repaints at most once a frame.
    function stepHeading() {
      headingFrame = null;
      if (targetHeading === null) return;

      if (headingDeg === null) {
        headingDeg = targetHeading;
      } else {
        var diff = ((targetHeading - headingDeg + 540) % 360) - 180;
        headingDeg = cdashNormalizeDeg(headingDeg + diff * CDASH_HEADING_EASE);
        if (Math.abs(diff) > 0.5) headingFrame = requestAnimationFrame(stepHeading);
      }
      paintHeading();
    }

    function setHeading(deg) {
      if (typeof deg !== 'number' || isNaN(deg)) return;
      targetHeading = cdashNormalizeDeg(deg);
      if (headingFrame === null) headingFrame = requestAnimationFrame(stepHeading);
    }

    function onOrientation(e) {
      var deg = null;
      if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading)) {
        // iOS: already a clockwise heading from magnetic north.
        deg = e.webkitCompassHeading;
      } else if (e.absolute === true && typeof e.alpha === 'number') {
        // Everyone else: alpha runs anticlockwise from north. A reading that
        // is not absolute is relative to wherever the device happened to be
        // when it started, which is not a compass at all -- so it is ignored.
        deg = 360 - e.alpha;
      }
      if (deg === null) return;

      lastCompassAt = Date.now();
      setHeading(deg + cdashScreenAngle() + CDASH_MAGNETIC_DECLINATION);
    }

    function listenForOrientation() {
      if (compassEvent) return;
      compassEvent = 'ondeviceorientationabsolute' in window
        ? 'deviceorientationabsolute'
        : 'deviceorientation';
      window.addEventListener(compassEvent, onOrientation);
    }

    // iOS requires permission, and only grants it when asked during a user
    // gesture -- hence this being called first thing in the tap handler,
    // before map.locate. A refusal is not worth a message: the dot still
    // works, and only the cone is missing.
    function startCompass() {
      var request = window.DeviceOrientationEvent && window.DeviceOrientationEvent.requestPermission;
      if (typeof request === 'function') {
        request.call(window.DeviceOrientationEvent).then(function (state) {
          if (state === 'granted') listenForOrientation();
        }).catch(function () {});
        return;
      }
      listenForOrientation();
    }

    function stopCompass() {
      if (compassEvent) {
        window.removeEventListener(compassEvent, onOrientation);
        compassEvent = null;
      }
      if (headingFrame !== null) {
        cancelAnimationFrame(headingFrame);
        headingFrame = null;
      }
      headingDeg = null;
      targetHeading = null;
      lastCompassAt = 0;
      var cone = coneElement();
      if (cone) cone.hidden = true;
    }

    function centre() {
      if (!lastFix) return;
      // Fit the accuracy circle, but never closer than the cap: a precise
      // fix should not dive to maxZoom.
      var zoom = Math.min(CDASH_LOCATE_MAX_ZOOM, map.getBoundsZoom(lastFix.bounds));
      following = true;
      map.setView(lastFix.latlng, zoom);
      setState();
    }

    function start() {
      active = true;
      following = false;
      lastFix = null;
      setState();
      // Before map.locate, so iOS still counts it as part of the tap.
      startCompass();
      map.locate({ watch: true, setView: false, enableHighAccuracy: true });
    }

    function stop() {
      map.stopLocate();
      stopCompass();
      map.removeLayer(marks);
      active = false;
      following = false;
      lastFix = null;
      setState();
    }

    L.DomEvent.on(button, 'click', function () {
      message.hidden = true;
      if (!cdashGeoAvailable) {
        showMessage('Your location is not available in this browser.');
        return;
      }
      if (!active) start();
      else if (!following) centre();
      else stop();
    });

    L.DomEvent.on(message, 'click', function () { message.hidden = true; });

    map.on('locationfound', function (e) {
      if (!active) return;
      var first = !lastFix;
      lastFix = e;
      dot.setLatLng(e.latlng);
      accuracy.setLatLng(e.latlng).setRadius(e.accuracy);
      if (!map.hasLayer(marks)) map.addLayer(marks);

      // With no compass -- or none reporting lately -- course over ground is
      // the next best thing, but only while actually moving: standing still,
      // GPS heading is noise. Leaflet copies the numeric coords onto the
      // event, so heading and speed arrive here without extra wiring.
      if (Date.now() - lastCompassAt > CDASH_COMPASS_STALE_MS
          && typeof e.speed === 'number' && e.speed > 1) {
        setHeading(e.heading);
      }

      // The icon element only exists once the marker has been added, so the
      // first paint has to come after that.
      paintHeading();
      if (first) centre();
    });

    map.on('locationerror', function (e) {
      stop();
      // e.code follows GeolocationPositionError: 1 denied, 2 unavailable,
      // 3 timeout.
      if (e.code === 1) {
        showMessage('Location access is blocked for this site.');
      } else {
        showMessage('Your location is not available. Check that location services are on.');
      }
    });

    // The user moving the map themselves ends "following", so the next tap
    // re-centres instead of stopping.
    map.on('dragstart', function () {
      if (following) {
        following = false;
        setState();
      }
    });

    // Permission revoked from the browser's settings mid-session stops the
    // tracking. The button stays: a tap then says access is blocked, via
    // locationerror. Not every browser supports querying geolocation, so
    // failure here changes nothing.
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: 'geolocation' }).then(function (status) {
        status.addEventListener('change', function () {
          if (status.state === 'denied' && active) stop();
        });
      }).catch(function () {});
    }

    return container;
  },
});

map.addControl(new LocateControl());


// ---------------------------------------------------------------------------
// Featured marker: the red dot for whatever the browse pane is showing.
//
// The Mapping module writes coordinates into the item's HTML as a
// .mapping-marker-popup-content div. In 4.1.1 this ran once, at page load,
// because every marker click reloaded the document. The browse pane is now
// swapped in place, so there is no reload to hang it on -- this is a function
// called both on first load and after every swap.
// ---------------------------------------------------------------------------

  var featuredIcon = L.icon({
          iconUrl:  CDASH_CONFIG.icons.featured,
           iconSize: [22,22],
           iconAnchor: [11,11]
        });

  let featuredMarkers = new L.FeatureGroup();
  map.addLayer(featuredMarkers);

  // True until the first pass over the browse pane completes. It separates
  // "this page was just opened" from "the visitor navigated here", which is
  // the difference between honouring a shared hash and leaving the map alone.
  var cdashFirstRefresh = true;

function updateFeaturedMarker() {
  var $popups = $('#content .mapping-marker-popup-content');

  if ($popups.length === 0) {
    // A site page, or an item with no location. Leave the previous marker
    // alone. 4.1.1 needed mkrLat/mkrLon in sessionStorage to rebuild it after
    // the reload wiped the map; nothing wipes it now, so the marker simply
    // stays where it is and those two keys are gone.
    console.log("No coordinates in this page. Keeping the previous featured marker.");
    return;
  }

  featuredMarkers.clearLayers();
  var markerCenter = null;

  $popups.each(function() {
      var popup = $(this).clone().show();
      var lat = popup.data('marker-lat');
      var lng = popup.data('marker-lng');
      markerCenter = [lat, lng];

      var featuredMarker = new L.Marker(new L.LatLng(lat, lng));
      featuredMarker.bindPopup(popup[0]);
      featuredMarker.setIcon(featuredIcon);
      featuredMarker.setZIndexOffset(2000);
      featuredMarkers.addLayer(featuredMarker);
  });

  // Whether to MOVE the map is a separate question from where to draw the
  // marker, and the answer used to be "always", which quietly made the URL
  // hash useless. The hash is written from moveend, so a pan on every
  // navigation meant the URL recorded where the ITEM was and never where the
  // visitor had put the map -- and a shared link could not even reproduce its
  // own framing, since the hash was applied on load and then panned away from.
  //
  // Three cases now:
  if (markerCenter) {
    if (cdashFirstRefresh && cdashInitialState) {
      // A view was shared with us. It wins: honour the hash exactly, and let
      // the marker sit wherever in that frame the item happens to fall. A bare
      // item URL has no hash, so cdashInitialState is null and the next test
      // centres on the item as before.
    } else if (!map.getBounds().contains(L.latLng(markerCenter))) {
      // Off-screen: staying put would leave the marker somewhere unseen, with
      // nothing to say where. Note the bounds are the map PANE's, so a narrow
      // or nearly-collapsed pane counts less as visible -- which is the right
      // answer anyway, since little of it can be seen.
      //
      // 4.1.1 called panTo(center, mapZoom). panTo's second argument is an
      // options object, not a zoom level, so the zoom was never actually
      // applied -- panning at the current zoom is what it always did.
      map.panTo(markerCenter);
    }
    // Otherwise the marker is already in view: leave the map alone, which is
    // what keeps the visitor's extent in the URL.
  }

  featuredMarkers.bringToFront();
}

// A DOM fixup used to run here too: the media-embeds block wrapped every page
// thumbnail in a link to the original TIF, and this stripped the href after
// each swap. The block template does not render the anchor at all now -- see
// view/common/resource-page-block-layout/media-embeds.phtml -- so there is
// nothing left to strip, and a fixup that quietly does nothing is worse than
// no fixup at all.
function refreshFromBrowsePane() {
  updateFeaturedMarker();
  followSearch();
  // Cleared here rather than inside updateFeaturedMarker, which returns early
  // on a page with no coordinates. Left to that function, a first load on a
  // site page would leave the flag standing and the next item visited would be
  // mistaken for a fresh arrival.
  cdashFirstRefresh = false;
}

// The first pass over the browse pane is made further down, after the search
// filter's state is declared -- see the end of "The map follows the search".

// A forward navigation -- marker click, boosted link, search -- fires afterSwap.
document.body.addEventListener('htmx:afterSwap', function (evt) {
  refreshFromBrowsePane();
});

// Back/Forward does NOT. htmx restores from its own history cache and fires
// historyRestore instead, so the comment that used to sit above afterSwap
// claiming it "catches all of them" was wrong: the featured marker stayed on
// whatever item was showing before the restore.
document.body.addEventListener('htmx:historyRestore', function (evt) {
  refreshFromBrowsePane();
});


// The marker feed: asset/php/places-geojson.php, a GeoJSON FeatureCollection
// of every public Place in this site's item pool. Fetched once per session --
// the map is never rebuilt, so neither is this. The feed is public and its
// format a contract; see the header of places-geojson.php.
//
// Every Place marker, by item ID. Built once, with the markers; phase 3 of the
// geography plan (the map following search results) dims and restores markers
// through it rather than searching the cluster group.
var cdashMarkersById = new Map();

function queryMarkers(markerGroup) {
  var url = new URL(CDASH_CONFIG.markersUrl, window.location.href);
  url.searchParams.set('site', CDASH_CONFIG.siteSlug);
  fetch(url, { headers: { Accept: 'application/geo+json' } })
    .then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    })
    .then(function (collection) {
      pushMarkers(collection, markerGroup);
    })
    .catch(function (err) {
      console.error('CDASH: the Place markers could not be loaded from ' + url + ': ' + err.message);
    });
}


var sepiaBalloon = L.icon({
  iconUrl: CDASH_CONFIG.icons.marker,
   iconSize: [30,30],
   iconAnchor: [14,26]
});

var sepiaBalloon_halo_y = L.icon({
  iconUrl: CDASH_CONFIG.icons.markerHighlight,
   iconSize: [28,28],
   iconAnchor: [14,26]
});

// The same at about 60%, for Places a search did not match.
var sepiaBalloonDim = L.icon({
  iconUrl: CDASH_CONFIG.icons.marker,
  iconSize: [18, 18],
  iconAnchor: [8, 16]
});

var sepiaBalloon_halo_yDim = L.icon({
  iconUrl: CDASH_CONFIG.icons.markerHighlight,
  iconSize: [17, 17],
  iconAnchor: [8, 16]
});


// One marker per feature, through L.geoJSON so the coordinate order is
// GeoJSON's own concern ([lng, lat]) and not re-implemented here.
//
// marker.id and marker.item_url are what onMarkerClick and the rest of this
// file read. item_url is built from CDASH_SITE_URL, as before, rather than the
// feed's absolute `url`: the site's own URL is right even behind a proxy that
// the feed's Host-derived one might not see through.
function pushMarkers(collection, markerGroup) {
  var markers = L.geoJSON(collection, {
    pointToLayer: function (feature, latlng) {
      var props = feature.properties || {};
      var halo = props.placetype !== 'Address';
      var marker = L.marker(latlng, {
        title: props.title,
        icon: halo ? sepiaBalloon_halo_y : sepiaBalloon
      });
      marker.cdashIcon = marker.options.icon;
      marker.cdashIconDim = halo ? sepiaBalloon_halo_yDim : sepiaBalloonDim;
      marker.cdashDimmed = false;
      marker.id = String(feature.id);
      marker.item_url = CDASH_SITE_URL + '/item/' + feature.id;
      marker.title = props.title;
      marker.on('click', onMarkerClick);
      cdashMarkersById.set(marker.id, marker);
      return marker;
    }
  }).getLayers();

  markerGroup.addLayers(markers);
  cdashMarkersLoaded = true;
  // A search may have been shown -- or restored from sessionStorage -- before
  // the markers arrived; it can only be drawn now.
  applySearchFilter(cdashPendingFit);
  cdashPendingFit = false;
}


// ---------------------------------------------------------------------------
// The map follows the search.
//
// A search results page carries the IDs of the Places it lights -- matching
// Places and the Places of matching Documents, resolved on the server -- in
// <script type="application/json" id="cdash-search-map"> (view/search/
// search.phtml). On every swap and Back/Forward that brings one, those Places
// stay bright and the rest are dimmed, clusters included. A
// control says how many match and offers "Show all".
//
// The dimming outlasts the results page: opening an item, a site page, even a
// reload keeps it (it is in sessionStorage), until the visitor presses "Show
// all" or runs a search that narrows nothing (the island's browse flag).
//
// When a new search arrives (Apply, the banner box, Back/Forward to another
// search), the map fits to all its Places with a margin of about a tenth of
// the map on each side (fitToPlaces()). A shared hash on first load wins; the
// same search again -- another page, a re-sort, Back from an item -- never
// moves the map (setSearchFilter() compares keys).
// ---------------------------------------------------------------------------
var SEARCH_FILTER_KEY = 'cdash.mapSearch';
var DIMMED_OPACITY = 0.5;   // the dimmed-cluster opacity in _map-controls.scss matches
var cdashMarkersLoaded = false;
var cdashPendingFit = false;
var cdashSearchFilter = readSearchFilter();   // { places, url, total } or null
var cdashSearchControl = null;

function readSearchFilter() {
  try {
    var v = JSON.parse(sessionStorage.getItem(SEARCH_FILTER_KEY));
    return v && Array.isArray(v.places) ? v : null;
  } catch (err) {
    return null;
  }
}

function setSearchFilter(filter, wantFit) {
  // The same search is the same key (the query without paging or sorting);
  // a filter saved before keys existed has only its URL.
  var same = filter && cdashSearchFilter && (filter.key
    ? filter.key === cdashSearchFilter.key
    : filter.url === cdashSearchFilter.url);
  cdashSearchFilter = filter;
  try {
    if (filter) {
      sessionStorage.setItem(SEARCH_FILTER_KEY, JSON.stringify(filter));
    } else {
      sessionStorage.removeItem(SEARCH_FILTER_KEY);
    }
  } catch (err) {
    // The dimming just will not survive a reload.
  }
  // For cdash-layout.js ("A Place or Folder through the active search"): a
  // Place or Folder page narrowed by this search shows everything again when
  // "Show all" ends it.
  document.dispatchEvent(new CustomEvent('cdash:mapSearchChanged', { detail: { filter: filter } }));
  // The same search again (Back to it, a re-sort, another page of it) needs
  // no re-framing; a new one may.
  wantFit = wantFit && !same;
  if (cdashMarkersLoaded) {
    applySearchFilter(wantFit);
  } else {
    cdashPendingFit = cdashPendingFit || wantFit;
  }
}

// The Places this search lights, of those with a marker. A Place with none
// (unlocated, private) lights nothing.
function litPlaces() {
  if (!cdashSearchFilter) return null;
  var lit = new Set();
  cdashSearchFilter.places.forEach(function (id) {
    id = String(id);
    if (cdashMarkersById.has(id)) lit.add(id);
  });
  return lit;
}

function applySearchFilter(wantFit) {
  var lit = litPlaces();
  var litList = [];
  var dimList = [];
  var changed = false;
  cdashMarkersById.forEach(function (marker, id) {
    var dim = !!lit && !lit.has(id);
    (dim ? dimList : litList).push(marker);
    if (dim !== marker.cdashDimmed) changed = true;
  });
  // Both groups are emptied and refilled, rather than only the markers that
  // changed being moved: MarkerClusterGroup.removeLayers() throws ("reading
  // 'getLatLng'") when a batch empties nested clusters, as a new search
  // often does. clearLayers() has no such path, and addLayers() is fast:
  // 20,000 synthetic markers re-cluster in ~90 ms. The icon, opacity and pane
  // are set while the markers are out of both groups, so each group lays its
  // clusters out with the size the marker will have.
  if (changed) {
    litMarkers.clearLayers();
    dimMarkers.clearLayers();
    dimList.forEach(function (marker) { styleMarker(marker, true); });
    litList.forEach(function (marker) { styleMarker(marker, false); });
    litMarkers.addLayers(litList);
    dimMarkers.addLayers(dimList);
  }
  updateSearchControl(lit);
  if (wantFit && lit && lit.size) fitToPlaces(lit);
}

function styleMarker(marker, dim) {
  if (marker.cdashDimmed === dim) return;
  marker.cdashDimmed = dim;
  marker.options.pane = dim ? 'cdashDimmed' : L.Marker.prototype.options.pane;
  marker.setIcon(dim ? marker.cdashIconDim : marker.cdashIcon);
  marker.setOpacity(dim ? DIMMED_OPACITY : 1);
}

// Frame every lit Place, the outermost about a tenth of the map inside each
// edge, and clear of what floats over the map: the search control (top
// right) and an open Layers drawer (start edge). Both are measured from their
// rectangles, so the tall (stacked) layout needs no case of its own.
var FIT_MARGIN = 0.10;      // of the map's width or height, per side
var FIT_MARGIN_MIN_PX = 40;
var FIT_PADDING_MAX = 0.6;  // of the map's size, both sides of an axis together

function fitToPlaces(lit) {
  var points = [];
  lit.forEach(function (id) {
    points.push(cdashMarkersById.get(id).getLatLng());
  });
  var size = map.getSize();
  var mx = Math.max(FIT_MARGIN_MIN_PX, Math.round(size.x * FIT_MARGIN));
  var my = Math.max(FIT_MARGIN_MIN_PX, Math.round(size.y * FIT_MARGIN));
  var left = mx, right = mx, top = my, bottom = my;

  var mapRect = mapDiv.getBoundingClientRect();
  // How far a floating element reaches into the map, from each edge.
  function overlap(el) {
    if (!el) return null;
    var r = el.getBoundingClientRect();
    if (!r.width || !r.height || r.right <= mapRect.left || r.left >= mapRect.right
        || r.bottom <= mapRect.top || r.top >= mapRect.bottom) return null;
    return {
      top: Math.max(0, r.bottom - mapRect.top),
      left: Math.max(0, r.right - mapRect.left)
    };
  }
  var control = overlap(cdashSearchControl && cdashSearchControl.getContainer());
  if (control) top += control.top;
  var layers = document.getElementById('cdash-layers');
  var drawer = layers && !layers.classList.contains('cdash-pullout-collapsed')
    && overlap(layers.querySelector('.cdash-pullout-content'));
  if (drawer) left += drawer.left;

  // A small map keeps room to frame anything.
  function cap(a, b, total) {
    var max = total * FIT_PADDING_MAX;
    var k = a + b > max ? max / (a + b) : 1;
    return [Math.round(a * k), Math.round(b * k)];
  }
  var h = cap(left, right, size.x);
  var v = cap(top, bottom, size.y);
  map.fitBounds(L.latLngBounds(points), {
    paddingTopLeft: [h[0], v[0]],
    paddingBottomRight: [h[1], v[1]],
    maxZoom: 17
  });
}

var SearchFilterControl = L.Control.extend({
  options: { position: 'topright' },
  onAdd: function () {
    var box = L.DomUtil.create('div', 'leaflet-bar cdash-search-filter');
    box.setAttribute('role', 'status');
    this._text = L.DomUtil.create('span', 'cdash-search-filter-text', box);
    var button = L.DomUtil.create('button', 'cdash-search-filter-clear', box);
    button.type = 'button';
    button.textContent = 'Show all';
    L.DomEvent.disableClickPropagation(box);
    L.DomEvent.on(button, 'click', function () { setSearchFilter(null, false); });
    return box;
  },
  setText: function (text) {
    this._text.textContent = text;
  }
});

function updateSearchControl(lit) {
  if (!lit) {
    if (cdashSearchControl) {
      map.removeControl(cdashSearchControl);
      cdashSearchControl = null;
    }
    return;
  }
  if (!cdashSearchControl) {
    cdashSearchControl = new SearchFilterControl();
    map.addControl(cdashSearchControl);
  }
  var total = cdashMarkersById.size;
  cdashSearchControl.setText(lit.size
    ? 'Search: ' + lit.size.toLocaleString() + ' of ' + total.toLocaleString() + (total === 1 ? ' place' : ' places')
    : 'Search: no places on the map');
}

// Called on every swap and history restore, from refreshFromBrowsePane().
function followSearch() {
  var island = document.querySelector('#content script#cdash-search-map');
  if (!island) return;   // not a search page: the last search's dimming stays
  var data;
  try {
    data = JSON.parse(island.textContent);
  } catch (err) {
    return;
  }
  if (data.browse) {
    setSearchFilter(null, false);
    return;
  }
  if (data.same) {
    // Another page of the search the map already shows: the server skipped
    // finding its Places because the X-CDASH-Map-Search header said so (see
    // below). If the visitor pressed "Show all" while it loaded, the filter
    // is gone and the map is left as they asked.
    if (!cdashSearchFilter || cdashSearchFilter.key !== data.key) return;
    data.places = cdashSearchFilter.places;
    // Write the Places into the island, so the copy of this page that htmx
    // keeps for Back/Forward is complete on its own: restored after another
    // search, it must still light this one's Places.
    delete data.same;
    island.textContent = JSON.stringify(data).replace(/</g, '\\u003c');
  }
  // On first load with a shared hash, the shared view wins, as for an item.
  var wantFit = !(cdashFirstRefresh && cdashInitialState);
  setSearchFilter({ places: data.places || [], url: data.url, total: data.total, key: data.key }, wantFit);
}

// Tell the server which search the map already shows, by its key, on every
// htmx request. A search page answering for the same search -- another page of
// it, a re-sort -- then skips finding its Places (view/search/search.phtml), a
// second run of the whole search. The key is the server's own, stored from the
// island, so the two sides never have to agree on how a query is normalised.
document.body.addEventListener('htmx:configRequest', function (evt) {
  if (cdashSearchFilter && cdashSearchFilter.key) {
    evt.detail.headers['X-CDASH-Map-Search'] = cdashSearchFilter.key;
  }
});

// The first pass over the browse pane: the featured marker, and the search
// the page may carry. Made here, not beside refreshFromBrowsePane(), because
// followSearch() needs the `var`s above to have been assigned -- hoisting
// declares them earlier, but as undefined.
refreshFromBrowsePane();




// This function is what the whole persistent-map change turns on. 4.1.1 called
// window.location.replace(), which tore down the document and rebuilt the map
// -- every layer constructor re-run and the full marker query re-issued -- just
// to show a different item in the other pane. Requesting the swap directly
// replaces only #content, and the map is never touched.
//
// An earlier attempt routed this through a hidden boosted anchor, setting its
// href before clicking it. That cannot work: htmx reads a boosted anchor's href
// once, when it first processes the DOM, and closes over that value --
//
//     if (t.tagName === "A") { r = "get"; o = ee(t, "href") }
//
// -- so the request always went wherever the href pointed at page load,
// whatever the href said by the time it was clicked.
//
// htmx.ajax takes the path as an argument, so there is nothing to go stale.
// `source` is not where the request goes; it is the element htmx resolves
// inherited hx-* attributes from. Passing an element inside the shell is what
// picks up hx-push-url="true" and hands history management to htmx, which is
// the whole reason the anchor existed. mapDiv is genuinely the origin of the
// click, since the marker lives on the map.
function onMarkerClick(e) {
  var url = e.target.item_url;

  pulseMarker(e.target);

  if (!window.htmx) {   // htmx missing or failed to load -- navigate the old way.
    window.location.assign(url);
    return;
  }

  // Mirrors the hx-* attributes on .cdash-app-shell in layout.phtml. Keep the
  // swap spec in step with it, including the scroll modifier that returns the
  // browse pane to the top on each new item.
  htmx.ajax('GET', url, {
    source: mapDiv,
    target: '#content',
    select: '#content',
    swap: 'outerHTML scroll:#showresult:top'
  });
}

// The clicked marker glows briefly -- the animation is in _map-controls.scss.
// It answers the click straight away, in the second or two before the item
// loads and updateFeaturedMarker() draws the red circle.
//
// Removing the class and forcing a reflow before adding it back is what lets a
// second click on the same marker restart the pulse rather than be ignored.
// The timer is for reduced motion, where the stylesheet swaps the animation
// for a steady glow and animationend never fires; otherwise it is a backstop.
var MARKER_PULSE_MS = 700;

function pulseMarker(marker) {
  var el = marker.getElement && marker.getElement();
  if (!el) return;

  el.classList.remove('cdash-marker-pulse');
  void el.offsetWidth;
  el.classList.add('cdash-marker-pulse');

  clearTimeout(el.cdashPulseTimer);
  var clear = function () {
    clearTimeout(el.cdashPulseTimer);
    el.classList.remove('cdash-marker-pulse');
  };
  el.addEventListener('animationend', clear, { once: true });
  el.cdashPulseTimer = setTimeout(clear, MARKER_PULSE_MS + 100);
}

}); // $(document).ready(function() ends
