<?php
namespace Cdash;

/**
 * A saved copy of one site's whole-collection search facets: the counts the
 * Filters drawer shows when it opens on a page that is not a search.
 *
 * AdvancedSearch takes about 9 s to count them on production-sized data (one
 * query per facet, each carrying every item ID), and the answer is the same
 * for every anonymous visitor until the collection changes. So
 * view/search/search.phtml saves the facets template it renders for such a
 * request, and asset/php/facets-cache.php serves it back while it is fresh.
 *
 * A copy is fresh while all of these hold:
 * - it is under TTL seconds old (a week). A safety net for value changes
 *   that touch no item's `modified`, such as SQL run by hand. GeoSync clears
 *   the copies itself when it changes anything (geosync-run.php);
 * - the fingerprint matches: the number of items, the latest item
 *   modification, and the size of the site's item pool. So an import, an
 *   edit, a deletion or an item-pool change shows at once;
 * - no template under view/search/ is newer than it, so a theme update
 *   never serves the old markup.
 *
 * Everyone reads the copy and anyone's count is saved, logged in or not
 * (2026-12-20, by decision: nothing in CDASH is private, so a logged-in
 * user's counts are a visitor's). Should private items or values ever be
 * wanted, this must change: a logged-in count would show visitors their
 * totals.
 *
 * Kept in Omeka's files/cdash-cache/ (dir()), which in CDASH's containers is
 * on the persist volume (omeka-s/files links to persist/files), so a restart
 * keeps it. Not the theme folder, which the dev instances mount read-only.
 * files/ is served on the web, so the folder gets an .htaccess refusing all
 * access; the copy is read only through asset/php/facets-cache.php. A file's
 * name includes the theme's real path, so two theme folders never share a
 * copy.
 */
class FacetsCache
{
    /** Seconds a copy stays fresh at most. */
    const TTL = 604800;

    const HTACCESS = "# Written by the CDASH theme (Cdash\\FacetsCache): no web access.\n"
        . "<IfModule mod_authz_core.c>\n    Require all denied\n</IfModule>\n"
        . "<IfModule !mod_authz_core.c>\n    Order allow,deny\n    Deny from all\n</IfModule>\n";

    /** Where copies are kept: files/cdash-cache under the given Omeka folder. */
    public static function dir(string $omekaPath): string
    {
        return rtrim($omekaPath, '/') . '/files/cdash-cache';
    }

    /** @var Db */
    private $db;
    /** @var string */
    private $dir;
    /** @var string */
    private $viewDir;

    /**
     * @param string $dir     where copies are kept (self::dir())
     * @param string $viewDir the theme's view/ folder
     */
    public function __construct(Db $db, string $dir, string $viewDir)
    {
        $this->db = $db;
        $this->dir = rtrim($dir, '/');
        $this->viewDir = realpath($viewDir) ?: $viewDir;
    }

    public static function validSlug(string $slug): bool
    {
        return (bool) preg_match('/^[A-Za-z0-9_-]+$/', $slug);
    }

    /** The saved template, or null when there is no fresh copy. */
    public function read(string $siteSlug): ?string
    {
        $file = $this->path($siteSlug);
        if (!is_file($file)) {
            return null;
        }
        $data = json_decode((string) file_get_contents($file), true);
        if (!is_array($data) || !isset($data['created'], $data['fingerprint'], $data['html'])) {
            return null;
        }
        if (time() - (int) $data['created'] > self::TTL
            || (int) $data['created'] < $this->templatesModified()
            || $data['fingerprint'] !== $this->fingerprint($siteSlug)
        ) {
            return null;
        }
        return (string) $data['html'];
    }

    /** Save a template; written whole and renamed, so a reader never sees half. */
    public function write(string $siteSlug, string $html): void
    {
        $fingerprint = $this->fingerprint($siteSlug);
        if ($fingerprint === null || !$this->ensureDir()) {
            return;
        }
        $file = $this->path($siteSlug);
        $tmp = $file . '.' . getmypid() . '.tmp';
        $json = json_encode(['created' => time(), 'fingerprint' => $fingerprint, 'html' => $html]);
        if ($json === false || file_put_contents($tmp, $json) === false) {
            return;
        }
        if (!rename($tmp, $file)) {
            @unlink($tmp);
        }
    }

    /** Delete a site's copy, if any; the next count saves a fresh one. */
    public function clear(string $siteSlug): void
    {
        $file = $this->path($siteSlug);
        if (is_file($file)) {
            @unlink($file);
        }
    }

    /** The folder, with its .htaccess; false when it cannot be made. */
    private function ensureDir(): bool
    {
        if (!is_dir($this->dir)) {
            // World-writable like the rest of files/: GeoSync run by hand as
            // root may make it, and the web server must still write in it.
            if (!@mkdir($this->dir, 0777, true) && !is_dir($this->dir)) {
                error_log('Cdash\FacetsCache: cannot create ' . $this->dir);
                return false;
            }
            @chmod($this->dir, 0777);
        }
        $htaccess = $this->dir . '/.htaccess';
        if (!is_file($htaccess)) {
            @file_put_contents($htaccess, self::HTACCESS);
        }
        return true;
    }

    /** What the copy depends on, or null for an unknown site. */
    public function fingerprint(string $siteSlug): ?string
    {
        $siteId = $this->db->scalar('SELECT id FROM site WHERE slug = ?', [$siteSlug]);
        if ($siteId === null) {
            return null;
        }
        $items = $this->db->query(
            'SELECT COUNT(*) AS n, MAX(modified) AS m FROM resource WHERE resource_type = ?',
            ['Omeka\Entity\Item']
        )[0] ?? ['n' => 0, 'm' => null];
        $pool = $this->db->scalar('SELECT COUNT(*) FROM item_site WHERE site_id = ?', [(int) $siteId]);
        return md5(implode('|', [$siteId, $items['n'], $items['m'], $pool]));
    }

    private function path(string $siteSlug): string
    {
        return $this->dir . '/cdash-facets-' . md5($this->viewDir . '|' . $siteSlug) . '.json';
    }

    private function templatesModified(): int
    {
        $latest = 0;
        foreach (glob($this->viewDir . '/search/*.phtml') ?: [] as $file) {
            $latest = max($latest, (int) filemtime($file));
        }
        return $latest;
    }
}
