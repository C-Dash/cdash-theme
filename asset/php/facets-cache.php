<?php
/**
 * The whole collection's search facets for one site, from the saved copy
 * (Cdash\FacetsCache), so the Filters drawer opens at once instead of waiting
 * for AdvancedSearch to count them (about 9 s on production-sized data).
 *
 *   GET facets-cache.php?site=<slug>
 *
 * 200 with the facets template, exactly what /search answers to a
 * facets-only request, when a fresh copy exists; 404 otherwise. cdash-layout.js
 * then asks /search itself, and search.phtml saves what it renders for next
 * time. The layout gives this URL to everyone, logged-in users included:
 * nothing in CDASH is private, so every count is a visitor's.
 *
 * Like the other scripts here it lives under the theme folder, outside
 * Omeka's routing, until the planned CDASH module gives it a route.
 */

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method !== 'GET' && $method !== 'HEAD') {
    http_response_code(405);
    header('Allow: GET, HEAD');
    exit;
}

header('Cache-Control: no-store');

$slug = (string) ($_GET['site'] ?? '');

require __DIR__ . '/lib/bootstrap.php';

if (!Cdash\FacetsCache::validSlug($slug)) {
    http_response_code(400);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'A site slug is required.';
    exit;
}

try {
    $html = cdash_facets_cache(dirname(__DIR__, 2) . '/view')->read($slug);
} catch (\Throwable $e) {
    error_log('facets-cache.php: ' . $e->getMessage());
    $html = null;
}

if ($html === null) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    echo 'No fresh copy.';
    exit;
}

header('Content-Type: text/html; charset=utf-8');
header('X-CDASH-Facets-Cache: hit');
echo $html;
