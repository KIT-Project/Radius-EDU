<?php
declare(strict_types=1);

namespace App\Service;

use Cake\Cache\Cache;
use Cake\Database\Connection;

final class FortiGateAccountingReconciler
{
    private const STALE_MINUTES = 10;
    private const MAX_CLOSE_PER_RUN = 500;

    public function run(Connection $db, array $config, bool $dryRun): ?array
    {
        $scope = $config['accounting_reconciliation'] ?? [];
        $nasIp = $scope['nas_ip'] ?? '';
        $nasIdentifier = $scope['nas_identifier'] ?? '';
        $realms = $scope['realms'] ?? [];
        if (!filter_var($nasIp, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) ||
            !is_string($nasIdentifier) || $nasIdentifier === '' || !is_array($realms) || !$realms) {
            return null;
        }

        $key = 'fortigate_accounting_' . hash('sha256', json_encode([$nasIp, $nasIdentifier, $realms, $config['vdom'] ?? 'root']));
        $lock = substr($key, 0, 64);
        if (!(int)$db->execute('SELECT GET_LOCK(?, 0)', [$lock])->fetch('num')[0]) {
            return null;
        }

        try {
            $ips = (new FortiGateWifiSessions())->activeIpv4($config);
            if ($ips === null) {
                if (!$dryRun) {
                    Cache::delete($key);
                }
                return null;
            }
            $now = time();
            $placeholders = implode(',', array_fill(0, count($realms), '?'));
            $staleAfter = self::STALE_MINUTES;
            $rows = $db->execute(
                "SELECT radacctid, username, framedipaddress, acctstarttime, acctupdatetime
                 FROM radacct
                 WHERE nasipaddress = ? AND nasidentifier = ? AND realm IN ($placeholders)
                   AND acctstoptime IS NULL
                   AND COALESCE(acctupdatetime, acctstarttime) < NOW() - INTERVAL $staleAfter MINUTE
                 ORDER BY COALESCE(acctupdatetime, acctstarttime) DESC, radacctid DESC",
                array_merge([$nasIp, $nasIdentifier], $realms)
            )->fetchAll('assoc');

            $previous = Cache::read($key);
            $age = $now - (int)($previous['sampledAt'] ?? 0);
            $previousRows = $age >= 45 && $age <= 150 ? ($previous['rows'] ?? []) : [];
            $missing = [];
            $confirmed = [];
            foreach ($rows as $row) {
                $ip = $row['framedipaddress'];
                $username = $row['username'];
                if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) || $ip === '0.0.0.0' ||
                    !is_string($username) || $username === '' ||
                    isset($ips[$ip]['']) || isset($ips[$ip][strtolower($username)])) {
                    continue;
                }
                $id = (int)$row['radacctid'];
                $identity = [$username, $ip, $row['acctstarttime'], $row['acctupdatetime']];
                $missing[$id] = $identity;
                if (($previousRows[$id] ?? null) === $identity) {
                    $confirmed[$id] = $identity;
                }
            }

            $closed = 0;
            if (!$dryRun) {
                foreach (array_slice($confirmed, 0, self::MAX_CLOSE_PER_RUN, true) as $id => [$username, $ip, $start, $update]) {
                    // A Start, Interim or Stop received since the snapshot takes precedence.
                    $affected = $db->execute(
                        "UPDATE radacct
                         SET acctstoptime = COALESCE(acctupdatetime, acctstarttime),
                             acctterminatecause = 'FortiGate-Session-Reconciled'
                         WHERE radacctid = ? AND nasipaddress = ? AND nasidentifier = ?
                           AND BINARY username = ? AND framedipaddress = ?
                           AND acctstarttime <=> ? AND acctupdatetime <=> ?
                           AND acctstoptime IS NULL",
                        [$id, $nasIp, $nasIdentifier, $username, $ip, $start, $update]
                    )->rowCount();
                    $closed += $affected;
                    unset($missing[$id]);
                }
                Cache::write($key, ['sampledAt' => $now, 'rows' => $missing]);
            }
            return ['active_ips' => count($ips), 'missing' => count($missing), 'confirmed' => count($confirmed), 'closed' => $closed];
        } finally {
            $db->execute('SELECT RELEASE_LOCK(?)', [$lock]);
        }
    }
}
