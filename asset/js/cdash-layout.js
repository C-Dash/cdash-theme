document.addEventListener('alpine:init', () => {

  // Below this many pixels an open pane or drawer is not worth keeping: a
  // drag released there snaps it fully shut. Pixels rather than a percentage,
  // so the gesture feels the same on a phone and a wide monitor.
  //
  // Kept above COLLAPSED_MAP_FLOOR_PX (50) in cdash-map.js on purpose: an
  // open map pane is then always big enough for Leaflet to be told its size.
  const SNAP_PX = 64;

  // How far a pointer may wander before a press on a tab counts as a drag
  // rather than a click.
  const CLICK_SLOP_PX = 4;

  const KEY_STEP_PCT = 2;
  const KEY_BIG_STEP_PCT = 10;
  const DEFAULT_OPEN_PCT = 50;
  const DRAWER_MAX_PCT = 95;

  // Last open sizes, so a tab click brings back what the user last chose.
  // Per-viewer layout, deliberately not in the URL hash, which holds shareable
  // map state. Storage can be missing or throw (private windows, blocked site
  // data); the layout then just falls back to DEFAULT_OPEN_PCT.
  const STORAGE_KEY = 'cdash.layout';

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function loadLayout() {
    try {
      const v = JSON.parse(localStorage.getItem(STORAGE_KEY));
      return v && typeof v === 'object' ? v : {};
    } catch (err) {
      return {};
    }
  }

  function saveLayout(key, pct) {
    try {
      const v = loadLayout();
      v[key] = Math.round(pct * 10) / 10;
      localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
    } catch (err) {
      // Not persisted; the in-memory value still serves this page.
    }
  }

  function storedPct(key, fallback = DEFAULT_OPEN_PCT) {
    const v = loadLayout()[key];
    return typeof v === 'number' && isFinite(v) ? v : fallback;
  }

  // The Filters drawer pushes the results aside, rather than covering them,
  // while at least two card columns still fit beside it (cards are 200px,
  // _cards.scss; plus the gap, #showresult's padding and its scrollbar). Below
  // that it floats over them as before: one column beside a drawer is worse
  // than a drawer you close. Two thresholds, so a drag hovering near the
  // boundary does not flip the mode back and forth.
  const PUSH_ON_PX = 500;
  const PUSH_OFF_PX = 475;
  // The drawer's resize strip overhangs its border by this much
  // (.cdash-pullout-edge, _drawers.scss). Pushed content stops short of it,
  // or the strip would sit on the results' scrollbar.
  const PUSH_EDGE_GAP_PX = 8;
  // A first opening, before the visitor has chosen a width: wide enough for
  // the facet labels, and narrow enough to leave the grid room on a laptop.
  // Used only where it allows pushing; otherwise DEFAULT_OPEN_PCT.
  const FILTERS_DEFAULT_PX = 320;

  // One pointer gesture on el, reported as a signed distance along one axis.
  //
  // Listeners go on currentTarget, not target: the divider and edges contain a
  // grip <span>, and a press landing on it must still drive the element that
  // owns the handler. Pointer capture keeps the gesture alive when the pointer
  // leaves that element, which on a thin divider is immediately.
  //
  // onEnd(moved, cancelled): moved is false for a press that stayed within
  // CLICK_SLOP_PX, which is how a tab tells a click from a drag.
  function trackDrag(downEvent, axisPos, onMove, onEnd) {
    const el = downEvent.currentTarget;
    const start = axisPos(downEvent);
    let moved = false;

    el.setPointerCapture(downEvent.pointerId);
    el.classList.add('cdash-dragging');

    const move = (e) => {
      const delta = axisPos(e) - start;
      if (Math.abs(delta) > CLICK_SLOP_PX) moved = true;
      if (moved) onMove(delta);
    };

    const end = (e) => {
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      el.classList.remove('cdash-dragging');
      onEnd(moved, e.type === 'pointercancel');
    };

    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  // Animates a custom property to its new value, then drops the class that
  // enables the transition so live drags stay unanimated.
  function applyPct(el, prop, animClass, pct, animated) {
    el.classList.toggle(animClass, !!animated);
    el.style.setProperty(prop, pct + '%');
    if (animated) {
      const clear = () => {
        el.classList.remove(animClass);
        el.removeEventListener('transitionend', clear);
      };
      el.addEventListener('transitionend', clear);
    }
  }

  // A tab disappears when its pane opens and the divider when a pane
  // collapses. If keyboard focus was on the one going away, hand it to the
  // one that replaces it rather than dropping it on <body>.
  function handOffFocus(component, fromEl, toSelector) {
    if (document.activeElement !== fromEl) return;
    component.$nextTick(() => {
      const to = document.querySelector(toSelector);
      if (to) to.focus();
    });
  }

  Alpine.data('appShell', () => ({
    bannerCollapsed: false,

    init() {
      let pointerDownAt = null;

      const collapseBanner = () => {
        this.bannerCollapsed = true;
      };

      window.addEventListener('pointerdown', (e) => {
        pointerDownAt = { x: e.clientX, y: e.clientY, t: performance.now() };
      });

      window.addEventListener('pointerup', (e) => {
        if (!pointerDownAt) return;
        const dx = e.clientX - pointerDownAt.x;
        const dy = e.clientY - pointerDownAt.y;
        const dist = Math.hypot(dx, dy);
        const dt = performance.now() - pointerDownAt.t;
        pointerDownAt = null;
        if (dist > 6 || dt > 350) {
          collapseBanner();
        }
      });

      window.addEventListener('wheel', collapseBanner, { passive: true });
      window.addEventListener('scroll', collapseBanner, { passive: true });
      window.addEventListener('keydown', collapseBanner);
    },
  }));

  // The nav bar's page links, collapsed into the "CDASH" pull-down when they no
  // longer fit beside the search box -- see the comment in layout.phtml.
  //
  // The row is measured, not given a breakpoint, because how wide it is
  // depends on the site's page labels. ul.navigation stays in the layout tree
  // while collapsed (hidden, absolutely positioned -- see _shell.scss), so its
  // full width can be read in either state and the answer never flickers: it
  // is "does the whole row fit", asked the same way whether or not it is shown.
  //
  // DOM refs are closure variables rather than reactive properties, as in
  // pullOut below.
  Alpine.data('navCollapse', () => {
    // A few pixels of slack, so the row collapses just before it touches the
    // search box rather than just after.
    const SLACK_PX = 8;

    let navEl = null;
    let listEl = null;
    let searchEl = null;
    // The search box's full width, read only while the row is expanded: once
    // collapsed it may shrink to fit a phone (_shell.scss), and measuring that
    // shrunken width would make the row look as though it fits again --
    // expanding it, which unshrinks the box, which collapses it, and so on.
    let searchW = 0;

    return {
      collapsed: false,
      open: false,

      init() {
        navEl = this.$el;
        listEl = navEl.querySelector(':scope > ul.navigation');
        searchEl = navEl.querySelector(':scope > #search');
        if (!listEl) return;

        new ResizeObserver(() => this.measure()).observe(navEl);
        // Labels change width when the web font arrives.
        if (document.fonts) document.fonts.ready.then(() => this.measure());
      },

      measure() {
        if (searchEl && !this.collapsed) searchW = searchEl.offsetWidth;
        const collapse = listEl.scrollWidth + SLACK_PX > navEl.clientWidth - searchW;
        if (collapse === this.collapsed) return;
        this.collapsed = collapse;
        if (!collapse) this.open = false;
      },

      close(refocus) {
        if (!this.open) return;
        this.open = false;
        if (refocus) this.$refs.toggle.focus();
      },
    };
  });

  // The Map | Browse split. --cdash-split is the map pane's share of the
  // container's axis: 0% is map collapsed, 100% is browse collapsed.
  Alpine.data('paneResizer', () => {
    // DOM refs kept out of Alpine's reactive wrapper -- see pullOut below.
    // containerEl (container-type:size host) is used for size/orientation
    // measurement. gridEl (the nested .cdash-pane-grid) is where --cdash-split
    // and .cdash-animating live, since the grid's own template lives there --
    // see _panes.scss for why the grid isn't on containerEl itself.
    let containerEl = null;
    let gridEl = null;

    return {
      orientation: 'wide',
      splitPct: DEFAULT_OPEN_PCT,
      lastOpenPct: DEFAULT_OPEN_PCT,
      mapCollapsed: false,
      browseCollapsed: false,

      init() {
        containerEl = this.$el;
        gridEl = containerEl.querySelector('.cdash-pane-grid');

        const onResize = () => {
          const isTall = containerEl.offsetHeight >= containerEl.offsetWidth;
          this.orientation = isTall ? 'tall' : 'wide';
        };
        onResize();
        new ResizeObserver(onResize).observe(containerEl);

        // A reload always starts with both panes open, at the remembered split.
        this.lastOpenPct = this.clampOpen(storedPct('split'));
        this.setSplit(this.lastOpenPct, false);

        // Content is about to arrive in the browse pane, and a collapsed pane
        // cannot show it. Every route to that content -- a nav link, the
        // search form, the Filters form, the breadcrumb, and a marker click,
        // which issues htmx.ajax with the map div as its source -- fires this
        // one event, and all of them are inside the shell, so it reaches here.
        // That is why the map needs no part in this: it does not have to know
        // the layout exists.
        //
        // open() is the method the tab calls, reused rather than reproduced,
        // so "the same as clicking the tab" holds by construction -- same
        // animation, same remembered size. beforeRequest rather than
        // afterSwap, so the pane starts opening on the click and the 300ms
        // animation overlaps the request instead of following it.
        //
        // Only the browse pane. A collapsed MAP pane is left as the user left
        // it: nothing being loaded here needs the map.
        document.body.addEventListener('htmx:beforeRequest', () => {
          if (this.browseCollapsed) this.open();
        });
      },

      axisSize() {
        return this.orientation === 'wide' ? containerEl.offsetWidth : containerEl.offsetHeight;
      },

      // Keeps both panes at least SNAP_PX, so a split remembered on a big
      // screen cannot open a pane past usefulness on a small one.
      clampOpen(pct) {
        const min = (SNAP_PX / this.axisSize()) * 100;
        return min >= 50 ? 50 : clamp(pct, min, 100 - min);
      },

      setSplit(pct, animated) {
        this.splitPct = clamp(pct, 0, 100);
        applyPct(gridEl, '--cdash-split', 'cdash-animating', this.splitPct, animated);
      },

      collapse(which) {
        this.mapCollapsed = which === 'map';
        this.browseCollapsed = which === 'browse';
        this.setSplit(which === 'map' ? 0 : 100, true);
        handOffFocus(this, containerEl.querySelector('.cdash-pane-divider'), '.cdash-pane-tab-' + which);
      },

      open() {
        const tab = containerEl.querySelector(this.mapCollapsed ? '.cdash-pane-tab-map' : '.cdash-pane-tab-browse');
        this.mapCollapsed = false;
        this.browseCollapsed = false;
        this.setSplit(this.clampOpen(this.lastOpenPct), true);
        handOffFocus(this, tab, '.cdash-pane-divider');
      },

      // Where a drag or key press comes to rest: shut if either pane ended up
      // under SNAP_PX, otherwise open here, and remember it.
      settle(pct) {
        pct = clamp(pct, 0, 100);
        const size = this.axisSize();
        if ((pct / 100) * size < SNAP_PX) return this.collapse('map');
        if (((100 - pct) / 100) * size < SNAP_PX) return this.collapse('browse');

        this.mapCollapsed = false;
        this.browseCollapsed = false;
        this.lastOpenPct = pct;
        saveLayout('split', pct);
        this.setSplit(pct, false);
      },

      // Shared by the divider and both pane tabs: all of them move the same
      // edge, from wherever it currently is.
      startDrag(e, onClick) {
        if (e.button !== 0) return;
        const startPct = this.splitPct;
        const size = this.axisSize();
        const axisPos = this.orientation === 'wide' ? (ev) => ev.clientX : (ev) => ev.clientY;

        trackDrag(e, axisPos,
          (delta) => this.setSplit(startPct + (delta / size) * 100, false),
          (moved, cancelled) => {
            if (moved) this.settle(this.splitPct);
            else if (!cancelled && onClick) onClick();
          });
      },

      onDividerPointerDown(e) {
        this.startDrag(e, null);
      },

      onTabPointerDown(e) {
        this.startDrag(e, () => this.open());
      },

      onDividerKeydown(e) {
        const dec = this.orientation === 'wide' ? 'ArrowLeft' : 'ArrowUp';
        const inc = this.orientation === 'wide' ? 'ArrowRight' : 'ArrowDown';
        if (e.key !== dec && e.key !== inc) return;
        e.preventDefault();
        const step = e.shiftKey ? KEY_BIG_STEP_PCT : KEY_STEP_PCT;
        this.settle(this.splitPct + (e.key === inc ? step : -step));
      },
    };
  });

  // side: 'start' (Layers, anchored to the Map pane's left/outer edge) or
  // 'end' (Filters, anchored to the Browse pane's right/outer edge). Each
  // drawer always opens/closes along its pane's WIDTH regardless of
  // wide/tall orientation -- per spec the pull-outs are horizontal-only in
  // both cases, so unlike paneResizer this component never switches axis.
  Alpine.data('pullOut', (side) => {
    // pulloutEl/paneEl are deliberately plain closure variables, not
    // `this.` properties on the returned reactive data object. With two
    // sibling instances of this same factory-based component (Layers +
    // Filters), storing DOM element references as reactive properties was
    // observed to corrupt: this.pulloutEl on the first-initialized instance
    // would silently get overwritten to point at the second instance's
    // element sometime shortly after init() (confirmed by comparing against
    // an untouched local variable holding the same original reference,
    // which stayed correct throughout) -- while plain data properties like
    // `side` never showed this. Keeping DOM refs outside Alpine's reactive
    // wrapping entirely sidesteps it, and is arguably the right call anyway
    // since DOM nodes don't need to be reactive.
    let pulloutEl = null;
    let paneEl = null;

    return {
      side,
      openPct: 0,
      lastOpenPct: DEFAULT_OPEN_PCT,
      collapsed: true,
      parentCollapsed: false,

      init() {
        pulloutEl = document.querySelector(
          this.side === 'start' ? '.cdash-pullout-layers' : '.cdash-pullout-filters'
        );
        // paneEl (the parent pane) is the 100%-width reference for drag
        // math and initial sizing -- not pulloutEl, whose own width is
        // only ever a fraction of the pane's.
        paneEl = pulloutEl.parentElement;

        // null for a Filters drawer never sized: open() picks its width then,
        // when the pane's width is known.
        this.lastOpenPct = storedPct(this.storageKey(), this.side === 'end' ? null : DEFAULT_OPEN_PCT);
        this.setOpen(0, false);

        this.$watch('parentCollapsed', (val) => {
          if (val && !this.collapsed) this.collapse();
        });

        // The Filters drawer only: "Filter these items" on a Folder or Place
        // page opens it (cdash:openFilters), and the facets code below loads
        // that page's counts when it opens (cdash:filtersOpened) -- by tab,
        // drag or button alike.
        if (this.side === 'end') {
          window.addEventListener('cdash:openFilters', () => {
            if (this.collapsed) this.open();
          });
          this.$watch('collapsed', (val) => {
            if (!val) document.dispatchEvent(new CustomEvent('cdash:filtersOpened'));
          });
          // The drawer's width is a percentage of the pane, so dragging the
          // divider or resizing the window changes how much room is left.
          new ResizeObserver(() => this.updatePush()).observe(paneEl);
          // An animated open pushes once the drawer has arrived, not on every
          // frame of the slide.
          pulloutEl.addEventListener('transitionend', () => this.updatePush());
        }
      },

      // Filters only. Sets the pane's cdash-filters-pushed class and the
      // width the content gives up (--cdash-filters-push, _drawers.scss).
      updatePush() {
        if (this.side !== 'end') return;
        const paneW = paneEl.clientWidth;
        const giveUp = this.openPct > 0 ? (this.openPct / 100) * paneW + PUSH_EDGE_GAP_PX : 0;
        const left = paneW - giveUp;
        const wasPushed = paneEl.classList.contains('cdash-filters-pushed');
        const push = giveUp > 0 && left >= (wasPushed ? PUSH_OFF_PX : PUSH_ON_PX);
        paneEl.classList.toggle('cdash-filters-pushed', push);
        if (push) paneEl.style.setProperty('--cdash-filters-push', Math.round(giveUp) + 'px');
      },

      defaultOpenPct() {
        const paneW = this.axisSize();
        if (paneW - FILTERS_DEFAULT_PX - PUSH_EDGE_GAP_PX >= PUSH_ON_PX) {
          return (FILTERS_DEFAULT_PX / paneW) * 100;
        }
        return DEFAULT_OPEN_PCT;
      },

      storageKey() {
        return this.side === 'start' ? 'layers' : 'filters';
      },

      axisSize() {
        return paneEl.offsetWidth;
      },

      clampOpen(pct) {
        const min = (SNAP_PX / this.axisSize()) * 100;
        return min >= DRAWER_MAX_PCT ? DRAWER_MAX_PCT : clamp(pct, min, DRAWER_MAX_PCT);
      },

      setOpen(pct, animated) {
        const opening = pct > this.openPct;
        this.openPct = clamp(pct, 0, DRAWER_MAX_PCT);
        applyPct(pulloutEl, '--cdash-pullout-w', 'cdash-pullout-animating', this.openPct, animated);
        // Closing un-pushes at once, so the grid widens under the closing
        // drawer; an animated opening waits for transitionend.
        if (!animated || !opening) this.updatePush();
      },

      collapse() {
        this.collapsed = true;
        this.setOpen(0, true);
        handOffFocus(this, pulloutEl.querySelector('.cdash-pullout-edge'), '#' + pulloutEl.id + ' .cdash-pullout-handle');
      },

      open() {
        this.collapsed = false;
        if (this.lastOpenPct === null) this.lastOpenPct = this.defaultOpenPct();
        this.setOpen(this.clampOpen(this.lastOpenPct), true);
        handOffFocus(this, pulloutEl.querySelector('.cdash-pullout-handle'), '#' + pulloutEl.id + ' .cdash-pullout-edge');
      },

      settle(pct) {
        pct = clamp(pct, 0, DRAWER_MAX_PCT);
        if ((pct / 100) * this.axisSize() < SNAP_PX) return this.collapse();

        this.collapsed = false;
        this.lastOpenPct = pct;
        saveLayout(this.storageKey(), pct);
        this.setOpen(pct, false);
      },

      startDrag(e, onClick) {
        if (e.button !== 0) return;
        const startPct = this.openPct;
        const size = this.axisSize();
        // Dragging toward the divider always means "opening", regardless of
        // whether that's a +x or -x pointer motion -- flip the sign per side.
        const sign = this.side === 'start' ? 1 : -1;

        trackDrag(e, (ev) => ev.clientX,
          (delta) => this.setOpen(startPct + ((sign * delta) / size) * 100, false),
          (moved, cancelled) => {
            if (moved) this.settle(this.openPct);
            else if (!cancelled && onClick) onClick();
          });
      },

      onEdgePointerDown(e) {
        this.startDrag(e, null);
      },

      onTabPointerDown(e) {
        this.startDrag(e, () => this.open());
      },

      onEdgeKeydown(e) {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const step = e.shiftKey ? KEY_BIG_STEP_PCT : KEY_STEP_PCT;
        const opening = (e.key === 'ArrowRight') === (this.side === 'start');
        this.settle(this.openPct + (opening ? step : -step));
      },
    };
  });

});

// Which page a URL names, as one comparable string. Shared by the breadcrumb
// and the scroll memory below.
//
// Comparing URLs directly does not work here, for two reasons that both bite.
// The Place crumb's href is a PATH ("/s/cdash5/item/13333") while
// what is stored is an absolute href, so string equality is false even for
// the same page. And every URL in the browse pane carries the map hash, which
// cdash-map.js rewrites continuously as the map moves -- so two hrefs for one
// page rarely match either. Path and query identify the page; the hash is the
// map's business, not the breadcrumb's.
function pageKey(url) {
  try {
    const u = new URL(url, window.location.href);
    return u.pathname + u.search;
  } catch (err) {
    return String(url);
  }
}

// ---------------------------------------------------------------------------
// Breadcrumbs in the sticky page header.
//
// Outside alpine:init on purpose: this is not an Alpine component, just a few
// listeners, and it must run whether or not Alpine has booted.
//
// The crumb row above the title holds up to two links, answering different
// questions:
//
//   Place: <title>      what this Document belongs to. A fact about the item,
//                       server-rendered by cdash-page-header.phtml, so it holds
//                       on a shared link and with JS off. Documents only.
//   Return to: <...>    where the visitor came from. Session state, so only
//                       known here, and inserted here.
//
// Each page offers a return only to certain kinds of page:
//
//   on a Document        a Folder or Search Results
//   on a Place           a Folder or Search Results
//   on a Folder          a Place, a Document or Search Results
//   on Search Results    a Place, a Document or a Folder
//
// The return target is the most recent page of an offered kind -- not simply
// the previous page -- so a Document reached from a Folder by way of its Place
// still says "Return to: <that folder>". A Document never offers its own Place
// (the Place crumb already does), so the two links can never name one page.
//
// The server cannot render the return link. Omeka builds each page on its own,
// and Referer is missing or stale on history navigation.
// ---------------------------------------------------------------------------
(function () {
  const RECENT_KEY = 'cdash.recent';
  const MAX_RECENT = 10;
  // Which page each page was reached from, by pageKey. Kept apart from the
  // recent list because Back and Forward do not add to that list, while the
  // page a Document was reached from is still true when Back returns to it.
  const REFERRER_KEY = 'cdash.referrer';
  const MAX_REFERRERS = 50;
  let leavingKey = null;

  const OFFERS = {
    document: ['folder', 'search'],
    place: ['folder', 'search'],
    folder: ['place', 'document', 'search'],
    search: ['place', 'document', 'folder'],
  };

  function readRecent() {
    try {
      const v = JSON.parse(sessionStorage.getItem(RECENT_KEY));
      return Array.isArray(v) ? v.filter((e) => e && e.url && e.label && e.kind) : [];
    } catch (err) {
      return [];
    }
  }

  function writeRecent(list) {
    try {
      sessionStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch (err) {
      // No breadcrumb this session; everything else still works.
    }
  }

  function readReferrers() {
    try {
      const v = JSON.parse(sessionStorage.getItem(REFERRER_KEY));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch (err) {
      return {};
    }
  }

  function writeReferrer(page, from) {
    const map = readReferrers();
    // Re-insert so key order is recency order and the oldest go first.
    delete map[page];
    map[page] = from;
    const keys = Object.keys(map);
    for (let i = 0; i < keys.length - MAX_REFERRERS; i++) delete map[keys[i]];
    try {
      sessionStorage.setItem(REFERRER_KEY, JSON.stringify(map));
    } catch (err) {
      // The Place crumb just opens at the top; nothing else depends on this.
    }
  }

  // What is on screen right now, read from the rendered page rather than
  // re-derived from the URL alone -- the page itself is the one source of
  // truth about what kind of page it is.
  function currentPage() {
    const path = window.location.pathname;
    const header = document.querySelector('.cdash-page-header');
    const title = header ? header.querySelector('h2') : null;
    const name = title ? title.textContent.trim() : '';

    // A folder is remembered by its own name -- "Return to: Harvard Square
    // Survey" says where that is; "Return to: Folder Listing" does not.
    if (/\/item-set\/\d+/.test(path)) {
      return { url: window.location.href, label: name || 'Folder Listing', kind: 'folder' };
    }
    // /item is the theme's search results; /search is AdvancedSearch's page.
    if (/\/(item|search)\/?$/.test(path)) {
      return { url: window.location.href, label: 'Search Results', kind: 'search' };
    }
    if (header && name) {
      // The meta line already says which this is.
      const meta = header.querySelector('.cdash-page-meta');
      const kind = meta && /^\s*Place\b/.test(meta.textContent) ? 'place'
        : meta && /^\s*Document\b/.test(meta.textContent) ? 'document'
        : null;
      if (kind) return { url: window.location.href, label: name, kind: kind };
    }
    return null;
  }

  function render() {
    document.querySelectorAll('.cdash-breadcrumb, .cdash-crumb-sep')
      .forEach((el) => el.remove());

    // The crumbs go in the sticky header, which the item page and both
    // listings render. A site page or the home page has none and gets none.
    const header = document.querySelector('.cdash-page-header');
    const page = currentPage();
    if (!header || !page) return;

    const offers = OFFERS[page.kind] || [];
    const here = pageKey(window.location.href);
    const place = header.querySelector('.cdash-crumb-place');
    const placeKey = place ? pageKey(place.getAttribute('href')) : null;

    // The Place crumb always names the Document's Place. When the visitor
    // came here FROM that Place, following it is going back, so it behaves
    // like "Return to": no scroll to the top, and the scroll memory restores
    // the depth they left the Place at. Otherwise it is an ordinary link and
    // opens the Place at the top. Set or cleared on every render, because
    // htmx snapshots the pane with whatever attributes it has.
    if (place) {
      if (placeKey === readReferrers()[here]) {
        place.setAttribute('hx-swap', 'outerHTML');
        place.dataset.cdashRestoreScroll = '';
      } else {
        place.removeAttribute('hx-swap');
        delete place.dataset.cdashRestoreScroll;
      }
    }

    const entry = readRecent().find((e) =>
      offers.includes(e.kind) && pageKey(e.url) !== here && pageKey(e.url) !== placeKey);
    if (!entry) return;

    const link = document.createElement('a');
    link.className = 'cdash-breadcrumb';
    link.href = entry.url;
    link.textContent = 'Return to: ' + entry.label;
    // Returning means returning to where the visitor was, not to the top:
    // no scroll modifier here, and the scroll memory below restores depth.
    link.setAttribute('hx-swap', 'outerHTML');
    link.dataset.cdashRestoreScroll = '';

    if (place) {
      const sep = document.createElement('span');
      sep.className = 'cdash-crumb-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '◆';
      place.after(sep);
      sep.after(link);
    } else {
      header.prepend(link);
    }
    // Boost it. On a history restore htmx has already processed the restored
    // pane by the time this runs, so an unprocessed link here would be a plain
    // link -- a full reload that rebuilds the map.
    if (window.htmx) htmx.process(link);
  }

  // Record the page being left, while it is still the page. Most recent
  // first, one entry per page.
  document.body.addEventListener('htmx:beforeRequest', function () {
    leavingKey = pageKey(window.location.href);
    const page = currentPage();
    if (!page) return;
    const key = pageKey(page.url);
    const list = readRecent().filter((e) => pageKey(e.url) !== key);
    list.unshift(page);
    writeRecent(list.slice(0, MAX_RECENT));
  });

  // afterSwap covers forward navigation; historyRestore covers Back and
  // Forward, which do NOT fire afterSwap -- the recurring hazard in this
  // theme, where everything that once happened per page now happens per swap.
  document.body.addEventListener('htmx:afterSwap', function () {
    // Note where this page was reached from -- before render(), which reads it.
    const here = pageKey(window.location.href);
    if (leavingKey && leavingKey !== here) writeReferrer(here, leavingKey);
    leavingKey = null;
    render();
  });
  document.body.addEventListener('htmx:historyRestore', render);
  render();
})();

// ---------------------------------------------------------------------------
// "Return to" by going back (2026-12-20).
//
// A return link (the "Return to" crumb, or the Place crumb when the visitor
// came from that Place: both carry data-cdash-restore-scroll) is a plain
// boosted link, so following it re-runs the page on the server: a large
// search took 9 s on stage, where Back shows htmx's saved copy at once. So
// when the target is still earlier in this tab's history, the link goes back
// to it -- history.go(-n), the same as pressing Back n times. Otherwise (a
// shared link, a page reached another way) it stays an ordinary link.
//
// Each history entry made here carries its position in history.state
// (cdashNav: {sid, pos}); sessionStorage cdash.nav holds the page key at each
// position. sid changes on every full load that is not a reload, since the
// positions of entries before it are not known. htmx resets an entry's state
// to {htmx: true} when it leaves the page (saveCurrentPageToHistory), so
// replaceState is wrapped to carry cdashNav through any call that drops it.
// ---------------------------------------------------------------------------
(function () {
  const NAV_KEY = 'cdash.nav';
  let nav = null;   // {sid, keys: [page key at each position]}
  let pos = null;   // this entry's position; null when not known

  function readNav() {
    try {
      const v = JSON.parse(sessionStorage.getItem(NAV_KEY));
      return v && typeof v.sid === 'string' && Array.isArray(v.keys) ? v : null;
    } catch (err) {
      return null;
    }
  }

  function writeNav() {
    try {
      sessionStorage.setItem(NAV_KEY, JSON.stringify(nav));
    } catch (err) {
      // Return links stay ordinary links.
    }
  }

  const replaceState = history.replaceState.bind(history);
  history.replaceState = function (state, title, url) {
    const kept = history.state && history.state.cdashNav;
    if (kept && state && typeof state === 'object' && !state.cdashNav) {
      state = Object.assign({}, state, { cdashNav: kept });
    }
    return replaceState(state, title, url);
  };

  function tag() {
    replaceState(Object.assign({}, history.state || {}, {
      cdashNav: { sid: nav.sid, pos: pos },
    }), '', window.location.href);
  }

  function startNew() {
    nav = {
      sid: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      keys: [pageKey(window.location.href)],
    };
    pos = 0;
    tag();
    writeNav();
  }

  // A reload keeps its entry's state, and so its place in the list.
  nav = readNav();
  const own = history.state && history.state.cdashNav;
  if (nav && own && own.sid === nav.sid && own.pos >= 0 && own.pos <= nav.keys.length) {
    pos = own.pos;
    nav.keys[pos] = pageKey(window.location.href);
    writeNav();
  } else {
    startNew();
  }

  document.body.addEventListener('htmx:pushedIntoHistory', function () {
    if (pos === null) {
      startNew();
      return;
    }
    pos += 1;
    nav.keys.length = pos;   // a new page drops the entries ahead, as the browser does
    nav.keys.push(pageKey(window.location.href));
    tag();
    writeNav();
  });

  window.addEventListener('popstate', function (event) {
    const st = event.state && event.state.cdashNav;
    pos = st && nav && st.sid === nav.sid ? st.pos : null;
  });

  // Capture phase, so it runs before htmx's own click handler on the link.
  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0
      || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest && event.target.closest('a[data-cdash-restore-scroll]');
    if (!link || pos === null || !nav) return;
    const key = pageKey(link.href);
    for (let i = pos - 1; i >= 0; i--) {
      if (nav.keys[i] === key) {
        event.preventDefault();
        event.stopPropagation();
        history.go(i - pos);
        return;
      }
    }
  }, true);
})();

// ---------------------------------------------------------------------------
// Scroll memory: going back returns to where the visitor was.
//
// Going FORWARD opens at the top, told to by `scroll:#showresult:top` in the
// swap spec (layout.phtml, and the marker click in cdash-map.js). Unchanged.
//
// Going BACK -- the Back/Forward buttons, or the "Return to ..." breadcrumb --
// opens at the depth the visitor left that page at. htmx 2.0.4 keeps no
// scroll in its history cache, so it is kept here, per pageKey(), in
// sessionStorage. A page with nothing saved opens at the top.
//
// A history restore takes no swap spec: htmx rewrites #showresult's innerHTML
// and leaves its scrollTop as it was, so without this the restored page
// inherited the departing page's offset (clamped to its end when shorter).
//
// Recording: currentKey names the page on screen and is null while a page is
// being replaced -- from beforeRequest or popstate until the new page has
// settled. The departing depth is taken exactly at that moment. Scroll events
// are dispatched at the next frame, after that, so neither the clamp from
// htmx's innerHTML rewrite nor the swap's own scroll to the top can be saved
// under the page being left.
//
// Applying: the position is set at once, again a frame later, and again as
// thumbnails load -- until they have their height the page is too short and
// the browser clamps the position.
// ---------------------------------------------------------------------------
(function () {
  const SCROLL_KEY = 'cdash.scroll';
  const MAX_ENTRIES = 50;
  const SETTLE_MS = 1500;

  let positions = {};
  try {
    positions = JSON.parse(sessionStorage.getItem(SCROLL_KEY)) || {};
  } catch (err) {
    positions = {};
  }
  let currentKey = pageKey(window.location.href);
  let pending = false;
  let saveTimer = null;

  const pane = () => document.getElementById('showresult');

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try {
        sessionStorage.setItem(SCROLL_KEY, JSON.stringify(positions));
      } catch (err) {
        // No scroll memory this session; navigation still works.
      }
    }, 250);
  }

  function remember(key, top) {
    if (!key) return;
    // Re-insert so key order is recency order and the oldest go first.
    delete positions[key];
    positions[key] = Math.round(top);
    const keys = Object.keys(positions);
    for (let i = 0; i < keys.length - MAX_ENTRIES; i++) delete positions[keys[i]];
    persist();
  }

  // The page on screen is about to be replaced: take its depth now.
  function leaving() {
    const p = pane();
    if (p && currentKey) remember(currentKey, p.scrollTop);
    currentKey = null;
  }

  function restore() {
    const p = pane();
    if (!p) return;
    const key = pageKey(window.location.href);
    const top = positions[key] || 0;
    const apply = () => { p.scrollTop = top; };
    apply();
    currentKey = key;
    if (!top) return;
    requestAnimationFrame(apply);
    // Re-apply as images arrive, but stop as soon as the visitor scrolls --
    // or after SETTLE_MS -- so nothing ever pulls the pane out from under them.
    const imgs = [...p.querySelectorAll('img')].filter((img) => !img.complete);
    if (!imgs.length) return;
    const stop = () => {
      imgs.forEach((img) => img.removeEventListener('load', apply));
      p.removeEventListener('wheel', stop);
      p.removeEventListener('touchstart', stop);
      p.removeEventListener('keydown', stop);
    };
    imgs.forEach((img) => img.addEventListener('load', apply));
    p.addEventListener('wheel', stop, { passive: true, once: true });
    p.addEventListener('touchstart', stop, { passive: true, once: true });
    p.addEventListener('keydown', stop, { once: true });
    setTimeout(stop, SETTLE_MS);
  }

  // #showresult is part of the shell and never swapped, so one listener lasts
  // the session.
  const p = pane();
  if (p) {
    p.addEventListener('scroll', function () {
      if (pending) return;
      pending = true;
      requestAnimationFrame(function () {
        pending = false;
        const el = pane();
        if (el && currentKey) remember(currentKey, el.scrollTop);
      });
    }, { passive: true });
  }

  document.body.addEventListener('htmx:beforeRequest', leaving);
  window.addEventListener('popstate', leaving);

  document.body.addEventListener('htmx:historyRestore', restore);

  // A request that fails never settles; the old page is still on screen.
  ['htmx:responseError', 'htmx:sendError', 'htmx:timeout'].forEach(function (name) {
    document.body.addEventListener(name, function () {
      if (!currentKey) currentKey = pageKey(window.location.href);
    });
  });

  document.body.addEventListener('htmx:afterSettle', function (evt) {
    const cfg = evt.detail && evt.detail.requestConfig;
    const src = cfg && cfg.elt;
    if (src && src.matches && src.matches('[data-cdash-restore-scroll]')) {
      restore();
    } else {
      currentKey = pageKey(window.location.href);
    }
  });
})();

// ---------------------------------------------------------------------------
// The map hash is not an anchor: keep it out of htmx request paths.
//
// A form with no action, or action="", submits to the page's own URL. htmx
// fixes a boosted form's path when it processes the form, as
// document.location.href -- and on any page that arrived by a swap, that URL
// already carries the map hash (#zoom/lat/lng/layers, rewritten continuously
// by cdash-map.js). htmx 2.0.4 then treats the hash as an anchor and, after
// the swap, runs querySelector('#13.00/42.37/-71.10/...'): a SyntaxError,
// thrown in the settle step, which also skips `scroll:#showresult:top`. So
// re-sorting a listing threw and left the pane scrolled where it was; the
// AdvancedSearch facets form (<form id="facets-form">) hit the same thing.
//
// htmx splits the anchor off *after* htmx:configRequest, so trimming the path
// here is enough. Only a fragment shaped like the map hash (it contains "/")
// is removed; a real #anchor in a link still scrolls. The map does not need
// the hash in the request: the swap never touches it, and cdash-map.js keeps
// writing it to the address bar.
// ---------------------------------------------------------------------------
document.body.addEventListener('htmx:configRequest', function (evt) {
  const path = evt.detail.path;
  const i = path.indexOf('#');
  if (i >= 0 && path.indexOf('/', i) > i) {
    evt.detail.path = path.slice(0, i);
  }
});

// ---------------------------------------------------------------------------
// Search facets in the Filters drawer.
//
// A search results page (view/search/search.phtml) renders its facets into a
// <template id="cdash-facets-source"> inside #content. This copies them into
// the drawer, #cdash-facets, which lies outside #content and so is never
// swapped by htmx. Copied on every swap and on every Back/Forward -- the
// template is inside #content, so htmx's history cache restores it with the
// page, and the drawer follows whichever search is showing.
//
// A page with no template (an item, a site page) leaves the drawer alone: it
// keeps offering the last search's facets, as the map keeps the last search's
// markers. A full load of such a page has no last search, so when the drawer
// first opens it fetches the facets of the whole collection from its
// data-src, the search page with no query (facets only). Never at load: on
// production's data that search takes many seconds, and most visits never
// open the drawer.
//
// A Folder or a Place page is the exception: it carries a "Filter these
// items" button (common/cdash-page-header) whose data-cdash-scope is a search
// limited to its contents. When the drawer next opens -- by that button, or
// by its tab -- it fetches that search's facets (X-CDASH-Facets-Only, as the
// live counts below do) and shows them, with a ticked "Within: ..." box. Only
// on opening, so a visit costs nothing unless the visitor filters. A scope
// already shown is not fetched again.
//
// The facets are a plain GET form and plain links (view/search/
// facets-list.phtml); htmx.process() boosts them like the rest of the shell,
// so applying filters swaps the browse pane and never reloads the map.
// ---------------------------------------------------------------------------
(function () {
  let filled = false;
  // What the drawer shows: null for a search page's own facets (or the whole
  // collection's), else the scope URL it was filled from. pendingScope is the
  // current page's scope, not yet fetched; generation discards a fetch that
  // a later fill has overtaken.
  let shownScope = null;
  let pendingScope = null;
  let generation = 0;

  function install(fragment) {
    const box = document.getElementById('cdash-facets');
    if (!box) return;
    generation++;
    box.replaceChildren(fragment);
    filled = true;
    if (window.htmx) htmx.process(box);
    // For "Live facet counts", below: the drawer now shows a real search.
    box.dispatchEvent(new CustomEvent('cdash:facetsInstalled', { bubbles: true }));
  }

  // The banner box (common/cdash-search-form) is outside #content and is
  // rendered on a full load only, so it follows the search's "Place name or
  // address contains..." text from here too: after a search from the drawer,
  // and on Back/Forward. Only from a search page, as with the facets.
  function syncBannerBox(fragment) {
    const box = document.getElementById('searchterm');
    const panel = fragment.querySelector('[data-cdash-place-text]');
    if (box && panel) box.value = panel.dataset.cdashPlaceText;
  }

  // Alpine's own state, not the collapsed class: this file runs before Alpine
  // starts, when the class is not yet bound and every drawer looks open.
  function drawerIsOpen() {
    const drawer = document.getElementById('cdash-filters');
    if (!drawer || !window.Alpine || !drawer._x_dataStack) return false;
    return Alpine.$data(drawer).collapsed === false;
  }

  function loadScope() {
    const url = pendingScope;
    // A full load of a Folder or Place skipped the whole collection's facets;
    // opened later on a page with no scope, the drawer needs them after all.
    if (!url) { fetchDefault(); return; }
    if (url === shownScope) return;
    pendingScope = null;
    const mine = generation;
    fetch(cdashFacetsOnlyUrl(url), { credentials: 'same-origin', headers: { 'X-CDASH-Facets-Only': '1' } })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(function (html) {
        if (generation !== mine) return;   // a search arrived meanwhile; it wins
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const tpl = doc.querySelector('template#cdash-facets-source');
        if (!tpl) return;
        install(document.importNode(tpl.content, true));
        shownScope = url;
      })
      .catch(function (err) {
        console.error('CDASH: the filters for this page could not be loaded: ' + err.message);
      });
  }

  function fromPage() {
    // First, so a narrowed page's own facets template (in its matches box)
    // is in place, or gone, before it is looked for below.
    const narrowing = followActiveSearch();
    const tpl = document.querySelector('#content template#cdash-facets-source');
    if (!tpl) {
      const scoped = document.querySelector('#content [data-cdash-scope]');
      pendingScope = scoped ? scoped.dataset.cdashScope : null;
      // The drawer will get the narrowed search's facets with its cards; the
      // plain scope's must not be fetched over them meanwhile.
      if (narrowing) pendingScope = null;
      if (!pendingScope) return false;
      if (drawerIsOpen()) loadScope();
      return true;
    }
    const fragment = tpl.content.cloneNode(true);
    syncBannerBox(fragment);
    install(fragment);
    shownScope = null;
    pendingScope = null;
    return true;
  }

  // -------------------------------------------------------------------------
  // A Place or Folder through the active search (2026-12-20).
  //
  // While a search is active -- the map dims what it does not match, until
  // its "Show all" -- a Place it lights, or any Folder, opens showing only
  // the items that match: the active search limited to this page ("Within
  // Place/Folder", the same limit "Filter these items" uses), fetched with
  // X-CDASH-Results-Only (view/search/search.phtml answers with the cards,
  // the total and the facets). The page's own list ([data-cdash-scope-list])
  // is hidden, not removed; the header says "3 of 12 documents match your
  // filters" and its oval reads "Show all", which puts the list back for
  // this page only. The drawer gets the narrowed search's facets, so the
  // visitor's choices stay ticked and Apply stays within this page.
  //
  // Nothing changes when: no search is active; a Place is not lit (it has
  // no matching Documents -- the map already knows, so no request); nothing
  // or everything matches (the list is shown as it is). A shared link has
  // no active search, so it shows the whole page.
  //
  // The state lives in the page (data-cdash-scope-state on the list:
  // loading, filtered or all; data-cdash-scope-key the search it was made
  // for), so htmx's history copy restores it as it was left. A restored page
  // whose search has since ended or changed starts over.
  // -------------------------------------------------------------------------
  const MAP_SEARCH_KEY = 'cdash.mapSearch';   // cdash-map.js owns it
  const SCOPE_MAX = 100;   // the config's largest per_page

  function activeSearch() {
    try {
      const v = JSON.parse(sessionStorage.getItem(MAP_SEARCH_KEY));
      return v && v.url && Array.isArray(v.places) ? v : null;
    } catch (err) {
      return null;
    }
  }

  // The active search, limited to this Place or Folder instead of whatever
  // it was limited to, from its first page, in its default order.
  function narrowedUrl(searchUrl, kind, id) {
    const u = new URL(searchUrl, window.location.href);
    const p = u.searchParams;
    ['page', 'per_page', 'sort', 'sort_by', 'sort_order'].forEach(function (k) { p.delete(k); });
    // filter[1] is the drawer's "Within" box; a Place limit at any index
    // goes too.
    const drop = new Set(['1']);
    p.forEach(function (v, k) {
      const m = /^filter\[(\d+)\]\[type\]$/.exec(k);
      if (m && v === 'res' && p.get('filter[' + m[1] + '][field]') === 'cdash:placeItem') drop.add(m[1]);
    });
    Array.from(p.keys()).forEach(function (k) {
      const m = /^filter\[(\d+)\]/.exec(k);
      if ((m && drop.has(m[1])) || k.indexOf('item_set_id') === 0) p.delete(k);
    });
    if (kind === 'folder') {
      p.set('item_set_id', id);
    } else {
      p.set('filter[1][field]', 'cdash:placeItem');
      p.set('filter[1][type]', 'res');
      p.set('filter[1][val]', id);
    }
    return u.pathname + u.search;
  }

  function scopeParts() {
    const button = document.querySelector('#content button.cdash-filter-scope[data-cdash-scope-kind]');
    const list = document.querySelector('#content [data-cdash-scope-list]');
    const detail = document.querySelector('#content .cdash-page-header .cdash-page-meta-detail');
    return button && list && detail ? { button: button, list: list, detail: detail } : null;
  }

  function nounFor(kind, n) {
    if (kind === 'place') return n === 1 ? 'document' : 'documents';
    return n === 1 ? 'item' : 'items';
  }

  // Back to the page as the server rendered it.
  function showWhole(parts, state) {
    const box = parts.list.previousElementSibling;
    if (box && box.classList.contains('cdash-scope-box')) box.remove();
    parts.list.hidden = false;
    if (parts.detail.dataset.cdashWhole !== undefined) parts.detail.textContent = parts.detail.dataset.cdashWhole;
    parts.button.textContent = parts.button.dataset.cdashWholeLabel || parts.button.textContent;
    delete parts.button.dataset.cdashNarrowed;
    if (state) parts.list.dataset.cdashScopeState = state;
    else { delete parts.list.dataset.cdashScopeState; delete parts.list.dataset.cdashScopeKey; }
  }

  // Returns true when it starts a fetch: the caller then leaves the drawer to
  // it.
  function followActiveSearch() {
    const parts = scopeParts();
    if (!parts) return false;
    const search = activeSearch();
    const state = parts.list.dataset.cdashScopeState;
    if (state === 'filtered' || state === 'all') {
      if (search && search.key === parts.list.dataset.cdashScopeKey) return false;   // as it was left
      showWhole(parts, null);
    } else if (state === 'loading') {
      showWhole(parts, null);   // restored mid-fetch: start again
    }
    if (!search) return false;

    const kind = parts.button.dataset.cdashScopeKind;
    const id = parts.button.dataset.cdashScopeId;
    const count = parseInt(parts.button.dataset.cdashScopeCount, 10) || 0;
    if (kind === 'place' && search.places.map(String).indexOf(String(id)) === -1) return false;

    const url = narrowedUrl(search.url, kind, id);
    const fetchUrl = new URL(url, window.location.href);
    fetchUrl.searchParams.set('per_page', String(SCOPE_MAX));

    if (parts.detail.dataset.cdashWhole === undefined) parts.detail.dataset.cdashWhole = parts.detail.textContent;
    if (!parts.button.dataset.cdashWholeLabel) parts.button.dataset.cdashWholeLabel = parts.button.textContent.trim();
    parts.list.dataset.cdashScopeState = 'loading';
    parts.list.dataset.cdashScopeKey = search.key || '';
    parts.list.hidden = true;
    const box = document.createElement('div');
    box.className = 'cdash-scope-box';
    const waiting = document.createElement('p');
    waiting.className = 'cdash-scope-waiting';
    waiting.textContent = 'Finding the ' + nounFor(kind, 2) + ' that match your filters…';
    box.appendChild(waiting);
    parts.list.before(box);

    fetch(fetchUrl.pathname + fetchUrl.search, {
      credentials: 'same-origin',
      headers: { 'X-CDASH-Results-Only': kind },
    })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(function (html) {
        if (!box.isConnected) return;   // the visitor has moved on
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const matches = doc.querySelector('.cdash-scope-matches');
        const tpl = doc.querySelector('template#cdash-facets-source');
        if (!matches) throw new Error('no results in the response');
        const total = parseInt(matches.dataset.total, 10) || 0;
        // Nothing matches, or everything does: the page as it is.
        if (total === 0 || total >= count) {
          showWhole(parts, 'all');
          return;
        }
        box.replaceChildren(document.importNode(matches, true));
        // Kept in the page for Back/Forward: fromPage() installs it from
        // there on a history restore.
        if (tpl) box.appendChild(document.importNode(tpl, true));
        parts.detail.textContent = total.toLocaleString() + ' of ' + count.toLocaleString() + ' ' +
          nounFor(kind, count) + ' match your filters';
        parts.button.textContent = 'Show all';
        parts.button.dataset.cdashNarrowed = '1';
        parts.list.dataset.cdashScopeState = 'filtered';
        if (window.htmx) htmx.process(box);
        if (tpl) {
          install(document.importNode(tpl.content, true));
          shownScope = url;
          pendingScope = null;
        }
      })
      .catch(function (err) {
        console.error('CDASH: the matching items could not be loaded: ' + err.message);
        if (box.isConnected) showWhole(parts, null);
      });
    return true;
  }

  // "Show all" on the map ends the search: a narrowed page shows everything.
  document.addEventListener('cdash:mapSearchChanged', function (evt) {
    if (evt.detail && evt.detail.filter) return;
    const parts = scopeParts();
    if (parts && parts.list.dataset.cdashScopeState) showWhole(parts, null);
  });

  // "Filter these items": open the drawer on this page's scope. Opening fires
  // cdash:filtersOpened, which loads it; an open drawer loads it here.
  // Narrowed by the active search, the same button reads "Show all" and puts
  // the page's whole list back instead.
  document.body.addEventListener('click', function (evt) {
    const button = evt.target.closest && evt.target.closest('button[data-cdash-scope]');
    if (!button) return;
    if (button.dataset.cdashNarrowed === '1') {
      const parts = scopeParts();
      if (parts) showWhole(parts, 'all');
      return;
    }
    pendingScope = button.dataset.cdashScope;
    if (drawerIsOpen()) loadScope();
    else window.dispatchEvent(new CustomEvent('cdash:openFilters'));
  });
  document.addEventListener('cdash:filtersOpened', loadScope);

  // The whole collection's facets, for a drawer opened with nothing to show.
  // X-CDASH-Facets-Only: without it this fetched the whole empty search page,
  // cards included, which took 26 s on a production-sized database (14 s for
  // the facets alone).
  //
  // For everyone (logged-in users too) the layout adds data-cache-src, the saved copy of
  // those facets (asset/php/facets-cache.php, Cdash\FacetsCache), tried
  // first: it answers at once while fresh. A 404 (no fresh copy) or any
  // failure falls back to the search page, which counts them (about 9 s on
  // stage) and saves them for the next visitor.
  //
  // facetsResponse() is that order for any search URL: the saved copy only
  // when the URL is the whole collection (no parameters but a sort), else
  // counted at once. "Clear filters", below, uses it too.
  function facetsResponse(url) {
    const box = document.getElementById('cdash-facets');
    const counted = function () {
      return fetch(cdashFacetsOnlyUrl(url), { credentials: 'same-origin', headers: { 'X-CDASH-Facets-Only': '1' } });
    };
    const params = new URL(url, window.location.href).searchParams;
    params.delete('sort');
    if (!box || !box.dataset.cacheSrc || params.toString() !== '') return counted();
    return fetch(box.dataset.cacheSrc, { credentials: 'same-origin' })
      .then(function (response) { return response.ok ? response : counted(); }, counted);
  }

  let fetchingDefault = false;
  function fetchDefault() {
    const box = document.getElementById('cdash-facets');
    if (!box || filled || fetchingDefault || !box.dataset.src) return;
    fetchingDefault = true;
    facetsResponse(box.dataset.src)
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(function (html) {
        if (filled) return;   // a search arrived first; it wins
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const tpl = doc.querySelector('template#cdash-facets-source');
        if (tpl) install(document.importNode(tpl.content, true));
      })
      .catch(function (err) {
        console.error('CDASH: the search filters could not be loaded: ' + err.message);
        if (!filled) box.textContent = 'The filters could not be loaded.';
      })
      .finally(function () {
        fetchingDefault = false;
      });
  }

  // "Clear filters" resets the drawer, not the results (2026-12-13): it
  // loads the facets of the link's own URL -- the search with nothing
  // chosen, keeping a Folder's or Place's scope -- and leaves the results
  // and the map alone until Apply, as ticking does. The whole collection's
  // come from the saved copy, at once while it is fresh. Following the link
  // ran that search instead: 26 s on stage for the whole collection, and
  // every visitor who cleared waited for it. The link has hx-boost="false",
  // so htmx never sees the click.
  function previewLine(text) {
    const line = document.querySelector('#cdash-facets .cdash-facets-preview');
    if (!line) return;
    line.textContent = text || '';
    line.hidden = !text;
  }

  document.body.addEventListener('click', function (evt) {
    const link = evt.target.closest && evt.target.closest('#cdash-facets a.cdash-facets-clear');
    if (!link) return;
    evt.preventDefault();
    const mine = generation;
    previewLine('Clearing…');
    facetsResponse(link.getAttribute('href'))
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(function (html) {
        if (generation !== mine) return;   // a search arrived meanwhile; it wins
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const tpl = doc.querySelector('template#cdash-facets-source');
        if (!tpl) throw new Error('no facets in the response');
        install(document.importNode(tpl.content, true));
        previewLine('Filters cleared. Apply filters to show the results.');
      })
      .catch(function (err) {
        console.error('CDASH: the filters could not be cleared: ' + err.message);
        if (generation === mine) previewLine('The filters could not be cleared.');
      });
  });

  document.body.addEventListener('htmx:afterSwap', fromPage);
  document.body.addEventListener('htmx:historyRestore', fromPage);
  // A full load fetches nothing yet. A search page fills the drawer from its
  // own template; on any other page, the whole collection's facets (or a
  // Folder's or Place's scope) come when the drawer first opens, through
  // loadScope(). The drawer always starts closed, and every way of opening it
  // fires cdash:filtersOpened.
  fromPage();
})();

// ---------------------------------------------------------------------------
// No empty fields in search URLs.
//
// A GET form sends every field, filled or not, so an untouched box put an
// empty parameter in the address and in every link shared from it. The
// search page treats an absent field and an empty one alike, so empty ones
// are dropped here, before htmx builds the URL -- for the banner search and
// the facets form only, the two forms this theme owns. `parameters` is
// htmx's proxy over FormData, so keys(), getAll() and delete() are FormData's
// -- and URLSearchParams', which is how the live facet counts below share it.
//
// The "Place name or address contains..." filter is three fields, of which
// only the text is typed; with no text, its two hidden parts go too, so an
// empty search is the bare Item type facet: every Place, by street. The
// same goes for the property[0] fields the banner box sends instead when
// AdvancedSearch is unavailable (common/cdash-search-form).
// ---------------------------------------------------------------------------
//
// The same goes for every filter[n]: the drawer's "Within: <Place>" box is
// filter[1]'s val, and unticked it sends nothing, leaving its hidden field and
// type behind (search/facets-list.phtml).
function cdashDropEmptySearchParams(params) {
  Array.from(params.keys()).forEach(function (key) {
    const m = /^filter\[(\d+)\]\[field\]$/.exec(key);
    if (!m) return;
    const prefix = 'filter[' + m[1] + ']';
    if ((params.get(prefix + '[val]') || '').trim() === '') {
      ['[val]', '[field]', '[type]', '[join]'].forEach(function (part) {
        params.delete(prefix + part);
      });
    }
  });
  if (params.has('property[0][text]') && params.get('property[0][text]').trim() === '') {
    params.delete('property[0][text]');
    params.delete('property[0][property]');
    params.delete('property[0][type]');
  }
  Array.from(params.keys()).forEach(function (key) {
    if (params.getAll(key).every(function (v) { return v === ''; })) {
      params.delete(key);
    }
  });
}

// The URL for a facets-only request (X-CDASH-Facets-Only): the same search,
// sorted by "relevance desc". The facets ignore the order, but the module
// still runs the sorted results query and the theme throws its rows away.
// Its default order, cdash:streetSort, joins `value` and sorts every match:
// 5 s for the whole collection on stage. With no search words, relevance is
// ORDER BY id: no join. AdvancedSearch accepts only a sort from the config's
// sort_list, which has it. facets-list.phtml leaves this sort out of the
// drawer's hidden inputs and its "Clear filters" link, so Apply never
// carries it into a real search.
function cdashFacetsOnlyUrl(url) {
  const u = new URL(url, window.location.href);
  u.searchParams.set('sort', 'relevance desc');
  return u.pathname + u.search;
}

document.body.addEventListener('htmx:configRequest', function (evt) {
  const form = evt.detail.elt;
  if (evt.detail.verb !== 'get' || !form || !form.matches ||
      !form.matches('#search-form, .cdash-facets-form')) {
    return;
  }
  cdashDropEmptySearchParams(evt.detail.parameters);
});

// ---------------------------------------------------------------------------
// Live facet counts -- an experiment (2026-11-29).
//
// With "Update counts as I choose" ticked (off by default since 2026-12-13;
// localStorage cdash.facetsLive), each change in the Filters drawer refreshes the counts
// in the drawer as a preview, and the status line says how many items would
// match and how long counting took. The results and the map wait for Apply.
// The point is to measure it on a production-sized database.
//
// The preview is a plain fetch of the search the form now describes, with
// the header X-CDASH-Facets-Only, which makes search.phtml and layout.phtml
// answer with the facets template only. Not htmx: nothing is swapped and no
// history entry is made.
//
// The new counts are MERGED into the list already showing, never swapped in:
// a combination matching nothing comes back with no facets at all, ticked
// ones included, and swapping that in would leave nothing to untick. So:
// values are matched by input name + value; a value the preview lacks shows
// (0), greyed but still tickable; a value or facet the preview has and the
// drawer lacks (unticking widens the search) is inserted in the preview's
// order. Ticks, open <details>, focus and scroll are left alone.
//
// Apply is timed too, in the console, for comparison.
// ---------------------------------------------------------------------------
(function () {
  const LIVE_KEY = 'cdash.facetsLive';
  const DEBOUNCE_MS = 300;
  let timer = null;
  let controller = null;

  // Off unless the visitor ticks it (2026-12-13): on a production-sized
  // database each preview took seconds -- 14 s for the whole collection's
  // facets on stage -- so on by default it ran a heavy search per tick.
  function liveOn() {
    try { return localStorage.getItem(LIVE_KEY) === 'on'; } catch (e) { return false; }
  }

  function setLive(on) {
    try { localStorage.setItem(LIVE_KEY, on ? 'on' : 'off'); } catch (e) { /* per-session only */ }
  }

  function drawer() {
    return document.getElementById('cdash-facets');
  }

  function status(text) {
    const line = drawer() && drawer().querySelector('.cdash-facets-preview');
    if (!line) return;
    line.textContent = text || '';
    line.hidden = !text;
  }

  function itemsLabel(n) {
    return n === 1 ? '1 item' : n.toLocaleString() + ' items';
  }

  // The checkbox rows of a facet, keyed by value.
  function rowsByValue(details) {
    const map = new Map();
    details.querySelectorAll('.cdash-facet-values > li').forEach(function (li) {
      const input = li.querySelector('input[type="checkbox"]');
      if (input) map.set(input.value, li);
    });
    return map;
  }

  function setCount(li, count) {
    const span = li.querySelector('.cdash-facet-count');
    if (span) span.textContent = '(' + count + ')';
    li.classList.toggle('cdash-facet-zero', count === 0);
  }

  function countOf(li) {
    const span = li.querySelector('.cdash-facet-count');
    const m = span && span.textContent.match(/\d+/);
    return m ? parseInt(m[0], 10) : 0;
  }

  // Insert `node` into `parent` so that it follows the same order as in the
  // preview: before the first later sibling (in the preview) already present.
  function insertInOrder(parent, node, laterKeys, find, fallback) {
    for (const key of laterKeys) {
      const next = find(key);
      if (next) { parent.insertBefore(node, next); return; }
    }
    parent.insertBefore(node, fallback || null);
  }

  function merge(form, preview) {
    const current = new Map();
    form.querySelectorAll('details[data-cdash-facet]').forEach(function (d) {
      current.set(d.dataset.cdashFacet, d);
    });
    const incoming = Array.from(preview.querySelectorAll('details[data-cdash-facet]'));
    const incomingNames = incoming.map(function (d) { return d.dataset.cdashFacet; });
    const actions = form.querySelectorAll(':scope > .cdash-facets-actions');
    const bottom = actions.length ? actions[actions.length - 1] : null;

    incoming.forEach(function (newDetails, i) {
      const name = newDetails.dataset.cdashFacet;
      let details = current.get(name);
      if (!details) {
        // A whole facet the drawer lacks: insert it as the preview has it.
        details = document.importNode(newDetails, true);
        insertInOrder(form, details, incomingNames.slice(i + 1),
          function (n) { return current.get(n); }, bottom);
        current.set(name, details);
        const none = form.querySelector('.cdash-facets-none');
        if (none) none.remove();
        return;
      }
      const rows = rowsByValue(details);
      const list = details.querySelector('.cdash-facet-values');
      const newRows = Array.from(rowsByValue(newDetails).entries());
      const seen = new Set();
      newRows.forEach(function (entry, j) {
        const value = entry[0];
        const newLi = entry[1];
        seen.add(value);
        const li = rows.get(value);
        if (li) {
          setCount(li, countOf(newLi));
          return;
        }
        const added = document.importNode(newLi, true);
        insertInOrder(list, added, newRows.slice(j + 1).map(function (e) { return e[0]; }),
          function (v) { return rows.get(v); }, null);
        rows.set(value, added);
      });
      rows.forEach(function (li, value) {
        if (!seen.has(value)) setCount(li, 0);
      });
    });

    // A facet the preview lacks entirely: nothing in it would match.
    current.forEach(function (details, name) {
      if (incomingNames.indexOf(name) === -1) {
        rowsByValue(details).forEach(function (li) { setCount(li, 0); });
      }
    });
  }

  function preview(form) {
    if (controller) controller.abort();
    controller = new AbortController();
    const signal = controller.signal;

    const params = new URLSearchParams(new FormData(form));
    cdashDropEmptySearchParams(params);
    const query = params.toString();
    const url = form.getAttribute('action') + (query ? '?' + query : '');

    status('Counting…');
    const started = performance.now();
    fetch(cdashFacetsOnlyUrl(url), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'X-CDASH-Facets-Only': '1' },
      signal: signal,
    })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(function (html) {
        const ms = Math.round(performance.now() - started);
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const tpl = doc.querySelector('template#cdash-facets-source');
        const panel = tpl && tpl.content.querySelector('.cdash-facets-panel');
        if (!panel) throw new Error('no facets in the response');
        // The drawer may have been refilled by a page meanwhile.
        if (!form.isConnected) return;
        merge(form, tpl.content);
        const total = parseInt(panel.dataset.cdashTotal || '0', 10);
        status('Would match ' + itemsLabel(total) + ' · counted in ' + ms +
          ' ms. Apply filters to show them.');
        console.info('CDASH facet preview: ' + ms + ' ms, ' + total + ' items, ' + url);
      })
      .catch(function (err) {
        if (err.name === 'AbortError') return;
        console.error('CDASH: the facet counts could not be updated: ' + err.message);
        status('Counts could not be updated.');
      });
  }

  function syncToggle() {
    const box = drawer() && drawer().querySelector('.cdash-facets-live');
    if (box) box.checked = liveOn();
  }

  document.addEventListener('change', function (evt) {
    const target = evt.target;
    const form = target.closest && target.closest('#cdash-facets .cdash-facets-form');
    if (!form) return;
    if (target.matches('.cdash-facets-live')) {
      setLive(target.checked);
      if (!target.checked) {
        clearTimeout(timer);
        if (controller) controller.abort();
        status('');
      }
      return;
    }
    if (!liveOn() || !target.name) return;
    clearTimeout(timer);
    timer = setTimeout(function () { preview(form); }, DEBOUNCE_MS);
  });

  // A page refilled the drawer: it now shows a real search, not a preview.
  document.addEventListener('cdash:facetsInstalled', function () {
    clearTimeout(timer);
    if (controller) controller.abort();
    syncToggle();
  });
  syncToggle();

  // Apply's time, for comparison with the preview's.
  const applyStarted = new WeakMap();
  document.body.addEventListener('htmx:beforeRequest', function (evt) {
    const elt = evt.detail.elt;
    if (elt && elt.matches && elt.matches('#search-form, .cdash-facets-form')) {
      applyStarted.set(evt.detail.xhr, performance.now());
    }
  });
  document.body.addEventListener('htmx:afterRequest', function (evt) {
    const started = applyStarted.get(evt.detail.xhr);
    if (started !== undefined) {
      console.info('CDASH search (Apply): ' + Math.round(performance.now() - started) + ' ms');
    }
  });
})();

// ---------------------------------------------------------------------------
// PDF pages: a Document's PDF, inline on every browser.
//
// media-embeds.phtml renders a PDF as an <iframe class="cdash-pdf-frame"> with
// no src and two candidates: data-pdf, the raw file for the browser's own
// viewer, and data-viewer, the vendored PDF.js viewer for browsers without
// one -- Chrome on Android, whose frame was blank. The test is the one PDF
// Embed 1.3.1 uses: the browser says it has no viewer, or it is a phone or
// tablet (iOS reports a viewer but shows only the first page in a frame).
//
// Filled on load, on every swap and on every Back/Forward, since the template
// arrives with each of them. A frame already filled -- htmx's history cache
// keeps the attribute -- is left alone.
// ---------------------------------------------------------------------------
(function () {
  const needsViewer = navigator.pdfViewerEnabled === false ||
    /Android|iPad|iPhone|Mobi|Tablet/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function fillPdfFrames() {
    document.querySelectorAll('iframe.cdash-pdf-frame:not([src])').forEach(function (frame) {
      const src = needsViewer ? frame.dataset.viewer : frame.dataset.pdf;
      if (src) frame.src = src;
    });
  }

  document.body.addEventListener('htmx:afterSwap', fillPdfFrames);
  document.body.addEventListener('htmx:historyRestore', fillPdfFrames);
  fillPdfFrames();
})();
