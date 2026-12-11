<?php
declare(strict_types=1);

namespace App\Controller;

use App\Service\FortiGateWifiSessions;
use Cake\Http\Response;

final class DashboardViewerController extends AppController
{
    private const CREDENTIALS = '/etc/radiusdesk-fortigate/dashboard-viewer.htpasswd';

    public function initialize(): void
    {
        parent::initialize();
        $this->Authentication->allowUnauthenticated(['overview']);
    }

    public function overview(): ?Response
    {
        $this->request->allowMethod(['get']);
        $this->response = $this->response
            ->withType('html')
            ->withHeader('Cache-Control', 'no-store')
            ->withHeader('X-Content-Type-Options', 'nosniff')
            ->withHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");

        if (!$this->request->is('https')) {
            return $this->response->withStatus(403)->withStringBody('HTTPS required');
        }

        $config = FortiGateWifiSessions::config();
        if (!is_readable(self::CREDENTIALS) || empty($config['cloud_id'])) {
            return $this->response->withStatus(404);
        }

        $credential = trim((string)file_get_contents(self::CREDENTIALS));
        [$username, $hash] = array_pad(explode(':', $credential, 2), 2, '');
        $authorization = $this->request->getHeaderLine('Authorization');
        $encoded = preg_match('/^Basic ([A-Za-z0-9+\/=]+)$/iD', $authorization, $matches) ? $matches[1] : '';
        $decoded = base64_decode($encoded, true);
        [$suppliedUser, $password] = array_pad(explode(':', (string)$decoded, 2), 2, '');
        if ($username === '' || !hash_equals($username, $suppliedUser) || !password_verify($password, $hash)) {
            return $this->response
                ->withStatus(401)
                ->withHeader('WWW-Authenticate', 'Basic realm="School Wi-Fi Dashboard", charset="UTF-8"')
                ->withStringBody('Dashboard sign-in required');
        }

        $cloudId = (int)$config['cloud_id'];
        $tables = $this->getTableLocator();
        $accounts = $tables->get('PermanentUsers')->find()->where(['cloud_id' => $cloudId])->count();
        $nas = $tables->get('Nas')->find()->where(['cloud_id IN' => [$cloudId, -1]])->count();
        $profiles = $tables->get('Profiles')->find()->where(['cloud_id IN' => [$cloudId, -1]])->count();

        $sessions = (new FortiGateWifiSessions())->read($config);
        $groups = array_fill_keys($config['groups'] ?? [], 0);
        $traffic = 0;
        foreach ($sessions ?? [] as $session) {
            $groups[$session['group']]++;
            $traffic += $session['traffic'];
        }

        $this->viewBuilder()->disableAutoLayout();
        $this->set([
            'accounts' => $accounts,
            'nas' => $nas,
            'profiles' => $profiles,
            'online' => $sessions === null ? null : count($sessions),
            'groups' => $groups,
            'trafficGb' => $traffic / (1024 ** 3),
        ]);
        return null;
    }
}
