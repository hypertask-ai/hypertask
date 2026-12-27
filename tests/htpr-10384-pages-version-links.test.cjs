const assert = require('node:assert/strict');
const test = require('node:test');
const { load } = require('./task-route-loader.cjs');
const { equal: eq, deepEqual: deep, ok, rejects, fail } = assert;
const LOCK = 'SELECT id FROM "Page" WHERE id = ? FOR UPDATE';
const loadService = (prisma) => load('src/utils/controllers/pages/pageService.ts', {
  '@/lib/prisma': { default: prisma }, '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: () => ({}) },
  '@/utils/controllers/turbopuffer/turbopufferHelper': { convertToPlain: (html) => html.replace(/<[^>]*>/g, ''), upsertPageToTurbopuffer: async () => {}, deletePageFromTurbopuffer: async () => {} },
  '@/utils/helperFunctions/markdownToHtml': { markdownToHtml: (v) => `<p>${v}</p>` }, '@/utils/helperFunctions/sanitizeRichHtml': { sanitizeRichHtml: (v) => v },
  './htmlCanvas': { decodeHtmlCanvas: () => null, extractCanvasText: (v) => v, wrapHtmlCanvas: (v) => v },
});
const pageRoute = (service, prisma) => load('src/app/api/pages/[publicId]/route.ts', {
  '@/lib/auth/currentUser': { loadCurrentUser: async () => ({ userId: 7 }) }, '@/lib/api/rateLimit': { checkRestRateLimit: async () => null },
  '@/lib/prisma': { default: prisma }, '@/utils/controllers/pages/standalonePagesEnabled': { standalonePagesEnabled: async () => true },
  '@/utils/controllers/pages/pageService': service, 'next/headers': { cookies: async () => ({ get: () => ({ value: 'synthetic' }) }) },
  '@/utils/edgeHelpers': { isValidUser: () => ({ isValid: true, user: { id: 7 } }) },
});
const patch = (route, publicId, body) => route.PATCH({ headers: new Headers(), json: async () => body }, { params: Promise.resolve({ publicId }) });
test('PATCH title and content with stale if_version leaves title untouched and snapshots old title on success', async () => {
  const current = { id: 1, publicId: 'page-1', title: 'Old title', contentHtml: '<p>old</p>', contentText: 'old', version: 2, archived: false, projectId: 20 };
  const locks = [], snapshots = [], standaloneWrites = [];
  const tx = {
    $queryRaw: async (strings, ...values) => { locks.push({ sql: strings.join('?'), values }); return [{ id: 1 }]; },
    page: { findUnique: async () => ({ ...current }),
      updateManyAndReturn: async ({ where, data }) => {
        if (where.version !== undefined && where.version !== current.version) return [];
        for (const key of ['title', 'contentHtml', 'contentText']) if (data[key] !== undefined) current[key] = data[key];
        if (data.version?.increment) current.version += data.version.increment;
        current.updatedAt = data.updatedAt; return [{ ...current }]; },
      update: async () => fail('standalone page update must not run'), },
    docVersion: { create: async ({ data }) => { snapshots.push(data); return data; } },
  };
  const prisma = { page: { update: async () => { standaloneWrites.push(true); fail('standalone title update must not run'); } }, $transaction: async (cb) => cb(tx) };
  const service = { ...loadService(prisma), getPage: async () => ({ ...current }) };
  const route = pageRoute(service, prisma);
  const stale = await patch(route, 'page-1', { title: 'New title', content: '<p>new</p>', content_type: 'html', if_version: 1 });
  eq(stale.status, 409); deep(await stale.json(), { error: 'version_conflict', current_version: 2, current_html: '<p>old</p>' });
  eq(current.title, 'Old title'); eq(current.version, 2); eq(snapshots.length, 0); eq(standaloneWrites.length, 0);
  deep(locks[0], { sql: LOCK, values: [1] });
  const saved = await patch(route, 'page-1', { title: 'New title', content: '<p>new</p>', content_type: 'html', if_version: 2 });
  eq(saved.status, 200); eq(current.title, 'New title'); eq(current.contentHtml, '<p>new</p>'); eq(current.version, 3);
  eq(snapshots.length, 1); eq(snapshots[0].title, 'Old title'); eq(snapshots[0].version, 2);
});
test('restorePageVersion locks the page row without teamScope and snapshots the live state', async () => {
  const current = { id: 2, publicId: 'page-2', title: 'Fresh title', contentHtml: '<p>fresh</p>', contentText: 'fresh', version: 3, archived: false };
  const locks = [], snapshots = [];
  const tx = {
    $queryRaw: async (strings, ...values) => { locks.push({ sql: strings.join('?'), values }); return [{ id: 2 }]; },
    page: { findUnique: async () => ({ ...current }),
      update: async ({ data }) => {
        for (const key of ['title', 'contentHtml', 'contentText']) if (data[key] !== undefined) current[key] = data[key]; if (data.version?.increment) current.version += data.version.increment; return { ...current }; }, },
    docVersion: {
      findFirst: async ({ where }) => where.id === 9 && where.entityId === 2 ? { id: 9, version: 1, title: 'Old title', contentHtml: '<p>old</p>', contentText: 'old' } : null,
      create: async ({ data }) => { snapshots.push(data); return data; }, },
  };
  const { restorePageVersion } = loadService({ $transaction: async (cb) => cb(tx) });
  const restored = await restorePageVersion({ pageId: 2, versionId: 9, userId: 7 });
  deep(locks[0], { sql: LOCK, values: [2] }); eq(snapshots.length, 1); eq(snapshots[0].title, 'Fresh title'); eq(snapshots[0].version, 3);
  eq(restored.title, 'Old title'); eq(restored.version, 4);
});
test('updatePage, restorePageVersion and PATCH reject archived pages without writing', async () => {
  const current = { id: 3, publicId: 'page-3', title: 'Archived title', contentHtml: '<p>archived</p>', contentText: 'archived', version: 4, archived: true, projectId: 20 };
  const snapshots = [], writes = [];
  const tx = {
    $queryRaw: async () => [{ id: 3 }],
    page: { findUnique: async () => ({ ...current }),
      updateManyAndReturn: async () => { writes.push('updateManyAndReturn'); return [{ ...current }]; },
      update: async () => { writes.push('update'); return { ...current }; }, },
    docVersion: {
      findFirst: async () => ({ id: 9, version: 1, title: 'Old', contentHtml: '<p>old</p>', contentText: 'old' }),
      create: async ({ data }) => { snapshots.push(data); return data; }, },
  };
  const prisma = { $transaction: async (cb) => cb(tx) };
  const service = loadService(prisma);
  const archived = (error) => error instanceof service.PageArchivedError && /archived/.test(error.message);
  await rejects(service.updatePage({ id: 3, title: 'Changed', userId: 7 }), archived);
  await rejects(service.restorePageVersion({ pageId: 3, versionId: 9, userId: 7 }), archived);
  eq(snapshots.length, 0); deep(writes, []);
  const response = await patch(pageRoute({ ...service, getPage: async () => ({ ...current }) }, prisma), 'page-3', { title: 'Changed' });
  eq(response.status, 409); deep(await response.json(), { error: 'page_archived' });
  eq(snapshots.length, 0); deep(writes, []);
});
test('archivePage increments version so each DocVersion number stays unique', async () => {
  const current = { id: 4, publicId: 'page-4', title: 'Archive me', contentHtml: '<p>body</p>', contentText: 'body', version: 6, archived: false };
  const snapshots = [];
  const tx = {
    $queryRaw: async () => [{ id: 4 }],
    page: { findUnique: async () => ({ ...current }),
      update: async ({ data }) => { current.archived = data.archived; if (data.version?.increment) current.version += data.version.increment; return { ...current }; }, },
    docVersion: { create: async ({ data }) => { snapshots.push(data); return data; } },
  };
  const { archivePage } = loadService({ $transaction: async (cb) => cb(tx) });
  const archived = await archivePage({ id: 4, userId: 7 });
  eq(archived.archived, true); eq(archived.version, 7); eq(snapshots.length, 1); eq(snapshots[0].version, 6);
  await archivePage({ id: 4, userId: 7 }); eq(snapshots.length, 1);
});
test('DELETE links rotates Page.taskId to the earliest active link or null when unlinking the primary task', async () => {
  const page = { id: 20, publicId: 'page', taskId: 10, projectId: 1 }, locks = [];
  const links = [
    { id: 2, pageId: 20, taskId: 11, createdAt: new Date(1), removedAt: null }, { id: 1, pageId: 20, taskId: 10, createdAt: new Date(0), removedAt: null },
    { id: 3, pageId: 20, taskId: 12, createdAt: new Date(2), removedAt: null }];
  const tasks = new Map([[10, { status: 'Normal' }], [11, { status: 'Normal' }], [12, { status: 'Normal' }]]);
  const tx = {
    $queryRaw: async (strings, ...values) => { locks.push({ sql: strings.join('?'), values }); return [{ id: 20 }]; }, page: { findFirst: async ({ where }) => where.publicId === page.publicId ? { id: page.id, taskId: page.taskId, project: { teamId: 'team' } } : null,
      update: async ({ where, data }) => { if (where.id === page.id) page.taskId = data.taskId; return { ...page }; }, },
    pageTaskLink: { updateMany: async ({ where, data }) => {
        let count = 0; for (const link of links) {
          if (link.pageId !== where.pageId || (where.taskId !== undefined && link.taskId !== where.taskId) || (where.removedAt === null && link.removedAt !== null)) continue;
          link.removedAt = data.removedAt; count++; }
        return { count }; },
      findFirst: async ({ where }) => {
        const active = links.filter((link) => link.pageId === where.pageId && link.removedAt === null && tasks.get(link.taskId)?.status !== 'Deleted').sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
        return active[0] ? { taskId: active[0].taskId } : null; }, },
  };
  const route = load('src/app/api/pages/[publicId]/links/route.ts', {
    '@/lib/auth/currentUser': { loadCurrentUser: async () => ({ userId: 7 }) }, '@/lib/api/rateLimit': { checkRestRateLimit: async () => null },
    '@/lib/prisma': { default: { $transaction: async (cb) => cb(tx) } }, '@/utils/controllers/projects/getAllIncludes': { taskWriteAccessWhere: () => ({}) },
    'next/headers': { cookies: async () => ({ get: () => ({ value: 'synthetic' }) }) }, '@/utils/edgeHelpers': { isValidUser: () => ({ isValid: true, user: { id: 7 } }) },
  });
  const unlink = (taskId) => route.DELETE({ headers: new Headers(), json: async () => ({ task_id: taskId }) }, { params: Promise.resolve({ publicId: page.publicId }) });
  eq((await unlink(10)).status, 200); eq(page.taskId, 11); ok(links.find((link) => link.taskId === 10).removedAt instanceof Date);
  deep(locks[0], { sql: 'SELECT "id" FROM "Page" WHERE "publicId" = ? FOR UPDATE', values: ['page'] });
  eq((await unlink(11)).status, 200); eq(page.taskId, 12);
  eq((await unlink(12)).status, 200); eq(page.taskId, null);
});
