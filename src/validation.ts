export type RequestRecord = Record<string, unknown>;

export interface ParsedPayload {
	fields: RequestRecord;
	files: Record<string, File[]>;
}

const FIELD_LIMITS: Record<string, number> = {
	full_name: 150,
	student_number: 50,
	email: 150,
	phone_number: 50,
	title: 255,
	location_found: 255,
	location_lost: 255,
	name: 100,
};

const OPTIONAL_GENERAL_FIELDS = new Set([
	"email",
	"phone_number",
	"location_lost",
	"date_lost",
	"time_lost",
]);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^[0-9+\-]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export async function parseJsonBody(request: Request): Promise<RequestRecord> {
	try {
		const parsed = await request.json();
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			return parsed as RequestRecord;
		}
		return {};
	} catch {
		return {};
	}
}

export async function parseRequestData(request: Request): Promise<ParsedPayload> {
	const ct = (request.headers.get("Content-Type") ?? "").toLowerCase();
	if (ct.startsWith("multipart/form-data")) {
		const formData = await request.formData();
		const fields: RequestRecord = {};
		const files: Record<string, File[]> = {};
		for (const [rawKey, value] of formData.entries()) {
			const cleanKey = rawKey.endsWith("[]") ? rawKey.slice(0, -2) : rawKey;
			if (value instanceof File) {
				if (value.size > 0 || value.name !== "") {
					if (!files[cleanKey]) files[cleanKey] = [];
					files[cleanKey].push(value);
				}
			} else {
				fields[cleanKey] = value;
			}
		}
		return { fields, files };
	}

	return {
		fields: await parseJsonBody(request),
		files: {},
	};
}

export function normalizeContactFields(data: RequestRecord): RequestRecord {
	const out: RequestRecord = { ...data };
	for (const field of ["email", "phone_number"]) {
		if (field in out) {
			const val = out[field];
			out[field] = typeof val === "string" && val.trim() !== "" ? val.trim() : null;
		}
	}
	return out;
}

export function isValidEmail(email: string): boolean {
	return EMAIL_RE.test(email.trim());
}

export function isValidPhone(phone: string): boolean {
	return PHONE_RE.test(phone.trim());
}

export function validateGeneralFields(data: RequestRecord): string | null {
	for (const [field, value] of Object.entries(data)) {
		if (!(field in FIELD_LIMITS)) continue;
		if (OPTIONAL_GENERAL_FIELDS.has(field) && (value === null || value === undefined || value === "")) {
			continue;
		}
		if (typeof value !== "string" || value.trim() === "") {
			return `Invalid or empty field: ${field}`;
		}
		if (value.length > FIELD_LIMITS[field]) {
			return `Field too long: ${field} (max: ${FIELD_LIMITS[field]} characters)`;
		}
		if (field === "email" && !isValidEmail(value)) {
			return "Invalid email provided.";
		}
		if (field === "phone_number" && !isValidPhone(value)) {
			return "Invalid phone number provided.";
		}
	}
	return null;
}

function isRealCalendarDate(dateStr: string): boolean {
	if (!DATE_RE.test(dateStr)) return false;
	const [y, m, d] = dateStr.split("-").map(Number);
	if (y < 1 || m < 1 || m > 12 || d < 1 || d > 31) return false;
	const dt = new Date(Date.UTC(y, m - 1, d));
	return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateDateTimeFields(data: RequestRecord): string | null {
	for (const field of ["date_found", "date_lost"]) {
		const val = data[field];
		if (val === undefined || val === null || val === "") continue;
		if (typeof val !== "string" || !isRealCalendarDate(val)) {
			return `Invalid field: ${field}`;
		}
	}
	for (const field of ["time_found", "time_lost"]) {
		const val = data[field];
		if (val === undefined || val === null || val === "") continue;
		if (typeof val !== "string" || !TIME_RE.test(val)) {
			return `Invalid field: ${field}`;
		}
	}
	return null;
}

export function manilaNow(): { date: string; time: string; timestamp: string } {
	const now = new Date();
	const date = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Manila",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
	const time = new Intl.DateTimeFormat("en-GB", {
		timeZone: "Asia/Manila",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hour12: false,
	}).format(now);
	return { date, time: time.slice(0, 5), timestamp: `${date} ${time}` };
}

export function validateNoFutureDateTimeFields(
	data: RequestRecord,
	existing: RequestRecord = {},
): string | null {
	const merged = { ...existing, ...data };
	const { date: today, time: currentTime } = manilaNow();
	const pairs: Array<[string, string]> = [
		["date_lost", "time_lost"],
		["date_found", "time_found"],
	];
	for (const [dateField, timeField] of pairs) {
		const dateVal = merged[dateField];
		if (typeof dateVal !== "string" || !dateVal.trim()) continue;
		if (!isRealCalendarDate(dateVal)) continue;
		if (dateVal > today) {
			return `Field cannot be in the future: ${dateField}`;
		}
		const timeVal = merged[timeField];
		if (
			dateVal === today &&
			typeof timeVal === "string" &&
			timeVal.trim() !== "" &&
			timeVal.slice(0, 5) > currentTime
		) {
			return `Field cannot be later than the current time: ${timeField}`;
		}
	}
	return null;
}

export function parsePositiveInt(val: unknown): number | null {
	if (typeof val === "number" && Number.isInteger(val) && val > 0) return val;
	if (typeof val === "string" && /^\d+$/.test(val.trim())) {
		const n = Number.parseInt(val.trim(), 10);
		return n > 0 ? n : null;
	}
	return null;
}

export function formatPotentialMatchesStatus(prefix: string, count: number): string {
	if (count === 0) return `${prefix} (No matches found.)`;
	return `${prefix} (${count} ${count === 1 ? "match" : "matches"} saved.)`;
}

export function escapeSqlLike(term: string): string {
	return term.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}
