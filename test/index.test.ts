import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import schemaSql from "../migrations/0001_initial.sql?raw";
import seedSql from "../migrations/0002_seed_lookups.sql?raw";
import { hashPassword } from "../src/security.ts";

// Valid 1x1 lossless PNG bytes
const SAMPLE_PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
	0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
	0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
	0x44, 0xae, 0x42, 0x60, 0x82,
]);

function splitStatements(sql: string): string[] {
	return sql
		.split(";")
		.map((s) =>
			s
				.split("\n")
				.filter((line) => !line.trim().startsWith("--"))
				.join("\n")
				.trim(),
		)
		.filter(Boolean);
}

class TestCookieJar {
	cookies = new Map<string, string>();

	capture(res: Response): void {
		const raw = res.headers.get("Set-Cookie");
		if (!raw) return;
		const pair = raw.split(";")[0];
		const eq = pair.indexOf("=");
		if (eq > 0) {
			this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
		}
	}

	header(): string {
		return Array.from(this.cookies.entries())
			.map(([k, v]) => `${k}=${v}`)
			.join("; ");
	}
}

async function apiReq(
	jar: TestCookieJar,
	method: string,
	path: string,
	opts: {
		csrf?: string;
		json?: unknown;
		formData?: FormData;
		extraHeaders?: Record<string, string>;
	} = {},
): Promise<Response> {
	const headers = new Headers(opts.extraHeaders);
	const cookie = jar.header();
	if (cookie) headers.set("Cookie", cookie);
	if (opts.csrf) headers.set("X-CSRF-Token", opts.csrf);
	if (["POST", "PATCH", "PUT", "DELETE"].includes(method.toUpperCase())) {
		headers.set("Origin", "https://example.com");
	}
	let body: BodyInit | undefined;
	if (opts.formData) {
		body = opts.formData;
	} else if (opts.json !== undefined) {
		headers.set("Content-Type", "application/json");
		body = JSON.stringify(opts.json);
	}
	const res = await SELF.fetch(`https://example.com${path}`, { method, headers, body });
	jar.capture(res);
	return res;
}

describe("BTA-SPOT Cloudflare Worker End-to-End", () => {
	beforeAll(async () => {
		const stmts = [...splitStatements(schemaSql), ...splitStatements(seedSql)];
		for (const stmt of stmts) {
			await env.DB.prepare(stmt).run();
		}
		const superHash = await hashPassword("SuperSecret!2026");
		const adminHash = await hashPassword("AdminSecret!2026");
		const revHash = await hashPassword("ReviewerSecret!2026");
		await env.DB.batch([
			env.DB.prepare("INSERT OR IGNORE INTO admins (name, password, role) VALUES (?, ?, 'super_admin')").bind(
				"Super Admin",
				superHash,
			),
			env.DB.prepare("INSERT OR IGNORE INTO admins (name, password, role) VALUES (?, ?, 'admin')").bind(
				"Regular Admin",
				adminHash,
			),
			env.DB.prepare("INSERT OR IGNORE INTO admins (name, password, role) VALUES (?, ?, 'ac_reviewer')").bind(
				"Account Reviewer",
				revHash,
			),
		]);
	});

	it("serves portal HTML with strict CSP, redirects /app.html, and blocks cross-site API probes", async () => {
		const home = await SELF.fetch("https://example.com/");
		expect(home.status).toBe(200);
		expect(home.headers.get("Content-Security-Policy")).toContain("default-src 'self'");
		expect(home.headers.get("X-Frame-Options")).toBe("DENY");
		const html = await home.text();
		expect(html).toContain("BTA-SPOT");
		expect(html).not.toContain('id="portal-switcher"');

		const legacy = await SELF.fetch("https://example.com/app.html", { redirect: "manual" });
		expect(legacy.status).toBe(301);
		expect(legacy.headers.get("Location")).toBe("/");

		const crossSite = await SELF.fetch("https://example.com/api/public/auth/csrf", {
			headers: { "Sec-Fetch-Site": "cross-site" },
		});
		expect(crossSite.status).toBe(403);

		const unknownApi = await SELF.fetch("https://example.com/api/nonexistent");
		expect(unknownApi.status).toBe(404);
		expect(unknownApi.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
		expect(unknownApi.headers.get("Cache-Control")).toContain("no-store");
	});

	it("runs complete student registration, staff RBAC, approval ID purge, matching, lossless claim evidence, rejection reason, and approval flow", async () => {
		const studentJar = new TestCookieJar();
		const adminJar = new TestCookieJar();

		// 1. Public CSRF & registration with Student ID photo
		const pubCsrfRes = await apiReq(studentJar, "GET", "/api/public/auth/csrf");
		expect(pubCsrfRes.status).toBe(200);
		let pubCsrf = ((await pubCsrfRes.json()) as { csrf_token: string }).csrf_token;

		const regForm = new FormData();
		regForm.append("full_name", "Maria Clara Santos");
		regForm.append("student_number", "2027-9001-01-1");
		regForm.append("email", "maria.santos@bta.edu.ph");
		regForm.append("default_contact_pref", "email");
		regForm.append("password", "StudentPass!2026");
		regForm.append("student_id", new File([SAMPLE_PNG], "id.png", { type: "image/png" }));

		const regRes = await apiReq(studentJar, "POST", "/api/public/auth/register", {
			csrf: pubCsrf,
			formData: regForm,
		});
		expect(regRes.status).toBe(201);
		const regBody = (await regRes.json()) as { user: { user_id: number; registration_status: string } };
		expect(regBody.user.registration_status).toBe("pending");
		const studentId = regBody.user.user_id;

		// Pending student cannot log in yet
		const pendingLogin = await apiReq(studentJar, "POST", "/api/public/auth/login", {
			csrf: pubCsrf,
			json: { identifier: "2027-9001-01-1", password: "StudentPass!2026" },
		});
		expect(pendingLogin.status).toBe(403);

		// 2. Staff RBAC check: regular admin cannot access /api/admin/admins or /api/admin/system-health
		let admCsrf = ((await (await apiReq(adminJar, "GET", "/api/admin/auth/csrf")).json()) as {
			csrf_token: string;
		}).csrf_token;
		const regAdminLogin = await apiReq(adminJar, "POST", "/api/admin/auth/login", {
			csrf: admCsrf,
			json: { name: "Regular Admin", password: "AdminSecret!2026" },
		});
		expect(regAdminLogin.status).toBe(200);
		expect((await apiReq(adminJar, "GET", "/api/admin/admins")).status).toBe(403);
		expect((await apiReq(adminJar, "GET", "/api/admin/system-health")).status).toBe(403);
		expect((await apiReq(adminJar, "GET", "/api/admin/settings")).status).toBe(404);

		// Switch to Super Admin
		admCsrf = ((await (await apiReq(adminJar, "GET", "/api/admin/auth/csrf")).json()) as {
			csrf_token: string;
		}).csrf_token;
		const superLogin = await apiReq(adminJar, "POST", "/api/admin/auth/login", {
			csrf: admCsrf,
			json: { name: "Super Admin", password: "SuperSecret!2026" },
		});
		expect(superLogin.status).toBe(200);
		admCsrf = ((await (await apiReq(adminJar, "GET", "/api/admin/auth/csrf")).json()) as {
			csrf_token: string;
		}).csrf_token;
		expect((await apiReq(adminJar, "GET", "/api/admin/admins")).status).toBe(200);
		const healthRes = await apiReq(adminJar, "GET", "/api/admin/system-health");
		expect(healthRes.status).toBe(200);

		// 3. View Student ID image before approval, then approve & verify auto-purge
		const userDetailRes = await apiReq(adminJar, "GET", `/api/admin/users/${studentId}`);
		const userDetail = (await userDetailRes.json()) as { student_id_image: { url: string } };
		expect(userDetail.student_id_image?.url).toContain("/api/admin/student-ids/images/");

		const idImgBefore = await apiReq(adminJar, "GET", userDetail.student_id_image.url);
		expect(idImgBefore.status).toBe(200);
		expect(new Uint8Array(await idImgBefore.arrayBuffer())).toEqual(SAMPLE_PNG);

		const approveRes = await apiReq(
			adminJar,
			"PATCH",
			`/api/admin/registration-requests/approve/${studentId}`,
			{ csrf: admCsrf },
		);
		expect(approveRes.status).toBe(200);

		const idImgAfter = await apiReq(adminJar, "GET", userDetail.student_id_image.url);
		expect(idImgAfter.status).toBe(404);

		// 4. Staff logs found item with photo
		const itemForm = new FormData();
		itemForm.append("category_id", "2");
		itemForm.append("location_id", "1");
		itemForm.append("title", "Black Leather Bifold Wallet");
		itemForm.append("description", "Black leather wallet with gold BTA pin inside");
		itemForm.append("submitted_by", "Campus Guard");
		itemForm.append("images", new File([SAMPLE_PNG], "wallet.png", { type: "image/png" }));

		const addItemRes = await apiReq(adminJar, "POST", "/api/admin/items/add", {
			csrf: admCsrf,
			formData: itemForm,
		});
		expect(addItemRes.status).toBe(201);
		const addItemBody = (await addItemRes.json()) as { item_id: number };
		const itemId = addItemBody.item_id;

		// 5. Student signs in and verifies DTO sanitization (no submitted_by or logged_by)
		const stuLogin = await apiReq(studentJar, "POST", "/api/public/auth/login", {
			csrf: pubCsrf,
			json: { identifier: "maria.santos@bta.edu.ph", password: "StudentPass!2026" },
		});
		expect(stuLogin.status).toBe(200);
		pubCsrf = ((await (await apiReq(studentJar, "GET", "/api/public/auth/csrf")).json()) as {
			csrf_token: string;
		}).csrf_token;

		const pubItemsRes = await apiReq(studentJar, "GET", "/api/public/items");
		expect(pubItemsRes.status).toBe(200);
		const pubItems = (await pubItemsRes.json()) as Array<Record<string, unknown>>;
		expect(pubItems.length).toBeGreaterThanOrEqual(1);
		expect(pubItems[0]).not.toHaveProperty("submitted_by");
		expect(pubItems[0]).not.toHaveProperty("logged_by");

		// 6. Student files matching lost report -> automatic match generated
		const reportForm = new FormData();
		reportForm.append("category_id", "2");
		reportForm.append("location_id", "1");
		reportForm.append("title", "Black Leather Bifold Wallet");
		reportForm.append("description", "Black leather wallet with gold BTA pin inside");

		const addRepRes = await apiReq(studentJar, "POST", "/api/public/lost-reports/add", {
			csrf: pubCsrf,
			formData: reportForm,
		});
		expect(addRepRes.status).toBe(201);
		const addRepBody = (await addRepRes.json()) as {
			lost_report: { lost_report_id: number };
		};

		const matchesRes = await apiReq(
			studentJar,
			"GET",
			`/api/public/lost-reports/${addRepBody.lost_report.lost_report_id}/matches`,
		);
		expect(matchesRes.status).toBe(200);
		const matches = (await matchesRes.json()) as Array<{ item_id: number; semantic_score: number }>;
		expect(matches.some((m) => m.item_id === itemId && m.semantic_score >= 60)).toBe(true);

		// 7. Student submits claim with lossless evidence photo
		const claimForm = new FormData();
		claimForm.append("item_id", String(itemId));
		claimForm.append(
			"evidence",
			JSON.stringify([{ question_id: 1, answer: "Black bifold wallet with gold Academy pin" }]),
		);
		claimForm.append("evidence_images", new File([SAMPLE_PNG], "proof.png", { type: "image/png" }));

		const claimRes = await apiReq(studentJar, "POST", "/api/public/claims/add", {
			csrf: pubCsrf,
			formData: claimForm,
		});
		expect(claimRes.status).toBe(201);
		const claimBody = (await claimRes.json()) as { claim: { claim_id: number } };
		const claimId = claimBody.claim.claim_id;

		// 8. Staff verifies full lossless evidence photo, rejects with reason, student sees reason
		const adminClaimDetail = (await (
			await apiReq(adminJar, "GET", `/api/admin/claims/${claimId}`)
		).json()) as { evidence: Array<{ question_id: number; images: Array<{ url: string }> }> };
		const photoEvidence = adminClaimDetail.evidence.find((e) => e.question_id === 6);
		expect(photoEvidence?.images.length).toBe(1);
		const evImgRes = await apiReq(adminJar, "GET", photoEvidence!.images[0].url);
		expect(evImgRes.status).toBe(200);
		expect(new Uint8Array(await evImgRes.arrayBuffer())).toEqual(SAMPLE_PNG);

		const rejectRes = await apiReq(adminJar, "PATCH", `/api/admin/claims/update/${claimId}`, {
			csrf: admCsrf,
			json: { status: "rejected", rejection_reason: "Please show inside lining details." },
		});
		expect(rejectRes.status).toBe(200);

		const studentClaimDetail = (await (
			await apiReq(studentJar, "GET", `/api/public/claims/${claimId}`)
		).json()) as { status: string; rejection_reason: string };
		expect(studentClaimDetail.status).toBe("rejected");
		expect(studentClaimDetail.rejection_reason).toBe("Please show inside lining details.");

		// 9. Student submits second claim & staff approves -> item becomes claimed
		const claim2Form = new FormData();
		claim2Form.append("item_id", String(itemId));
		claim2Form.append(
			"evidence",
			JSON.stringify([{ question_id: 4, answer: "Initials M.C.S. embossed inside pocket" }]),
		);
		const claim2Res = await apiReq(studentJar, "POST", "/api/public/claims/add", {
			csrf: pubCsrf,
			formData: claim2Form,
		});
		expect(claim2Res.status).toBe(201);
		const claim2Id = ((await claim2Res.json()) as { claim: { claim_id: number } }).claim.claim_id;

		const approveClaimRes = await apiReq(adminJar, "PATCH", `/api/admin/claims/update/${claim2Id}`, {
			csrf: admCsrf,
			json: { status: "approved" },
		});
		expect(approveClaimRes.status).toBe(200);

		const itemAfterApproval = (await (
			await apiReq(adminJar, "GET", `/api/admin/items/${itemId}`)
		).json()) as { status: string };
		expect(itemAfterApproval.status).toBe("claimed");

		// 10. Logout clears both sessions
		expect(
			(await apiReq(studentJar, "POST", "/api/public/auth/logout", { csrf: pubCsrf })).status,
		).toBe(200);
		expect((await apiReq(studentJar, "GET", "/api/public/auth/me")).status).toBe(401);

		expect(
			(await apiReq(adminJar, "POST", "/api/admin/auth/logout", { csrf: admCsrf })).status,
		).toBe(200);
		expect((await apiReq(adminJar, "GET", "/api/admin/auth/me")).status).toBe(401);
	});
});
