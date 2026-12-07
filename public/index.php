<?php

require_once __DIR__ . '/../src/utils/securityUtils.php';
require_once __DIR__ . '/../src/utils/sessionUtils.php';

SecurityUtils::applyRuntimeHardening();

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$path = $_SERVER['REQUEST_URI'] ?? '/';
$cleanPath = parse_url($path, PHP_URL_PATH) ?: '/';

$isAdminRoute = str_starts_with($cleanPath, '/api/admin/');
$isPublicRoute = str_starts_with($cleanPath, '/api/public/');

if (!$isAdminRoute && !$isPublicRoute) {
    if (in_array($cleanPath, ['/', '/index.php', '/portal', '/portal/'], true) && in_array($method, ['GET', 'HEAD'], true)) {
        header('Content-Type: text/html; charset=UTF-8');
        SecurityUtils::applyPageHeaders();
        if ($method !== 'HEAD') {
            readfile(__DIR__ . '/portal.html');
        }
        exit;
    }

    if ($cleanPath === '/app.html' || $cleanPath === '/app') {
        header('Location: /', true, 301);
        exit;
    }

    if (str_starts_with($cleanPath, '/api/')) {
        header('Content-Type: application/json');
        SecurityUtils::applyApiHeaders();
        http_response_code(404);
        echo json_encode(['error' => 'Endpoint not found']);
        exit;
    }

    http_response_code(404);
    header('Content-Type: text/html; charset=UTF-8');
    SecurityUtils::applyPageHeaders();
    if ($method !== 'HEAD') {
        echo '<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Page Not Found · BTA-SPOT · Black Thorne Academy</title>
  <link rel="stylesheet" href="/css/bta-spot.css">
</head>
<body class="not-found-body">
  <header class="site-header">
    <div class="header-inner">
      <a class="brand-link" href="/">
        <img class="brand-crest" src="/assets/bta-crest.svg" alt="" width="38" height="38">
        <span class="brand-text">
          <span class="brand-name">BTA-SPOT</span>
          <span class="brand-sub">Black Thorne Academy · Biringan City</span>
        </span>
      </a>
    </div>
  </header>
  <main class="not-found-main">
    <section class="not-found-card" aria-labelledby="nf-heading">
      <p class="eyebrow">404 · Page Not Found</p>
      <h1 id="nf-heading">We couldn&rsquo;t find that page.</h1>
      <p class="not-found-lede">The link you followed may be outdated or mistyped. Return to the BTA-SPOT portal to browse turned-in campus property, file a lost report, or check your claims.</p>
      <div class="not-found-actions">
        <a class="btn btn-primary" href="/">Return to BTA-SPOT Portal</a>
      </div>
      <p class="not-found-note">Need in-person assistance? Visit the Office of Student Services — Lost &amp; Found Desk (Mon–Fri, 8:00 AM – 5:00 PM).</p>
    </section>
  </main>
</body>
</html>';
    }
    exit;
}

header('Content-Type: application/json');
SecurityUtils::applyApiHeaders();

require_once __DIR__ . '/../src/db/db.php';
require_once __DIR__ . '/../src/utils/integrationConfig.php';
require_once __DIR__ . '/../src/utils/requestUtils.php';

require_once __DIR__ . '/../src/integrations/textbeeClient.php';
require_once __DIR__ . '/../src/integrations/emailJSClient.php';
require_once __DIR__ . '/../src/integrations/semanticMatchException.php';
require_once __DIR__ . '/../src/integrations/semanticMatchClient.php';

require_once __DIR__ . '/../src/controllers/publicController.php';
require_once __DIR__ . '/../src/controllers/adminController.php';

require_once __DIR__ . '/../src/services/itemService.php';
require_once __DIR__ . '/../src/services/searchService.php';
require_once __DIR__ . '/../src/services/categoryService.php';
require_once __DIR__ . '/../src/services/locationService.php';
require_once __DIR__ . '/../src/services/smsService.php';
require_once __DIR__ . '/../src/services/emailService.php';
require_once __DIR__ . '/../src/services/lostReportService.php';
require_once __DIR__ . '/../src/services/claimService.php';
require_once __DIR__ . '/../src/services/claimEvidenceService.php';
require_once __DIR__ . '/../src/services/potentialMatchService.php';
require_once __DIR__ . '/../src/services/imageService.php';
require_once __DIR__ . '/../src/services/adminService.php';
require_once __DIR__ . '/../src/services/settingService.php';
require_once __DIR__ . '/../src/services/userService.php';
require_once __DIR__ . '/../src/services/passwordResetService.php';
require_once __DIR__ . '/../src/services/notificationService.php';
require_once __DIR__ . '/../src/services/accountReviewService.php';

require_once __DIR__ . '/../src/repositories/itemRepository.php';
require_once __DIR__ . '/../src/repositories/categoryRepository.php';
require_once __DIR__ . '/../src/repositories/locationRepository.php';
require_once __DIR__ . '/../src/repositories/lostReportRepository.php';
require_once __DIR__ . '/../src/repositories/claimRepository.php';
require_once __DIR__ . '/../src/repositories/claimEvidenceRepository.php';
require_once __DIR__ . '/../src/repositories/potentialMatchRepository.php';
require_once __DIR__ . '/../src/repositories/imageRepository.php';
require_once __DIR__ . '/../src/repositories/adminRepository.php';
require_once __DIR__ . '/../src/repositories/settingRepository.php';
require_once __DIR__ . '/../src/repositories/userRepository.php';
require_once __DIR__ . '/../src/repositories/passwordResetRepository.php';
require_once __DIR__ . '/../src/repositories/notificationRepository.php';

require_once __DIR__ . '/../src/entities/admin.php';
require_once __DIR__ . '/../src/entities/user.php';
require_once __DIR__ . '/../src/entities/item.php';
require_once __DIR__ . '/../src/entities/lostReport.php';
require_once __DIR__ . '/../src/entities/claim.php';
require_once __DIR__ . '/../src/entities/claimEvidence.php';

$controller = null;

if ($isAdminRoute && !SecurityUtils::isAllowedAdminClient()) {
    http_response_code(404);
    echo json_encode(['error' => 'Endpoint not found']);
    exit;
}

$scope = $isAdminRoute ? 'admin' : 'public';
$csrfError = SecurityUtils::enforceOriginAndCsrf($method, $scope);
if ($csrfError !== null) {
    echo json_encode($csrfError);
    exit;
}

if ($method === 'GET' && $cleanPath === '/api/public/auth/csrf') {
    echo json_encode(['csrf_token' => SessionUtils::getCsrfToken('public')]);
    exit;
}

if ($method === 'GET' && $cleanPath === '/api/admin/auth/csrf') {
    echo json_encode(['csrf_token' => SessionUtils::getCsrfToken('admin')]);
    exit;
}

$rateLimits = [
    'POST /api/public/auth/login' => ['public_login', 10, 300],
    'POST /api/admin/auth/login' => ['admin_login', 6, 300],
    'POST /api/public/auth/forgot-password' => ['public_forgot', 5, 600],
    'POST /api/public/auth/reset-password' => ['public_reset', 6, 600],
    'POST /api/public/auth/register' => ['public_register', 5, 600],
];
$routeKey = "$method $cleanPath";
if (isset($rateLimits[$routeKey])) {
    [$bucket, $limit, $window] = $rateLimits[$routeKey];
    $rlError = SecurityUtils::enforceRateLimit($bucket, $limit, $window);
    if ($rlError !== null) {
        echo json_encode($rlError);
        exit;
    }
}

try {
    if ($isAdminRoute) {
        $controller = new AdminController(Connection::getAdminConnection());
    }

    if ($isPublicRoute) {
        $controller = new PublicController(Connection::getPublicConnection());
    }
} catch (PDOException $e) {
    error_log('[db] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Database connection failed']);
    exit;
}

try {
    $controller->handleRequest($method, $path);
} catch (SemanticMatchException $e) {
    error_log('[semantic] ' . $e->getMessage());
    http_response_code(503);
    echo json_encode(['message' => 'Matching service is unavailable. Please try again shortly.']);
} catch (PDOException $e) {
    error_log($e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'Database operation failed']);
} catch (Throwable $e) {
    error_log('[unhandled] ' . $e->getMessage());
    http_response_code(500);
    echo json_encode(['error' => 'An unexpected server error occurred.']);
}
