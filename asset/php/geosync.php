<?php
/**
 * GeoSync: makes every Place's derived values, and every Document's copies of
 * its Place -- point, title, street sort key, inherited properties -- true
 * again. The work is Cdash\Sync (lib/Cdash/Sync.php).
 *
 * The work runs in the background (2026-12-13). On production-sized data it
 * takes minutes, and Azure's front end drops a web request after about 230 s:
 * the page ended in a 504 while PHP carried on unseen, and the keyword-search
 * re-index it should have queued was never queued. So this page:
 *
 * - shows the state of the last run (Cdash\BackgroundRun), refreshing itself
 *   every few seconds while one is in progress;
 * - starts a run when its button is pressed (POST), by launching
 *   geosync-run.php as a detached PHP process, the way Omeka launches its own
 *   jobs, then redirects back here.
 *
 * geosync-run.php does the sync. It re-indexes keyword search only when run
 * by hand with --reindex, which this page never passes (see that file).
 *
 * Opening the page no longer starts a sync by itself: a refresh, or the
 * admin bar link opened twice, would otherwise start another run.
 */

// Must come first: it sets a response code before any output, and it boots
// Omeka, leaving $cdashApp and $cdashAuth.
require __DIR__ . '/_require-admin.php';
require __DIR__ . '/lib/bootstrap.php';

$h = fn ($s) => htmlspecialchars((string) $s, ENT_QUOTES, 'UTF-8');
$services = $cdashApp->getServiceManager();
$run = new Cdash\BackgroundRun(sys_get_temp_dir(), 'geosync', __DIR__);
$self = strtok($_SERVER['REQUEST_URI'] ?? 'geosync.php', '?');

/** Launch geosync-run.php detached. Returns an error message, or null. */
function cdash_start_geosync($services, Cdash\BackgroundRun $run, string $by): ?string
{
    if ($run->isActive()) {
        return null;   // already running: just show it
    }
    $cli = $services->get('Omeka\Cli');
    // The PHP Omeka's own jobs use: the configured path, else the one found.
    $phpPath = $services->get('Config')['cli']['phpcli_path'] ?? null;
    $phpPath = $phpPath ? $cli->validateCommand($phpPath) : $cli->getCommandPath('php');
    if (!$phpPath) {
        return 'Cannot find the PHP command line, which Omeka\'s background jobs also need.';
    }
    $run->write(['state' => 'starting', 'requested' => time(), 'by' => $by]);
    $command = sprintf(
        '%s %s --omeka=%s > /dev/null 2>&1 &',
        escapeshellcmd($phpPath),
        escapeshellarg(__DIR__ . '/geosync-run.php'),
        escapeshellarg(OMEKA_PATH)
    );
    if ($cli->execute($command) === false) {
        $run->write(['state' => 'failed', 'error' => 'The background process could not be started.', 'finished' => time()]);
        return 'The background process could not be started.';
    }
    return null;
}

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
    // Only from this page: a form elsewhere must not start a run with an
    // administrator's login (the browser sends Origin on a POST).
    $origin = $_SERVER['HTTP_ORIGIN'] ?? $_SERVER['HTTP_REFERER'] ?? '';
    if (parse_url($origin, PHP_URL_HOST) !== parse_url('//' . ($_SERVER['HTTP_HOST'] ?? ''), PHP_URL_HOST)) {
        http_response_code(403);
        header('Content-Type: text/plain; charset=utf-8');
        exit("Forbidden: start GeoSync from its own page.\n");
    }
    $error = cdash_start_geosync($services, $run, $cdashAuth->getIdentity()->getEmail());
    if ($error === null) {
        header('Location: ' . $self, true, 303);
        exit;
    }
}

$state = $run->read();
$active = $run->isActive($state);
$time = fn ($t) => $t ? cdash_report_time($cdashApp, (int) $t) : '';
$minutes = function ($from, $to = null) {
    $s = max(0, (int) ($to ?? time()) - (int) $from);
    return $s < 90 ? $s . ' seconds' : round($s / 60, 1) . ' minutes';
};

echo '<!doctype html><html><head><meta charset="utf-8"><title>GeoSync</title>';
if ($active) {
    echo '<meta http-equiv="refresh" content="5">';
}
echo '</head><body>';
echo '<h1>GeoSync: Synchronize Place updates to Documents</h1>';
echo '<p>Now: ' . $h(cdash_report_time($cdashApp)) . '</p>';

if (!empty($error)) {
    echo '<p style="color:red"><b>GeoSync could not start.</b><br>' . $h($error) . '</p>';
}

$report = function (array $result) use ($h) {
    echo '<p><b>Item Summary:</b><br>';
    echo $h($result['places']) . ' Place items<br>';
    echo $h($result['documents']) . ' Document items<br>';
    echo $h($result['places'] + $result['documents']) . ' Total items</p>';
    echo '<p><b>Updates:</b><br>';
    if ((int) $result['changed'] === 0) {
        echo 'None: everything was already in sync.';
    } else {
        foreach ($result['changes'] as $label => $count) {
            if ($count > 0) {
                echo $h($count) . ' ' . $h($label) . '<br>';
            }
        }
    }
    echo '</p>';
};

$facets = function (array $state) use ($h) {
    if (empty($state['facets'])) {
        return;
    }
    foreach ($state['facets'] as $slug => $how) {
        echo '<p>Filters drawer counts for site "' . $h($slug) . '": '
            . ($how === 'counted'
                ? 'counted again and saved.'
                : 'cleared; the next visitor to open the drawer will count them (it takes a few seconds).')
            . '</p>';
    }
};

$reindex = function (array $state) use ($h) {
    if (empty($state['reindex'])) {
        if (($state['result']['changed'] ?? 0) > 0) {
            echo '<p>Keyword search was not re-indexed, so it may still find the old titles. '
                . 'To re-index: Admin &gt; Settings, tick "Index full-text search" and save.</p>';
        }
        return;
    }
    $r = $state['reindex'];
    if (!empty($r['job'])) {
        $link = '<a href="/admin/job/' . $h($r['job']) . '" target="omeka_admin">job #' . $h($r['job']) . '</a>';
        if (($state['state'] ?? '') === 'reindexing') {
            echo '<p>Keyword search is being re-indexed so it finds the updated titles and values: ' . $link . '.</p>';
        } else {
            echo '<p>Keyword search re-index: ' . $link . ', ' . $h($r['status'] ?? 'see the job') . '.</p>';
        }
    }
    if (!empty($r['error'])) {
        echo '<p style="color:red">The keyword-search re-index failed (' . $h($r['error']) . '). '
            . 'Run it from Admin &gt; Settings: tick "Index full-text search" and save.</p>';
    }
};

switch ($active ? ($state['state'] ?? '') : ($state['state'] ?? 'none')) {
    case 'starting':
        echo '<p><b>GeoSync is starting</b>, requested ' . $h($time($state['requested'])) . ' by ' . $h($state['by'] ?? '') . '.</p>';
        break;
    case 'running':
        echo '<p><b>GeoSync is running</b>: started ' . $h($time($state['started']))
            . ' (' . $h($minutes($state['started'])) . ' ago) by ' . $h($state['by'] ?? '') . '.</p>';
        echo '<p>It takes several minutes on the full collection. This page refreshes itself; you may also close it and come back.</p>';
        break;
    case 'facets':
        echo '<p><b>GeoSync is done</b> (' . $h($minutes($state['started'], $state['synced'] ?? null)) . '); '
            . 'the Filters drawer\'s saved counts are being counted again.</p>';
        $report($state['result']);
        break;
    case 'reindexing':
        echo '<p><b>GeoSync is done</b> (' . $h($minutes($state['started'], $state['synced'] ?? null)) . '); '
            . 'the keyword-search re-index is still running.</p>';
        $report($state['result']);
        $facets($state);
        $reindex($state);
        break;
    case 'done':
        echo '<p><b>Last run:</b> started ' . $h($time($state['started'])) . ' by ' . $h($state['by'] ?? '')
            . ', finished ' . $h($time($state['finished'])) . ' (' . $h($minutes($state['started'], $state['finished'])) . ').</p>';
        $report($state['result']);
        $facets($state);
        $reindex($state);
        break;
    case 'failed':
        echo '<p style="color:red"><b>The last run failed; nothing was changed.</b> '
            . ($state['finished'] ?? null ? $h($time($state['finished'])) . '<br>' : '') . $h($state['error'] ?? '') . '</p>';
        break;
    case 'none':
        echo '<p>No run since the server last restarted.</p>';
        break;
    default:
        // A state left by a process that is gone: it was stopped part-way.
        echo '<p style="color:red"><b>The last run stopped before finishing</b> (state "' . $h($state['state'] ?? '?')
            . '", started ' . $h($time($state['started'] ?? $state['requested'] ?? null)) . '). '
            . 'The sync is one transaction, so if it stopped during the sync nothing was changed. '
            . 'If it stopped during the re-index, run that from Admin &gt; Settings.</p>';
}

if (!$active) {
    echo '<form method="post" action="' . $h($self) . '">'
        . '<button type="submit">Run GeoSync now</button></form>';
    echo '<p>It runs in the background: this page shows its progress, and its report when it is done.</p>';
}

echo '</body></html>';
