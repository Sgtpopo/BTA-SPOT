<?php

require_once __DIR__ . '/../src/utils/securityUtils.php';
SecurityUtils::applyRuntimeHardening();

$cleanPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');

if ($cleanPath === '/app.html' || $cleanPath === '/app') {
    header('Location: /', true, 301);
    exit;
}

if ($cleanPath === '/portal.html' && in_array($method, ['GET', 'HEAD'], true)) {
    header('Content-Type: text/html; charset=UTF-8');
    SecurityUtils::applyPageHeaders();
    if ($method !== 'HEAD') {
        readfile(__DIR__ . '/portal.html');
    }
    exit;
}

if ($cleanPath !== '/' && !str_starts_with($cleanPath, '/api/')) {
    $candidate = realpath(__DIR__ . $cleanPath);
    $publicDir = realpath(__DIR__);
    if ($candidate !== false && $publicDir !== false && str_starts_with($candidate, $publicDir) && is_file($candidate)) {
        $base = basename($candidate);
        if (!str_starts_with($base, '.') && strtolower($base) !== 'router.php' && !str_ends_with(strtolower($base), '.php')) {
            return false;
        }
    }
}

require __DIR__ . '/index.php';
