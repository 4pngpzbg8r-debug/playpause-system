import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { rows, fromJson, withTransaction, type TxConnection } from '@/server/db.server';
import { requireUser, requiredIdempotencyKey as requestKey, lockAppState, findIdempotent, saveIdempotent, writeAudit, writeEvent as recordEvent, readJson, HttpError, type Role, type AppUser } from '@/server/http.server';
import { publicImageUrl } from '@/server/api/storage.server';
import { parseMenuText, normalizedMenuName, extractMenuDocument, parseMenuWorkbook, type MenuCandidate } from '@/server/domain/menuParser.server';
import type { ApiRoute } from './router.server';

const UUID = z.string().uuid();
const optionSchema = z.object({ name: z.string().trim().min(1).max(80), priceMinor: z.number().int().safe().min(0) }).strict();
const optionsSchema = z.array(optionSchema).max(30);
const categorySchema = z.object({ name: z.string().trim().min(1).max(191), nameAr: z.string().trim().max(191).nullable().optional(), sortOrder: z.number().int().min(-10000).max(10000).default(0) }).strict();
const itemSchema = z.object({ categoryId: UUID, name: z.string().trim().min(1).max(191), nameAr: z.string().trim().max(191).nullable().optional(), description: z.string().trim().max(1000).nullable().optional(), priceMinor: z.number().int().safe().min(0), currency: z.string().regex(/^[A-Z]{3}$/), variants: optionsSchema.default([]), addons: optionsSchema.default([]), active: z.boolean().default(true), imageKey: z.string().regex(/^playpause\/menu\/[0-9a-f-]{36}\.(?:png|jpg|webp)$/i).nullable().optional() }).strict();
const reviewItemSchema = z.object({ expectedVersion: z.number().int().min(1), action: z.enum(['add', 'update', 'deactivate', 'ignore', 'review']), matchMenuItemId: UUID.nullable().optional(), name: z.string().trim().min(1).max(191).optional(), nameAr: z.string().trim().max(191).nullable().optional(), category: z.string().trim().min(1).max(191).optional(), categoryAr: z.string().trim().max(191).nullable().optional(), description: z.string().trim().max(1000).nullable().optional(), priceMinor: z.number().int().safe().min(0).nullable().optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(), variants: optionsSchema.optional(), addons: optionsSchema.optional(), acknowledgeWarnings: z.boolean().default(false) }).strict();

export const routes: ApiRoute[] = [];
const pool = { rows };
const manager: Role[] = ['management'];
const cafeUser: Role[] = ['management', 'cafe_cashier'];
const userOf = (req: LegacyRequest) => req.actor;
const requiredIdempotencyKey = (req: LegacyRequest) => requestKey(req.request);
// Events are committed to PostgreSQL only, not published through Socket.IO.
const publishCommittedEvent = (_event: unknown) => { /* Database publication handles delivery. */ };
async function writeEvent(...args: Parameters<typeof recordEvent>) {
  await recordEvent(...args);
  return { seq: null }; // Hosted event_log has no legacy sequence column.
}
interface LegacyRequest {
  request: Request; actor: AppUser; params: Record<string, string>; query: Record<string, string>;
  body: any;
  file?: { originalname: string; mimetype: string; buffer: Uint8Array; plainText: boolean; workbook: boolean };
}
interface Reply { status(code: number): Reply; json(body: unknown): Response; }
type Handler = (req: LegacyRequest, res: Reply, next: (error: unknown) => never) => Promise<Response | void>;
const uploadWindows = new Map<string, { start: number; count: number }>();
function add(method: string, pattern: string, roles: Role[], handler: Handler) {
  routes.push({ method, pattern, handler: async ({ request, params }) => {
    const actor = await requireUser(request, roles);
    const req: LegacyRequest = { request, actor, params, query: Object.fromEntries(new URL(request.url).searchParams), body: {} };
    if (method === 'POST' && pattern === '/api/menu/imports') {
      const now = Date.now();
      for (const [id, window] of uploadWindows) if (now - window.start >= 900000) uploadWindows.delete(id);
      const window = uploadWindows.get(actor.id) || { start: now, count: 0 };
      uploadWindows.set(actor.id, window);
      if (++window.count > 6) return Response.json({ error: 'menu_upload_rate_limited' }, { status: 429 });
      const length = Number(request.headers.get('content-length'));
      if (length > 33 * 1024 * 1024) throw new HttpError(413, 'LIMIT_FILE_SIZE');
      let form: FormData;
      try { form = await request.formData(); } catch { throw new HttpError(400, 'invalid_multipart'); }
      let files = 0, fields = 0;
      for (const [name, value] of form) {
        if (typeof value === 'string') { fields++; req.body[name] = value; }
        else {
          files++;
          if (name !== 'file' || files > 1) throw new HttpError(400, 'LIMIT_UNEXPECTED_FILE');
          if (value.size > 32 * 1024 * 1024) throw new HttpError(413, 'LIMIT_FILE_SIZE');
          const workbook = /(?:\.xlsx)$/i.test(value.name) || value.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
          req.file = { originalname: value.name, mimetype: value.type, buffer: new Uint8Array(await value.arrayBuffer()), plainText: value.type === 'text/plain' || /\.txt$/i.test(value.name), workbook };
        }
      }
      if (fields > 5 || fields + files > 6) throw new HttpError(400, 'LIMIT_PART_COUNT');
    } else if (!['GET', 'HEAD'].includes(method) && !pattern.endsWith('/cancel')) req.body = await readJson(request);
    let status = 200;
    const reply: Reply = { status(code) { status = code; return reply; }, json(body) { return Response.json(body, { status }); } };
    const response = await handler(req, reply, (error) => { throw error; });
    if (!response) throw new Error('Menu handler did not return a response.');
    return response;
  } });
}
const register = {
  get: (path: string, roles: Role[], handler: Handler) => add('GET', path, roles, handler),
  post: (path: string, roles: Role[], handler: Handler) => add('POST', path, roles, handler),
  put: (path: string, roles: Role[], handler: Handler) => add('PUT', path, roles, handler),
  patch: (path: string, roles: Role[], handler: Handler) => add('PATCH', path, roles, handler),
};

type MenuAction = 'add' | 'update' | 'deactivate' | 'ignore' | 'review';
type Staged = { id: string; extracted: any; action: MenuAction; matchId: string | null; confidence: number; warnings: string[] };
function menuView(row: any) {
  return { id: row.id, categoryId: row.category_id, category: row.category_name, name: row.name, nameAr: row.name_ar, description: row.description, priceMinor: Number(row.price_minor), currency: row.currency, variants: fromJson(row.variants_json, []), addons: fromJson(row.addons_json, []), imageKey: row.image_key || null, imageUrl: row.image_key ? publicImageUrl(row.image_key) : null, active: Boolean(row.active), version: Number(row.version), updatedAt: row.updated_at };
}
function fileLabel(value: string) { return value.replace(/.*[\\/]/g, '').replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 255) || 'menu.pdf'; }
async function requireUniformMenuCurrency(connection: TxConnection, expected: string, excludingId?: string) {
  const rows = await connection.rows(`SELECT DISTINCT currency FROM menu_items WHERE active=TRUE ${excludingId ? 'AND id<>?' : ''}`, excludingId ? [excludingId] : []);
  if ((rows as any[]).some((x) => x.currency !== expected)) throw Object.assign(new Error('All active Café menu items must use one currency. Change the whole active menu together through a reviewed import.'), { status: 409, code: 'menu_currency_mismatch' });
}
async function categoryIdFor(connection: TxConnection, name: string, nameAr: string | null, actorId: string) {
  const rows = await connection.rows('SELECT id FROM menu_categories WHERE lower(name)=lower(?) LIMIT 1 FOR UPDATE', [name]);
  if (rows[0]) return String(rows[0].id);
  const id = randomUUID();
  await connection.execute('INSERT INTO menu_categories (id,name,name_ar,sort_order,active) VALUES (?,?,?,0,TRUE)', [id, name, nameAr]);
  return id;
}
function importPayload(row: any, items: any[]) {
  return { id: row.id, filename: row.filename, sourceSha256: row.source_sha256, status: row.status, extractedCount: Number(row.extracted_count), summary: fromJson(row.summary_json, {}), version: Number(row.version), createdAt: row.created_at, createdBy: row.created_by || null, createdByName: row.created_by_name || null, confirmedAt: row.confirmed_at, confirmedBy: row.confirmed_by || null, confirmedByName: row.confirmed_by_name || null, items: items.map((x) => ({ id: x.id, ...fromJson(x.extracted_json, {}), action: x.action, matchMenuItemId: x.match_menu_item_id, confidence: Number(x.confidence), warnings: fromJson(x.warnings_json, []), reviewed: Boolean(x.reviewed_by), reviewedBy: x.reviewed_by, reviewedAt: x.reviewed_at, version: Number(x.version) })) };
}

register.get('/api/menu/source-pdf', manager, async (_req, res) => res.status(404).json({ error: 'source_menu_unavailable', message: 'The supplied source PDF was not included in this deployment.' }));

register.get('/api/menu', cafeUser, async (req, res, next) => {
  try {
    const showInactive = userOf(req).role === 'management' && req.query.includeInactive === 'true';
    const categories = await pool.rows(`SELECT id,name,name_ar,sort_order,active FROM menu_categories ${showInactive ? '' : 'WHERE active=TRUE'} ORDER BY sort_order,name`);
    const items = await pool.rows(`SELECT i.*,c.name AS category_name FROM menu_items i JOIN menu_categories c ON c.id=i.category_id ${showInactive ? '' : 'WHERE i.active=TRUE AND c.active=TRUE'} ORDER BY c.sort_order,c.name,i.name`);
    return res.json({ categories: categories.map((x: any) => ({ id: x.id, name: x.name, nameAr: x.name_ar, sortOrder: Number(x.sort_order), active: Boolean(x.active) })), items: items.map(menuView) });
  } catch (error) { next(error); }
});

register.post('/api/menu/categories', manager, async (req, res, next) => {
  const parsed = categorySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_menu_category' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req); const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'menu.category.create');
      if (duplicate) return { response: duplicate, event: null };
      const id = randomUUID();
      await connection.execute('INSERT INTO menu_categories (id,name,name_ar,sort_order,active) VALUES (?,?,?,?,TRUE)', [id, input.name, input.nameAr || null, input.sortOrder]);
      const response = { category: { id, ...input, active: true } };
      const event = await writeEvent(connection, actor.id, 'menu', id, 'category_created', response.category, ['management', 'cafe_cashier']);
      await writeAudit(connection, actor.id, 'menu.category_created', 'menu_category', id, null, response.category);
      await saveIdempotent(connection, key, actor.id, 'menu.category.create', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event); return res.status(result.event ? 201 : 200).json(result.response);
  } catch (error: any) { if (error?.code === '23505') return res.status(409).json({ error: 'category_name_exists' }); if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message }); return next(error); }
});

register.post('/api/menu/items', manager, async (req, res, next) => {
  const parsed = itemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_menu_item' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req); const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'menu.item.create');
      if (duplicate) return { response: duplicate, event: null };
      const cats = await connection.rows('SELECT id FROM menu_categories WHERE id=? AND active=TRUE LIMIT 1', [input.categoryId]);
      if (!cats[0]) throw Object.assign(new Error('Choose an active category.'), { status: 400, code: 'category_not_found' });
      if (input.active) await requireUniformMenuCurrency(connection, input.currency);
      const id = randomUUID();
      await connection.execute('INSERT INTO menu_items (id,category_id,name,name_ar,description,price_minor,currency,variants_json,addons_json,image_key,active,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)', [id, input.categoryId, input.name, input.nameAr || null, input.description || null, input.priceMinor, input.currency, JSON.stringify(input.variants), JSON.stringify(input.addons), input.imageKey || null, input.active, actor.id, actor.id]);
      const response = { id, ...input, active: input.active, version: 1 };
      const event = await writeEvent(connection, actor.id, 'menu', id, 'item_created', { id, categoryId: input.categoryId, name: input.name }, ['management', 'cafe_cashier']);
      await writeAudit(connection, actor.id, 'menu.item_created', 'menu_item', id, null, { name: input.name, priceMinor: input.priceMinor, currency: input.currency });
      await saveIdempotent(connection, key, actor.id, 'menu.item.create', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event); return res.status(result.event ? 201 : 200).json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message }); return next(error); }
});

register.put('/api/menu/items/:id', manager, async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  const version = req.body?.expectedVersion; const parsed = itemSchema.safeParse(req.body?.item);
  if (!UUID.safeParse(id).success || !Number.isSafeInteger(version) || version < 1 || !parsed.success) return res.status(400).json({ error: 'invalid_menu_item_update' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req); const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'menu.item.update');
      if (duplicate) return { response: duplicate, event: null };
      const rows = await connection.rows('SELECT * FROM menu_items WHERE id=? FOR UPDATE', [id]);
      const before = rows[0];
      if (!before) throw Object.assign(new Error('Menu item was not found.'), { status: 404, code: 'menu_item_not_found' });
      if (Number(before.version) !== version) throw Object.assign(new Error('Menu item changed on another device; refresh before editing.'), { status: 409, code: 'menu_item_version_conflict' });
      const imageKey = input.imageKey === undefined ? before.image_key || null : input.imageKey;
      const cats = await connection.rows('SELECT id FROM menu_categories WHERE id=? AND active=TRUE LIMIT 1', [input.categoryId]);
      if (!cats[0]) throw Object.assign(new Error('Choose an active category.'), { status: 400, code: 'category_not_found' });
      if (input.active) await requireUniformMenuCurrency(connection, input.currency, id);
      await connection.execute('UPDATE menu_items SET category_id=?,name=?,name_ar=?,description=?,price_minor=?,currency=?,variants_json=?,addons_json=?,image_key=?,active=?,updated_by=?,version=version+1 WHERE id=?', [input.categoryId, input.name, input.nameAr || null, input.description || null, input.priceMinor, input.currency, JSON.stringify(input.variants), JSON.stringify(input.addons), imageKey, input.active, actor.id, id]);
      const response = { id, ...input, imageKey, version: version + 1 };
      const event = await writeEvent(connection, actor.id, 'menu', id, 'item_updated', { id, name: input.name, priceMinor: input.priceMinor, currency: input.currency }, ['management', 'cafe_cashier']);
      await writeAudit(connection, actor.id, 'menu.item_updated', 'menu_item', id, { name: before.name, priceMinor: Number(before.price_minor), currency: before.currency, active: Boolean(before.active) }, { name: input.name, priceMinor: input.priceMinor, currency: input.currency, active: input.active });
      await saveIdempotent(connection, key, actor.id, 'menu.item.update', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event); return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message }); return next(error); }
});

register.post('/api/menu/imports', manager, async (req, res, next) => {
  const file = req.file; const currencyCheck = z.string().regex(/^[A-Z]{3}$/).safeParse(req.body?.currency || 'EGP');
  if (!file) return res.status(400).json({ error: 'menu_pdf_required' });
  if (!currencyCheck.success) return res.status(400).json({ error: 'invalid_import_currency' });
  if (!file.plainText && !file.workbook && (file.mimetype !== 'application/pdf' || file.buffer.length < 8 || new TextDecoder().decode(file.buffer.subarray(0, 5)) !== '%PDF-')) return res.status(415).json({ error: 'valid_pdf_required' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req); const sourceSha = createHash('sha256').update(file.buffer).digest('hex');
  try {
    let extracted: Awaited<ReturnType<typeof extractMenuDocument>> | null = null; let parseError: any = null;
    let textCandidates: MenuCandidate[] = [];
    try {
      if (file.workbook) {
        textCandidates = await parseMenuWorkbook(file.buffer, currencyCheck.data);
        extracted = { text: '', pageCount: 1, unreadablePages: [], imageOnly: false, ocrUsed: false, ocrAvailable: false, textExtractor: 'xlsx' };
      } else {
        extracted = await extractMenuDocument(file.buffer, file.plainText, req.body.text);
        textCandidates = parseMenuText(extracted.text, currencyCheck.data);
      }
    } catch (error: any) { parseError = error; }
    const existingRows = await pool.rows("SELECT i.id,i.name,i.name_ar,i.description,i.price_minor,i.currency,i.variants_json,i.addons_json,c.name AS category,c.name_ar AS category_ar FROM menu_items i JOIN menu_categories c ON c.id=i.category_id WHERE i.active=TRUE ORDER BY c.name,i.name LIMIT 1000");
    const existing = existingRows as any[];
    const candidateGroups = new Map<string, number>();
    for (const item of textCandidates) { const norm = normalizedMenuName(item.name); candidateGroups.set(norm, (candidateGroups.get(norm) || 0) + 1); }
    const staged: Staged[] = [];
    const matchedIds = new Set<string>();
    for (const candidate of textCandidates) {
      const normalized = normalizedMenuName(candidate.name);
      const sameName = existing.filter((x) => normalizedMenuName(x.name) === normalized);
      const sameCategory = sameName.filter((x) => normalizedMenuName(x.category) === normalizedMenuName(candidate.category));
      const match = sameCategory.length === 1 ? sameCategory[0] : null;
      const warnings = [...candidate.warnings];
      if (sameName.length > 1) warnings.push('several_existing_items_share_this_name_choose_match_manually');
      else if (sameName.length === 1 && !match) warnings.push('possible_existing_item_in_another_category_check_before_adding');
      if ((candidateGroups.get(normalized) || 0) > 1) warnings.push('duplicate_names_in_source_document_check_prices_and_variants');
      if (match) { warnings.push('possible_existing_menu_item_review_update_or_ignore'); matchedIds.add(String(match.id)); }
      const extractedData = { ...candidate, nameAr: null, categoryAr: null, variants: [], addons: [], warningsAcknowledged: false };
      staged.push({ id: randomUUID(), extracted: extractedData, action: 'review', matchId: match ? String(match.id) : null, confidence: match ? 0.9 : candidate.confidence, warnings: [...new Set(warnings)] });
    }
    for (const item of extracted ? existing : []) {
      if (matchedIds.has(String(item.id))) continue;
      if (textCandidates.some((x) => normalizedMenuName(x.name) === normalizedMenuName(item.name))) continue;
      const data = { name: item.name, nameAr: item.name_ar, category: item.category, categoryAr: item.category_ar, description: item.description, priceMinor: Number(item.price_minor), currency: item.currency, variants: fromJson(item.variants_json, []), addons: fromJson(item.addons_json, []), existingItem: true, warningsAcknowledged: false };
      staged.push({ id: randomUUID(), extracted: data, action: 'review', matchId: String(item.id), confidence: 0, warnings: ['not_seen_in_uploaded_menu_possible_removal_review_optional_deactivation'] });
    }
    const summary = { pageCount: extracted?.pageCount || 0, candidateCount: textCandidates.length, pricedCandidates: textCandidates.filter((x) => x.priceMinor !== null).length, uncertainCandidates: textCandidates.filter((x) => x.warnings.length > 0 || x.priceMinor === null).length, possibleRemovals: staged.filter((x) => x.warnings.includes('not_seen_in_uploaded_menu_possible_removal_review_optional_deactivation')).length, unreadablePages: extracted?.unreadablePages || [], imageOnly: Boolean(extracted?.imageOnly), ocrUsed: Boolean(extracted?.ocrUsed), ocrAvailable: Boolean(extracted?.ocrAvailable), textExtractor: extracted?.textExtractor || null, parser: 'text-extraction-conservative-v1', parseError: parseError ? 'PDF could not be safely parsed' : null };
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'menu.import.create');
      if (duplicate) return { response: duplicate, event: null };
      const importId = randomUUID(); const filename = fileLabel(file.originalname);
      const status = parseError || textCandidates.length === 0 ? 'failed' : 'draft';
      await connection.execute('INSERT INTO menu_imports (id,filename,source_sha256,status,extracted_count,summary_json,version,created_by) VALUES (?,?,?,?,?,?,1,?)', [importId, filename, sourceSha, status, textCandidates.length, JSON.stringify(summary), actor.id]);
      for (const row of staged) await connection.execute('INSERT INTO menu_import_items (id,import_id,extracted_json,action,match_menu_item_id,confidence,warnings_json,version) VALUES (?,?,?,\'review\',?,?,?,1)', [row.id, importId, JSON.stringify(row.extracted), row.matchId, row.confidence, JSON.stringify(row.warnings)]);
      const response = { import: { id: importId, filename, sourceSha256: sourceSha, status, extractedCount: textCandidates.length, summary, version: 1, items: staged.map((x) => ({ id: x.id, ...x.extracted, action: x.action, matchMenuItemId: x.matchId, confidence: x.confidence, warnings: x.warnings, reviewed: false, version: 1 })) } };
      const event = status === 'failed' ? null : await writeEvent(connection, actor.id, 'menu_import', importId, 'draft_created', { id: importId, candidateCount: textCandidates.length, possibleRemovals: summary.possibleRemovals }, ['management']);
      await writeAudit(connection, actor.id, status === 'failed' ? 'menu.import_failed' : 'menu.import_draft_created', 'menu_import', importId, null, summary);
      await saveIdempotent(connection, key, actor.id, 'menu.import.create', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event);
    if (result.response.import.status === 'failed') {
      const summary = result.response.import.summary as any;
      const message = summary?.imageOnly
        ? 'This PDF is a scan with no text layer, so no item names or prices can be read. Upload a text-based PDF, or paste the menu text instead.'
        : 'No menu items could be read from this file. Check that it is a menu with prices, or paste the menu text instead.';
      return res.status(422).json({ error: summary?.imageOnly ? 'menu_pdf_no_text_layer' : 'menu_pdf_unparseable', message, import: result.response.import });
    }
    return res.status(201).json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message }); return next(error); }
});

register.get('/api/menu/imports', manager, async (_req, res, next) => {
  try {
    const rows = await pool.rows('SELECT i.id,i.filename,i.source_sha256,i.status,i.extracted_count,i.summary_json,i.version,i.created_at,i.created_by,creator.display_name AS created_by_name,i.confirmed_at,i.confirmed_by,confirmer.display_name AS confirmed_by_name FROM menu_imports i JOIN app_users creator ON creator.id=i.created_by LEFT JOIN app_users confirmer ON confirmer.id=i.confirmed_by ORDER BY i.created_at DESC LIMIT 100');
    return res.json({ imports: rows.map((x: any) => ({ id: x.id, filename: x.filename, sourceSha256: x.source_sha256, status: x.status, extractedCount: Number(x.extracted_count), summary: fromJson(x.summary_json, {}), version: Number(x.version), createdAt: x.created_at, createdBy: x.created_by, createdByName: x.created_by_name, confirmedAt: x.confirmed_at, confirmedBy: x.confirmed_by, confirmedByName: x.confirmed_by_name })) });
  } catch (error) { next(error); }
});

register.get('/api/menu/imports/:id', manager, async (req, res, next) => {
  const id = typeof req.params.id === 'string' ? req.params.id : '';
  if (!UUID.safeParse(id).success) return res.status(400).json({ error: 'invalid_import_id' });
  try {
    const imports = await pool.rows('SELECT i.*,creator.display_name AS created_by_name,confirmer.display_name AS confirmed_by_name FROM menu_imports i JOIN app_users creator ON creator.id=i.created_by LEFT JOIN app_users confirmer ON confirmer.id=i.confirmed_by WHERE i.id=? LIMIT 1', [id]);
    if (!imports[0]) return res.status(404).json({ error: 'import_not_found' });
    const items = await pool.rows('SELECT * FROM menu_import_items WHERE import_id=? ORDER BY id LIMIT 2500', [id]);
    return res.json({ import: importPayload(imports[0], items) });
  } catch (error) { next(error); }
});

register.patch('/api/menu/imports/:id/items/:itemId', manager, async (req, res, next) => {
  const importId = typeof req.params.id === 'string' ? req.params.id : ''; const itemId = typeof req.params.itemId === 'string' ? req.params.itemId : '';
  const parsed = reviewItemSchema.safeParse(req.body);
  if (!UUID.safeParse(importId).success || !UUID.safeParse(itemId).success || !parsed.success) return res.status(400).json({ error: 'invalid_import_review' });
  const actor = userOf(req); const input = parsed.data;
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const imports = await connection.rows('SELECT * FROM menu_imports WHERE id=? FOR UPDATE', [importId]);
      const importRow = imports[0];
      if (!importRow || importRow.status !== 'draft') throw Object.assign(new Error('Only a draft import can be reviewed.'), { status: 409, code: 'import_not_editable' });
      const rows = await connection.rows('SELECT * FROM menu_import_items WHERE id=? AND import_id=? FOR UPDATE', [itemId, importId]);
      const row = rows[0];
      if (!row) throw Object.assign(new Error('Import row was not found.'), { status: 404, code: 'import_item_not_found' });
      if (Number(row.version) !== input.expectedVersion) throw Object.assign(new Error('This review changed on another device; reload it before editing.'), { status: 409, code: 'import_item_version_conflict' });
      const current = fromJson<any>(row.extracted_json, {}); const warnings = fromJson<string[]>(row.warnings_json, []);
      if (warnings.length && !input.acknowledgeWarnings) throw Object.assign(new Error('Acknowledge or resolve the flagged parser/matching warnings before saving this review.'), { status: 400, code: 'warnings_acknowledgement_required' });
      const extracted = { ...current };
      for (const field of ['name','nameAr','category','categoryAr','description','priceMinor','currency','variants','addons'] as const) if (input[field] !== undefined) extracted[field] = input[field];
      extracted.warningsAcknowledged = !warnings.length || input.acknowledgeWarnings;
      const matchId = input.matchMenuItemId === undefined ? row.match_menu_item_id : input.matchMenuItemId;
      if (['update','deactivate'].includes(input.action) && !matchId) throw Object.assign(new Error('Select the existing menu item that this action affects.'), { status: 400, code: 'menu_match_required' });
      if (input.action === 'add' && matchId) throw Object.assign(new Error('New menu items cannot overwrite an existing ID.'), { status: 400, code: 'menu_add_match_invalid' });
      if (matchId) { const found = await connection.rows('SELECT id FROM menu_items WHERE id=? LIMIT 1', [matchId]); if (!found[0]) throw Object.assign(new Error('The selected existing menu item no longer exists.'), { status: 409, code: 'menu_match_missing' }); }
      if (['add','update'].includes(input.action)) {
        if (typeof extracted.name !== 'string' || !extracted.name.trim() || typeof extracted.category !== 'string' || !extracted.category.trim() || !Number.isSafeInteger(extracted.priceMinor) || extracted.priceMinor < 0 || typeof extracted.currency !== 'string' || !/^[A-Z]{3}$/.test(extracted.currency)) throw Object.assign(new Error('Add/update rows require a reviewed name, category, explicit currency and whole-minor-unit price.'), { status: 400, code: 'menu_item_fields_required' });
      }
      await connection.execute('UPDATE menu_import_items SET extracted_json=?,action=?,match_menu_item_id=?,reviewed_by=?,reviewed_at=now(),version=version+1 WHERE id=?', [JSON.stringify(extracted), input.action, matchId || null, actor.id, itemId]);
      await connection.execute('UPDATE menu_imports SET version=version+1 WHERE id=?', [importId]);
      await writeAudit(connection, actor.id, 'menu.import_item_reviewed', 'menu_import_item', itemId, { action: row.action, matchMenuItemId: row.match_menu_item_id }, { action: input.action, matchMenuItemId: matchId, name: extracted.name, priceMinor: extracted.priceMinor });
      return { id: itemId, action: input.action, matchMenuItemId: matchId, extracted, reviewed: true, version: Number(row.version) + 1 };
    });
    return res.json({ item: result });
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message }); return next(error); }
});

register.post('/api/menu/imports/:id/confirm', manager, async (req, res, next) => {
  const importId = typeof req.params.id === 'string' ? req.params.id : '';
  const body = z.object({ expectedVersion: z.number().int().min(1), confirmDeactivations: z.boolean().default(false) }).strict().safeParse(req.body);
  if (!UUID.safeParse(importId).success || !body.success) return res.status(400).json({ error: 'invalid_import_confirmation' });
  let key: string;
  try { key = requiredIdempotencyKey(req); } catch (error: any) { return res.status(error.status || 400).json({ error: error.code || 'idempotency_key_required' }); }
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const duplicate = await findIdempotent<any>(connection, key, actor.id, 'menu.import.confirm');
      if (duplicate) return { response: duplicate, event: null };
      const imports = await connection.rows('SELECT * FROM menu_imports WHERE id=? FOR UPDATE', [importId]);
      const importRow = imports[0];
      if (!importRow || importRow.status !== 'draft') throw Object.assign(new Error('Import is no longer a draft.'), { status: 409, code: 'import_not_draft' });
      if (Number(importRow.version) !== body.data.expectedVersion) throw Object.assign(new Error('The review changed on another device; reload before applying.'), { status: 409, code: 'import_version_conflict' });
      const rows = await connection.rows('SELECT * FROM menu_import_items WHERE import_id=? ORDER BY id FOR UPDATE', [importId]);
      const items = rows as any[];
      if (!items.length) throw Object.assign(new Error('This import contains no reviewable menu entries.'), { status: 409, code: 'empty_import' });
      const incomplete = items.filter((x) => x.action === 'review' || !x.reviewed_by);
      if (incomplete.length) throw Object.assign(new Error(`${incomplete.length} row(s) still need an explicit review decision.`), { status: 409, code: 'review_incomplete' });
      const acknowledged = items.filter((x) => fromJson<any>(x.extracted_json, {}).warningsAcknowledged !== true && fromJson<string[]>(x.warnings_json, []).length > 0);
      if (acknowledged.length) throw Object.assign(new Error(`${acknowledged.length} row(s) still have unacknowledged parser or matching warnings.`), { status: 409, code: 'warnings_unacknowledged' });
      const deactivations = items.filter((x) => x.action === 'deactivate');
      if (deactivations.length && !body.data.confirmDeactivations) throw Object.assign(new Error('Explicitly confirm the listed menu deactivations before applying this import.'), { status: 409, code: 'deactivation_confirmation_required' });
      const counts = { added: 0, updated: 0, deactivated: 0, ignored: 0 };
      for (const row of items) {
        const data = fromJson<any>(row.extracted_json, {});
        if (row.action === 'ignore') { counts.ignored++; continue; }
        if (row.action === 'deactivate') {
          const beforeRows = await connection.rows('SELECT id,name,active FROM menu_items WHERE id=? FOR UPDATE', [row.match_menu_item_id]);
          const before = beforeRows[0]; if (!before) throw Object.assign(new Error('A menu item selected for deactivation was removed.'), { status: 409, code: 'menu_match_missing' });
          await connection.execute('UPDATE menu_items SET active=FALSE,updated_by=?,version=version+1 WHERE id=?', [actor.id, row.match_menu_item_id]);
          await writeAudit(connection, actor.id, 'menu.item_deactivated_from_import', 'menu_item', String(row.match_menu_item_id), { active: Boolean(before.active) }, { active: false, importId });
          counts.deactivated++; continue;
        }
        if (!['add','update'].includes(row.action) || !data.name || !data.category || !Number.isSafeInteger(data.priceMinor) || !/^[A-Z]{3}$/.test(data.currency || '')) throw Object.assign(new Error('Every add/update row needs complete reviewed fields before it can be applied.'), { status: 409, code: 'menu_item_fields_required' });
        const categoryId = await categoryIdFor(connection, data.category.trim(), data.categoryAr || null, actor.id);
        const variants = optionsSchema.parse(data.variants || []); const addons = optionsSchema.parse(data.addons || []);
        if (row.action === 'add') {
          if (row.match_menu_item_id) throw Object.assign(new Error('A new row cannot overwrite an existing item ID.'), { status: 409, code: 'menu_add_match_invalid' });
          const id = randomUUID();
          await connection.execute('INSERT INTO menu_items (id,category_id,name,name_ar,description,price_minor,currency,variants_json,addons_json,active,created_by,updated_by,version) VALUES (?,?,?,?,?,?,?,?,?,TRUE,?,?,1)', [id, categoryId, data.name.trim(), data.nameAr || null, data.description || null, data.priceMinor, data.currency, JSON.stringify(variants), JSON.stringify(addons), actor.id, actor.id]);
          counts.added++;
        } else {
          const beforeRows = await connection.rows('SELECT id,name,price_minor,currency,active FROM menu_items WHERE id=? FOR UPDATE', [row.match_menu_item_id]);
          const before = beforeRows[0]; if (!before) throw Object.assign(new Error('A menu item selected for update was removed.'), { status: 409, code: 'menu_match_missing' });
          await connection.execute('UPDATE menu_items SET category_id=?,name=?,name_ar=?,description=?,price_minor=?,currency=?,variants_json=?,addons_json=?,active=TRUE,updated_by=?,version=version+1 WHERE id=?', [categoryId, data.name.trim(), data.nameAr || null, data.description || null, data.priceMinor, data.currency, JSON.stringify(variants), JSON.stringify(addons), actor.id, row.match_menu_item_id]);
          await writeAudit(connection, actor.id, 'menu.item_updated_from_import', 'menu_item', String(row.match_menu_item_id), { name: before.name, priceMinor: Number(before.price_minor), currency: before.currency }, { name: data.name, priceMinor: data.priceMinor, currency: data.currency, importId });
          counts.updated++;
        }
      }
      const currencyRows = await connection.rows('SELECT DISTINCT currency FROM menu_items WHERE active=TRUE');
      if (currencyRows.length > 1) throw Object.assign(new Error('The reviewed import would leave active Café menu items in multiple currencies. Resolve every currency mismatch before applying.'), { status: 409, code: 'menu_currency_mismatch' });
      const summary = { ...fromJson<any>(importRow.summary_json, {}), ...counts, appliedAt: new Date().toISOString(), appliedBy: actor.id };
      await connection.execute("UPDATE menu_imports SET status='applied',confirmed_by=?,confirmed_at=now(),summary_json=?,version=version+1 WHERE id=?", [actor.id, JSON.stringify(summary), importId]);
      const event = await writeEvent(connection, actor.id, 'menu', importId, 'import_applied', { importId, ...counts }, ['management','cafe_cashier']);
      await writeAudit(connection, actor.id, 'menu.import_applied', 'menu_import', importId, { status: 'draft' }, { status: 'applied', ...counts });
      const response = { importId, status: 'applied', summary, eventSeq: event?.seq };
      await saveIdempotent(connection, key, actor.id, 'menu.import.confirm', response);
      return { response, event };
    });
    if (result.event) publishCommittedEvent(result.event); return res.json(result.response);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message }); return next(error); }
});

register.post('/api/menu/imports/:id/cancel', manager, async (req, res, next) => {
  const importId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!UUID.safeParse(importId).success) return res.status(400).json({ error: 'invalid_import_id' });
  const actor = userOf(req);
  try {
    const result = await withTransaction(async (connection) => {
      await lockAppState(connection);
      const rows = await connection.rows('SELECT status FROM menu_imports WHERE id=? FOR UPDATE', [importId]);
      if (!rows[0]) throw Object.assign(new Error('Import was not found.'), { status: 404, code: 'import_not_found' });
      if (rows[0].status !== 'draft') throw Object.assign(new Error('Only a draft import can be cancelled.'), { status: 409, code: 'import_not_draft' });
      await connection.execute("UPDATE menu_imports SET status='cancelled',version=version+1 WHERE id=?", [importId]);
      await writeAudit(connection, actor.id, 'menu.import_cancelled', 'menu_import', importId, { status: 'draft' }, { status: 'cancelled' });
      return { id: importId, status: 'cancelled' };
    });
    return res.json(result);
  } catch (error: any) { if (error?.status) return res.status(error.status).json({ error: error.code, message: error.message }); return next(error); }
});
