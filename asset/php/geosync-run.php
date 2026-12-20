<?php
/**
 * GeoSync's background process: runs Cdash\Sync on the whole collection.
 * Reports through Cdash\BackgroundRun, which geosync.php reads.
 *
 * Then, when anything changed, it clears the saved copy of the Filters
 * drawer's whole-collection counts (Cdash\FacetsCache) for every site using
 * this theme, since the sync changes values without touching `modified`,
 * and counts them again at once by asking the site's search page for them as
 * an anonymous visitor, so no visitor waits for the count. That request goes
 * to --base-url (default http://localhost, Apache inside the container). If
 * it fails, the copy is simply cleared and the next visitor's drawer counts
 * and saves it, as after a restart.
 *
 * geosync.php starts it detached, as Omeka starts its jobs:
 *
 *   php geosync-run.php --omeka=/var/www/html/omeka-s > /dev/null 2>&1 &
 *
 * It can also be run by hand from the container's shell; the page then shows
 * that run like any other. Command line only: over the web it answers 404,
 * since Apache serves this folder directly and the work is not for visitors.
 * Exits 1 if another run holds the lock, or if the sync failed.
 *
 * Keyword search is NOT re-indexed unless --reindex is given (off since
 * 2026-12-14, by choice, while the sync's own timing on production-sized
 * data is settled). Direct SQL never reaches Omeka's full-text index, so
 * titles the sync rewrites stay indexed under their old text until a
 * re-index: Admin > Settings, "Index full-text search", or --reindex here,
 * which runs it as an Omeka job (Admin > Jobs). The page's button never
 * passes it.
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

$opts = getopt('', ['omeka:', 'base-url:', 'reindex']);
$reindex = isset($opts['reindex']);
$baseUrl = rtrim($opts['base-url'] ?? 'http://localhost', '/');
$omekaPath = rtrim($opts['omeka'] ?? '/var/www/html/omeka-s', '/');
if (!defined('CDASH_OMEKA_PATH')) {
    // Read by cdash_db(), so the sync uses the database Omeka uses.
    define('CDASH_OMEKA_PATH', $omekaPath);
}

require __DIR__ . '/lib/bootstrap.php';

$run = new Cdash\BackgroundRun(sys_get_temp_dir(), 'geosync', __DIR__);
if (!$run->lock()) {
    fwrite(STDERR, "GeoSync is already running.\n");
    exit(1);
}

$previous = $run->read() ?? [];
$state = [
    'state' => 'running',
    'pid' => getmypid(),
    'by' => $previous['by'] ?? 'command line',
    'requested' => $previous['requested'] ?? time(),
    'started' => time(),
];
$run->write($state);

try {
    $db = cdash_db();
    $result = Cdash\Sync::run($db, new Cdash\Schema($db));
} catch (\Throwable $e) {
    error_log('geosync-run.php: ' . $e);
    $run->write(['state' => 'failed', 'error' => $e->getMessage(), 'finished' => time()] + $state);
    fwrite(STDERR, 'GeoSync failed; nothing was changed: ' . $e->getMessage() . "\n");
    exit(1);
}

$state = ['result' => $result, 'synced' => time()] + $state;

if ($result['changed'] > 0) {
    $state['state'] = 'facets';
    $run->write($state);
    $state['facets'] = cdash_refresh_facets($db, $baseUrl);
}

// Only with --reindex (see above). Direct SQL never reaches Omeka's
// full-text index, which keyword search reads. Run here, synchronously, as an
// Omeka job record, so it appears in Admin > Jobs; the job ID is written
// first, so the page can link to it while it runs.
if ($reindex && $result['changed'] > 0) {
    try {
        require $omekaPath . '/bootstrap.php';
        $app = \Omeka\Mvc\Application::init(require OMEKA_PATH . '/application/config/application.config.php');
        $services = $app->getServiceManager();
        $em = $services->get('Omeka\EntityManager');

        $job = new \Omeka\Entity\Job;
        $job->setStatus(\Omeka\Entity\Job::STATUS_STARTING);
        $job->setClass(\Omeka\Job\IndexFulltextSearch::class);
        $job->setArgs(null);
        $em->persist($job);
        $em->flush();
        $jobId = $job->getId();

        $state['state'] = 'reindexing';
        $state['reindex'] = ['job' => $jobId];
        $run->write($state);

        $services->get('Omeka\Job\Dispatcher')
            ->send($job, $services->get('Omeka\Job\DispatchStrategy\Synchronous'));
        $state['reindex']['status'] = $em->find(\Omeka\Entity\Job::class, $jobId)->getStatus();
    } catch (\Throwable $e) {
        error_log('geosync-run.php re-index: ' . $e);
        $state['reindex'] = ($state['reindex'] ?? []) + ['error' => $e->getMessage()];
    }
}

$state['state'] = 'done';
$state['finished'] = time();
$run->write($state);

echo 'GeoSync done: ', $result['changed'], ' changes, ', $result['places'], ' Places, ',
    $result['documents'], " Documents.\n";

/**
 * Clear and re-count the saved whole-collection facets of each site using
 * this theme. Returns [slug => 'counted' | 'cleared'], 'cleared' meaning the
 * count did not save a fresh copy (the next visitor's drawer will).
 */
function cdash_refresh_facets(Cdash\Db $db, string $baseUrl): array
{
    $themeDir = dirname(__DIR__, 2);
    $out = [];
    try {
        $cache = new Cdash\FacetsCache($db, Cdash\FacetsCache::dir(cdash_omeka_path()), $themeDir . '/view');
        $slugs = array_column(
            $db->query('SELECT slug FROM site WHERE theme = ? ORDER BY id', [basename($themeDir)]),
            'slug'
        );
    } catch (\Throwable $e) {
        error_log('geosync-run.php facets: ' . $e);
        return [];
    }
    foreach ($slugs as $slug) {
        $cache->clear($slug);
        // What the drawer asks for (cdashFacetsOnlyUrl() in cdash-layout.js):
        // the facets alone, with the cheap sort. No cookie, so anonymous,
        // which search.phtml always saves.
        $url = $baseUrl . '/s/' . rawurlencode($slug) . '/search?sort=' . rawurlencode('relevance desc');
        $context = stream_context_create(['http' => [
            'method' => 'GET',
            'header' => "X-CDASH-Facets-Only: 1\r\n",
            'timeout' => 300,
            'ignore_errors' => true,
        ]]);
        $body = @file_get_contents($url, false, $context);
        if ($body === false) {
            error_log('geosync-run.php facets: could not fetch ' . $url);
        }
        $out[$slug] = $cache->read($slug) !== null ? 'counted' : 'cleared';
    }
    return $out;
}
