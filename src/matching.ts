import { createInAppNotification, dispatchExternalNotification } from "./notifications.ts";
import { sha256Hex } from "./security.ts";

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
const MATCH_THRESHOLD = 60;
const DATE_WINDOW_DAYS = 30;
const BGE_COSINE_FLOOR = 0.45;
const BGE_COSINE_CEILING = 0.85;

const FIELD_WEIGHTS = {
	title: 0.35,
	description: 0.25,
	category: 0.15,
	location: 0.15,
	date: 0.1,
} as const;

export interface MatchableReport {
	lost_report_id: number;
	user_id: number;
	report_code: string;
	title: string;
	description: string | null;
	category_id: number | null;
	location_id: number | null;
	date_lost: string | null;
	full_name?: string | null;
	email?: string | null;
	phone_number?: string | null;
	contact_preference?: string | null;
}

export interface MatchableItem {
	item_id: number;
	title: string;
	description: string | null;
	category_id: number | null;
	location_id: number | null;
	date_found: string | null;
	location_found?: string | null;
}

function clamp(v: number, low: number, high: number): number {
	return Math.max(low, Math.min(high, v));
}

function calibrateCosine(cosine: number): number {
	return clamp((cosine - BGE_COSINE_FLOOR) / (BGE_COSINE_CEILING - BGE_COSINE_FLOOR), 0, 1);
}

function compareDate(dateLost: string | null, dateFound: string | null): number | null {
	if (!dateLost || !dateFound) return null;
	const a = Date.parse(`${dateLost.slice(0, 10)}T00:00:00Z`);
	const b = Date.parse(`${dateFound.slice(0, 10)}T00:00:00Z`);
	if (Number.isNaN(a) || Number.isNaN(b)) return null;
	const days = Math.abs(a - b) / (1000 * 60 * 60 * 24);
	return Math.max(0, 1 - days / DATE_WINDOW_DAYS);
}

function dotProductNormalized(a: number[], b: number[]): number {
	const len = Math.min(a.length, b.length);
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let i = 0; i < len; i++) {
		dot += a[i] * b[i];
		normA += a[i] * a[i];
		normB += b[i] * b[i];
	}
	if (normA === 0 || normB === 0) return 0;
	return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function lexicalSimilarity(a: string, b: string): number {
	const tokenize = (text: string) =>
		new Set(
			text
				.toLowerCase()
				.replace(/[^a-z0-9\s]/g, " ")
				.split(/\s+/)
				.filter((w) => w.length > 1),
		);
	const setA = tokenize(a);
	const setB = tokenize(b);
	if (setA.size === 0 || setB.size === 0) return 0;
	let overlap = 0;
	for (const token of setA) {
		if (setB.has(token)) overlap++;
	}
	return (2 * overlap) / (setA.size + setB.size);
}

async function getEmbeddingsBatch(
	db: D1Database,
	ai: Ai | undefined,
	texts: string[],
): Promise<Map<string, number[]> | null> {
	const unique = Array.from(new Set(texts.map((t) => t.trim()).filter(Boolean)));
	if (unique.length === 0) return new Map();

	const hashMap = new Map<string, string>();
	for (const t of unique) {
		hashMap.set(t, await sha256Hex(`${EMBEDDING_MODEL}|${t}`));
	}

	const vectors = new Map<string, number[]>();
	const hashes = Array.from(hashMap.values());
	if (hashes.length > 0) {
		const placeholders = hashes.map(() => "?").join(",");
		const cached = await db
			.prepare(`SELECT text_hash, vector FROM text_embeddings WHERE text_hash IN (${placeholders})`)
			.bind(...hashes)
			.all<{ text_hash: string; vector: string }>();

		const cachedByHash = new Map<string, number[]>();
		for (const row of cached.results ?? []) {
			try {
				const parsed = JSON.parse(row.vector) as number[];
				if (Array.isArray(parsed) && parsed.length > 0) {
					cachedByHash.set(row.text_hash, parsed);
				}
			} catch {
				// Ignore malformed cached entry
			}
		}

		for (const [text, hash] of hashMap.entries()) {
			const hit = cachedByHash.get(hash);
			if (hit) vectors.set(text, hit);
		}
	}

	const missing = unique.filter((t) => !vectors.has(t));
	if (missing.length === 0) return vectors;
	if (!ai) return null;

	try {
		const result = (await ai.run(EMBEDDING_MODEL, {
			text: missing,
		})) as { data?: number[][] };

		if (!result || !Array.isArray(result.data) || result.data.length !== missing.length) {
			return null;
		}

		const cacheWrites: D1PreparedStatement[] = [];
		for (let i = 0; i < missing.length; i++) {
			const vec = result.data[i];
			const text = missing[i];
			const hash = hashMap.get(text)!;
			vectors.set(text, vec);
			cacheWrites.push(
				db
					.prepare(
						"INSERT OR REPLACE INTO text_embeddings (text_hash, vector) VALUES (?, ?)",
					)
					.bind(hash, JSON.stringify(vec)),
			);
		}
		if (cacheWrites.length > 0) {
			await db.batch(cacheWrites);
		}
		return vectors;
	} catch (err) {
		console.error(
			JSON.stringify({
				message: "workers ai embedding call fell back to lexical scoring",
				error: err instanceof Error ? err.message : String(err),
			}),
		);
		return null;
	}
}

function computePairScore(
	report: MatchableReport,
	item: MatchableItem,
	vectors: Map<string, number[]> | null,
): number {
	let weightedTotal = 0;
	let totalWeight = 0;

	const titleA = (report.title ?? "").trim();
	const titleB = (item.title ?? "").trim();
	if (titleA && titleB) {
		let sim: number;
		if (vectors && vectors.has(titleA) && vectors.has(titleB)) {
			sim = calibrateCosine(dotProductNormalized(vectors.get(titleA)!, vectors.get(titleB)!));
		} else {
			sim = lexicalSimilarity(titleA, titleB);
		}
		weightedTotal += sim * FIELD_WEIGHTS.title;
		totalWeight += FIELD_WEIGHTS.title;
	}

	const descA = (report.description ?? "").trim();
	const descB = (item.description ?? "").trim();
	if (descA && descB) {
		let sim: number;
		if (vectors && vectors.has(descA) && vectors.has(descB)) {
			sim = calibrateCosine(dotProductNormalized(vectors.get(descA)!, vectors.get(descB)!));
		} else {
			sim = lexicalSimilarity(descA, descB);
		}
		weightedTotal += sim * FIELD_WEIGHTS.description;
		totalWeight += FIELD_WEIGHTS.description;
	}

	if (report.category_id !== null && item.category_id !== null) {
		const sim = Number(report.category_id) === Number(item.category_id) ? 1 : 0;
		weightedTotal += sim * FIELD_WEIGHTS.category;
		totalWeight += FIELD_WEIGHTS.category;
	}

	if (report.location_id !== null && item.location_id !== null) {
		const sim = Number(report.location_id) === Number(item.location_id) ? 1 : 0;
		weightedTotal += sim * FIELD_WEIGHTS.location;
		totalWeight += FIELD_WEIGHTS.location;
	}

	const dateSim = compareDate(report.date_lost, item.date_found);
	if (dateSim !== null) {
		weightedTotal += dateSim * FIELD_WEIGHTS.date;
		totalWeight += FIELD_WEIGHTS.date;
	}

	if (totalWeight === 0) return 0;
	return Math.round(clamp((weightedTotal / totalWeight) * 100, 0, 100) * 100) / 100;
}

export async function findPotentialMatchesForReport(
	db: D1Database,
	ai: Ai | undefined,
	ctx: ExecutionContext,
	envObj: unknown,
	report: MatchableReport,
): Promise<number> {
	const itemsRes = report.date_lost
		? await db
				.prepare(
					`SELECT items.item_id, items.title, items.description, items.category_id,
					        items.location_id, items.date_found, locations.name AS location_found
					 FROM items
					 LEFT JOIN locations ON items.location_id = locations.location_id
					 WHERE items.status = 'unclaimed'
					   AND (items.date_found IS NULL OR items.date_found >= ?)`,
				)
				.bind(report.date_lost)
				.all<MatchableItem>()
		: await db
				.prepare(
					`SELECT items.item_id, items.title, items.description, items.category_id,
					        items.location_id, items.date_found, locations.name AS location_found
					 FROM items
					 LEFT JOIN locations ON items.location_id = locations.location_id
					 WHERE items.status = 'unclaimed'`,
				)
				.all<MatchableItem>();

	const items = itemsRes.results ?? [];
	if (items.length === 0) return 0;

	const textsToEmbed: string[] = [report.title, report.description ?? ""];
	for (const item of items) {
		textsToEmbed.push(item.title, item.description ?? "");
	}
	const vectors = await getEmbeddingsBatch(db, ai, textsToEmbed);

	let saved = 0;
	for (const item of items) {
		const score = computePairScore(report, item, vectors);
		if (score >= MATCH_THRESHOLD) {
			await db
				.prepare(
					`INSERT INTO potential_matches (report_id, item_id, semantic_score)
					 VALUES (?, ?, ?)
					 ON CONFLICT (report_id, item_id)
					 DO UPDATE SET semantic_score = excluded.semantic_score`,
				)
				.bind(report.lost_report_id, item.item_id, score)
				.run();
			saved++;

			await createInAppNotification(
				db,
				report.user_id,
				`A possible match for lost report ${report.report_code} was found: ${item.title}.`,
			);
			dispatchExternalNotification(
				ctx,
				envObj,
				report,
				`BTA-SPOT Possible Match Found (${report.report_code})`,
				`Hi ${report.full_name ?? "Student"}, a possible match was found for your lost report (${report.report_code}): ${item.title} at ${item.location_found ?? "campus"}. Log in to BTA-SPOT to review and submit a claim.`,
			);
		}
	}

	return saved;
}

export async function findPotentialReportsForItem(
	db: D1Database,
	ai: Ai | undefined,
	ctx: ExecutionContext,
	envObj: unknown,
	item: MatchableItem,
): Promise<number> {
	const reportsRes = item.date_found
		? await db
				.prepare(
					`SELECT lost_reports.lost_report_id, lost_reports.user_id, lost_reports.report_code,
					        lost_reports.title, lost_reports.description, lost_reports.category_id,
					        lost_reports.location_id, lost_reports.date_lost,
					        users.full_name, users.email, users.phone_number,
					        users.default_contact_pref AS contact_preference
					 FROM lost_reports
					 INNER JOIN users ON lost_reports.user_id = users.user_id
					 WHERE lost_reports.status = 'active'
					   AND (lost_reports.date_lost IS NULL OR lost_reports.date_lost <= ?)`,
				)
				.bind(item.date_found)
				.all<MatchableReport>()
		: await db
				.prepare(
					`SELECT lost_reports.lost_report_id, lost_reports.user_id, lost_reports.report_code,
					        lost_reports.title, lost_reports.description, lost_reports.category_id,
					        lost_reports.location_id, lost_reports.date_lost,
					        users.full_name, users.email, users.phone_number,
					        users.default_contact_pref AS contact_preference
					 FROM lost_reports
					 INNER JOIN users ON lost_reports.user_id = users.user_id
					 WHERE lost_reports.status = 'active'`,
				)
				.all<MatchableReport>();

	const reports = reportsRes.results ?? [];
	if (reports.length === 0) return 0;

	const textsToEmbed: string[] = [item.title, item.description ?? ""];
	for (const r of reports) {
		textsToEmbed.push(r.title, r.description ?? "");
	}
	const vectors = await getEmbeddingsBatch(db, ai, textsToEmbed);

	let saved = 0;
	for (const report of reports) {
		const score = computePairScore(report, item, vectors);
		if (score >= MATCH_THRESHOLD) {
			await db
				.prepare(
					`INSERT INTO potential_matches (report_id, item_id, semantic_score)
					 VALUES (?, ?, ?)
					 ON CONFLICT (report_id, item_id)
					 DO UPDATE SET semantic_score = excluded.semantic_score`,
				)
				.bind(report.lost_report_id, item.item_id, score)
				.run();
			saved++;

			await createInAppNotification(
				db,
				report.user_id,
				`A possible match for lost report ${report.report_code} was found: ${item.title}.`,
			);
			dispatchExternalNotification(
				ctx,
				envObj,
				report,
				`BTA-SPOT Possible Match Found (${report.report_code})`,
				`Hi ${report.full_name ?? "Student"}, a possible match was found for your lost report (${report.report_code}): ${item.title} at ${item.location_found ?? "campus"}. Log in to BTA-SPOT to review and submit a claim.`,
			);
		}
	}

	return saved;
}

export function getSemanticHealth(ai: Ai | undefined): {
	name: string;
	status: string;
	model: string;
	dimensions: number;
	summary: string;
} {
	if (ai) {
		return {
			name: "Semantic Matching Service (Workers AI)",
			status: "running",
			model: EMBEDDING_MODEL,
			dimensions: EMBEDDING_DIMENSIONS,
			summary: "Cloudflare Workers AI multilingual embedding model is bound and ready for automatic match scoring.",
		};
	}
	return {
		name: "Semantic Matching Service",
		status: "degraded",
		model: "lexical-fallback",
		dimensions: 0,
		summary: "Workers AI binding is unavailable in this environment; using lexical similarity fallback.",
	};
}

export function hasMatchingFieldsChanged(
	updates: Record<string, unknown>,
	existing: Record<string, unknown>,
): boolean {
	for (const field of ["title", "description", "category_id", "location_id", "date_lost", "date_found"]) {
		if (field in updates && String(updates[field] ?? "") !== String(existing[field] ?? "")) {
			return true;
		}
	}
	return false;
}
