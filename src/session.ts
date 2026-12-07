import { randomHex } from "./security.ts";

export interface SessionRecord {
	session_id: string;
	user_id: number | null;
	admin_id: number | null;
	public_csrf: string;
	admin_csrf: string;
	expires_at: string;
}

export interface SessionContext {
	session: SessionRecord;
	isSecure: boolean;
	dirtyCookie: boolean;
}

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days

function getCookieName(isSecure: boolean): string {
	return isSecure ? "__Host-btaspot_sid" : "btaspot_sid";
}

function parseCookies(cookieHeader: string | null): Record<string, string> {
	const out: Record<string, string> = {};
	if (!cookieHeader) return out;
	for (const part of cookieHeader.split(";")) {
		const eq = part.indexOf("=");
		if (eq <= 0) continue;
		const key = part.slice(0, eq).trim();
		const val = part.slice(eq + 1).trim();
		if (key) out[key] = decodeURIComponent(val);
	}
	return out;
}

function futureExpiryIso(): string {
	return new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
}

export async function loadOrCreateSession(
	request: Request,
	db: D1Database,
): Promise<SessionContext> {
	const url = new URL(request.url);
	const isSecure = url.protocol === "https:";
	const cookieName = getCookieName(isSecure);
	const cookies = parseCookies(request.headers.get("Cookie"));
	const existingId = cookies[cookieName] || (!isSecure ? cookies["__Host-btaspot_sid"] : "");

	if (existingId && /^[a-f0-9]{64}$/.test(existingId)) {
		const row = await db
			.prepare(
				"SELECT session_id, user_id, admin_id, public_csrf, admin_csrf, expires_at FROM sessions WHERE session_id = ?",
			)
			.bind(existingId)
			.first<SessionRecord>();

		if (row && row.expires_at > new Date().toISOString()) {
			return { session: row, isSecure, dirtyCookie: false };
		}
		if (row) {
			await db.prepare("DELETE FROM sessions WHERE session_id = ?").bind(existingId).run();
		}
	}

	const session: SessionRecord = {
		session_id: randomHex(32),
		user_id: null,
		admin_id: null,
		public_csrf: randomHex(32),
		admin_csrf: randomHex(32),
		expires_at: futureExpiryIso(),
	};

	await db
		.prepare(
			"INSERT INTO sessions (session_id, user_id, admin_id, public_csrf, admin_csrf, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
		)
		.bind(
			session.session_id,
			session.user_id,
			session.admin_id,
			session.public_csrf,
			session.admin_csrf,
			session.expires_at,
		)
		.run();

	return { session, isSecure, dirtyCookie: true };
}

export async function rotateSession(
	ctx: SessionContext,
	db: D1Database,
	updates: {
		user_id?: number | null;
		admin_id?: number | null;
		rotateScope: "public" | "admin";
	},
): Promise<void> {
	const oldId = ctx.session.session_id;
	const newSession: SessionRecord = {
		session_id: randomHex(32),
		user_id: updates.user_id !== undefined ? updates.user_id : ctx.session.user_id,
		admin_id: updates.admin_id !== undefined ? updates.admin_id : ctx.session.admin_id,
		public_csrf: updates.rotateScope === "public" ? randomHex(32) : ctx.session.public_csrf,
		admin_csrf: updates.rotateScope === "admin" ? randomHex(32) : ctx.session.admin_csrf,
		expires_at: futureExpiryIso(),
	};

	await db.batch([
		db.prepare("DELETE FROM sessions WHERE session_id = ?").bind(oldId),
		db
			.prepare(
				"INSERT INTO sessions (session_id, user_id, admin_id, public_csrf, admin_csrf, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
			)
			.bind(
				newSession.session_id,
				newSession.user_id,
				newSession.admin_id,
				newSession.public_csrf,
				newSession.admin_csrf,
				newSession.expires_at,
			),
	]);

	ctx.session = newSession;
	ctx.dirtyCookie = true;
}

export function attachSessionCookie(response: Response, ctx: SessionContext): Response {
	if (!ctx.dirtyCookie) return response;
	const cookieName = getCookieName(ctx.isSecure);
	const parts = [
		`${cookieName}=${ctx.session.session_id}`,
		"Path=/",
		"HttpOnly",
		"SameSite=Strict",
		`Max-Age=${SESSION_TTL_SECONDS}`,
	];
	if (ctx.isSecure) {
		parts.push("Secure");
	}
	const headers = new Headers(response.headers);
	headers.append("Set-Cookie", parts.join("; "));
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}
