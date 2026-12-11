<?php
declare(strict_types=1);

namespace App\Service;

use Cake\Http\Cookie\Cookie;
use Cake\Http\ServerRequest;
use Cake\Utility\Security;

final class DashboardViewerAccess
{
    public const PATH = '/cake4/rd_cake/dashboard-viewer/';
    private const COOKIE = 'SchoolDashboardViewer';
    private const CREDENTIALS = '/etc/radiusdesk-fortigate/dashboard-viewer.htpasswd';

    private function __construct(private string $username, private string $hash)
    {
    }

    public static function load(): ?self
    {
        if (!is_readable(self::CREDENTIALS)) {
            return null;
        }
        [$username, $hash] = array_pad(explode(':', trim((string)file_get_contents(self::CREDENTIALS)), 2), 2, '');
        return $username && $hash ? new self($username, $hash) : null;
    }

    public function matchesUsername($username): bool
    {
        return is_string($username) && hash_equals($this->username, $username);
    }

    public function signIn(ServerRequest $request): ?Cookie
    {
        $password = $request->getData('password');
        if (!$request->is('https') || !is_string($password) || !password_verify($password, $this->hash)) {
            return null;
        }

        $expires = time() + 8 * 3600;
        return self::cookie($expires . '.' . $this->signature($expires), $expires);
    }

    public function permits(ServerRequest $request): bool
    {
        $cookie = $request->getCookie(self::COOKIE);
        if (!$request->is('https') || !is_string($cookie) ||
            !preg_match('/\A([0-9]{1,11})\.([a-f0-9]{64})\z/', $cookie, $parts)) {
            return false;
        }

        $expires = (int)$parts[1];
        return $expires > time() && hash_equals($this->signature($expires), $parts[2]);
    }

    private function signature(int $expires): string
    {
        return hash_hmac('sha256', self::COOKIE . ':' . $this->username . ':' . $this->hash . ':' . $expires, Security::getSalt());
    }

    public static function cookie(string $value = '', ?int $expires = null): Cookie
    {
        return Cookie::create(self::COOKIE, $value, [
            'expires' => $expires,
            'path' => self::PATH,
            'secure' => true,
            'httponly' => true,
            'samesite' => Cookie::SAMESITE_STRICT,
        ]);
    }
}
