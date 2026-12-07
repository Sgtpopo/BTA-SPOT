<?php

class SettingService {
    private SettingRepository $settingRepository;

    private array $publicKeys = [
        'textbee_api_key',
        'textbee_base_url',
        'emailjs_base_url',
        'emailjs_service_id',
        'emailjs_template_id',
        'emailjs_public_key'
    ];

    private array $maskKeys = [
        'textbee_api_key',
        'emailjs_public_key'
    ];

    public function __construct(PDO $connection) {
        $this->settingRepository = new SettingRepository($connection);
    }

    public function getAllSettings(?int $adminId = null): array {
        $rows = $this->settingRepository->getAll();
        $dbSettings = [];

        foreach ($rows as $row) {
            $dbSettings[$row['settings_key']] = $row;
        }

        $result = [];
        foreach ($this->publicKeys as $key) {
            $value = null;
            if (isset($dbSettings[$key])) {
                $value = $dbSettings[$key]['settings_val'];
            } else {
                $value = $this->getEnvFallback($key);
            }

            $trimmed = is_string($value) ? trim($value) : '';
            $hasRawValue = $trimmed !== '';
            $isPlaceholder = $hasRawValue && self::isPlaceholderValue($trimmed);
            $isConfigured = $hasRawValue && !$isPlaceholder;

            $result[] = [
                'key' => $key,
                'value' => $this->maskValue($key, $value),
                'is_set' => $isConfigured,
                'is_placeholder' => $isPlaceholder,
                'status' => $isConfigured ? 'configured' : ($isPlaceholder ? 'placeholder' : 'unconfigured'),
                'source' => isset($dbSettings[$key]) ? 'database' : ($hasRawValue ? 'environment' : 'unset'),
                'updated_by' => $dbSettings[$key]['updated_by'] ?? null,
                'updated_at' => $dbSettings[$key]['updated_at'] ?? null
            ];
        }

        return $result;
    }

    public static function isPlaceholderValue(?string $value): bool {
        if ($value === null) return false;
        $v = strtolower(trim($value));
        if ($v === '') return false;
        if (in_array($v, ['changeme', 'change_me', 'placeholder', 'example', 'dummy', 'todo', 'none', 'null', 'n/a'], true)) {
            return true;
        }
        return (bool) preg_match(
            '/(^your[_-]|your[_-](api|public|private|secret|service|template|device|token|key)|enter[_-]your|replace[_-]|put[_-]your|[_-]here$|^<.*>$|example\.com)/i',
            $v
        );
    }

    public function getSystemHealth(PDO $connection): array {
        $settings = $this->getAllSettings();
        $byKey = [];
        foreach ($settings as $row) {
            $byKey[$row['key']] = $row;
        }

        $emailKeys = ['emailjs_service_id', 'emailjs_template_id', 'emailjs_public_key'];
        $emailConfigured = true;
        $emailHasPlaceholder = false;
        foreach ($emailKeys as $k) {
            if (!empty($byKey[$k]['is_placeholder'])) {
                $emailHasPlaceholder = true;
            }
            if (empty($byKey[$k]['is_set'])) {
                $emailConfigured = false;
            }
        }
        $emailStatus = $emailConfigured ? 'configured' : ($emailHasPlaceholder ? 'placeholder' : 'unconfigured');

        $smsKey = $byKey['textbee_api_key'] ?? [];
        $smsStatus = !empty($smsKey['is_set'])
            ? 'configured'
            : (!empty($smsKey['is_placeholder']) ? 'placeholder' : 'unconfigured');

        $semanticClient = new SemanticMatchClient($connection);
        $semantic = $semanticClient->getHealthDetails();

        return [
            'email' => [
                'name' => 'Email Delivery (EmailJS)',
                'status' => $emailStatus,
                'summary' => $emailStatus === 'configured'
                    ? 'Provider credentials are present on the server host for registration, match, and claim notices.'
                    : ($emailStatus === 'placeholder'
                        ? 'Placeholder values detected in environment configuration. Replace template keys on the server host to enable live email delivery.'
                        : 'EmailJS credentials are not configured on the server host.')
            ],
            'sms' => [
                'name' => 'SMS Gateway (TextBee)',
                'status' => $smsStatus,
                'summary' => $smsStatus === 'configured'
                    ? 'Gateway API key is configured on the server host for SMS alert delivery.'
                    : ($smsStatus === 'placeholder'
                        ? 'Placeholder API key detected in environment configuration. Replace it on the server host to enable live SMS alerts.'
                        : 'TextBee SMS API key is not configured on the server host.')
            ],
            'semantic' => [
                'name' => 'Semantic Matching Service',
                'status' => $semantic['status'],
                'model' => $semantic['model'],
                'dimensions' => $semantic['dimensions'],
                'summary' => $semantic['message']
            ]
        ];
    }

    public function getSettingValue(string $key): ?string {
        $setting = $this->settingRepository->getByKey($key);
        if ($setting && $setting['settings_val'] !== null && $setting['settings_val'] !== '') {
            return $setting['settings_val'];
        }

        return $this->getEnvFallback($key);
    }

    public function updateSettings(array $data, int $adminId): array {
        if (!is_int($adminId) || $adminId <= 0) {
            http_response_code(401);
            return ['message' => 'Admin authentication required.'];
        }

        foreach (array_keys($data) as $key) {
            if (!in_array($key, $this->publicKeys, true)) {
                http_response_code(400);
                return ['message' => 'Unexpected setting key: ' . $key];
            }
        }

        if (empty($data)) {
            http_response_code(400);
            return ['message' => 'No settings provided.'];
        }

        foreach ($data as $key => $value) {
            if ($value !== null && !is_string($value)) {
                http_response_code(400);
                return ['message' => 'Setting values must be strings or null.'];
            }

            if ($value === '') {
                $value = null;
            }

            $this->settingRepository->upsert($key, $value, $adminId);
        }

        return ['message' => 'Settings updated successfully.'];
    }

    private function maskValue(string $key, ?string $value): ?string {
        if ($value === null || $value === '') {
            return null;
        }

        if (!in_array($key, $this->maskKeys, true)) {
            return $value;
        }

        if (strlen($value) <= 8) {
            return '********';
        }

        return substr($value, 0, 4) . '********' . substr($value, -4);
    }

    private function getEnvFallback(string $key): ?string {
        $envMap = [
            'textbee_api_key' => 'TEXTBEE_API_KEY',
            'textbee_base_url' => 'TEXTBEE_BASE_URL',
            'emailjs_base_url' => 'EMAILJS_BASE_URL',
            'emailjs_service_id' => 'EMAILJS_SERVICE_ID',
            'emailjs_template_id' => 'EMAILJS_TEMPLATE_ID',
            'emailjs_public_key' => 'EMAILJS_PUBLIC_KEY'
        ];

        if (!isset($envMap[$key])) {
            return null;
        }

        $envPath = __DIR__ . '/../../.env';
        if (!file_exists($envPath)) {
            return null;
        }

        $env = parse_ini_file($envPath);
        if (!is_array($env)) {
            return null;
        }

        $value = $env[$envMap[$key]] ?? null;
        if (is_string($value) && trim($value) !== '') {
            return $value;
        }

        return null;
    }
}
