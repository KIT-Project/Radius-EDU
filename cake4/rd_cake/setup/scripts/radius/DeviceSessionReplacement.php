<?php
/** Per-user serialized oldest-first replacement, with NAS-confirmed stale-session recovery. */
class DeviceSessionReplacement
{
    private const SESSION_NOT_FOUND = 'session-not-found';
    private const STALE_AFTER_MINUTES = 10;

    private PDO $db;
    private $send;
    public function __construct(PDO $db, ?callable $send = null) {
        $this->db = $db;
        $this->send = $send ?? [$this, 'disconnect'];
    }
    private function rows(string $sql, array $params): array {
        $s = $this->db->prepare($sql); $s->execute($params); return $s->fetchAll(PDO::FETCH_ASSOC);
    }
    private function active(string $username): array {
        $staleAfter = self::STALE_AFTER_MINUTES;
        return $this->rows("SELECT nasipaddress, MIN(framedipaddress) AS framedipaddress, MIN(nasidentifier) AS nasidentifier,
                MIN(acctstarttime) AS oldest, MIN(radacctid) AS first_id, MAX(radacctid) AS last_id,
                MIN(BINARY username) AS accounting_username,
                COUNT(DISTINCT BINARY username) AS username_count,
                MIN(REPLACE(REPLACE(UPPER(callingstationid),':',''),'-','')) AS mac,
                COUNT(DISTINCT COALESCE(REPLACE(REPLACE(UPPER(callingstationid),':',''),'-',''),'')) AS mac_count,
                COUNT(DISTINCT COALESCE(nasidentifier,'')) AS nas_count,
                MIN(COALESCE(COALESCE(acctupdatetime,acctstarttime)<NOW()-INTERVAL $staleAfter MINUTE,0)) AS stale
            FROM radacct WHERE username=? AND acctstoptime IS NULL
            GROUP BY nasipaddress, COALESCE(CONCAT('ip:',NULLIF(NULLIF(framedipaddress,''),'0.0.0.0')),
                CONCAT('mac:',NULLIF(LOWER(REPLACE(REPLACE(callingstationid,':',''),'-','')),'')),CONCAT('session:',acctuniqueid))
            ORDER BY oldest ASC, first_id ASC", [$username]);
    }
    public function replace(string $username, string $ip, string $nas): void {
        if ($username === '' || strlen($username) > 253 || preg_match('/[\x00-\x1f]/', $username)) throw new RuntimeException('Invalid user');
        $lock = 'school-device:'.substr(hash('sha256', strtolower($username)), 0, 48);
        $got = $this->rows('SELECT GET_LOCK(?, 2) AS locked', [$lock]);
        if (($got[0]['locked'] ?? 0) != 1) throw new RuntimeException('Busy');
        try {
            $users = $this->rows('SELECT session_limit,cloud_id FROM permanent_users WHERE username=?', [$username]);
            if (!$users) return; // Vouchers and other authentication backends have no per-user school limit.
            if (count($users) !== 1) throw new RuntimeException('Ambiguous user');
            $limit = (int)$users[0]['session_limit'];
            if ($limit <= 0) return;
            $deadline = microtime(true) + 9;
            while (true) {
                $devices = $this->active($username);
                // Only an explicit NAS/IP match proves reauthentication of the same device.
                $devices = array_values(array_filter($devices, fn($d) => !(
                    filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) && $ip !== '0.0.0.0' &&
                    $d['framedipaddress'] === $ip && $d['nasipaddress'] === $nas)));
                if (count($devices) < $limit) return;
                if (microtime(true) >= $deadline) throw new RuntimeException('Timed out');
                $old = $devices[0];
                if ($old['framedipaddress'] === '0.0.0.0' || !filter_var($old['framedipaddress'], FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) throw new RuntimeException('Missing old IP');
                $settings = $this->rows("SELECT dc.type, (SELECT value FROM dynamic_client_settings WHERE dynamic_client_id=dc.id AND name='secret' LIMIT 1) AS secret, (SELECT value FROM dynamic_client_settings WHERE dynamic_client_id=dc.id AND name='coa_port' LIMIT 1) AS coa_port FROM dynamic_clients dc WHERE dc.nasidentifier=? AND dc.cloud_id=? AND dc.type='FortiGate-COA'",
                    [$old['nasidentifier'], $users[0]['cloud_id']]);
                if (!$settings) {
                    $settings = $this->rows('SELECT secret,coa_port,type FROM nas WHERE (nasname=? OR nasidentifier=?) AND cloud_id IN (?, -1)',
                        [$old['nasipaddress'], $old['nasidentifier'], $users[0]['cloud_id']]);
                }
                if (count($settings) !== 1 || $settings[0]['type'] !== 'FortiGate-COA') throw new RuntimeException('Invalid NAS');
                $snapshot = $this->disconnectSnapshot($old);
                fwrite(STDERR, '[device-replacement] disconnect '.json_encode(['user'=>$username,'nas'=>$old['nasipaddress'],'old_ip'=>$old['framedipaddress']])."\n");
                $reply = ($this->send)($username, $old, $settings[0]);
                if ($reply === self::SESSION_NOT_FOUND && $this->reconcileMissingSession($old)) continue;
                if ($reply !== true) throw new RuntimeException('No Disconnect ACK');
                // Give native Accounting Stop priority. A verified ACK can close an exact, unchanged snapshot.
                $stopDeadline = $snapshot ? min($deadline, microtime(true) + 0.5) : $deadline;
                $session = [$username, $old['nasipaddress'], $old['framedipaddress']];
                $open = 'SELECT radacctid FROM radacct WHERE username=? AND nasipaddress=? AND framedipaddress=? AND acctstoptime IS NULL LIMIT 1';
                do {
                    $remaining = $this->rows($open, $session);
                    if (!$remaining) break;
                    usleep(100000);
                } while (microtime(true) < $stopDeadline);
                if ($remaining && $snapshot) {
                    $this->closeAcknowledgedSessions($snapshot, $old);
                    $remaining = $this->rows($open, $session);
                }
                if ($remaining) throw new RuntimeException('Missing Accounting Stop');
            }
        } finally {
            $this->rows('SELECT RELEASE_LOCK(?)', [$lock]);
        }
    }
    private function disconnectSnapshot(array $old): array {
        if (!$this->hasUnambiguousIdentity($old)) return [];

        return $this->rows("SELECT radacctid, acctuniqueid, acctstarttime, acctupdatetime, acctsessiontime,
                acctinputoctets, acctoutputoctets
            FROM radacct WHERE BINARY username=? AND nasipaddress=? AND nasidentifier=? AND framedipaddress=?
              AND REPLACE(REPLACE(UPPER(callingstationid),':',''),'-','')=?
              AND radacctid BETWEEN ? AND ? AND acctstoptime IS NULL",
            [$old['accounting_username'], $old['nasipaddress'], $old['nasidentifier'], $old['framedipaddress'],
                $old['mac'], $old['first_id'], $old['last_id']]);
    }

    private function closeAcknowledgedSessions(array $snapshot, array $old): void {
        $statement = $this->db->prepare("UPDATE radacct
            SET acctstoptime=NOW(), acctterminatecause='FortiGate-Disconnect-ACK'
            WHERE radacctid=? AND acctuniqueid=? AND acctstarttime <=> ? AND acctupdatetime <=> ?
              AND acctsessiontime <=> ? AND acctinputoctets <=> ? AND acctoutputoctets <=> ?
              AND BINARY username=? AND nasipaddress=? AND nasidentifier=? AND framedipaddress=?
              AND REPLACE(REPLACE(UPPER(callingstationid),':',''),'-','')=? AND acctstoptime IS NULL");
        foreach ($snapshot as $row) {
            $statement->execute([$row['radacctid'], $row['acctuniqueid'], $row['acctstarttime'], $row['acctupdatetime'],
                $row['acctsessiontime'], $row['acctinputoctets'], $row['acctoutputoctets'],
                $old['accounting_username'], $old['nasipaddress'], $old['nasidentifier'], $old['framedipaddress'], $old['mac']]);
        }
    }

    private function reconcileMissingSession(array $old): bool {
        if (!$old['stale'] || !$this->hasUnambiguousIdentity($old)) return false;
        $staleAfter = self::STALE_AFTER_MINUTES;
        // A newer Start or Interim received during the request must never be closed.
        $statement = $this->db->prepare("UPDATE radacct SET acctstoptime=COALESCE(acctupdatetime,acctstarttime),
                acctterminatecause='Stale-Session-Reconciled'
            WHERE BINARY username=? AND nasipaddress=? AND nasidentifier=? AND framedipaddress=?
              AND REPLACE(REPLACE(UPPER(callingstationid),':',''),'-','')=?
              AND radacctid BETWEEN ? AND ? AND acctstoptime IS NULL
              AND COALESCE(acctupdatetime,acctstarttime)<NOW()-INTERVAL $staleAfter MINUTE");
        $statement->execute([$old['accounting_username'], $old['nasipaddress'], $old['nasidentifier'],
            $old['framedipaddress'], $old['mac'], $old['first_id'], $old['last_id']]);
        return $statement->rowCount() > 0;
    }

    private function hasUnambiguousIdentity(array $old): bool {
        return (int)$old['username_count'] === 1 && (int)$old['nas_count'] === 1 &&
            (int)$old['mac_count'] === 1 && preg_match('/^[0-9A-F]{12}$/D', $old['mac'] ?? '') === 1 &&
            preg_match('/^[^\x00-\x1f]{1,253}$/D', $old['accounting_username'] ?? '') === 1 &&
            $old['mac'] !== '000000000000';
    }

    public function disconnect(string $username, array $old, array $nas): bool|string {
        $ip = $old['nasipaddress']; $port = (int)($nas['coa_port'] ?: 3799);
        $secret = (string)$nas['secret'];
        if (!filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) || $port < 1 || $port > 65535 ||
            $secret === '' || preg_match('/[\r\n\x00]/', $secret)) throw new RuntimeException('Invalid NAS');
        $file = tmpfile();
        if (!$file) throw new RuntimeException('Secret file unavailable');
        try {
            $path = stream_get_meta_data($file)['uri']; chmod($path, 0600); fwrite($file, $secret."\n"); fflush($file);
            $pipes = [];
            $proc = proc_open(['radclient','-x','-r','1','-t','2','-S',$path,"$ip:$port",'disconnect'],
                [['pipe','r'],['pipe','w'],['pipe','w']], $pipes);
            if (!is_resource($proc)) throw new RuntimeException('Transport unavailable');
            $station = '';
            if ($this->hasUnambiguousIdentity($old)) {
                $username = $old['accounting_username'];
                $station = 'Calling-Station-Id = "'.implode('-', str_split($old['mac'], 2))."\"\n";
            }
            $user = str_replace(['\\','"'], ['\\\\','\\"'], $username);
            fwrite($pipes[0], "User-Name = \"$user\"\n".$station."Framed-IP-Address = ".$old['framedipaddress']."\nEvent-Timestamp = ".time()."\nMessage-Authenticator = 0x00000000000000000000000000000000\n");
            fclose($pipes[0]); $out = stream_get_contents($pipes[1]); stream_get_contents($pipes[2]);
            fclose($pipes[1]); fclose($pipes[2]); $code = proc_close($proc);
            if ($code === 0 && preg_match('/^Received Disconnect-ACK\b/m', $out)) return true;
            // radclient decodes reply attributes only after verifying the response authenticator.
            if (preg_match('/^Received Disconnect-NAK\b[^\r\n]*\R(?:[ \t]+[^\r\n]*\R)*?[ \t]+Error-Cause\s*=\s*(?:Session-Context-Not-Found|503)[ \t]*$/m', $out)) {
                return self::SESSION_NOT_FOUND;
            }
            return false;
        } finally { fclose($file); }
    }
}
