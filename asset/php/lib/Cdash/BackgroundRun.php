<?php
namespace Cdash;

/**
 * The state of a tool that runs as a detached PHP process, kept in a small
 * JSON file both the web page and the process read and write.
 *
 * Why: GeoSync takes minutes on production-sized data, and Azure's front end
 * drops a web request after about 230 s (504). PHP carried on, but the page
 * was lost, and with it the report and the re-index it should have queued.
 * geosync.php now starts asset/php/geosync-run.php in the background, as
 * Omeka starts its own jobs (Omeka\Job\DispatchStrategy\PhpCli), and shows
 * this state until the run is done.
 *
 * It cannot be an Omeka job itself: Omeka's background process loads only
 * Omeka's and modules' classes, and this code lives in the theme. The planned
 * CDASH module would make it one.
 *
 * The state is one of:
 *   starting    the page has launched the process (requested, by)
 *   running     the process has started its work (pid, started)
 *   facets      the sync is done; the drawer's saved counts are being redone (result)
 *   reindexing  the sync is done; Omeka's re-index job is running (result, reindex)
 *   done        finished (result, finished; reindex when anything changed)
 *   failed      the work threw (error, finished)
 *
 * The files live in the system temporary folder: lost on a container
 * restart, which only forgets the last report. The lock is an flock() the
 * process holds while it runs, so two runs can never overlap, whatever the
 * state file says.
 */
class BackgroundRun
{
    /** A run still "starting" after this many seconds never started. */
    const START_GRACE = 60;

    /** @var string */
    private $base;

    /** @var resource|null */
    private $lock;

    /**
     * @param string $dir  where the files go (sys_get_temp_dir())
     * @param string $name the tool, e.g. "geosync"
     * @param string $key  what keeps installs apart, e.g. the script folder
     */
    public function __construct(string $dir, string $name, string $key)
    {
        $this->base = rtrim($dir, '/') . '/cdash-' . $name . '-' . md5(realpath($key) ?: $key);
    }

    /** The last state written, or null when there is none. */
    public function read(): ?array
    {
        $file = $this->base . '.json';
        if (!is_file($file)) {
            return null;
        }
        $state = json_decode((string) file_get_contents($file), true);
        return is_array($state) ? $state : null;
    }

    /** Replace the state; written whole and renamed, so a reader never sees half. */
    public function write(array $state): void
    {
        $file = $this->base . '.json';
        $tmp = $file . '.' . getmypid() . '.tmp';
        if (file_put_contents($tmp, json_encode($state)) !== false && !rename($tmp, $file)) {
            @unlink($tmp);
        }
    }

    /**
     * Whether a run is in progress: its process is alive, or the page started
     * one less than START_GRACE seconds ago and it has not reported yet.
     */
    public function isActive(?array $state = null): bool
    {
        $state = $state ?? $this->read();
        if (!$state) {
            return false;
        }
        switch ($state['state'] ?? '') {
            case 'starting':
                return time() - (int) ($state['requested'] ?? 0) < self::START_GRACE;
            case 'running':
            case 'facets':
            case 'reindexing':
                return self::processAlive((int) ($state['pid'] ?? 0));
            default:
                return false;
        }
    }

    /**
     * Take the run lock, for the process doing the work. False when another
     * run holds it. Held until the process exits.
     */
    public function lock(): bool
    {
        $handle = fopen($this->base . '.lock', 'c');
        if (!$handle || !flock($handle, LOCK_EX | LOCK_NB)) {
            return false;
        }
        $this->lock = $handle;
        return true;
    }

    private static function processAlive(int $pid): bool
    {
        if ($pid <= 0) {
            return false;
        }
        if (function_exists('posix_kill')) {
            return posix_kill($pid, 0);
        }
        return file_exists('/proc/' . $pid);
    }
}
