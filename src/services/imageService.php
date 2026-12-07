<?php

class ImageService {
    private ImageRepository $imageRepository;

    private array $imageTypes = [
        'items' => [
            'directory' => 'items',
            'public_path' => '/api/public/items/images/',
            'admin_path' => '/api/admin/items/images/'
        ],
        'lost-reports' => [
            'directory' => 'lost-reports',
            'public_path' => '/api/public/lost-reports/images/',
            'admin_path' => '/api/admin/lost-reports/images/'
        ],
        'claims' => [
            'directory' => 'claims',
            'public_path' => '/api/public/claims/images/',
            'admin_path' => '/api/admin/claims/images/'
        ],
        'student-id' => [
            'directory' => 'student-id',
            'public_path' => '/api/admin/student-ids/images/',
            'admin_path' => '/api/admin/student-ids/images/'
        ],
        'claim-evidence' => [
            'directory' => 'claim-evidence',
            'public_path' => '/api/public/claims/evidence-images/',
            'admin_path' => '/api/admin/claim-evidence/images/'
        ]
    ];

    private array $allowedMimeTypes = [
        'image/jpeg' => 'jpg',
        'image/png' => 'png',
        'image/webp' => 'webp'
    ];

    private int $maximumFiles = 5;
    private int $maximumFileSize = 5242880;

    public function __construct(PDO $connection) {
        $this->imageRepository = new ImageRepository($connection);
    }

    public function validateUploads(array $uploads): array {
        if (!isset($uploads['name'])) {
            return [];
        }

        $uploadFiles = [];
        if (is_array($uploads['name'])) {
            foreach (array_keys($uploads['name']) as $index) {
                $uploadFiles[] = [
                    'name' => $uploads['name'][$index],
                    'type' => $uploads['type'][$index] ?? '',
                    'tmp_name' => $uploads['tmp_name'][$index] ?? '',
                    'error' => $uploads['error'][$index] ?? UPLOAD_ERR_NO_FILE,
                    'size' => $uploads['size'][$index] ?? 0
                ];
            }
        } else {
            $uploadFiles[] = $uploads;
        }

        $validFiles = [];
        foreach ($uploadFiles as $upload) {
            if ($upload['error'] === UPLOAD_ERR_NO_FILE) {
                continue;
            }

            if ($upload['error'] !== UPLOAD_ERR_OK) {
                $errorMessage = match ($upload['error']) {
                    UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE => 'Each image must be 5 MB or smaller (exceeds server upload limit).',
                    UPLOAD_ERR_PARTIAL => 'An image was only partially uploaded. Please try again.',
                    UPLOAD_ERR_NO_TMP_DIR => 'Server temporary upload folder is missing.',
                    UPLOAD_ERR_CANT_WRITE => 'Server could not write the uploaded image to disk.',
                    default => 'An image upload failed. Please try again.'
                };
                throw new InvalidArgumentException($errorMessage);
            }

            if (count($validFiles) >= $this->maximumFiles) {
                throw new InvalidArgumentException('You can upload up to 5 images per record.');
            }

            if ($upload['size'] > $this->maximumFileSize) {
                throw new InvalidArgumentException('Each image must be 5 MB or smaller.');
            }

            if (!is_uploaded_file($upload['tmp_name'])) {
                throw new InvalidArgumentException('An uploaded image could not be verified.');
            }

            $fileInfo = new finfo(FILEINFO_MIME_TYPE);
            $mimeType = $fileInfo->file($upload['tmp_name']);

            if (!array_key_exists($mimeType, $this->allowedMimeTypes)) {
                throw new InvalidArgumentException('Images must be JPEG, PNG, or WebP files.');
            }

            if (getimagesize($upload['tmp_name']) === false) {
                throw new InvalidArgumentException('An uploaded file is not a valid image.');
            }

            $upload['mime_type'] = $mimeType;
            $upload['extension'] = $this->allowedMimeTypes[$mimeType];
            $validFiles[] = $upload;
        }

        return $validFiles;
    }

    public function saveUploads(string $entityType, int $entityId, array $uploads): array {
        if (!array_key_exists($entityType, $this->imageTypes)) {
            throw new InvalidArgumentException('Invalid image record type.');
        }

        $storageDirectory = $this->getStorageDirectory($entityType);
        if (!is_dir($storageDirectory) && !mkdir($storageDirectory, 0750, true) && !is_dir($storageDirectory)) {
            throw new RuntimeException('Unable to create the image storage directory.');
        }

        $savedStorageKeys = [];

        try {
            foreach ($uploads as $upload) {
                $fileName = bin2hex(random_bytes(16)) . '.' . $upload['extension'];
                $storageKey = $this->imageTypes[$entityType]['directory'] . '/' . $fileName;
                $filePath = $storageDirectory . '/' . $fileName;

                if (!move_uploaded_file($upload['tmp_name'], $filePath)) {
                    throw new RuntimeException('Unable to save an uploaded image.');
                }

                $savedStorageKeys[] = $storageKey;

                if (!$this->imageRepository->create($entityType, $entityId, $storageKey, $upload['mime_type'])) {
                    throw new RuntimeException('Unable to save image details.');
                }
            }
        } catch (Throwable $error) {
            $this->deleteStoredFiles($savedStorageKeys);
            throw $error;
        }

        return $savedStorageKeys;
    }

    public function deleteStoredFiles(array $storageKeys): void {
        $thumbDir = dirname(__DIR__, 2) . '/storage/.thumbs';
        foreach ($storageKeys as $storageKey) {
            $storagePath = $this->getStoragePath($storageKey);
            if ($storagePath && is_file($storagePath)) {
                $mtime = @filemtime($storagePath);
                if (is_dir($thumbDir) && $mtime !== false) {
                    $cacheKey = hash('sha256', $storagePath . '|' . $mtime . '|360');
                    foreach (['webp', 'jpg'] as $ext) {
                        $thumb = $thumbDir . '/' . $cacheKey . '.' . $ext;
                        if (is_file($thumb)) {
                            @unlink($thumb);
                        }
                    }
                }
                @unlink($storagePath);
            }
        }
    }

    public function purgeStudentIdImage(int $userId): bool {
        $deleted = $this->imageRepository->deleteStudentIdImage($userId);
        if (!$deleted) {
            return false;
        }

        $this->deleteStoredFiles([$deleted['storage_key']]);
        return true;
    }

    public function attachImageUrls(string $entityType, array $records, string $idField, string $surface = 'admin'): array {
        foreach ($records as &$record) {
            $record['images'] = $this->getImageUrls($entityType, (int) $record[$idField], $surface);
        }
        unset($record);

        return $records;
    }

    public function getImageUrls(string $entityType, int $entityId, string $surface = 'admin'): array {
        $imageRecords = $this->imageRepository->getForEntity($entityType, $entityId);
        $pathKey = $surface === 'public' ? 'public_path' : 'admin_path';

        foreach ($imageRecords as &$imageRecord) {
            $imageRecord['url'] = $this->imageTypes[$entityType][$pathKey] . $imageRecord['image_id'];
            unset($imageRecord['storage_key']);
        }
        unset($imageRecord);

        return $imageRecords;
    }

    public function deleteImageForEntity(string $entityType, int $entityId, int $imageId): bool {
        if (!array_key_exists($entityType, $this->imageTypes)) {
            throw new InvalidArgumentException('Invalid image record type.');
        }

        $deleted = $this->imageRepository->deleteForEntity($entityType, $entityId, $imageId);
        if (!$deleted) {
            return false;
        }

        $this->deleteStoredFiles([$deleted['storage_key']]);
        return true;
    }

    public function getImageFile(string $entityType, int $imageId): array|false {
        if (!array_key_exists($entityType, $this->imageTypes)) {
            return false;
        }

        $image = $this->imageRepository->getById($entityType, $imageId);
        if (!$image) {
            return false;
        }

        $filePath = $this->getStoragePath($image['storage_key']);
        if (!$filePath || !is_file($filePath)) {
            return false;
        }

        $image['file_path'] = $filePath;
        return $image;
    }

    public function getImageFileByStorageKey(string $storageKey, string $mimeType): array|false {
        $filePath = $this->getStoragePath($storageKey);
        if (!$filePath || !is_file($filePath)) {
            return false;
        }

        return [
            'storage_key' => $storageKey,
            'mime_type' => $mimeType,
            'file_path' => $filePath
        ];
    }

    /**
     * Generates or returns a cached lightweight preview thumbnail while leaving
     * the original uploaded evidence image 100% untouched for full-resolution review.
     */
    public function getThumbnailFile(array $image, int $maxEdge = 360): array {
        $origPath = $image['file_path'] ?? '';
        if (!$origPath || !is_file($origPath) || !function_exists('imagecreatefromstring')) {
            return $image;
        }

        $info = @getimagesize($origPath);
        if (!$info || empty($info[0]) || empty($info[1])) {
            return $image;
        }

        $origW = (int) $info[0];
        $origH = (int) $info[1];
        if (max($origW, $origH) <= $maxEdge) {
            return $image;
        }

        $thumbDir = dirname(__DIR__, 2) . '/storage/.thumbs';
        if (!is_dir($thumbDir) && !@mkdir($thumbDir, 0755, true) && !is_dir($thumbDir)) {
            return $image;
        }

        $useWebp = function_exists('imagewebp');
        $ext = $useWebp ? 'webp' : 'jpg';
        $thumbMime = $useWebp ? 'image/webp' : 'image/jpeg';
        $cacheKey = hash('sha256', $origPath . '|' . @filemtime($origPath) . '|' . $maxEdge);
        $thumbPath = $thumbDir . '/' . $cacheKey . '.' . $ext;

        if (is_file($thumbPath) && filesize($thumbPath) > 0) {
            return [
                ...$image,
                'mime_type' => $thumbMime,
                'file_path' => $thumbPath
            ];
        }

        $raw = @file_get_contents($origPath);
        if ($raw === false) {
            return $image;
        }

        $src = @imagecreatefromstring($raw);
        if (!$src) {
            return $image;
        }

        $scale = $maxEdge / max($origW, $origH);
        $targetW = max(1, (int) round($origW * $scale));
        $targetH = max(1, (int) round($origH * $scale));

        $dst = imagecreatetruecolor($targetW, $targetH);
        if ($useWebp) {
            imagealphablending($dst, false);
            imagesavealpha($dst, true);
            $transparent = imagecolorallocatealpha($dst, 255, 255, 255, 127);
            imagefilledrectangle($dst, 0, 0, $targetW, $targetH, $transparent);
        } else {
            $white = imagecolorallocate($dst, 255, 255, 255);
            imagefilledrectangle($dst, 0, 0, $targetW, $targetH, $white);
        }

        imagecopyresampled($dst, $src, 0, 0, 0, 0, $targetW, $targetH, $origW, $origH);
        $saved = $useWebp ? @imagewebp($dst, $thumbPath, 80) : @imagejpeg($dst, $thumbPath, 82);

        if (!$saved || !is_file($thumbPath) || filesize($thumbPath) === 0) {
            return $image;
        }

        return [
            ...$image,
            'mime_type' => $thumbMime,
            'file_path' => $thumbPath
        ];
    }

    private function getStorageDirectory(string $entityType): string {
        return dirname(__DIR__, 2) . '/storage/' . $this->imageTypes[$entityType]['directory'];
    }

    private function getStoragePath(string $storageKey): string|false {
        $storageRoot = realpath(dirname(__DIR__, 2) . '/storage');
        if ($storageRoot === false) {
            return false;
        }

        $filePath = realpath($storageRoot . '/' . $storageKey);
        if ($filePath === false || !str_starts_with($filePath, $storageRoot . DIRECTORY_SEPARATOR)) {
            return false;
        }

        return $filePath;
    }
}
