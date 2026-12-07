const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;

const encoder = new TextEncoder();

export function toHex(bytes: Uint8Array): string {
	let out = "";
	for (let i = 0; i < bytes.length; i++) {
		out += bytes[i].toString(16).padStart(2, "0");
	}
	return out;
}

export function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

export function fromBase64(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function randomHex(byteLength = 32): string {
	const bytes = new Uint8Array(byteLength);
	crypto.getRandomValues(bytes);
	return toHex(bytes);
}

export function randomDigits(length = 6): string {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	let out = "";
	for (let i = 0; i < length; i++) {
		out += String(bytes[i] % 10);
	}
	return out;
}

export async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
	return toHex(new Uint8Array(digest));
}

export async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
	const [hashA, hashB] = await Promise.all([
		crypto.subtle.digest("SHA-256", encoder.encode(a)),
		crypto.subtle.digest("SHA-256", encoder.encode(b)),
	]);
	return crypto.subtle.timingSafeEqual(hashA, hashB);
}

export async function hashPassword(password: string): Promise<string> {
	const salt = new Uint8Array(SALT_BYTES);
	crypto.getRandomValues(salt);
	const keyMaterial = await crypto.subtle.importKey(
		"raw",
		encoder.encode(password),
		{ name: "PBKDF2" },
		false,
		["deriveBits"],
	);
	const derived = await crypto.subtle.deriveBits(
		{
			name: "PBKDF2",
			salt,
			iterations: PBKDF2_ITERATIONS,
			hash: "SHA-256",
		},
		keyMaterial,
		HASH_BITS,
	);
	return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toBase64(salt)}$${toBase64(new Uint8Array(derived))}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
	if (!storedHash || !storedHash.startsWith("pbkdf2_sha256$")) {
		return false;
	}
	const parts = storedHash.split("$");
	if (parts.length !== 4) {
		return false;
	}
	const iterations = Number.parseInt(parts[1], 10);
	if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 600_000) {
		return false;
	}
	let salt: Uint8Array;
	let expected: Uint8Array;
	try {
		salt = fromBase64(parts[2]);
		expected = fromBase64(parts[3]);
	} catch {
		return false;
	}
	const keyMaterial = await crypto.subtle.importKey(
		"raw",
		encoder.encode(password),
		{ name: "PBKDF2" },
		false,
		["deriveBits"],
	);
	const derived = await crypto.subtle.deriveBits(
		{
			name: "PBKDF2",
			salt,
			iterations,
			hash: "SHA-256",
		},
		keyMaterial,
		expected.byteLength * 8,
	);
	const derivedBytes = new Uint8Array(derived);
	if (derivedBytes.byteLength !== expected.byteLength) {
		return false;
	}
	return crypto.subtle.timingSafeEqual(derivedBytes, expected);
}

export function applyApiHeaders(headers: Headers): void {
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("X-Frame-Options", "DENY");
	headers.set("Referrer-Policy", "no-referrer");
	headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
	headers.set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
	headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
	headers.set("Pragma", "no-cache");
	headers.set("X-Robots-Tag", "noindex, nofollow");
}

export function applyPageHeaders(headers: Headers): void {
	headers.set("X-Content-Type-Options", "nosniff");
	headers.set("X-Frame-Options", "DENY");
	headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
	headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
	headers.set(
		"Content-Security-Policy",
		"default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
	);
	headers.set("Cache-Control", "no-cache");
}

export function jsonResponse(
	data: unknown,
	status = 200,
	extraHeaders?: Record<string, string>,
): Response {
	const headers = new Headers({
		"Content-Type": "application/json; charset=UTF-8",
	});
	applyApiHeaders(headers);
	if (extraHeaders) {
		for (const [k, v] of Object.entries(extraHeaders)) {
			headers.append(k, v);
		}
	}
	return new Response(JSON.stringify(data), { status, headers });
}

export function getClientIp(request: Request): string {
	return (
		request.headers.get("CF-Connecting-IP")?.trim() ||
		request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim() ||
		"127.0.0.1"
	);
}

export function isAllowedAdminClient(request: Request, allowedIpsCsv?: string): boolean {
	const raw = (allowedIpsCsv ?? "").trim();
	if (!raw) {
		return true;
	}
	const ip = getClientIp(request);
	if (ip === "127.0.0.1" || ip === "::1") {
		return true;
	}
	const allowed = raw
		.split(",")
		.map((entry) => entry.trim())
		.filter(Boolean);
	return allowed.includes(ip);
}

function matchesServerHost(urlStr: string, serverHost: string): boolean {
	if (!serverHost) return false;
	try {
		const parsed = new URL(urlStr);
		return parsed.host.toLowerCase() === serverHost.toLowerCase();
	} catch {
		return false;
	}
}

export async function enforceOriginAndCsrf(
	request: Request,
	expectedToken: string,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
	const secFetchSite = (request.headers.get("Sec-Fetch-Site") ?? "").trim().toLowerCase();
	if (secFetchSite === "cross-site") {
		return { status: 403, body: { message: "Cross-origin request blocked." } };
	}

	const method = request.method.toUpperCase();
	if (!["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
		return null;
	}

	const serverHost = new URL(request.url).host;
	const origin = (request.headers.get("Origin") ?? "").trim();
	const referer = (request.headers.get("Referer") ?? "").trim();

	if (origin && !matchesServerHost(origin, serverHost)) {
		return { status: 403, body: { message: "Cross-origin request blocked." } };
	}
	if (!origin && referer && !matchesServerHost(referer, serverHost)) {
		return { status: 403, body: { message: "Cross-origin request blocked." } };
	}

	const headerToken = (request.headers.get("X-CSRF-Token") ?? "").trim();
	if (!headerToken || !(await timingSafeStringEqual(headerToken, expectedToken))) {
		return {
			status: 403,
			body: {
				message: "Security token expired or missing. Please refresh and try again.",
				csrf_invalid: true,
			},
		};
	}

	return null;
}

export async function enforceRateLimit(
	db: D1Database,
	bucket: string,
	clientIp: string,
	maxAttempts: number,
	windowSeconds: number,
): Promise<{ status: number; retryAfter: number; body: { message: string } } | null> {
	const now = Math.floor(Date.now() / 1000);
	const cutoff = now - windowSeconds;
	const clientKey = await sha256Hex(`${bucket}|${clientIp}`);

	await db
		.prepare("DELETE FROM rate_limits WHERE bucket = ? AND client_key = ? AND hit_at <= ?")
		.bind(bucket, clientKey, cutoff)
		.run();

	const rows = await db
		.prepare("SELECT hit_at FROM rate_limits WHERE bucket = ? AND client_key = ? ORDER BY hit_at ASC")
		.bind(bucket, clientKey)
		.all<{ hit_at: number }>();

	const hits = rows.results ?? [];
	if (hits.length >= maxAttempts) {
		const oldest = hits[0]?.hit_at ?? now;
		const retryAfter = Math.max(1, oldest + windowSeconds - now);
		return {
			status: 429,
			retryAfter,
			body: { message: "Too many attempts. Please wait a few minutes before trying again." },
		};
	}

	await db
		.prepare("INSERT INTO rate_limits (bucket, client_key, hit_at) VALUES (?, ?, ?)")
		.bind(bucket, clientKey, now)
		.run();

	return null;
}
