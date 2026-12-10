<?php
declare(strict_types=1);

namespace App\Service;

final class FortiGateWifiSessions
{
    private const CONFIG = '/etc/radiusdesk-fortigate/config.json';

    public static function configForCloud(int $cloudId): ?array
    {
        if (!is_readable(self::CONFIG)) {
            return null;
        }

        $config = json_decode((string)file_get_contents(self::CONFIG), true);
        return is_array($config) && ($config['cloud_id'] ?? null) === $cloudId ? $config : null;
    }

    public function read(array $config): ?array
    {
        $origin = rtrim((string)($config['origin'] ?? ''), '/');
        $parts = parse_url($origin);
        $ip = $config['connect_ip'] ?? '';
        $caFile = $config['ca_file'] ?? '';
        $tokenFile = $config['token_file'] ?? '';
        $groups = $config['groups'] ?? [];
        if (($parts['scheme'] ?? null) !== 'https' || empty($parts['host']) ||
            array_diff(array_keys((array)$parts), ['scheme', 'host', 'port']) ||
            !filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) ||
            !is_readable($caFile) || !is_readable($tokenFile) || !is_array($groups) || !$groups) {
            return null;
        }

        $token = trim((string)file_get_contents($tokenFile));
        if (!preg_match('/\A[A-Za-z0-9._~-]+\z/', $token)) {
            return null;
        }

        $vdom = $config['vdom'] ?? 'root';
        $query = http_build_query(['vdom' => $vdom, 'include_wad' => 'false', 'include_fsso' => 'false']);
        $curl = curl_init($origin . '/api/v2/monitor/user/firewall?' . $query);
        if ($curl === false || !curl_setopt_array($curl, [
            CURLOPT_HTTPHEADER => ['Authorization: Bearer ' . $token, 'Accept: application/json'],
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_NOPROXY => '*',
            CURLOPT_CONNECTTIMEOUT_MS => 750,
            CURLOPT_TIMEOUT_MS => 2000,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_CAINFO => $caFile,
            CURLOPT_RESOLVE => [$parts['host'] . ':' . ($parts['port'] ?? 443) . ':' . $ip],
        ])) {
            return null;
        }
        $body = curl_exec($curl);
        if (!is_string($body) || curl_getinfo($curl, CURLINFO_RESPONSE_CODE) !== 200) {
            return null;
        }
        $response = json_decode($body, true);
        $results = $response['results'] ?? null;
        if (($response['status'] ?? null) !== 'success' || ($response['vdom'] ?? null) !== $vdom ||
            !is_array($results) || !array_is_list($results)) {
            return null;
        }

        return $this->summarize($results, $groups);
    }

    public function summarize(array $results, array $groups): ?array
    {
        $sessions = [];
        foreach ($results as $row) {
            if (!is_array($row) || !is_array($row['usergroup'] ?? null) || !is_string($row['username'] ?? null)) {
                return null;
            }
            foreach ($row['usergroup'] as $group) {
                if (($group['type'] ?? null) === 'group' && in_array($group['name'] ?? null, $groups, true)) {
                    $sessions[] = [
                        'username' => $row['username'],
                        'ip' => $row['ipaddr'] ?? '',
                        'group' => $group['name'],
                        'duration' => max(0, (int)($row['duration_secs'] ?? 0)),
                        'traffic' => max(0, (int)($row['traffic_vol_bytes'] ?? 0)),
                    ];
                    break;
                }
            }
        }
        return $sessions;
    }
}
