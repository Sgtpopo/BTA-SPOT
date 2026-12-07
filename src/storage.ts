import { randomHex } from "./security.ts";

export type ImageEntityType =
	| "items"
	| "lost-reports"
	| "claims"
	| "student-id"
	| "claim-evidence";

export interface ImageUrlRow {
	image_id: number;
	mime_type: string;
	created_at: string;
	url: string;
}

export interface ValidatedUpload {
	bytes: Uint8Array;
	mimeType: "image/jpeg" | "image/png" | "image/webp";
	extension: "jpg" | "png" | "webp";
}

interface ImageTableMeta {
	table: string;
	idCol: string;
	fkCol: string;
	directory: string;
	publicPath: string;
	adminPath: string;
	upsertOnFk?: boolean;
}

const IMAGE_TABLES: Record<ImageEntityType, ImageTableMeta> = {
	items: {
		table: "item_images",
		idCol: "item_image_id",
		fkCol: "item_id",
		directory: "items",
		publicPath: "/api/public/items/images/",
		adminPath: "/api/admin/items/images/",
	},
	"lost-reports": {
		table: "lost_report_images",
		idCol: "lost_report_image_id",
		fkCol: "report_id",
		directory: "lost-reports",
		publicPath: "/api/public/lost-reports/images/",
		adminPath: "/api/admin/lost-reports/images/",
	},
	claims: {
		table: "claim_images",
		idCol: "claim_image_id",
		fkCol: "claim_id",
		directory: "claims",
		publicPath: "/api/public/claims/images/",
		adminPath: "/api/admin/claims/images/",
	},
	"student-id": {
		table: "student_id_images",
		idCol: "student_id_image_id",
		fkCol: "user_id",
		directory: "student-id",
		publicPath: "/api/admin/student-ids/images/",
		adminPath: "/api/admin/student-ids/images/",
		upsertOnFk: true,
	},
	"claim-evidence": {
		table: "claim_evidence_images",
		idCol: "ev_image_id",
		fkCol: "evidence_id",
		directory: "claim-evidence",
		publicPath: "/api/public/claims/evidence-images/",
		adminPath: "/api/admin/claim-evidence/images/",
	},
};

const MAX_FILES = 5;
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5 MB lossless evidence limit
const CHUNK_SIZE = 512 * 1024; // 512 KB per D1 BLOB chunk (well below D1 1 MB row cap)

export function detectImageMimeFromMagicBytes(
	bytes: Uint8Array,
): { mimeType: "image/jpeg" | "image/png" | "image/webp"; extension: "jpg" | "png" | "webp" } | null {
	if (bytes.length < 12) return null;

	// JPEG: FF D8 FF
	if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return { mimeType: "image/jpeg", extension: "jpg" };
	}

	// PNG: 89 50 4E 47 0D 0A 1A 0A
	if (
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	) {
		return { mimeType: "image/png", extension: "png" };
	}

	// WebP: RIFF....WEBP
	if (
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return { mimeType: "image/webp", extension: "webp" };
	}

	return null;
}

export async function validateUploads(files: File[] | undefined): Promise<ValidatedUpload[]> {
	if (!files || files.length === 0) return [];
	if (files.length > MAX_FILES) {
		throw new Error("You can upload up to 5 images per record.");
	}

	const valid: ValidatedUpload[] = [];
	for (const file of files) {
		if (file.size <= 0) continue;
		if (file.size > MAX_FILE_SIZE) {
			throw new Error("Each image must be 5 MB or smaller.");
		}
		const buffer = await file.arrayBuffer();
		const bytes = new Uint8Array(buffer);
		const detected = detectImageMimeFromMagicBytes(bytes);
		if (!detected) {
			throw new Error("Images must be valid JPEG, PNG, or WebP files.");
		}
		valid.push({
			bytes,
			mimeType: detected.mimeType,
			extension: detected.extension,
		});
	}
	return valid;
}

export async function putBinary(
	db: D1Database,
	bucket: R2Bucket | undefined,
	storageKey: string,
	bytes: Uint8Array,
	mimeType: string,
): Promise<void> {
	if (bucket) {
		await bucket.put(storageKey, bytes, {
			httpMetadata: { contentType: mimeType },
		});
		return;
	}

	const statements: D1PreparedStatement[] = [
		db.prepare("DELETE FROM file_chunks WHERE storage_key = ?").bind(storageKey),
	];

	let chunkIndex = 0;
	for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
		const slice = bytes.subarray(offset, Math.min(offset + CHUNK_SIZE, bytes.byteLength));
		statements.push(
			db
				.prepare("INSERT INTO file_chunks (storage_key, chunk_index, data) VALUES (?, ?, ?)")
				.bind(storageKey, chunkIndex, slice),
		);
		chunkIndex++;
	}

	await db.batch(statements);
}

export async function deleteBinaries(
	db: D1Database,
	bucket: R2Bucket | undefined,
	storageKeys: string[],
): Promise<void> {
	if (storageKeys.length === 0) return;
	if (bucket) {
		await bucket.delete(storageKeys);
	}
	const stmts = storageKeys.map((key) =>
		db.prepare("DELETE FROM file_chunks WHERE storage_key = ?").bind(key),
	);
	await db.batch(stmts);
}

export async function getBinaryResponse(
	db: D1Database,
	bucket: R2Bucket | undefined,
	storageKey: string,
	mimeType: string,
): Promise<Response | null> {
	const headers = new Headers({
		"Content-Type": mimeType,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, max-age=86400, no-transform",
		"X-Robots-Tag": "noindex, nofollow",
	});

	if (bucket) {
		const obj = await bucket.get(storageKey);
		if (obj) {
			headers.set("Content-Length", String(obj.size));
			return new Response(obj.body, { status: 200, headers });
		}
	}

	const chunks = await db
		.prepare("SELECT data FROM file_chunks WHERE storage_key = ? ORDER BY chunk_index ASC")
		.bind(storageKey)
		.all<{ data: number[] | ArrayBuffer | Uint8Array }>();

	const rows = chunks.results ?? [];
	if (rows.length === 0) return null;

	const arrays = rows.map((r) => {
		if (r.data instanceof Uint8Array) return r.data;
		if (r.data instanceof ArrayBuffer) return new Uint8Array(r.data);
		return new Uint8Array(r.data);
	});
	const totalLen = arrays.reduce((sum, a) => sum + a.byteLength, 0);
	const merged = new Uint8Array(totalLen);
	let offset = 0;
	for (const part of arrays) {
		merged.set(part, offset);
		offset += part.byteLength;
	}
	headers.set("Content-Length", String(merged.byteLength));
	return new Response(merged, { status: 200, headers });
}

export async function saveUploads(
	db: D1Database,
	bucket: R2Bucket | undefined,
	entityType: ImageEntityType,
	entityId: number,
	uploads: ValidatedUpload[],
): Promise<string[]> {
	const meta = IMAGE_TABLES[entityType];
	const savedKeys: string[] = [];

	try {
		for (const upload of uploads) {
			const storageKey = `${meta.directory}/${randomHex(16)}.${upload.extension}`;
			await putBinary(db, bucket, storageKey, upload.bytes, upload.mimeType);
			savedKeys.push(storageKey);

			if (meta.upsertOnFk) {
				await db
					.prepare(
						`INSERT INTO ${meta.table} (${meta.fkCol}, storage_key, mime_type)
						 VALUES (?, ?, ?)
						 ON CONFLICT (${meta.fkCol})
						 DO UPDATE SET storage_key = excluded.storage_key,
						               mime_type = excluded.mime_type,
						               created_at = CURRENT_TIMESTAMP`,
					)
					.bind(entityId, storageKey, upload.mimeType)
					.run();
			} else {
				await db
					.prepare(
						`INSERT INTO ${meta.table} (${meta.fkCol}, storage_key, mime_type)
						 VALUES (?, ?, ?)`,
					)
					.bind(entityId, storageKey, upload.mimeType)
					.run();
			}
		}
		return savedKeys;
	} catch (err) {
		await deleteBinaries(db, bucket, savedKeys);
		throw err;
	}
}

export async function getImageUrls(
	db: D1Database,
	entityType: ImageEntityType,
	entityId: number,
	surface: "public" | "admin",
): Promise<ImageUrlRow[]> {
	const meta = IMAGE_TABLES[entityType];
	const prefix = surface === "public" ? meta.publicPath : meta.adminPath;
	const rows = await db
		.prepare(
			`SELECT ${meta.idCol} AS image_id, mime_type, created_at
			 FROM ${meta.table}
			 WHERE ${meta.fkCol} = ?
			 ORDER BY created_at ASC, ${meta.idCol} ASC`,
		)
		.bind(entityId)
		.all<{ image_id: number; mime_type: string; created_at: string }>();

	return (rows.results ?? []).map((r) => ({
		image_id: r.image_id,
		mime_type: r.mime_type,
		created_at: r.created_at,
		url: `${prefix}${r.image_id}`,
	}));
}

export async function attachImageUrls<T extends Record<string, unknown>>(
	db: D1Database,
	entityType: ImageEntityType,
	records: T[],
	idField: keyof T & string,
	surface: "public" | "admin",
): Promise<Array<T & { images: ImageUrlRow[] }>> {
	if (records.length === 0) return [];
	const meta = IMAGE_TABLES[entityType];
	const prefix = surface === "public" ? meta.publicPath : meta.adminPath;
	const ids = records
		.map((r) => Number(r[idField]))
		.filter((n) => Number.isInteger(n) && n > 0);
	if (ids.length === 0) {
		return records.map((r) => ({ ...r, images: [] }));
	}

	const uniqueIds = Array.from(new Set(ids));
	const placeholders = uniqueIds.map(() => "?").join(",");
	const rows = await db
		.prepare(
			`SELECT ${meta.idCol} AS image_id, ${meta.fkCol} AS parent_id, mime_type, created_at
			 FROM ${meta.table}
			 WHERE ${meta.fkCol} IN (${placeholders})
			 ORDER BY created_at ASC, ${meta.idCol} ASC`,
		)
		.bind(...uniqueIds)
		.all<{ image_id: number; parent_id: number; mime_type: string; created_at: string }>();

	const byParent = new Map<number, ImageUrlRow[]>();
	for (const r of rows.results ?? []) {
		const list = byParent.get(r.parent_id) ?? [];
		list.push({
			image_id: r.image_id,
			mime_type: r.mime_type,
			created_at: r.created_at,
			url: `${prefix}${r.image_id}`,
		});
		byParent.set(r.parent_id, list);
	}

	return records.map((r) => ({
		...r,
		images: byParent.get(Number(r[idField])) ?? [],
	}));
}

export async function getImageRecordById(
	db: D1Database,
	entityType: ImageEntityType,
	imageId: number,
): Promise<{ image_id: number; storage_key: string; mime_type: string } | null> {
	const meta = IMAGE_TABLES[entityType];
	const row = await db
		.prepare(
			`SELECT ${meta.idCol} AS image_id, storage_key, mime_type
			 FROM ${meta.table}
			 WHERE ${meta.idCol} = ?`,
		)
		.bind(imageId)
		.first<{ image_id: number; storage_key: string; mime_type: string }>();
	return row ?? null;
}

export async function deleteImageForEntity(
	db: D1Database,
	bucket: R2Bucket | undefined,
	entityType: ImageEntityType,
	entityId: number,
	imageId: number,
): Promise<boolean> {
	const meta = IMAGE_TABLES[entityType];
	const row = await db
		.prepare(
			`SELECT storage_key FROM ${meta.table} WHERE ${meta.idCol} = ? AND ${meta.fkCol} = ?`,
		)
		.bind(imageId, entityId)
		.first<{ storage_key: string }>();
	if (!row) return false;

	await db
		.prepare(`DELETE FROM ${meta.table} WHERE ${meta.idCol} = ? AND ${meta.fkCol} = ?`)
		.bind(imageId, entityId)
		.run();
	await deleteBinaries(db, bucket, [row.storage_key]);
	return true;
}

export async function purgeStudentIdImage(
	db: D1Database,
	bucket: R2Bucket | undefined,
	userId: number,
): Promise<boolean> {
	const row = await db
		.prepare("SELECT storage_key FROM student_id_images WHERE user_id = ?")
		.bind(userId)
		.first<{ storage_key: string }>();
	if (!row) return false;

	await db.prepare("DELETE FROM student_id_images WHERE user_id = ?").bind(userId).run();
	await deleteBinaries(db, bucket, [row.storage_key]);
	return true;
}
