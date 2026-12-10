import {
	findPotentialMatchesForReport,
	findPotentialReportsForItem,
	getSemanticHealth,
	hasMatchingFieldsChanged,
} from "../matching.ts";
import {
	createInAppNotification,
	dispatchExternalNotification,
	getNotificationHealth,
} from "../notifications.ts";
import { hashPassword, jsonResponse, verifyPassword } from "../security.ts";
import { rotateSession, type SessionContext } from "../session.ts";
import {
	attachImageUrls,
	deleteImageForEntity,
	getBinaryResponse,
	getImageRecordById,
	getImageUrls,
	type ImageEntityType,
	purgeStudentIdImage,
	saveUploads,
	validateUploads,
} from "../storage.ts";
import {
	formatPotentialMatchesStatus,
	manilaNow,
	parseJsonBody,
	parsePositiveInt,
	parseRequestData,
	validateDateTimeFields,
	validateGeneralFields,
	validateNoFutureDateTimeFields,
} from "../validation.ts";
import { EVIDENCE_QUESTIONS } from "./public.ts";

interface AdminDeps {
	db: D1Database;
	bucket: R2Bucket | undefined;
	ai: Ai | undefined;
	ctx: ExecutionContext;
	envObj: unknown;
	sessionCtx: SessionContext;
}

interface AdminRow {
	admin_id: number;
	name: string;
	password?: string;
	role: "admin" | "ac_reviewer" | "super_admin";
	created_at: string;
}

function isAccountReviewerRoute(method: string, path: string): boolean {
	const allowed = new Set([
		"GET /api/admin/auth/me",
		"POST /api/admin/auth/logout",
		"PATCH /api/admin/auth/profile",
		"GET /api/admin/users",
		"GET /api/admin/registration-requests",
	]);
	if (allowed.has(`${method} ${path}`)) return true;
	if (method === "GET" && path.startsWith("/api/admin/student-ids/images/")) return true;
	if (method === "GET" && /^\/api\/admin\/users\/\d+$/.test(path)) return true;
	if (method === "PATCH" && /^\/api\/admin\/registration-requests\/(approve|reject)\/\d+$/.test(path)) {
		return true;
	}
	return false;
}

async function getAdminSafeById(db: D1Database, adminId: number): Promise<AdminRow | null> {
	const row = await db
		.prepare("SELECT admin_id, name, role, created_at FROM admins WHERE admin_id = ?")
		.bind(adminId)
		.first<AdminRow>();
	return row ?? null;
}

async function serveAdminImage(
	db: D1Database,
	bucket: R2Bucket | undefined,
	entityType: ImageEntityType,
	imageId: number,
): Promise<Response> {
	const img = await getImageRecordById(db, entityType, imageId);
	if (!img) return jsonResponse({ message: "Image not found." }, 404);
	const bin = await getBinaryResponse(db, bucket, img.storage_key, img.mime_type);
	return bin ?? jsonResponse({ message: "Image not found." }, 404);
}

async function updateAdminAccount(
	db: D1Database,
	targetAdminId: number,
	data: Record<string, unknown>,
	actingAdminId: number,
	allowRole: boolean,
): Promise<Response> {
	const target = await getAdminSafeById(db, targetAdminId);
	if (!target) return jsonResponse({ message: "Administrator not found." }, 404);

	const allowed = allowRole ? new Set(["name", "password", "role"]) : new Set(["name", "password"]);
	for (const k of Object.keys(data)) {
		if (!allowed.has(k)) {
			return jsonResponse({ message: `Unexpected field: ${k}` }, 400);
		}
	}

	const updates: Record<string, string> = {};
	if ("name" in data) {
		if (typeof data.name !== "string" || !data.name.trim()) {
			return jsonResponse({ message: "Invalid name provided." }, 400);
		}
		const name = data.name.trim();
		if (name !== target.name) {
			const clash = await db
				.prepare("SELECT 1 FROM admins WHERE LOWER(name) = LOWER(?) AND admin_id <> ?")
				.bind(name, targetAdminId)
				.first();
			if (clash) {
				return jsonResponse({ message: "An administrator with that name already exists." }, 409);
			}
		}
		updates.name = name;
	}

	if ("role" in data) {
		const role = data.role;
		if (typeof role !== "string" || !["admin", "ac_reviewer", "super_admin"].includes(role)) {
			return jsonResponse(
				{ message: "Invalid role. Allowed values: admin, ac_reviewer, super_admin." },
				400,
			);
		}
		if (target.role === "super_admin" && role !== "super_admin") {
			const cnt = await db
				.prepare("SELECT COUNT(*) AS cnt FROM admins WHERE role = 'super_admin'")
				.first<{ cnt: number }>();
			if (Number(cnt?.cnt ?? 0) <= 1) {
				return jsonResponse({ message: "At least one Super Admin account must remain." }, 400);
			}
		}
		if (targetAdminId === actingAdminId && role !== "super_admin") {
			return jsonResponse({ message: "You cannot remove your own Super Admin role." }, 400);
		}
		updates.role = role;
	}

	if ("password" in data) {
		if (typeof data.password !== "string" || data.password.length < 8) {
			return jsonResponse({ message: "The password must be at least 8 characters." }, 400);
		}
		updates.password = await hashPassword(data.password);
	}

	const keys = Object.keys(updates);
	if (keys.length === 0) {
		return jsonResponse({ message: "No changes provided." }, 400);
	}

	await db
		.prepare(`UPDATE admins SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE admin_id = ?`)
		.bind(...keys.map((k) => updates[k]), targetAdminId)
		.run();

	return jsonResponse({
		message: "Administrator updated successfully.",
		admin: await getAdminSafeById(db, targetAdminId),
	});
}

export async function handleAdminRequest(
	request: Request,
	path: string,
	deps: AdminDeps,
): Promise<Response> {
	const method = request.method.toUpperCase();
	const { db, bucket, ai, ctx, envObj, sessionCtx } = deps;

	// ---------- AUTH EXEMPT ----------
	if (method === "POST" && path === "/api/admin/auth/login") {
		const data = await parseJsonBody(request);
		const name = typeof data.name === "string" ? data.name.trim() : "";
		const password = typeof data.password === "string" ? data.password : "";
		if (!name || !password) {
			return jsonResponse({ message: "A name and password are required." }, 400);
		}

		const rows = await db
			.prepare("SELECT * FROM admins WHERE LOWER(name) = LOWER(?)")
			.bind(name)
			.all<AdminRow>();

		let authed: AdminRow | null = null;
		for (const row of rows.results ?? []) {
			if (row.password && (await verifyPassword(password, row.password))) {
				authed = row;
				break;
			}
		}

		if (!authed) {
			return jsonResponse({ message: "Invalid credentials." }, 401);
		}

		await rotateSession(sessionCtx, db, { admin_id: authed.admin_id, rotateScope: "admin" });
		const { password: _removed, ...safeAdmin } = authed;
		return jsonResponse({ message: "Logged in successfully.", admin: safeAdmin });
	}

	if (method === "POST" && path === "/api/admin/auth/logout") {
		await rotateSession(sessionCtx, db, { admin_id: null, rotateScope: "admin" });
		return jsonResponse({ message: "Logged out successfully." });
	}

	// ---------- REQUIRE ADMIN AUTH FOR ALL OTHER ROUTES ----------
	const adminId = sessionCtx.session.admin_id;
	if (!adminId) {
		return jsonResponse({ message: "Administrator authentication required." }, 401);
	}
	const currentAdmin = await getAdminSafeById(db, adminId);
	if (!currentAdmin) {
		await rotateSession(sessionCtx, db, { admin_id: null, rotateScope: "admin" });
		return jsonResponse({ message: "Administrator authentication required." }, 401);
	}

	if (currentAdmin.role === "ac_reviewer" && !isAccountReviewerRoute(method, path)) {
		return jsonResponse({ message: "You do not have permission to perform this action." }, 403);
	}

	if (method === "GET" && path === "/api/admin/auth/me") {
		return jsonResponse(currentAdmin);
	}

	if (method === "GET" && path === "/api/admin/dashboard") {
		const counts = await db
			.prepare(
				`SELECT
					(SELECT COUNT(*) FROM claims WHERE status = 'pending') AS pending_claims,
					(SELECT COUNT(*) FROM lost_reports WHERE status = 'active') AS active_lost_reports,
					(SELECT COUNT(*) FROM items WHERE status = 'unclaimed') AS unclaimed_items,
					(SELECT COUNT(*) FROM claims) AS total_claims,
					(SELECT COUNT(*) FROM lost_reports) AS total_lost_reports,
					(SELECT COUNT(*) FROM users) AS total_users,
					(SELECT COUNT(*) FROM users WHERE registration_status = 'pending') AS pending_registrations`,
			)
			.first();
		return jsonResponse(counts);
	}

	if (method === "PATCH" && path === "/api/admin/auth/profile") {
		const data = await parseJsonBody(request);
		return updateAdminAccount(db, currentAdmin.admin_id, data, currentAdmin.admin_id, false);
	}

	// ---------- SUPER ADMIN MANAGEMENT & SYSTEM HEALTH ----------
	if (method === "GET" && path === "/api/admin/admins") {
		if (currentAdmin.role !== "super_admin") {
			return jsonResponse({ message: "You do not have permission to perform this action." }, 403);
		}
		const res = await db
			.prepare("SELECT admin_id, name, role, created_at FROM admins ORDER BY admin_id ASC")
			.all();
		return jsonResponse(res.results ?? []);
	}

	if (method === "POST" && path === "/api/admin/admins/add") {
		if (currentAdmin.role !== "super_admin") {
			return jsonResponse({ message: "You do not have permission to perform this action." }, 403);
		}
		const data = await parseJsonBody(request);
		const name = typeof data.name === "string" ? data.name.trim() : "";
		const password = typeof data.password === "string" ? data.password : "";
		const role = typeof data.role === "string" ? data.role : "admin";

		if (!name) return jsonResponse({ message: "Missing required field: name" }, 400);
		if (password.length < 8) {
			return jsonResponse({ message: "The password must be at least 8 characters." }, 400);
		}
		if (!["admin", "ac_reviewer", "super_admin"].includes(role)) {
			return jsonResponse(
				{ message: "Invalid role. Allowed values: admin, ac_reviewer, super_admin." },
				400,
			);
		}
		const clash = await db
			.prepare("SELECT 1 FROM admins WHERE LOWER(name) = LOWER(?)")
			.bind(name)
			.first();
		if (clash) {
			return jsonResponse({ message: "An administrator with that name already exists." }, 409);
		}

		const hashed = await hashPassword(password);
		const created = await db
			.prepare("INSERT INTO admins (name, password, role) VALUES (?, ?, ?)")
			.bind(name, hashed, role)
			.run();
		const createdAdmin = await getAdminSafeById(db, Number(created.meta?.last_row_id));
		return jsonResponse({ message: "Administrator created successfully.", admin: createdAdmin }, 201);
	}

	if (method === "PATCH" && path.startsWith("/api/admin/admins/update/")) {
		if (currentAdmin.role !== "super_admin") {
			return jsonResponse({ message: "You do not have permission to perform this action." }, 403);
		}
		const targetId = parsePositiveInt(path.slice("/api/admin/admins/update/".length));
		if (!targetId) return jsonResponse({ message: "Administrator not found." }, 404);
		const data = await parseJsonBody(request);
		return updateAdminAccount(db, targetId, data, currentAdmin.admin_id, true);
	}

	if (method === "GET" && path === "/api/admin/system-health") {
		if (currentAdmin.role !== "super_admin") {
			return jsonResponse({ message: "You do not have permission to perform this action." }, 403);
		}
		const notifyHealth = getNotificationHealth(envObj);
		const semantic = getSemanticHealth(ai);
		return jsonResponse({
			email: notifyHealth.email,
			sms: notifyHealth.sms,
			semantic,
		});
	}

	// ---------- REGISTRATION REVIEW ----------
	if (method === "GET" && path === "/api/admin/registration-requests") {
		const res = await db
			.prepare(
				`SELECT user_id, full_name, student_number, email, phone_number,
				        default_contact_pref, registration_status, reviewed_by, reviewed_at, created_at
				 FROM users
				 WHERE registration_status = 'pending'
				 ORDER BY created_at ASC, user_id ASC`,
			)
			.all();
		return jsonResponse(res.results ?? []);
	}

	const regDecisionMatch = path.match(/^\/api\/admin\/registration-requests\/(approve|reject)\/(\d+)$/);
	if (method === "PATCH" && regDecisionMatch) {
		const decision = regDecisionMatch[1] === "approve" ? "approved" : "rejected";
		const userId = Number(regDecisionMatch[2]);
		const user = await db
			.prepare(
				`SELECT user_id, full_name, student_number, email, phone_number,
				        default_contact_pref, registration_status, reviewed_by, reviewed_at, created_at
				 FROM users WHERE user_id = ?`,
			)
			.bind(userId)
			.first<Record<string, unknown>>();
		if (!user) return jsonResponse({ message: "Resource not found." }, 404);
		if (user.registration_status !== "pending") {
			return jsonResponse({ message: "This registration has already been reviewed." }, 409);
		}

		const nowTs = manilaNow().timestamp;
		const upd = await db
			.prepare(
				`UPDATE users
				 SET registration_status = ?, reviewed_by = ?, reviewed_at = ?
				 WHERE user_id = ? AND registration_status = 'pending'`,
			)
			.bind(decision, currentAdmin.admin_id, nowTs, userId)
			.run();
		if ((upd.meta?.changes ?? 0) === 0) {
			return jsonResponse({ message: "Failed to update resource." }, 500);
		}

		await createInAppNotification(
			db,
			userId,
			decision === "approved"
				? "Your student registration has been approved."
				: "Your student registration was rejected. You may register again.",
		);
		await purgeStudentIdImage(db, bucket, userId);

		dispatchExternalNotification(
			ctx,
			envObj,
			{
				full_name: String(user.full_name ?? "Student"),
				email: (user.email as string | null) ?? null,
				phone_number: (user.phone_number as string | null) ?? null,
				contact_preference: String(user.default_contact_pref ?? "email"),
			},
			decision === "approved"
				? "BTA-SPOT Student Registration Approved"
				: "BTA-SPOT Student Registration Update",
			decision === "approved"
				? `Hi ${user.full_name}, your BTA-SPOT student account has been approved! You can now sign in to search found items, report lost belongings, and submit claims.`
				: `Hi ${user.full_name}, your BTA-SPOT student registration was not approved. Please check your details and Student ID photo and register again.`,
		);

		const updatedUser = await db
			.prepare(
				`SELECT user_id, full_name, student_number, email, phone_number,
				        default_contact_pref, registration_status, reviewed_by, reviewed_at, created_at
				 FROM users WHERE user_id = ?`,
			)
			.bind(userId)
			.first();

		return jsonResponse({
			message:
				decision === "approved"
					? "Student registration approved."
					: "Student registration rejected.",
			user: updatedUser,
		});
	}

	// ---------- STUDENT ACCOUNTS & ID IMAGES ----------
	if (method === "GET" && path === "/api/admin/users") {
		const res = await db
			.prepare(
				`SELECT user_id, full_name, student_number, email, phone_number,
				        default_contact_pref, registration_status, reviewed_by, reviewed_at, created_at
				 FROM users ORDER BY created_at DESC, user_id DESC`,
			)
			.all();
		return jsonResponse(res.results ?? []);
	}

	if (method === "GET" && path.startsWith("/api/admin/student-ids/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/admin/student-ids/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		return serveAdminImage(db, bucket, "student-id", imageId);
	}

	const userDetailMatch = path.match(/^\/api\/admin\/users\/(\d+)$/);
	if (method === "GET" && userDetailMatch) {
		const userId = Number(userDetailMatch[1]);
		const user = await db
			.prepare(
				`SELECT user_id, full_name, student_number, email, phone_number,
				        default_contact_pref, registration_status, reviewed_by, reviewed_at, created_at
				 FROM users WHERE user_id = ?`,
			)
			.bind(userId)
			.first<Record<string, unknown>>();
		if (!user) return jsonResponse({ message: "Resource not found." }, 404);

		const idImg = await db
			.prepare(
				"SELECT student_id_image_id, user_id, mime_type, created_at FROM student_id_images WHERE user_id = ?",
			)
			.bind(userId)
			.first<{ student_id_image_id: number; user_id: number; mime_type: string; created_at: string }>();

		return jsonResponse({
			...user,
			student_id_image: idImg
				? {
						...idImg,
						url: `/api/admin/student-ids/images/${idImg.student_id_image_id}`,
					}
				: null,
		});
	}

	// ---------- LOST REPORTS ----------
	if (method === "GET" && path.startsWith("/api/admin/lost-reports/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/admin/lost-reports/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		return serveAdminImage(db, bucket, "lost-reports", imageId);
	}

	if (method === "GET" && path === "/api/admin/lost-reports") {
		const res = await db
			.prepare(
				`SELECT lost_reports.*, users.full_name, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference,
				        categories.name AS category_name, locations.name AS location_lost
				 FROM lost_reports
				 INNER JOIN users ON lost_reports.user_id = users.user_id
				 LEFT JOIN categories ON lost_reports.category_id = categories.category_id
				 LEFT JOIN locations ON lost_reports.location_id = locations.location_id
				 ORDER BY lost_reports.created_at DESC, lost_reports.lost_report_id DESC`,
			)
			.all<Record<string, unknown>>();
		return jsonResponse(
			await attachImageUrls(db, "lost-reports", res.results ?? [], "lost_report_id", "admin"),
		);
	}

	if (method === "GET" && path.startsWith("/api/admin/lost-reports/matches/")) {
		const reportCode = decodeURIComponent(path.slice("/api/admin/lost-reports/matches/".length));
		const report = await db
			.prepare("SELECT lost_report_id FROM lost_reports WHERE report_code = ?")
			.bind(reportCode)
			.first();
		if (!report) return jsonResponse({ message: "Resource not found." }, 404);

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
				 WHERE lost_reports.report_code = ?
				   AND lost_reports.status = 'active'
				   AND items.status = 'unclaimed'
				 ORDER BY potential_matches.semantic_score DESC, potential_matches.created_at DESC`,
			)
			.bind(reportCode)
			.all<Record<string, unknown>>();
		return jsonResponse(await attachImageUrls(db, "items", rows.results ?? [], "item_id", "admin"));
	}

	if (method === "PATCH" && path.startsWith("/api/admin/lost-reports/update/")) {
		const reportId = parsePositiveInt(path.slice("/api/admin/lost-reports/update/".length));
		if (!reportId) return jsonResponse({ message: "Lost report not found." }, 404);
		const report = await db
			.prepare(
				`SELECT lost_reports.*, users.full_name, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference
				 FROM lost_reports
				 INNER JOIN users ON lost_reports.user_id = users.user_id
				 WHERE lost_reports.lost_report_id = ?`,
			)
			.bind(reportId)
			.first<Record<string, unknown>>();
		if (!report) return jsonResponse({ message: "Lost report not found." }, 404);

		const data = await parseJsonBody(request);
		const allowed = new Set([
			"category_id",
			"location_id",
			"title",
			"description",
			"date_lost",
			"time_lost",
			"status",
		]);
		for (const k of Object.keys(data)) {
			if (!allowed.has(k)) return jsonResponse({ message: `Unexpected field: ${k}` }, 400);
		}
		const genErr = validateGeneralFields(data);
		if (genErr) return jsonResponse({ message: genErr }, 400);
		const dtErr = validateDateTimeFields(data);
		if (dtErr) return jsonResponse({ message: dtErr }, 400);
		const futErr = validateNoFutureDateTimeFields(data, report);
		if (futErr) return jsonResponse({ message: futErr }, 400);

		if ("category_id" in data && data.category_id !== null) {
			const cid = parsePositiveInt(data.category_id);
			if (!cid || !(await db.prepare("SELECT 1 FROM categories WHERE category_id = ?").bind(cid).first())) {
				return jsonResponse({ message: "Invalid category_id provided." }, 400);
			}
		}
		if ("location_id" in data && data.location_id !== null) {
			const lid = parsePositiveInt(data.location_id);
			if (!lid || !(await db.prepare("SELECT 1 FROM locations WHERE location_id = ?").bind(lid).first())) {
				return jsonResponse({ message: "Invalid location_id provided." }, 400);
			}
		}
		if ("status" in data) {
			if (typeof data.status !== "string" || !["active", "resolved", "cancelled"].includes(data.status)) {
				return jsonResponse(
					{ message: "Invalid status provided. Allowed values: active, resolved, cancelled." },
					400,
				);
			}
		}

		const keys = Object.keys(data);
		if (keys.length === 0) return jsonResponse({ message: "No changes provided." }, 400);

		await db
			.prepare(`UPDATE lost_reports SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE lost_report_id = ?`)
			.bind(...keys.map((k) => (data[k] === "" ? null : data[k])), reportId)
			.run();

		const updated = await db
			.prepare(
				`SELECT lost_reports.*, users.full_name, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference
				 FROM lost_reports
				 INNER JOIN users ON lost_reports.user_id = users.user_id
				 WHERE lost_reports.lost_report_id = ?`,
			)
			.bind(reportId)
			.first<Record<string, unknown>>();

		let matchStatus = "Potential matches unchanged.";
		if (updated) {
			if (report.status !== "cancelled" && updated.status === "cancelled") {
				await createInAppNotification(
					db,
					Number(updated.user_id),
					`Your lost report ${updated.report_code} has been cancelled.`,
				);
				dispatchExternalNotification(
					ctx,
					envObj,
					{
						full_name: String(updated.full_name ?? "Student"),
						email: (updated.email as string | null) ?? null,
						phone_number: (updated.phone_number as string | null) ?? null,
						contact_preference: String(updated.contact_preference ?? "email"),
					},
					`BTA-SPOT Lost Report Cancelled (${updated.report_code})`,
					`Hi ${updated.full_name ?? "Student"}, your lost report ${updated.report_code} has been cancelled.`,
				);
			}
			if (updated.status !== "active") {
				await db.prepare("DELETE FROM potential_matches WHERE report_id = ?").bind(reportId).run();
				matchStatus = "Potential matches deleted because this resource is no longer eligible.";
			} else if (report.status !== "active" || hasMatchingFieldsChanged(data, report)) {
				await db.prepare("DELETE FROM potential_matches WHERE report_id = ?").bind(reportId).run();
				const saved = await findPotentialMatchesForReport(
					db,
					ai,
					ctx,
					envObj,
					updated as unknown as Parameters<typeof findPotentialMatchesForReport>[4],
				);
				matchStatus = formatPotentialMatchesStatus("Potential matches refreshed.", saved);
			}
		}

		return jsonResponse({
			message: "Resource updated successfully.",
			potential_matches_status: matchStatus,
		});
	}

	const adminReportDetailMatch = path.match(/^\/api\/admin\/lost-reports\/(\d+)$/);
	if (method === "GET" && adminReportDetailMatch) {
		const id = Number(adminReportDetailMatch[1]);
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
			.bind(id)
			.first<Record<string, unknown>>();
		if (!report) return jsonResponse({ message: "Resource not found." }, 404);
		const images = await getImageUrls(db, "lost-reports", id, "admin");
		return jsonResponse({ ...report, images });
	}

	// ---------- CLAIMS ----------
	if (method === "GET" && path === "/api/admin/claims") {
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
				 ORDER BY claims.created_at DESC, claims.claim_id DESC`,
			)
			.all<Record<string, unknown>>();
		return jsonResponse(await attachImageUrls(db, "claims", res.results ?? [], "claim_id", "admin"));
	}

	if (method === "GET" && path.startsWith("/api/admin/items/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/admin/items/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		return serveAdminImage(db, bucket, "items", imageId);
	}

	if (method === "GET" && path.startsWith("/api/admin/claims/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/admin/claims/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		return serveAdminImage(db, bucket, "claims", imageId);
	}

	if (method === "GET" && path.startsWith("/api/admin/claim-evidence/images/")) {
		const imageId = parsePositiveInt(path.slice("/api/admin/claim-evidence/images/".length));
		if (!imageId) return jsonResponse({ message: "Image not found." }, 404);
		return serveAdminImage(db, bucket, "claim-evidence", imageId);
	}

	if (method === "PATCH" && path.startsWith("/api/admin/claims/update/")) {
		const claimId = parsePositiveInt(path.slice("/api/admin/claims/update/".length));
		if (!claimId) return jsonResponse({ message: "Claim not found." }, 404);

		const claim = await db
			.prepare(
				`SELECT claims.*, users.full_name, users.email, users.phone_number,
				        users.default_contact_pref AS contact_preference, items.title AS item_title
				 FROM claims
				 INNER JOIN users ON claims.user_id = users.user_id
				 LEFT JOIN items ON claims.item_id = items.item_id
				 WHERE claims.claim_id = ?`,
			)
			.bind(claimId)
			.first<Record<string, unknown>>();
		if (!claim) return jsonResponse({ message: "Claim not found." }, 404);

		const data = await parseJsonBody(request);
		for (const k of Object.keys(data)) {
			if (!["status", "rejection_reason"].includes(k)) {
				return jsonResponse({ message: `Unexpected field: ${k}` }, 400);
			}
		}

		if ("status" in data) {
			if (typeof data.status !== "string" || !["pending", "approved", "rejected"].includes(data.status)) {
				return jsonResponse(
					{ message: "Invalid status provided. Allowed values: pending, approved, rejected." },
					400,
				);
			}
		}

		let reason: string | null | undefined;
		if ("rejection_reason" in data) {
			if (data.rejection_reason !== null && typeof data.rejection_reason !== "string") {
				return jsonResponse({ message: "Invalid rejection_reason provided." }, 400);
			}
			const trimmed = typeof data.rejection_reason === "string" ? data.rejection_reason.trim() : "";
			if (trimmed.length > 500) {
				return jsonResponse({ message: "Rejection reason must be 500 characters or fewer." }, 400);
			}
			reason = trimmed !== "" ? trimmed : null;
		}

		if (Object.keys(data).length === 0) {
			return jsonResponse({ message: "No changes provided." }, 400);
		}

		const nextStatus = typeof data.status === "string" ? data.status : String(claim.status);
		const finalReason = nextStatus === "rejected" ? (reason ?? (claim.rejection_reason as string | null) ?? null) : null;
		const reviewedBy = nextStatus !== "pending" ? currentAdmin.admin_id : null;
		const reviewedAt = nextStatus !== "pending" ? manilaNow().timestamp : null;

		await db
			.prepare(
				`UPDATE claims
				 SET status = ?, rejection_reason = ?, reviewed_by = ?, reviewed_at = ?
				 WHERE claim_id = ?`,
			)
			.bind(nextStatus, finalReason, reviewedBy, reviewedAt, claimId)
			.run();

		if (nextStatus !== claim.status) {
			if (nextStatus === "approved" || nextStatus === "rejected") {
				await purgeStudentIdImage(db, bucket, Number(claim.user_id));
			}

			const noticeText =
				nextStatus === "rejected" && finalReason
					? `Your claim ${claim.claim_code} was not approved. Reason: ${finalReason}`
					: `Your claim ${claim.claim_code} has been ${nextStatus}.`;

			await createInAppNotification(db, Number(claim.user_id), noticeText);
			dispatchExternalNotification(
				ctx,
				envObj,
				{
					full_name: String(claim.full_name ?? "Student"),
					email: (claim.email as string | null) ?? null,
					phone_number: (claim.phone_number as string | null) ?? null,
					contact_preference: String(claim.contact_preference ?? "email"),
				},
				`BTA-SPOT Claim ${nextStatus === "approved" ? "Approved" : "Update"} (${claim.claim_code})`,
				nextStatus === "approved"
					? `Hi ${claim.full_name}, your claim ${claim.claim_code} for "${claim.item_title ?? "item"}" has been APPROVED! Please visit the Office of Student Services Lost & Found Desk with your Student ID and claim code to collect your item.`
					: `Hi ${claim.full_name}, ${noticeText}`,
			);

			if (nextStatus === "approved" && claim.item_id) {
				await db.batch([
					db.prepare("UPDATE items SET status = 'claimed' WHERE item_id = ?").bind(Number(claim.item_id)),
					db.prepare("DELETE FROM potential_matches WHERE item_id = ?").bind(Number(claim.item_id)),
				]);
			}
		}

		return jsonResponse({ message: "Resource updated successfully." });
	}

	const adminClaimDetailMatch = path.match(/^\/api\/admin\/claims\/(\d+)$/);
	if (method === "GET" && adminClaimDetailMatch) {
		const claimId = Number(adminClaimDetailMatch[1]);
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
		if (!claim) return jsonResponse({ message: "Resource not found." }, 404);

		const images = await getImageUrls(db, "claims", claimId, "admin");
		const evRows = await db
			.prepare("SELECT * FROM claim_evidence WHERE claim_id = ? ORDER BY question_id ASC")
			.bind(claimId)
			.all<Record<string, unknown>>();

		const evidence = [];
		for (const ev of evRows.results ?? []) {
			const evImages = await getImageUrls(db, "claim-evidence", Number(ev.evidence_id), "admin");
			evidence.push({
				...ev,
				question: EVIDENCE_QUESTIONS[Number(ev.question_id)] ?? null,
				images: evImages,
			});
		}

		return jsonResponse({ ...claim, images, evidence });
	}

	// ---------- FOUND ITEMS ----------
	const addItemImgMatch = path.match(/^\/api\/admin\/items\/(\d+)\/images$/);
	if (method === "POST" && addItemImgMatch) {
		const itemId = Number(addItemImgMatch[1]);
		const exists = await db.prepare("SELECT 1 FROM items WHERE item_id = ?").bind(itemId).first();
		if (!exists) return jsonResponse({ message: "Item not found." }, 404);

		const { files } = await parseRequestData(request);
		let validated;
		try {
			validated = await validateUploads(files.images);
		} catch (err) {
			return jsonResponse({ message: err instanceof Error ? err.message : "Invalid image." }, 400);
		}
		const existingImgs = await getImageUrls(db, "items", itemId, "admin");
		if (existingImgs.length + validated.length > 5) {
			return jsonResponse({ message: "An item can have up to 5 images in total." }, 400);
		}
		await saveUploads(db, bucket, "items", itemId, validated);
		return jsonResponse({
			message: "Item images uploaded successfully.",
			images: await getImageUrls(db, "items", itemId, "admin"),
		});
	}

	const delItemImgMatch = path.match(/^\/api\/admin\/items\/(\d+)\/images\/(\d+)$/);
	if (method === "DELETE" && delItemImgMatch) {
		const itemId = Number(delItemImgMatch[1]);
		const imageId = Number(delItemImgMatch[2]);
		const exists = await db.prepare("SELECT 1 FROM items WHERE item_id = ?").bind(itemId).first();
		if (!exists) return jsonResponse({ message: "Item not found." }, 404);
		const removed = await deleteImageForEntity(db, bucket, "items", itemId, imageId);
		if (!removed) return jsonResponse({ message: "Image not found for this item." }, 404);
		return jsonResponse({ message: "Item image deleted successfully." });
	}

	if (method === "GET" && path === "/api/admin/items") {
		const res = await db
			.prepare(
				`SELECT items.*, categories.name AS category_name, locations.name AS location_found
				 FROM items
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 ORDER BY items.created_at DESC, items.item_id DESC`,
			)
			.all<Record<string, unknown>>();
		return jsonResponse(await attachImageUrls(db, "items", res.results ?? [], "item_id", "admin"));
	}

	if (method === "POST" && path === "/api/admin/items/add") {
		const { fields, files } = await parseRequestData(request);
		const allowed = new Set([
			"category_id",
			"location_id",
			"title",
			"description",
			"date_found",
			"time_found",
			"submitted_by",
		]);
		for (const k of Object.keys(fields)) {
			if (!allowed.has(k)) return jsonResponse({ message: `Unexpected field: ${k}` }, 400);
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

		if (!(await db.prepare("SELECT 1 FROM categories WHERE category_id = ?").bind(categoryId).first())) {
			return jsonResponse({ message: "Invalid category_id provided." }, 400);
		}
		if (!(await db.prepare("SELECT 1 FROM locations WHERE location_id = ?").bind(locationId).first())) {
			return jsonResponse({ message: "Invalid location_id provided." }, 400);
		}

		let validated;
		try {
			validated = await validateUploads(files.images);
		} catch (err) {
			return jsonResponse({ message: err instanceof Error ? err.message : "Invalid image." }, 400);
		}

		const desc =
			typeof fields.description === "string" && fields.description.trim() !== ""
				? fields.description.trim()
				: null;
		const dateFound =
			typeof fields.date_found === "string" && fields.date_found.trim() !== ""
				? fields.date_found.trim()
				: null;
		const timeFound =
			typeof fields.time_found === "string" && fields.time_found.trim() !== ""
				? fields.time_found.trim()
				: null;
		const submittedBy =
			typeof fields.submitted_by === "string" && fields.submitted_by.trim() !== ""
				? fields.submitted_by.trim()
				: null;

		const created = await db
			.prepare(
				`INSERT INTO items (category_id, location_id, title, description, date_found, time_found, logged_by, submitted_by)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.bind(
				categoryId,
				locationId,
				title,
				desc,
				dateFound,
				timeFound,
				currentAdmin.admin_id,
				submittedBy,
			)
			.run();
		const itemId = Number(created.meta?.last_row_id);

		await saveUploads(db, bucket, "items", itemId, validated);

		const createdItem = await db
			.prepare(
				`SELECT items.*, categories.name AS category_name, locations.name AS location_found
				 FROM items
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE items.item_id = ?`,
			)
			.bind(itemId)
			.first<Record<string, unknown>>();

		const matchesSaved = await findPotentialReportsForItem(
			db,
			ai,
			ctx,
			envObj,
			createdItem as unknown as Parameters<typeof findPotentialReportsForItem>[4],
		);

		return jsonResponse(
			{
				message: "Resource created successfully.",
				item_id: itemId,
				potential_matches_status: formatPotentialMatchesStatus(
					"Potential matches checked.",
					matchesSaved,
				),
			},
			201,
		);
	}

	if (method === "PATCH" && path.startsWith("/api/admin/items/update/")) {
		const itemId = parsePositiveInt(path.slice("/api/admin/items/update/".length));
		if (!itemId) return jsonResponse({ message: "Item not found." }, 404);
		const item = await db
			.prepare("SELECT * FROM items WHERE item_id = ?")
			.bind(itemId)
			.first<Record<string, unknown>>();
		if (!item) return jsonResponse({ message: "Item not found." }, 404);

		const data = await parseJsonBody(request);
		const allowed = new Set([
			"category_id",
			"location_id",
			"title",
			"description",
			"date_found",
			"time_found",
			"submitted_by",
			"status",
		]);
		for (const k of Object.keys(data)) {
			if (!allowed.has(k)) return jsonResponse({ message: `Unexpected field: ${k}` }, 400);
		}
		const genErr = validateGeneralFields(data);
		if (genErr) return jsonResponse({ message: genErr }, 400);
		const dtErr = validateDateTimeFields(data);
		if (dtErr) return jsonResponse({ message: dtErr }, 400);
		const futErr = validateNoFutureDateTimeFields(data, item);
		if (futErr) return jsonResponse({ message: futErr }, 400);

		if ("category_id" in data && data.category_id !== null) {
			const cid = parsePositiveInt(data.category_id);
			if (!cid || !(await db.prepare("SELECT 1 FROM categories WHERE category_id = ?").bind(cid).first())) {
				return jsonResponse({ message: "Invalid category_id provided." }, 400);
			}
		}
		if ("location_id" in data && data.location_id !== null) {
			const lid = parsePositiveInt(data.location_id);
			if (!lid || !(await db.prepare("SELECT 1 FROM locations WHERE location_id = ?").bind(lid).first())) {
				return jsonResponse({ message: "Invalid location_id provided." }, 400);
			}
		}
		if ("status" in data) {
			if (typeof data.status !== "string" || !["unclaimed", "claimed", "archived"].includes(data.status)) {
				return jsonResponse(
					{ message: "Invalid status provided. Allowed values: unclaimed, claimed, archived." },
					400,
				);
			}
		}

		const keys = Object.keys(data);
		if (keys.length === 0) return jsonResponse({ message: "No changes provided." }, 400);

		await db
			.prepare(`UPDATE items SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE item_id = ?`)
			.bind(...keys.map((k) => (data[k] === "" ? null : data[k])), itemId)
			.run();

		const updated = await db
			.prepare(
				`SELECT items.*, categories.name AS category_name, locations.name AS location_found
				 FROM items
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE items.item_id = ?`,
			)
			.bind(itemId)
			.first<Record<string, unknown>>();

		let matchStatus = "Potential matches unchanged.";
		if (updated) {
			if (updated.status !== "unclaimed") {
				await db.prepare("DELETE FROM potential_matches WHERE item_id = ?").bind(itemId).run();
				matchStatus = "Potential matches deleted because this resource is no longer eligible.";
			} else if (item.status !== "unclaimed" || hasMatchingFieldsChanged(data, item)) {
				await db.prepare("DELETE FROM potential_matches WHERE item_id = ?").bind(itemId).run();
				const saved = await findPotentialReportsForItem(
					db,
					ai,
					ctx,
					envObj,
					updated as unknown as Parameters<typeof findPotentialReportsForItem>[4],
				);
				matchStatus = formatPotentialMatchesStatus("Potential matches refreshed.", saved);
			}
		}

		return jsonResponse({
			message: "Resource updated successfully.",
			potential_matches_status: matchStatus,
		});
	}

	const adminItemDetailMatch = path.match(/^\/api\/admin\/items\/(\d+)$/);
	if (method === "GET" && adminItemDetailMatch) {
		const id = Number(adminItemDetailMatch[1]);
		const item = await db
			.prepare(
				`SELECT items.*, categories.name AS category_name, locations.name AS location_found
				 FROM items
				 LEFT JOIN categories ON items.category_id = categories.category_id
				 LEFT JOIN locations ON items.location_id = locations.location_id
				 WHERE items.item_id = ?`,
			)
			.bind(id)
			.first<Record<string, unknown>>();
		if (!item) return jsonResponse({ message: "Resource not found." }, 404);
		const images = await getImageUrls(db, "items", id, "admin");
		return jsonResponse({ ...item, images });
	}

	// ---------- CATEGORIES & LOCATIONS ----------
	if (method === "GET" && path === "/api/admin/categories") {
		const res = await db
			.prepare("SELECT category_id, name FROM categories ORDER BY category_id ASC")
			.all();
		return jsonResponse(res.results ?? []);
	}

	const adminCatMatch = path.match(/^\/api\/admin\/categories\/(\d+)$/);
	if (method === "GET" && adminCatMatch) {
		const row = await db
			.prepare("SELECT category_id, name FROM categories WHERE category_id = ?")
			.bind(Number(adminCatMatch[1]))
			.first();
		return row ? jsonResponse(row) : jsonResponse({ message: "Resource not found." }, 404);
	}

	if (method === "GET" && path === "/api/admin/locations") {
		const res = await db
			.prepare("SELECT location_id, name FROM locations ORDER BY location_id ASC")
			.all();
		return jsonResponse(res.results ?? []);
	}

	if (method === "POST" && path === "/api/admin/locations/add") {
		const data = await parseJsonBody(request);
		const name = typeof data.name === "string" ? data.name.trim() : "";
		if (!name || name.length > 255) {
			return jsonResponse({ message: "Invalid or empty field: name" }, 400);
		}
		const clash = await db
			.prepare("SELECT 1 FROM locations WHERE LOWER(name) = LOWER(?)")
			.bind(name)
			.first();
		if (clash) return jsonResponse({ message: "That location already exists." }, 409);

		const created = await db.prepare("INSERT INTO locations (name) VALUES (?)").bind(name).run();
		const row = await db
			.prepare("SELECT location_id, name FROM locations WHERE location_id = ?")
			.bind(Number(created.meta?.last_row_id))
			.first();
		return jsonResponse({ message: "Resource created successfully.", location: row }, 201);
	}

	const adminLocMatch = path.match(/^\/api\/admin\/locations\/(\d+)$/);
	if (method === "GET" && adminLocMatch) {
		const row = await db
			.prepare("SELECT location_id, name FROM locations WHERE location_id = ?")
			.bind(Number(adminLocMatch[1]))
			.first();
		return row ? jsonResponse(row) : jsonResponse({ message: "Resource not found." }, 404);
	}

	return jsonResponse({ error: "Endpoint not found" }, 404);
}
