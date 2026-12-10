export interface RuntimeSecrets {
	ADMIN_ALLOWED_IPS?: string;
	TEXTBEE_API_KEY?: string;
	TEXTBEE_BASE_URL?: string;
	EMAILJS_BASE_URL?: string;
	EMAILJS_SERVICE_ID?: string;
	EMAILJS_TEMPLATE_ID?: string;
	EMAILJS_PUBLIC_KEY?: string;
}

export function readOptionalSecret(envObj: unknown, key: keyof RuntimeSecrets): string | null {
	if (!envObj || typeof envObj !== "object") return null;
	const raw = (envObj as Record<string, unknown>)[key];
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return trimmed !== "" ? trimmed : null;
}

export function isPlaceholderValue(value: string | null): boolean {
	if (!value) return false;
	const v = value.trim().toLowerCase();
	if (!v) return false;
	if (["changeme", "change_me", "placeholder", "example", "dummy", "todo", "none", "null", "n/a"].includes(v)) {
		return true;
	}
	return /(^your[_-]|your[_-](api|public|private|secret|service|template|device|token|key)|enter[_-]your|replace[_-]|put[_-]your|[_-]here$|^<.*>$|example\.com)/i.test(
		v,
	);
}

export function getNotificationHealth(envObj: unknown): {
	email: { name: string; status: string; summary: string };
	sms: { name: string; status: string; summary: string };
} {
	const emailKeys: Array<keyof RuntimeSecrets> = [
		"EMAILJS_SERVICE_ID",
		"EMAILJS_TEMPLATE_ID",
		"EMAILJS_PUBLIC_KEY",
	];
	let emailConfigured = true;
	let emailPlaceholder = false;
	for (const k of emailKeys) {
		const v = readOptionalSecret(envObj, k);
		if (isPlaceholderValue(v)) emailPlaceholder = true;
		if (!v || isPlaceholderValue(v)) emailConfigured = false;
	}
	const emailStatus = emailConfigured
		? "configured"
		: emailPlaceholder
			? "placeholder"
			: "unconfigured";

	const smsKey = readOptionalSecret(envObj, "TEXTBEE_API_KEY");
	const smsStatus =
		smsKey && !isPlaceholderValue(smsKey)
			? "configured"
			: isPlaceholderValue(smsKey)
				? "placeholder"
				: "unconfigured";

	return {
		email: {
			name: "Email Delivery (EmailJS)",
			status: emailStatus,
			summary:
				emailStatus === "configured"
					? "Provider credentials are configured as Worker secrets for registration, match, and claim notices."
					: emailStatus === "placeholder"
						? "Placeholder values detected. Replace EmailJS Worker secrets to enable live email delivery."
						: "EmailJS Worker secrets are not configured (in-app notifications remain active).",
		},
		sms: {
			name: "SMS Gateway (TextBee)",
			status: smsStatus,
			summary:
				smsStatus === "configured"
					? "Gateway API key is configured as a Worker secret for SMS alert delivery."
					: smsStatus === "placeholder"
						? "Placeholder API key detected. Replace TEXTBEE_API_KEY Worker secret to enable live SMS alerts."
						: "TextBee SMS Worker secret is not configured (in-app notifications remain active).",
		},
	};
}

export async function createInAppNotification(
	db: D1Database,
	userId: number,
	description: string,
): Promise<void> {
	await db
		.prepare("INSERT INTO notifications (user_id, description, status) VALUES (?, ?, 'unread')")
		.bind(userId, description)
		.run();
}

async function sendEmailViaEmailJs(
	envObj: unknown,
	toEmail: string,
	toName: string,
	subject: string,
	message: string,
): Promise<boolean> {
	const baseUrl = readOptionalSecret(envObj, "EMAILJS_BASE_URL") ?? "https://api.emailjs.com";
	const serviceId = readOptionalSecret(envObj, "EMAILJS_SERVICE_ID");
	const templateId = readOptionalSecret(envObj, "EMAILJS_TEMPLATE_ID");
	const publicKey = readOptionalSecret(envObj, "EMAILJS_PUBLIC_KEY");
	if (
		!serviceId ||
		!templateId ||
		!publicKey ||
		isPlaceholderValue(serviceId) ||
		isPlaceholderValue(templateId) ||
		isPlaceholderValue(publicKey)
	) {
		return false;
	}

	try {
		const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/v1.0/email/send`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				service_id: serviceId,
				template_id: templateId,
				user_id: publicKey,
				template_params: {
					email: toEmail,
					body: message,
					to_email: toEmail,
					to_name: toName,
					subject,
					message,
				},
			}),
		});
		return res.ok;
	} catch (err) {
		console.error(
			JSON.stringify({
				message: "emailjs delivery failed",
				error: err instanceof Error ? err.message : String(err),
			}),
		);
		return false;
	}
}

async function sendSmsViaTextBee(
	envObj: unknown,
	recipient: string,
	message: string,
): Promise<boolean> {
	const baseUrl = readOptionalSecret(envObj, "TEXTBEE_BASE_URL") ?? "https://api.textbee.dev";
	const apiKey = readOptionalSecret(envObj, "TEXTBEE_API_KEY");
	if (!apiKey || isPlaceholderValue(apiKey)) {
		return false;
	}

	try {
		const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/v1/gateway/send-sms`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"x-api-key": apiKey,
			},
			body: JSON.stringify({
				message,
				recipients: [recipient],
			}),
		});
		return res.ok;
	} catch (err) {
		console.error(
			JSON.stringify({
				message: "textbee delivery failed",
				error: err instanceof Error ? err.message : String(err),
			}),
		);
		return false;
	}
}

export function dispatchExternalNotification(
	ctx: ExecutionContext,
	envObj: unknown,
	recipient: {
		full_name?: string | null;
		email?: string | null;
		phone_number?: string | null;
		contact_preference?: string | null;
	},
	subject: string,
	message: string,
	fallbackChannels = false,
): void {
	const pref = recipient.contact_preference === "sms" ? "sms" : "email";
	const channels: Array<"email" | "sms"> = fallbackChannels
		? pref === "sms"
			? ["sms", "email"]
			: ["email", "sms"]
		: [pref];

	ctx.waitUntil(
		(async () => {
			for (const channel of channels) {
				if (channel === "email" && recipient.email) {
					const ok = await sendEmailViaEmailJs(
						envObj,
						recipient.email,
						recipient.full_name ?? "Student",
						subject,
						message,
					);
					if (ok) return;
				} else if (channel === "sms" && recipient.phone_number) {
					const ok = await sendSmsViaTextBee(envObj, recipient.phone_number, message);
					if (ok) return;
				}
			}
		})(),
	);
}
