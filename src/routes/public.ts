import { findPotentialMatchesForReport } from "../matching.ts";
import { createInAppNotification, dispatchExternalNotification } from "../notifications.ts";
import {
	hashPassword,
	jsonResponse,
	randomDigits,
	sha256Hex,
	verifyPassword,
} from "../security.ts";
import { rotateSession, type SessionContext } from "../session.ts";
import {
	attachImageUrls,
	deleteBinaries,
	getBinaryResponse,
	getImageRecordById,
	getImageUrls,
	saveUploads,
	validateUploads,
} from "../storage.ts";
import {
	escapeSqlLike,
	formatPotentialMatchesStatus,
	isValidEmail,
	isValidPhone,
	normalizeContactFields,
	parseJsonBody,
	parsePositiveInt,
	parseRequestData,
	validateDateTimeFields,
	validateGeneralFields,
	validateNoFutureDateTimeFields,
} from "../validation.ts";

export const EVIDENCE_QUESTIONS: Record<number, string> = {
	1: "Describe the item.",
	2: "Describe its physical characteristics.",
	3: "What was inside the item?",
	4: "List any unique identifiers.",
	5: "Do you have a receipt or other document? Describe it.",
	6: "Photo proof",
};

interface PublicDeps {
	db: D1Database;
	bucket: R2Bucket | undefined;
	ai: Ai | undefined;
	ctx: ExecutionContext;
	envObj: unknown;
	sessionCtx: SessionContext;
}

interface UserRow {
	user_id: number;
	full_name: string;
	student_number: string;
	email: string | null;
	phone_number: string | null;
	default_contact_pref: string;
	password?: string;
	registration_status: string;
	reviewed_by: number | null;
	reviewed_at: string | null;
	created_at: string;
}

export function toPublicItem(item: Record<string, unknown>): Record<string, unknown> {
	return {
		item_id: item.item_id !== undefined && item.item_id !== null ? Number(item.item_id) : null,
		category_id: item.category_id !== undefined && item.category_id !== null ? Number(item.category_id) : null,
		category_name: item.category_name ?? null,
		location_id: item.location_id !== undefined && item.location_id !== null ? Number(item.location_id) : null,
		location_found: item.location_found ?? null,
		title: item.title ?? "",
		description: item.description ?? null,
		date_found: item.date_found ?? null,
		time_found: item.time_found ?? null,
		status: item.status ?? "unclaimed",
		created_at: item.created_at ?? null,
		images: Array.isArray(item.images) ? item.images : [],
	};
}

function sanitizePublicClaim(claim: Record<string, unknown>): Record<string, unknown> {
	const copy = { ...claim };
	delete copy.reviewed_by;
	return copy;
}

async function getUserSafeById(db: D1Database, userId: number): Promise<UserRow | null> {
	const row = await db
		.prepare(
			`SELECT user_id, full_name, student_number, email, phone_number,
			        default_contact_pref, registration_status, reviewed_by, reviewed_at, created_at
			 FROM users WHERE user_id = ?`,
		)
		.bind(userId)
		.first<UserRow>();
	return row ?? null;
}

async function requireApprovedStudent(
	deps: PublicDeps,
): Promise<{ user: UserRow; error: null } | { user: null; error: Response }> {
	const userId = deps.sessionCtx.session.user_id;
	if (!userId) {
		return { user: null, error: jsonResponse({ message: "Student authentication required." }, 401) };
	}
	const user = await getUserSafeById(deps.db, userId);
	if (!user) {
		await rotateSession(deps.sessionCtx, deps.db, { user_id: null, rotateScope: "public" });
		return {
			user: null,
			error: jsonResponse({ message: "Your session is no longer valid. Please log in again." }, 401),
		};
	}
	if (user.registration_status !== "approved") {
		await rotateSession(deps.sessionCtx, deps.db, { user_id: null, rotateScope: "public" });
		return {
			user: null,
			error: jsonResponse(
				{ message: "This account is not approved and cannot access student records." },
				403,
			),
		};
	}
	return { user, error: null };
}

async function generateUniqueCode(
	db: D1Database,
	table: "lost_reports" | "claims",
	column: "report_code" | "claim_code",
	prefix: "LR" | "CLM",
): Promise<string> {
	const year = new Date().getUTCFullYear();
	for (let attempt = 0; attempt < 20; attempt++) {
		const code = `${prefix}-${year}-${randomDigits(6)}`;
		const exists = await db
			.prepare(`SELECT 1 AS ok FROM ${table} WHERE ${column} = ?`)
			.bind(code)
			.first();
		if (!exists) return code;
	}
	return `${prefix}-${year}-${randomDigits(8)}`;
}

async function getClaimDetailForStudent(
	db: D1Database,
	claimId: number,
	userId: number,
): Promise<Record<string, unknown> | null> {
	const claim = await db
		.prepare(
			`SELECT claims.*,
			        users.full_name, users.student_number, users.email, users.phone_number,
			        users.default_contact_pref AS contact_preference,
			        items.title AS item_title, items.description AS item_description,
			        items.location_id, locations.name AS item_location
			 FROM claims
			 INNER JOIN users ON claims.user_id = users.user_id
			 LEFT JOIN items ON claims.item_id = items.item_id
			 LEFT JOIN locations ON items.location_id = locations.location_id
			 WHERE claims.claim_id = ?`,
		)
		.bind(claimId)
		.first<Record<string, unknown>>();

	if (!claim || Number(claim.user_id) !== userId) return null;

	const images = await getImageUrls(db, "claims", claimId, "public");
	const evRows = await db
		.prepare("SELECT * FROM claim_evidence WHERE claim_id = ? ORDER BY question_id ASC")
		.bind(claimId)
		.all<Record<string, unknown>>();

	const evidence = [];
	for (const ev of evRows.results ?? []) {
		const evImages = await getImageUrls(db, "claim-evidence", Number(ev.evidence_id), "public");
		evidence.push({
			...ev,
			question: EVIDENCE_QUESTIONS[Number(ev.question_id)] ?? null,
			images: evImages,
		});
	}

	let claimedItem: Record<string, unknown> | null = null;
	if (claim.item_id) {
		const itemRow = await db
			.prepare(
				`SELECT items.*, categories.name AS category_name, locations.name AS location_found
				 FROM items
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE items.item_id = ?`,
			)
			.bind(Number(claim.item_id))
			.first<Record<string, unknown>>();
		if (itemRow) {
			const itemImages = await getImageUrls(db, "items", Number(itemRow.item_id), "public");
			claimedItem = toPublicItem({ ...itemRow, images: itemImages });
		}
	}

	return sanitizePublicClaim({
		...claim,
		images,
		evidence,
		claimed_item: claimedItem,
	});
}

export async function handlePublicRequest(
	request: Request,
	path: string,
	url: URL,
	deps: PublicDeps,
): Promise<Response> {
	const method = request.method.toUpperCase();
	const { db, bucket, ai, ctx, envObj, sessionCtx } = deps;

	// ---------- AUTH ENDPOINTS ----------
	if (method === "POST" && path === "/api/public/auth/register") {
		const { fields, files } = await parseRequestData(request);
		const normalized = normalizeContactFields(fields);

		const fullName = typeof normalized.full_name === "string" ? normalized.full_name.trim() : "";
		const studentNumber =
			typeof normalized.student_number === "string" ? normalized.student_number.trim() : "";
		const password = typeof normalized.password === "string" ? normalized.password : "";
		const confirmPassword =
			typeof normalized.confirm_password === "string" ? normalized.confirm_password : null;
		const contactPref =
			typeof normalized.default_contact_pref === "string" && normalized.default_contact_pref.trim()
				? normalized.default_contact_pref.trim()
				: "email";
		const email = typeof normalized.email === "string" ? normalized.email : null;
		const phone = typeof normalized.phone_number === "string" ? normalized.phone_number : null;

		if (!fullName || !studentNumber || !password) {
			return jsonResponse(
				{ message: "Full name, student number, and password are required." },
				400,
			);
		}
		if (fullName.length > 150) {
			return jsonResponse({ message: "Field too long: full_name (max: 150 characters)" }, 400);
		}
		if (studentNumber.length > 50) {
			return jsonResponse({ message: "Field too long: student_number (max: 50 characters)" }, 400);
		}
		if (password.length < 8) {
			return jsonResponse({ message: "The password must be at least 8 characters." }, 400);
		}
		if (confirmPassword !== null && confirmPassword !== password) {
			return jsonResponse({ message: "The password confirmation does not match." }, 400);
		}
		if (!["email", "sms"].includes(contactPref)) {
			return jsonResponse(
				{ message: "Invalid default_contact_pref. Allowed values: email, sms." },
				400,
			);
		}
		if (!email && !phone) {
			return jsonResponse({ message: "Provide an email address or phone number." }, 400);
		}
		if (email && !isValidEmail(email)) {
			return jsonResponse({ message: "Invalid email provided." }, 400);
		}
		if (phone && !isValidPhone(phone)) {
			return jsonResponse({ message: "Invalid phone number provided." }, 400);
		}
		if (contactPref === "email" && !email) {
			return jsonResponse(
				{ message: "An email address is required for email contact preference." },
				400,
			);
		}
		if (contactPref === "sms" && !phone) {
			return jsonResponse(
				{ message: "A phone number is required for SMS contact preference." },
				400,
			);
		}

		const existingUser = await db
			.prepare("SELECT user_id, registration_status FROM users WHERE student_number = ?")
			.bind(studentNumber)
			.first<{ user_id: number; registration_status: string }>();

		if (existingUser && existingUser.registration_status !== "rejected") {
			return jsonResponse(
				{
					message:
						existingUser.registration_status === "pending"
							? "That student number is already awaiting registration review."
							: "That student number is already registered.",
				},
				409,
			);
		}

		if (email) {
			const emailConflict = existingUser
				? await db
						.prepare("SELECT 1 FROM users WHERE LOWER(email) = LOWER(?) AND user_id <> ?")
						.bind(email, existingUser.user_id)
						.first()
				: await db
						.prepare("SELECT 1 FROM users WHERE LOWER(email) = LOWER(?)")
						.bind(email)
						.first();
			if (emailConflict) {
				return jsonResponse({ message: "That email address is already registered." }, 409);
			}
		}

		const idFiles = files.student_id ?? files.student_id_image ?? [];
		let validatedUploads;
		try {
			validatedUploads = await validateUploads(idFiles);
		} catch (err) {
			return jsonResponse({ message: err instanceof Error ? err.message : "Invalid image." }, 400);
		}
		if (validatedUploads.length === 0) {
			return jsonResponse({ message: "A photo of your student ID is required to register." }, 400);
		}
		if (validatedUploads.length > 1) {
			return jsonResponse({ message: "Upload only one student ID image." }, 400);
		}

		const hashed = await hashPassword(password);
		let userId: number;
		let oldStorageKey: string | null = null;

		if (existingUser) {
			const prevImg = await db
				.prepare("SELECT storage_key FROM student_id_images WHERE user_id = ?")
				.bind(existingUser.user_id)
				.first<{ storage_key: string }>();
			oldStorageKey = prevImg?.storage_key ?? null;

			const res = await db
				.prepare(
					`UPDATE users
					 SET full_name = ?, student_number = ?, email = ?, phone_number = ?,
					     default_contact_pref = ?, password = ?, registration_status = 'pending',
					     reviewed_by = NULL, reviewed_at = NULL
					 WHERE user_id = ? AND registration_status = 'rejected'`,
				)
				.bind(fullName, studentNumber, email, phone, contactPref, hashed, existingUser.user_id)
				.run();
			if ((res.meta?.changes ?? 0) === 0) {
				return jsonResponse({ message: "This registration can no longer be resubmitted." }, 409);
			}
			userId = existingUser.user_id;
		} else {
			const created = await db
				.prepare(
					`INSERT INTO users (full_name, student_number, email, phone_number, default_contact_pref, password, registration_status)
					 VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
				)
				.bind(fullName, studentNumber, email, phone, contactPref, hashed)
				.run();
			userId = Number(created.meta?.last_row_id);
		}

		const savedKeys = await saveUploads(db, bucket, "student-id", userId, validatedUploads);
		if (oldStorageKey && oldStorageKey !== savedKeys[0]) {
			await deleteBinaries(db, bucket, [oldStorageKey]);
		}

		const submittedUser = await getUserSafeById(db, userId);
		return jsonResponse(
			{
				message:
					"Registration submitted for review. You will be notified after an administrator reviews your account.",
				user: submittedUser,
			},
			201,
		);
	}

	if (method === "POST" && path === "/api/public/auth/forgot-password") {
		const data = await parseJsonBody(request);
		const rawId = data.identifier ?? data.email ?? data.student_number ?? "";
		if (typeof rawId !== "string" || !rawId.trim()) {
			return jsonResponse({ message: "Provide your email address or student number." }, 400);
		}
		const identifier = rawId.trim();
		const generic = {
			message:
				"If an approved account matches that email or student number, a password reset code has been sent.",
		};

		const user =
			(await db
				.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1")
				.bind(identifier)
				.first<UserRow>()) ??
			(await db
				.prepare("SELECT * FROM users WHERE student_number = ? LIMIT 1")
				.bind(identifier)
				.first<UserRow>());

		if (!user || user.registration_status !== "approved") {
			return jsonResponse(generic, 200);
		}

		const code = randomDigits(6);
		const tokenHash = await sha256Hex(code);
		const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

		await db.batch([
			db
				.prepare("DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL")
				.bind(user.user_id),
			db
				.prepare(
					"INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
				)
				.bind(user.user_id, tokenHash, expiresAt),
		]);

		dispatchExternalNotification(
			ctx,
			envObj,
			{
				full_name: user.full_name,
				email: user.email,
				phone_number: user.phone_number,
				contact_preference: user.default_contact_pref,
			},
			"BTA-SPOT Password Reset Code",
			`Your BTA-SPOT password reset code is ${code}. It expires in 10 minutes. If you did not request this, ignore this message.`,
			true,
		);

		return jsonResponse(generic, 200);
	}

	if (method === "POST" && path === "/api/public/auth/reset-password") {
		const data = await parseJsonBody(request);
		const token = data.token ?? data.code ?? "";
		const password = data.password ?? "";
		const confirmPassword = data.confirm_password ?? null;

		if (typeof token !== "string" || !token.trim()) {
			return jsonResponse({ message: "A password reset code is required." }, 400);
		}
		if (typeof password !== "string" || password.length < 8) {
			return jsonResponse({ message: "The new password must be at least 8 characters." }, 400);
		}
		if (confirmPassword !== null && confirmPassword !== password) {
			return jsonResponse({ message: "The new password confirmation does not match." }, 400);
		}

		const tokenHash = await sha256Hex(token.trim());
		const resetRow = await db
			.prepare(
				"SELECT * FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL LIMIT 1",
			)
			.bind(tokenHash)
			.first<{ password_reset_token_id: number; user_id: number; expires_at: string }>();

		if (!resetRow || resetRow.expires_at <= new Date().toISOString()) {
			return jsonResponse({ message: "Invalid or expired password reset code." }, 400);
		}

		const user = await getUserSafeById(db, resetRow.user_id);
		if (!user || user.registration_status !== "approved") {
			return jsonResponse({ message: "Invalid or expired password reset code." }, 400);
		}

		const hashed = await hashPassword(password);
		const nowIso = new Date().toISOString();
		await db.batch([
			db.prepare("UPDATE users SET password = ? WHERE user_id = ?").bind(hashed, user.user_id),
			db
				.prepare("UPDATE password_reset_tokens SET used_at = ? WHERE password_reset_token_id = ?")
				.bind(nowIso, resetRow.password_reset_token_id),
			db
				.prepare("DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL")
				.bind(user.user_id),
		]);

		return jsonResponse({
			message: "Password reset successfully. You can now log in with your new password.",
		});
	}

	if (method === "POST" && path === "/api/public/auth/login") {
		const data = await parseJsonBody(request);
		const rawId = data.identifier ?? data.email ?? data.student_number ?? "";
		const password = data.password ?? "";

		if (typeof rawId !== "string" || !rawId.trim() || typeof password !== "string" || !password) {
			return jsonResponse(
				{ message: "An email (or student number) and password are required." },
				400,
			);
		}

		const identifier = rawId.trim();
		const user =
			(await db
				.prepare("SELECT * FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1")
				.bind(identifier)
				.first<UserRow>()) ??
			(await db
				.prepare("SELECT * FROM users WHERE student_number = ? LIMIT 1")
				.bind(identifier)
				.first<UserRow>());

		if (!user || !user.password || !(await verifyPassword(password, user.password))) {
			return jsonResponse({ message: "Invalid credentials." }, 401);
		}

		if (user.registration_status === "pending") {
			return jsonResponse({ message: "Your registration is still pending review." }, 403);
		}
		if (user.registration_status === "rejected") {
			return jsonResponse(
				{ message: "Your registration was rejected. You may register again." },
				403,
			);
		}
		if (user.registration_status !== "approved") {
			return jsonResponse({ message: "This account is not active." }, 403);
		}

		await rotateSession(sessionCtx, db, { user_id: user.user_id, rotateScope: "public" });
		const { password: _removed, ...safeUser } = user;
		return jsonResponse({ message: "Logged in successfully.", user: safeUser });
	}

	if (method === "POST" && path === "/api/public/auth/logout") {
		await rotateSession(sessionCtx, db, { user_id: null, rotateScope: "public" });
		return jsonResponse({ message: "Logged out successfully." });
	}

	// All remaining /api/public/* routes require an approved student session
	const auth = await requireApprovedStudent(deps);
	if (auth.error) return auth.error;
	const currentUser = auth.user;

	if (method === "GET" && path === "/api/public/auth/me") {
		return jsonResponse(currentUser);
	}

	if (method === "PATCH" && path === "/api/public/auth/profile") {
		const data = normalizeContactFields(await parseJsonBody(request));
		const allowed = new Set([
			"full_name",
			"student_number",
			"email",
			"phone_number",
			"default_contact_pref",
			"password",
			"current_password",
			"confirm_password",
		]);
		for (const field of Object.keys(data)) {
			if (!allowed.has(field)) {
				return jsonResponse({ message: `Unexpected field: ${field}` }, 400);
			}
		}

		const updates: Record<string, string | null> = {};
		if ("full_name" in data) {
			if (typeof data.full_name !== "string" || !data.full_name.trim() || data.full_name.length > 150) {
				return jsonResponse({ message: "Invalid full_name provided." }, 400);
			}
			updates.full_name = data.full_name.trim();
		}

		if ("student_number" in data) {
			if (typeof data.student_number !== "string" || !data.student_number.trim()) {
				return jsonResponse({ message: "Invalid student_number provided." }, 400);
			}
			const sn = data.student_number.trim();
			if (sn !== currentUser.student_number) {
				const clash = await db
					.prepare("SELECT 1 FROM users WHERE student_number = ?")
					.bind(sn)
					.first();
				if (clash) return jsonResponse({ message: "That student number is already registered." }, 409);
			}
			updates.student_number = sn;
		}

		if ("email" in data) {
			const em = data.email as string | null;
			if (em) {
				if (!isValidEmail(em)) return jsonResponse({ message: "Invalid email provided." }, 400);
				if (em.toLowerCase() !== (currentUser.email ?? "").toLowerCase()) {
					const clash = await db
						.prepare("SELECT 1 FROM users WHERE LOWER(email) = LOWER(?) AND user_id <> ?")
						.bind(em, currentUser.user_id)
						.first();
					if (clash) return jsonResponse({ message: "That email address is already registered." }, 409);
				}
			}
			updates.email = em;
		}

		if ("phone_number" in data) {
			const ph = data.phone_number as string | null;
			if (ph && !isValidPhone(ph)) {
				return jsonResponse({ message: "Invalid phone number provided." }, 400);
			}
			updates.phone_number = ph;
		}

		const mergedEmail = "email" in updates ? updates.email : currentUser.email;
		const mergedPhone = "phone_number" in updates ? updates.phone_number : currentUser.phone_number;
		const nextPref =
			typeof data.default_contact_pref === "string"
				? data.default_contact_pref
				: currentUser.default_contact_pref;

		if (!["email", "sms"].includes(nextPref)) {
			return jsonResponse(
				{ message: "Invalid default_contact_pref. Allowed values: email, sms." },
				400,
			);
		}
		if (!mergedEmail && !mergedPhone) {
			return jsonResponse({ message: "Provide an email address or phone number." }, 400);
		}
		if (nextPref === "email" && !mergedEmail) {
			return jsonResponse(
				{ message: "An email address is required for email contact preference." },
				400,
			);
		}
		if (nextPref === "sms" && !mergedPhone) {
			return jsonResponse(
				{ message: "A phone number is required for SMS contact preference." },
				400,
			);
		}
		if ("default_contact_pref" in data) {
			updates.default_contact_pref = nextPref;
		}

		if (typeof data.password === "string" && data.password !== "") {
			if (data.password.length < 8) {
				return jsonResponse({ message: "The new password must be at least 8 characters." }, 400);
			}
			const stored = await db
				.prepare("SELECT password FROM users WHERE user_id = ?")
				.bind(currentUser.user_id)
				.first<{ password: string }>();
			if (
				typeof data.current_password !== "string" ||
				!stored ||
				!(await verifyPassword(data.current_password, stored.password))
			) {
				return jsonResponse({ message: "The current password is incorrect." }, 400);
			}
			if (data.confirm_password !== undefined && data.confirm_password !== data.password) {
				return jsonResponse({ message: "The new password confirmation does not match." }, 400);
			}
			updates.password = await hashPassword(data.password);
		}

		const keys = Object.keys(updates);
		if (keys.length === 0) {
			return jsonResponse({ message: "No profile changes provided." }, 400);
		}

		const setClause = keys.map((k) => `${k} = ?`).join(", ");
		await db
			.prepare(`UPDATE users SET ${setClause} WHERE user_id = ?`)
			.bind(...keys.map((k) => updates[k]), currentUser.user_id)
			.run();

		const updatedUser = await getUserSafeById(db, currentUser.user_id);
		return jsonResponse({ message: "Profile updated successfully.", user: updatedUser });
	}

	if (method === "POST" && path === "/api/public/auth/student-id") {
		const { files } = await parseRequestData(request);
		const idFiles = files.student_id ?? files.student_id_image ?? [];
		let validated;
		try {
			validated = await validateUploads(idFiles);
		} catch (err) {
			return jsonResponse({ message: err instanceof Error ? err.message : "Invalid image." }, 400);
		}
		if (validated.length !== 1) {
			return jsonResponse({ message: "Upload one valid student ID image." }, 400);
		}

		const existing = await db
			.prepare("SELECT storage_key FROM student_id_images WHERE user_id = ?")
			.bind(currentUser.user_id)
			.first<{ storage_key: string }>();

		const savedKeys = await saveUploads(db, bucket, "student-id", currentUser.user_id, validated);
		if (existing && existing.storage_key !== savedKeys[0]) {
			await deleteBinaries(db, bucket, [existing.storage_key]);
		}
		return jsonResponse({ message: "Student ID image uploaded successfully." });
	}

	if (method === "GET" && path === "/api/public/auth/student-id") {
		const row = await db
			.prepare("SELECT storage_key, mime_type FROM student_id_images WHERE user_id = ?")
			.bind(currentUser.user_id)
			.first<{ storage_key: string; mime_type: string }>();
		if (!row) {
			return jsonResponse({ message: "Student ID image not found." }, 404);
		}
		const bin = await getBinaryResponse(db, bucket, row.storage_key, row.mime_type);
		return bin ?? jsonResponse({ message: "Image not found." }, 404);
	}

	// ---------- LOST REPORTS ----------
	if (method === "POST" && path === "/api/public/lost-reports/add") {
		const { fields, files } = await parseRequestData(request);
		const allowed = new Set([
			"category_id",
			"location_id",
			"title",
			"description",
			"date_lost",
			"time_lost",
		]);
		for (const k of Object.keys(fields)) {
			if (!allowed.has(k)) {
				return jsonResponse({ message: `Unexpected field: ${k}` }, 400);
			}
		}

		const categoryId = parsePositiveInt(fields.category_id);
		const locationId = parsePositiveInt(fields.location_id);
		const title = typeof fields.title === "string" ? fields.title.trim() : "";
		if (!categoryId || !locationId || !title) {
			return jsonResponse(
				{ message: "Missing required fields: category_id, location_id, title" },
				400,
			);
		}

		const genErr = validateGeneralFields(fields);
		if (genErr) return jsonResponse({ message: genErr }, 400);
		const dtErr = validateDateTimeFields(fields);
		if (dtErr) return jsonResponse({ message: dtErr }, 400);
		const futErr = validateNoFutureDateTimeFields(fields);
		if (futErr) return jsonResponse({ message: futErr }, 400);

		const catOk = await db
			.prepare("SELECT 1 FROM categories WHERE category_id = ?")
			.bind(categoryId)
			.first();
		if (!catOk) return jsonResponse({ message: "Invalid category_id provided." }, 400);

		const locOk = await db
			.prepare("SELECT 1 FROM locations WHERE location_id = ?")
			.bind(locationId)
			.first();
		if (!locOk) return jsonResponse({ message: "Invalid location_id provided." }, 400);

		let validatedUploads;
		try {
			validatedUploads = await validateUploads(files.images);
		} catch (err) {
			return jsonResponse({ message: err instanceof Error ? err.message : "Invalid image." }, 400);
		}

		const reportCode = await generateUniqueCode(db, "lost_reports", "report_code", "LR");
		const description =
			typeof fields.description === "string" && fields.description.trim() !== ""
				? fields.description.trim()
				: null;
		const dateLost =
			typeof fields.date_lost === "string" && fields.date_lost.trim() !== ""
				? fields.date_lost.trim()
				: null;
		const timeLost =
			typeof fields.time_lost === "string" && fields.time_lost.trim() !== ""
				? fields.time_lost.trim()
				: null;

		const insertRes = await db
			.prepare(
				`INSERT INTO lost_reports (user_id, category_id, location_id, report_code, title, description, date_lost, time_lost)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				currentUser.user_id,
				categoryId,
				locationId,
				reportCode,
				title,
				description,
				dateLost,
				timeLost,
			)
			.run();
		const reportId = Number(insertRes.meta?.last_row_id);

		await saveUploads(db, bucket, "lost-reports", reportId, validatedUploads);

		const createdReport = await db
			.prepare(
				`SELECT lost_reports.*, users.full_name, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference,
				        categories.name AS category_name, locations.name AS location_lost
				 FROM lost_reports
				 INNER JOIN users ON lost_reports.user_id = users.user_id
				 LEFT JOIN categories ON lost_reports.category_id = categories.category_id
				 LEFT JOIN locations ON lost_reports.location_id = locations.location_id
				 WHERE lost_reports.lost_report_id = ?`,
			)
			.bind(reportId)
			.first<Record<string, unknown>>();

		const matchesSaved = await findPotentialMatchesForReport(
			db,
			ai,
			ctx,
			envObj,
			createdReport as unknown as Parameters<typeof findPotentialMatchesForReport>[4],
		);

		await createInAppNotification(
			db,
			currentUser.user_id,
			`Your lost report ${reportCode} has been created.`,
		);
		dispatchExternalNotification(
			ctx,
			envObj,
			{
				full_name: currentUser.full_name,
				email: currentUser.email,
				phone_number: currentUser.phone_number,
				contact_preference: currentUser.default_contact_pref,
			},
			`BTA-SPOT Lost Report Created (${reportCode})`,
			`Hi ${currentUser.full_name}, your lost report ${reportCode} ("${title}") has been filed. We will notify you automatically if a matching item is turned in.`,
		);

		const reportImages = await getImageUrls(db, "lost-reports", reportId, "public");
		return jsonResponse(
			{
				message: "Resource created successfully.",
				potential_matches_status: formatPotentialMatchesStatus(
					"Potential matches checked.",
					matchesSaved,
				),
				report_code: reportCode,
				lost_report: { ...createdReport, images: reportImages },
			},
			201,
		);
	}

	if (method === "GET" && path === "/api/public/lost-reports") {
		const res = await db
			.prepare(
				`SELECT lost_reports.*, users.full_name, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference,
				        categories.name AS category_name, locations.name AS location_lost
				 FROM lost_reports
				 INNER JOIN users ON lost_reports.user_id = users.user_id
				 LEFT JOIN categories ON lost_reports.category_id = categories.category_id
				 LEFT JOIN locations ON lost_reports.location_id = locations.location_id
				 WHERE lost_reports.user_id = ?
				 ORDER BY lost_reports.created_at DESC, lost_reports.lost_report_id DESC`,
			)
			.bind(currentUser.user_id)
			.all<Record<string, unknown>>();
		const withImages = await attachImageUrls(
			db,
			"lost-reports",
			res.results ?? [],
			"lost_report_id",
			"public",
		);
		return jsonResponse(withImages);
	}

	const reportDetailMatch = path.match(/^\/api\/public\/lost-reports\/(\d+)$/);
	if (method === "GET" && reportDetailMatch) {
		const reportId = Number(reportDetailMatch[1]);
		const report = await db
			.prepare(
				`SELECT lost_reports.*, users.full_name, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference,
				        categories.name AS category_name, locations.name AS location_lost
				 FROM lost_reports
				 INNER JOIN users ON lost_reports.user_id = users.user_id
				 LEFT JOIN categories ON lost_reports.category_id = categories.category_id
				 LEFT JOIN locations ON lost_reports.location_id = locations.location_id
				 WHERE lost_reports.lost_report_id = ?`,
			)
			.bind(reportId)
			.first<Record<string, unknown>>();
		if (!report || Number(report.user_id) !== currentUser.user_id) {
			return jsonResponse({ message: "Lost report not found." }, 404);
		}
		const images = await getImageUrls(db, "lost-reports", reportId, "public");
		return jsonResponse({ ...report, images });
	}

	const cancelMatch = path.match(/^\/api\/public\/lost-reports\/(\d+)\/cancel$/);
	if (method === "PATCH" && cancelMatch) {
		const reportId = Number(cancelMatch[1]);
		const report = await db
			.prepare("SELECT * FROM lost_reports WHERE lost_report_id = ?")
			.bind(reportId)
			.first<{ lost_report_id: number; user_id: number; status: string; report_code: string }>();
		if (!report || report.user_id !== currentUser.user_id || report.status !== "active") {
			return jsonResponse({ message: "Active lost report not found." }, 404);
		}

		await db.batch([
			db
				.prepare("UPDATE lost_reports SET status = 'cancelled' WHERE lost_report_id = ?")
				.bind(reportId),
			db.prepare("DELETE FROM potential_matches WHERE report_id = ?").bind(reportId),
		]);

		await createInAppNotification(
			db,
			currentUser.user_id,
			`Your lost report ${report.report_code} has been cancelled.`,
		);
		dispatchExternalNotification(
			ctx,
			envObj,
			{
				full_name: currentUser.full_name,
				email: currentUser.email,
				phone_number: currentUser.phone_number,
				contact_preference: currentUser.default_contact_pref,
			},
			`BTA-SPOT Lost Report Cancelled (${report.report_code})`,
			`Hi ${currentUser.full_name}, your lost report ${report.report_code} has been cancelled.`,
		);

		return jsonResponse({
			message: "Resource updated successfully.",
			potential_matches_status:
				"Potential matches deleted because this resource is no longer eligible.",
		});
	}

	// ---------- POTENTIAL MATCHES ----------
	const matchesListMatch = path.match(/^\/api\/public\/lost-reports\/(\d+)\/matches$/);
	if (method === "GET" && matchesListMatch) {
		const reportId = Number(matchesListMatch[1]);
		const report = await db
			.prepare("SELECT lost_report_id, user_id FROM lost_reports WHERE lost_report_id = ?")
			.bind(reportId)
			.first<{ lost_report_id: number; user_id: number }>();
		if (!report || report.user_id !== currentUser.user_id) {
			return jsonResponse({ message: "Resource not found." }, 404);
		}

		const rows = await db
			.prepare(
				`SELECT potential_matches.match_id, potential_matches.semantic_score,
				        potential_matches.created_at,
				        items.item_id, items.title, items.description, items.category_id,
				        items.location_id, items.date_found, items.time_found,
				        categories.name AS category_name, locations.name AS location_found
				 FROM potential_matches
				 INNER JOIN lost_reports ON potential_matches.report_id = lost_reports.lost_report_id
				 INNER JOIN items ON potential_matches.item_id = items.item_id
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE potential_matches.report_id = ?
				   AND lost_reports.status = 'active'
				   AND items.status = 'unclaimed'
				 ORDER BY potential_matches.semantic_score DESC, potential_matches.created_at DESC`,
			)
			.bind(reportId)
			.all<Record<string, unknown>>();

		const withImages = await attachImageUrls(
			db,
			"items",
			rows.results ?? [],
			"item_id",
			"public",
		);
		return jsonResponse(withImages);
	}

	const dismissMatch = path.match(/^\/api\/public\/lost-reports\/(\d+)\/matches\/(\d+)$/);
	if (method === "DELETE" && dismissMatch) {
		const reportId = Number(dismissMatch[1]);
		const matchId = Number(dismissMatch[2]);
		const report = await db
			.prepare("SELECT lost_report_id, user_id FROM lost_reports WHERE lost_report_id = ?")
			.bind(reportId)
			.first<{ lost_report_id: number; user_id: number }>();
		if (!report || report.user_id !== currentUser.user_id) {
			return jsonResponse({ message: "Resource not found." }, 404);
		}
		const del = await db
			.prepare("DELETE FROM potential_matches WHERE match_id = ? AND report_id = ?")
			.bind(matchId, reportId)
			.run();
		if ((del.meta?.changes ?? 0) === 0) {
			return jsonResponse({ message: "Potential match not found." }, 404);
		}
		return jsonResponse({ message: "Potential match removed successfully." });
	}

	// ---------- CLAIMS ----------
	if (method === "GET" && path === "/api/public/claims/evidence-questions") {
		return jsonResponse(
			Object.entries(EVIDENCE_QUESTIONS).map(([id, label]) => ({
				question_id: Number(id),
				label,
			})),
		);
	}

	if (method === "GET" && path === "/api/public/claims") {
		const res = await db
			.prepare(
				`SELECT claims.*,
				        users.full_name, users.student_number, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference,
				        items.title AS item_title, items.description AS item_description,
				        items.location_id, locations.name AS item_location
				 FROM claims
				 INNER JOIN users ON claims.user_id = users.user_id
				 LEFT JOIN items ON claims.item_id = items.item_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE claims.user_id = ?
				 ORDER BY claims.created_at DESC, claims.claim_id DESC`,
			)
			.bind(currentUser.user_id)
			.all<Record<string, unknown>>();
		const withImages = await attachImageUrls(
			db,
			"claims",
			res.results ?? [],
			"claim_id",
			"public",
		);
		return jsonResponse(withImages.map(sanitizePublicClaim));
	}

	if (method === "POST" && path === "/api/public/claims/add") {
		const { fields, files } = await parseRequestData(request);
		const itemId = parsePositiveInt(fields.item_id);
		if (!itemId) {
			return jsonResponse({ message: "Missing required fields: item_id" }, 400);
		}

		// Parse evidence JSON array
		let rawEvidence: unknown = fields.evidence ?? [];
		if (typeof rawEvidence === "string") {
			if (rawEvidence.trim() === "") {
				rawEvidence = [];
			} else {
				try {
					rawEvidence = JSON.parse(rawEvidence);
				} catch {
					return jsonResponse({ message: "evidence must be a JSON array." }, 400);
				}
			}
		}
		if (!Array.isArray(rawEvidence)) {
			return jsonResponse({ message: "evidence must be a JSON array." }, 400);
		}

		const preparedEvidence: Array<{ question_id: number; answer: string | null }> = [];
		const seenQuestions = new Set<number>();
		for (const entry of rawEvidence) {
			if (!entry || typeof entry !== "object") {
				return jsonResponse({ message: "Each evidence entry must be an object." }, 400);
			}
			const qid = parsePositiveInt((entry as Record<string, unknown>).question_id);
			if (!qid || !(qid in EVIDENCE_QUESTIONS)) {
				return jsonResponse({ message: "Unknown evidence question_id." }, 400);
			}
			if (seenQuestions.has(qid)) {
				return jsonResponse({ message: "Each evidence question can only be answered once." }, 400);
			}
			seenQuestions.add(qid);

			const rawAns = (entry as Record<string, unknown>).answer;
			if (rawAns !== undefined && rawAns !== null && typeof rawAns !== "string") {
				return jsonResponse({ message: "Evidence answers must be strings." }, 400);
			}
			const trimmed = typeof rawAns === "string" ? rawAns.trim() : "";
			const answer = trimmed !== "" ? trimmed : null;
			if (answer === null && qid !== 6) {
				return jsonResponse({ message: "Evidence answers cannot be empty." }, 400);
			}
			if (answer && answer.length > 2000) {
				return jsonResponse(
					{ message: "An evidence answer is too long (max: 2000 characters)." },
					400,
				);
			}
			preparedEvidence.push({ question_id: qid, answer });
		}

		let validatedUploads;
		let validatedEvidenceUploads;
		try {
			validatedUploads = await validateUploads(files.images);
			validatedEvidenceUploads = await validateUploads(files.evidence_images);
		} catch (err) {
			return jsonResponse({ message: err instanceof Error ? err.message : "Invalid image." }, 400);
		}

		if (
			preparedEvidence.length === 0 &&
			validatedEvidenceUploads.length === 0 &&
			validatedUploads.length === 0
		) {
			return jsonResponse(
				{ message: "Provide at least one ownership answer or a supporting photo." },
				400,
			);
		}

		const item = await db
			.prepare("SELECT item_id, status, title FROM items WHERE item_id = ?")
			.bind(itemId)
			.first<{ item_id: number; status: string; title: string }>();
		if (!item || item.status !== "unclaimed") {
			return jsonResponse(
				{ message: "Item does not exist or is not eligible to be claimed." },
				400,
			);
		}

		const existingPending = await db
			.prepare("SELECT 1 FROM claims WHERE user_id = ? AND item_id = ? AND status = 'pending'")
			.bind(currentUser.user_id, itemId)
			.first();
		if (existingPending) {
			return jsonResponse({ message: "You already have a pending claim for this item." }, 409);
		}

		const claimCode = await generateUniqueCode(db, "claims", "claim_code", "CLM");
		const created = await db
			.prepare("INSERT INTO claims (claim_code, user_id, item_id) VALUES (?, ?, ?)")
			.bind(claimCode, currentUser.user_id, itemId)
			.run();
		const claimId = Number(created.meta?.last_row_id);

		await saveUploads(db, bucket, "claims", claimId, validatedUploads);

		let photoEvidenceId: number | null = null;
		for (const ev of preparedEvidence) {
			const evRes = await db
				.prepare("INSERT INTO claim_evidence (claim_id, question_id, answer) VALUES (?, ?, ?)")
				.bind(claimId, ev.question_id, ev.answer)
				.run();
			if (ev.question_id === 6) {
				photoEvidenceId = Number(evRes.meta?.last_row_id);
			}
		}

		if (validatedEvidenceUploads.length > 0) {
			if (!photoEvidenceId) {
				const evRes = await db
					.prepare("INSERT INTO claim_evidence (claim_id, question_id, answer) VALUES (?, 6, NULL)")
					.bind(claimId)
					.run();
				photoEvidenceId = Number(evRes.meta?.last_row_id);
			}
			await saveUploads(db, bucket, "claim-evidence", photoEvidenceId, validatedEvidenceUploads);
		}

		await createInAppNotification(
			db,
			currentUser.user_id,
			`Your claim ${claimCode} has been submitted and is pending review.`,
		);
		dispatchExternalNotification(
			ctx,
			envObj,
			{
				full_name: currentUser.full_name,
				email: currentUser.email,
				phone_number: currentUser.phone_number,
				contact_preference: currentUser.default_contact_pref,
			},
			`BTA-SPOT Ownership Claim Submitted (${claimCode})`,
			`Hi ${currentUser.full_name}, your claim ${claimCode} for "${item.title}" has been submitted and is now pending staff review.`,
		);

		const claimDetail = await getClaimDetailForStudent(db, claimId, currentUser.user_id);
		return jsonResponse(
			{
				message: "Resource created successfully.",
				claim_code: claimCode,
				claim: claimDetail,
			},
			201,
		);
	}

	if (method === "GET" && path.startsWith("/api/public/claims/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/public/claims/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		const owner = await db
			.prepare(
				`SELECT claims.user_id, claim_images.storage_key, claim_images.mime_type
				 FROM claim_images
				 INNER JOIN claims ON claims.claim_id = claim_images.claim_id
				 WHERE claim_images.claim_image_id = ?`,
			)
			.bind(imageId)
			.first<{ user_id: number; storage_key: string; mime_type: string }>();
		if (!owner || owner.user_id !== currentUser.user_id) {
			return jsonResponse({ message: "Image not found." }, 404);
		}
		const bin = await getBinaryResponse(db, bucket, owner.storage_key, owner.mime_type);
		return bin ?? jsonResponse({ message: "Image not found." }, 404);
	}

	if (method === "GET" && path.startsWith("/api/public/claims/evidence-images/")) {
		const imageId = parsePositiveInt(path.slice("/api/public/claims/evidence-images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		const owner = await db
			.prepare(
				`SELECT claims.user_id, claim_evidence_images.storage_key, claim_evidence_images.mime_type
				 FROM claim_evidence_images
				 INNER JOIN claim_evidence ON claim_evidence.evidence_id = claim_evidence_images.evidence_id
				 INNER JOIN claims ON claims.claim_id = claim_evidence.claim_id
				 WHERE claim_evidence_images.ev_image_id = ?`,
			)
			.bind(imageId)
			.first<{ user_id: number; storage_key: string; mime_type: string }>();
		if (!owner || owner.user_id !== currentUser.user_id) {
			return jsonResponse({ message: "Image not found." }, 404);
		}
		const bin = await getBinaryResponse(db, bucket, owner.storage_key, owner.mime_type);
		return bin ?? jsonResponse({ message: "Image not found." }, 404);
	}

	const claimDetailMatch = path.match(/^\/api\/public\/claims\/(\d+)$/);
	if (method === "GET" && claimDetailMatch) {
		const claim = await getClaimDetailForStudent(db, Number(claimDetailMatch[1]), currentUser.user_id);
		if (!claim) return jsonResponse({ message: "Resource not found." }, 404);
		return jsonResponse(claim);
	}

	// ---------- NOTIFICATIONS ----------
	if (method === "GET" && path === "/api/public/notifications") {
		const status = url.searchParams.get("status");
		if (status && !["unread", "read"].includes(status)) {
			return jsonResponse({ message: "Invalid status. Allowed values: unread, read." }, 400);
		}
		const res = status
			? await db
					.prepare(
						"SELECT * FROM notifications WHERE user_id = ? AND status = ? ORDER BY created_at DESC, notification_id DESC",
					)
					.bind(currentUser.user_id, status)
					.all()
			: await db
					.prepare(
						"SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, notification_id DESC",
					)
					.bind(currentUser.user_id)
					.all();
		return jsonResponse(res.results ?? []);
	}

	if (method === "GET" && path === "/api/public/notifications/unread-count") {
		const row = await db
			.prepare("SELECT COUNT(*) AS cnt FROM notifications WHERE user_id = ? AND status = 'unread'")
			.bind(currentUser.user_id)
			.first<{ cnt: number }>();
		return jsonResponse({ unread: Number(row?.cnt ?? 0) });
	}

	if (method === "PATCH" && path === "/api/public/notifications/read-all") {
		await db
			.prepare("UPDATE notifications SET status = 'read' WHERE user_id = ? AND status = 'unread'")
			.bind(currentUser.user_id)
			.run();
		return jsonResponse({ message: "All notifications marked as read." });
	}

	const notifReadMatch = path.match(/^\/api\/public\/notifications\/read\/(\d+)$/);
	if (method === "PATCH" && notifReadMatch) {
		const res = await db
			.prepare(
				"UPDATE notifications SET status = 'read' WHERE notification_id = ? AND user_id = ?",
			)
			.bind(Number(notifReadMatch[1]), currentUser.user_id)
			.run();
		if ((res.meta?.changes ?? 0) === 0) {
			return jsonResponse({ message: "Notification not found." }, 404);
		}
		return jsonResponse({ message: "Notification marked as read." });
	}

	// ---------- ITEMS, IMAGES & LOOKUPS ----------
	if (method === "GET" && path === "/api/public/items/search") {
		const allowed = new Set([
			"q",
			"title",
			"category_id",
			"location_id",
			"location_found",
			"date_found",
			"time_found",
		]);
		for (const key of url.searchParams.keys()) {
			if (!allowed.has(key)) {
				return jsonResponse({ message: `Unexpected search field: ${key}` }, 400);
			}
		}

		const titleParam = (url.searchParams.get("title") ?? url.searchParams.get("q") ?? "").trim();
		const categoryIdParam = url.searchParams.get("category_id");
		const locationIdParam = url.searchParams.get("location_id");
		const locationFoundParam = (url.searchParams.get("location_found") ?? "").trim();
		const dateFoundParam = (url.searchParams.get("date_found") ?? "").trim();
		const timeFoundParam = (url.searchParams.get("time_found") ?? "").trim();

		const dtErr = validateDateTimeFields({
			date_found: dateFoundParam || undefined,
			time_found: timeFoundParam || undefined,
		});
		if (dtErr) return jsonResponse({ message: dtErr }, 400);

		let sql = `SELECT items.*, categories.name AS category_name, locations.name AS location_found
			FROM items
			LEFT JOIN categories ON items.category_id = categories.category_id
			LEFT JOIN locations ON items.location_id = locations.location_id
			WHERE items.status = 'unclaimed'`;
		const bindings: unknown[] = [];

		if (titleParam) {
			if (titleParam.length > 255) {
				return jsonResponse({ message: "Search field too long: title (max: 255 characters)" }, 400);
			}
			const terms = titleParam.split(/\s+/).filter(Boolean).slice(0, 6);
			for (const term of terms) {
				const pattern = `%${escapeSqlLike(term.toLowerCase())}%`;
				sql += ` AND (
					LOWER(items.title) LIKE ? ESCAPE '\\'
					OR LOWER(COALESCE(items.description, '')) LIKE ? ESCAPE '\\'
					OR LOWER(COALESCE(categories.name, '')) LIKE ? ESCAPE '\\'
					OR LOWER(COALESCE(locations.name, '')) LIKE ? ESCAPE '\\'
				)`;
				bindings.push(pattern, pattern, pattern, pattern);
			}
		}

		if (categoryIdParam) {
			const cid = parsePositiveInt(categoryIdParam);
			if (!cid) return jsonResponse({ message: "Invalid category_id provided." }, 400);
			sql += " AND items.category_id = ?";
			bindings.push(cid);
		}

		if (locationIdParam) {
			const lid = parsePositiveInt(locationIdParam);
			if (!lid) return jsonResponse({ message: "Invalid location_id provided." }, 400);
			sql += " AND items.location_id = ?";
			bindings.push(lid);
		}

		if (locationFoundParam) {
			sql += " AND LOWER(COALESCE(locations.name, '')) LIKE ? ESCAPE '\\'";
			bindings.push(`%${escapeSqlLike(locationFoundParam.toLowerCase())}%`);
		}

		if (dateFoundParam) {
			sql += " AND items.date_found = ?";
			bindings.push(dateFoundParam);
		}

		if (timeFoundParam) {
			sql += " AND items.time_found = ?";
			bindings.push(timeFoundParam);
		}

		sql +=
			" ORDER BY CASE WHEN items.date_found IS NULL THEN 1 ELSE 0 END, items.date_found DESC, items.time_found DESC, items.item_id DESC";

		const res = await db
			.prepare(sql)
			.bind(...bindings)
			.all<Record<string, unknown>>();
		const withImages = await attachImageUrls(db, "items", res.results ?? [], "item_id", "public");
		return jsonResponse(withImages.map(toPublicItem));
	}

	if (method === "GET" && path === "/api/public/items") {
		const res = await db
			.prepare(
				`SELECT items.*, categories.name AS category_name, locations.name AS location_found
				 FROM items
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE items.status = 'unclaimed'
				 ORDER BY items.created_at DESC, items.item_id DESC`,
			)
			.all<Record<string, unknown>>();
		const withImages = await attachImageUrls(db, "items", res.results ?? [], "item_id", "public");
		return jsonResponse(withImages.map(toPublicItem));
	}

	if (method === "GET" && path.startsWith("/api/public/items/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/public/items/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		const img = await getImageRecordById(db, "items", imageId);
		if (!img) return jsonResponse({ message: "Image not found." }, 404);
		const bin = await getBinaryResponse(db, bucket, img.storage_key, img.mime_type);
		return bin ?? jsonResponse({ message: "Image not found." }, 404);
	}

	if (method === "GET" && path.startsWith("/api/public/lost-reports/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/public/lost-reports/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		const owner = await db
			.prepare(
				`SELECT lost_reports.user_id, lost_report_images.storage_key, lost_report_images.mime_type
				 FROM lost_report_images
				 INNER JOIN lost_reports ON lost_reports.lost_report_id = lost_report_images.report_id
				 WHERE lost_report_images.lost_report_image_id = ?`,
			)
			.bind(imageId)
			.first<{ user_id: number; storage_key: string; mime_type: string }>();
		if (!owner || owner.user_id !== currentUser.user_id) {
			return jsonResponse({ message: "Image not found." }, 404);
		}
		const bin = await getBinaryResponse(db, bucket, owner.storage_key, owner.mime_type);
		return bin ?? jsonResponse({ message: "Image not found." }, 404);
	}

	const itemDetailMatch = path.match(/^\/api\/public\/items\/(\d+)$/);
	if (method === "GET" && itemDetailMatch) {
		const itemId = Number(itemDetailMatch[1]);
		const item = await db
			.prepare(
				`SELECT items.*, categories.name AS category_name, locations.name AS location_found
				 FROM items
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE items.item_id = ?`,
			)
			.bind(itemId)
			.first<Record<string, unknown>>();
		if (!item || item.status !== "unclaimed") {
			return jsonResponse({ message: "Item not found or no longer unclaimed." }, 404);
		}
		const images = await getImageUrls(db, "items", itemId, "public");
		return jsonResponse(toPublicItem({ ...item, images }));
	}

	if (method === "GET" && path === "/api/public/categories") {
		const res = await db
			.prepare("SELECT category_id, name FROM categories ORDER BY category_id ASC")
			.all();
		return jsonResponse(res.results ?? []);
	}

	const catMatch = path.match(/^\/api\/public\/categories\/(\d+)$/);
	if (method === "GET" && catMatch) {
		const row = await db
			.prepare("SELECT category_id, name FROM categories WHERE category_id = ?")
			.bind(Number(catMatch[1]))
			.first();
		return row ? jsonResponse(row) : jsonResponse({ message: "Resource not found." }, 404);
	}

	if (method === "GET" && path === "/api/public/locations") {
		const res = await db
			.prepare("SELECT location_id, name FROM locations ORDER BY location_id ASC")
			.all();
		return jsonResponse(res.results ?? []);
	}

	const locMatch = path.match(/^\/api\/public\/locations\/(\d+)$/);
	if (method === "GET" && locMatch) {
		const row = await db
			.prepare("SELECT location_id, name FROM locations WHERE location_id = ?")
			.bind(Number(locMatch[1]))
			.first();
		return row ? jsonResponse(row) : jsonResponse({ message: "Resource not found." }, 404);
	}

	return jsonResponse({ error: "Endpoint not found" }, 404);
}
