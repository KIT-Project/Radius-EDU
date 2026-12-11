<?php
declare(strict_types=1);

namespace App\Controller;

use App\Service\DashboardViewerAccess;
use App\Service\FortiGateWifiSessions;
use Cake\Http\Response;

final class DashboardViewerController extends AppController
{
    public function initialize(): void
    {
        parent::initialize();
        $this->Authentication->allowUnauthenticated(['overview', 'snapshot', 'logout']);
        $this->response = $this->response
            ->withHeader('Cache-Control', 'no-store')
            ->withHeader('X-Content-Type-Options', 'nosniff');
    }

    public function overview(): ?Response
    {
        $this->request->allowMethod(['get']);
        if (!$this->request->is('https')) {
            return $this->response->withStatus(403)->withStringBody('HTTPS required');
        }
        if (!DashboardViewerAccess::load()?->permits($this->request)) {
            return $this->response->withStatus(303)->withHeader('Location', '/');
        }

        $this->response = $this->response->withHeader(
            'Content-Security-Policy',
            "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; ".
            "font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        );
        $this->viewBuilder()->disableAutoLayout();
        return null;
    }

    public function snapshot(): Response
    {
        $this->request->allowMethod(['get']);
        if (!DashboardViewerAccess::load()?->permits($this->request)) {
            return $this->response->withStatus(401);
        }
        $config = FortiGateWifiSessions::config();
        if (empty($config['cloud_id'])) {
            return $this->response->withStatus(503);
        }

        $cloudId = (int)$config['cloud_id'];
        $tables = $this->getTableLocator();
        $accounts = $tables->get('PermanentUsers')->find()->where(['cloud_id' => $cloudId])->count();
        $nas = $tables->get('Nas')->find()->where(['cloud_id IN' => [$cloudId, -1]])->count();
        $profiles = $tables->get('Profiles')->find()->where(['cloud_id IN' => [$cloudId, -1]])->count();

        return $this->response->withType('json')->withStringBody(json_encode([
            'users' => [
                'items' => [['column1' => ['controller' => 'cPermanentUsers', 'total' => $accounts]]],
                'fortiGateWifi' => (new FortiGateWifiSessions())->read($config),
            ],
            'nas' => ['totalCount' => $nas],
            'profiles' => ['totalCount' => $profiles],
        ], JSON_THROW_ON_ERROR | JSON_INVALID_UTF8_SUBSTITUTE));
    }

    public function logout(): Response
    {
        $this->request->allowMethod(['post']);
        return $this->response
            ->withExpiredCookie(DashboardViewerAccess::cookie())
            ->withStatus(303)
            ->withHeader('Location', '/');
    }
}
