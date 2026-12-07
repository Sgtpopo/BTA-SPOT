import { readOptionalSecret } from "./notifications.ts";
import { handleAdminRequest } from "./routes/admin.ts";
import { handlePublicRequest } from "./routes/public.ts";
import {
	applyPageHeaders,
	enforceOriginAndCsrf,
	enforceRateLimit,
	getClientIp,
	isAllowedAdminClient,
	jsonResponse,
} from "./security.ts";
import { attachSessionCookie, loadOrCreateSession } from "./session.ts";

const RATE_LIMITS: Record<string, [string, number, number]> = {
	"POST /api/public/auth/login": ["public_login", 10, 300],
	"POST /api/admin/auth/login": ["admin_login", 6, 300],
	"POST /api/public/auth/forgot-password": ["public_forgot", 5, 600],
	"POST /api/public/auth/reset-password": ["public_reset", 6, 600],
	"POST /api/public/auth/register": ["public_register", 5, 600],
};

const NOT_FOUND_HTML = `<!doctype html>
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
</html>`;

async function servePortalHtml(request: Request, assets: Fetcher | undefined): Promise<Response> {
	if (!assets) {
		const headers = new Headers({ "Content-Type": "text/html; charset=UTF-8" });
		applyPageHeaders(headers);
		return new Response("<!doctype html><title>BTA-SPOT</title>", { status: 200, headers });
	}
	const url = new URL(request.url);
	const assetUrl = new URL("/portal.html", url.origin);
	const res = await assets.fetch(new Request(assetUrl.toString(), { method: "GET" }));
	const headers = new Headers(res.headers);
	headers.set("Content-Type", "text/html; charset=UTF-8");
	applyPageHeaders(headers);
	return new Response(request.method === "HEAD" ? null : res.body, {
		status: res.status,
		headers,
	});
}

function getOptionalBucket(envObj: unknown): R2Bucket | undefined {
	if (!envObj || typeof envObj !== "object") return undefined;
	const candidate = (envObj as Record<string, unknown>).BUCKET;
	return candidate && typeof candidate === "object" ? (candidate as R2Bucket) : undefined;
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const path = url.pathname || "/";
		const method = request.method.toUpperCase();

		try {
			// Legacy /app.html redirect
			if (path === "/app.html" || path === "/app") {
				return new Response(null, {
					status: 301,
					headers: { Location: "/" },
				});
			}

			// Main portal entrypoints with strict CSP & security headers
			if (
				["/", "/index.html", "/index.php", "/portal.html", "/portal", "/portal/"].includes(path) &&
				["GET", "HEAD"].includes(method)
			) {
				return await servePortalHtml(request, env.ASSETS);
			}

			const isAdminRoute = path.startsWith("/api/admin/");
			const isPublicRoute = path.startsWith("/api/public/");

			if (!isAdminRoute && !isPublicRoute) {
				if (path.startsWith("/api/")) {
					return jsonResponse({ error: "Endpoint not found" }, 404);
				}

				// Serve static assets (CSS, JS, fonts, SVG) if present
				if (env.ASSETS) {
					const assetRes = await env.ASSETS.fetch(request);
					if (assetRes.status !== 404) {
						return assetRes;
					}
				}

				const nfHeaders = new Headers({ "Content-Type": "text/html; charset=UTF-8" });
				applyPageHeaders(nfHeaders);
				return new Response(method === "HEAD" ? null : NOT_FOUND_HTML, {
					status: 404,
					headers: nfHeaders,
				});
			}

			// Optional IP allowlist for Staff Desk API
			if (isAdminRoute && !isAllowedAdminClient(request, readOptionalSecret(env, "ADMIN_ALLOWED_IPS") ?? undefined)) {
				return jsonResponse({ error: "Endpoint not found" }, 404);
			}

			const sessionCtx = await loadOrCreateSession(request, env.DB);
			const scope = isAdminRoute ? "admin" : "public";
			const expectedCsrf = scope === "admin" ? sessionCtx.session.admin_csrf : sessionCtx.session.public_csrf;

			const csrfErr = await enforceOriginAndCsrf(request, expectedCsrf);
			if (csrfErr) {
				return attachSessionCookie(jsonResponse(csrfErr.body, csrfErr.status), sessionCtx);
			}

			if (method === "GET" && path === "/api/public/auth/csrf") {
				return attachSessionCookie(
					jsonResponse({ csrf_token: sessionCtx.session.public_csrf }),
					sessionCtx,
				);
			}

			if (method === "GET" && path === "/api/admin/auth/csrf") {
				return attachSessionCookie(
					jsonResponse({ csrf_token: sessionCtx.session.admin_csrf }),
					sessionCtx,
				);
			}

			const rateRule = RATE_LIMITS[`${method} ${path}`];
			if (rateRule) {
				const [bucketKey, limit, windowSec] = rateRule;
				const rlErr = await enforceRateLimit(env.DB, bucketKey, getClientIp(request), limit, windowSec);
				if (rlErr) {
					return attachSessionCookie(
						jsonResponse(rlErr.body, rlErr.status, { "Retry-After": String(rlErr.retryAfter) }),
						sessionCtx,
					);
				}
			}

			const bucket = getOptionalBucket(env);
			const response = isAdminRoute
				? await handleAdminRequest(request, path, {
						db: env.DB,
						bucket,
						ai: env.AI,
						ctx,
						envObj: env,
						sessionCtx,
					})
				: await handlePublicRequest(request, path, url, {
						db: env.DB,
						bucket,
						ai: env.AI,
						ctx,
						envObj: env,
						sessionCtx,
					});

			return attachSessionCookie(response, sessionCtx);
		} catch (error) {
			console.error(
				JSON.stringify({
					message: "unhandled worker error",
					method,
					path,
					error: error instanceof Error ? error.message : String(error),
				}),
			);
			return jsonResponse({ error: "An unexpected server error occurred." }, 500);
		}
	},
} satisfies ExportedHandler<Env>;
