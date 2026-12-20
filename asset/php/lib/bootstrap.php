<?php
/**
 * Loads the Cdash\ library for the scripts in asset/php (geosync, geoaudit,
 * places-geojson).
 *
 * The library separates three things the scripts used to mix in every block:
 * the SQL (Schema, WorkingTables, Sync, Audit), running it (the Db
 * interface), and printing HTML (left to the scripts). It is written to move
 * into the planned CDASH module: the classes would go to its src/ as they
 * are, a DBAL Db over Omeka\Connection would replace MysqliDb, and module
 * routes and views would replace these scripts and _require-admin.php.
 *
 * Functions and classes only, no output -- and not to be requested directly.
 */

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    http_response_code(404);
    exit;
}

spl_autoload_register(function (string $class): void {
    if (strncmp($class, 'Cdash\\', 6) === 0) {
        $file = __DIR__ . '/' . str_replace('\\', '/', $class) . '.php';
        if (is_file($file)) {
            require $file;
        }
    }
});

/**
 * Now, for the top of a report, in Omeka's own time zone (Admin > Settings >
 * Time zone). The container's PHP runs in UTC, which read five hours off in
 * Cambridge. $app is the Omeka application _require-admin.php boots; without
 * one (a CLI test) it falls back to UTC, and says so. $time, a Unix
 * timestamp, formats that moment instead of now.
 */
function cdash_report_time($app = null, ?int $time = null): string
{
    $zone = 'UTC';
    if ($app) {
        try {
            $zone = $app->getServiceManager()->get('Omeka\Settings')->get('time_zone') ?: 'UTC';
        } catch (\Throwable $e) {
            $zone = 'UTC';
        }
    }
    try {
        $tz = new \DateTimeZone($zone);
    } catch (\Throwable $e) {
        $tz = new \DateTimeZone('UTC');
    }
    $when = $time === null ? new \DateTime('now', $tz) : (new \DateTime('@' . $time))->setTimezone($tz);
    return $when->format('l, F j, Y H:i:s T');
}

/**
 * The database Omeka uses, as a Cdash\Db: read from Omeka's own
 * config/database.ini, the file Omeka itself connects with. Every Omeka
 * install has that file. It used to read
 * /var/www/html/persist/config/database.ini, which only CDASH's own Docker
 * images have: there omeka-s/config is a symlink to persist/config (so on
 * the Azure app the file lives on the persistent share), and the two paths
 * name the same file. The path is absolute for the reason _require-admin.php
 * gives: __DIR__ resolves into persist/, not under Omeka.
 */
function cdash_db(): \Cdash\Db
{
    return \Cdash\MysqliDb::fromIni(cdash_omeka_path() . '/config/database.ini');
}

/**
 * Omeka's folder: CDASH_OMEKA_PATH when a script sets it (geosync-run.php,
 * --omeka), else Omeka's own OMEKA_PATH inside a template, else the Docker
 * images' /var/www/html/omeka-s (for the scripts Apache serves directly).
 */
function cdash_omeka_path(): string
{
    if (defined('CDASH_OMEKA_PATH')) {
        return CDASH_OMEKA_PATH;
    }
    return defined('OMEKA_PATH') ? OMEKA_PATH : '/var/www/html/omeka-s';
}

/** The Filters drawer's saved facets, for a theme's view/ folder. */
function cdash_facets_cache(string $viewDir): \Cdash\FacetsCache
{
    return new \Cdash\FacetsCache(
        cdash_db(),
        \Cdash\FacetsCache::dir(cdash_omeka_path()),
        $viewDir
    );
}
