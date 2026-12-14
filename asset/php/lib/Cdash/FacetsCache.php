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
 * - it is under TTL seconds old. A safety net for value changes that touch
 *   no item's `modified`: SQL run by hand, or a GeoSync run on another
 *   instance (each has its own temporary folder). GeoSync clears this
 *   instance's copies itself when it changes anything (geosync-run.php);

 * - the fingerprint matches: the number of items, the latest item
 *   modification, and the size of the site's item pool. So an import, an
 *   edit, a deletion or an item-pool change shows at once;
 * - no template under view/search/ is newer than it, so a theme update
 *   never serves the old markup.
 *
 * Only public counts are ever saved: search.phtml writes for anonymous
 * visitors only, and the layout offers the cached URL to them only.
 *
 * The file lives in the system temporary folder, not the theme folder,
 * which the dev instances mount read-only. Its name includes the theme's
 * real path, so two theme folders never share a copy.
 */
class FacetsCache
{
    /** Seconds a copy stays fresh at most. */
    const TTL = 86400;

    /** @var Db */
    private $db;
    /** @var string */
    private $dir;
    /** @var string */
    private $viewDir;

    /**
     * @param string $dir     where copies are kept (sys_get_temp_dir())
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
        if ($fingerprint === null) {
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
