const assert = require('node:assert/strict');
const test = require('node:test');
const { load } = require('./task-route-loader.cjs');

function loadPageService(prisma) {
  return load('src/utils/controllers/pages/pageService.ts', {
    '@/lib/prisma': { default: prisma },
    '@/utils/controllers/projects/getAllIncludes': { getProjectWhere: () => ({}) },
    '@/utils/controllers/turbopuffer/turbopufferHelper': {
      convertToPlain: (html) => html.replace(/<[^>]*>/g, ''),
      upsertPageToTurbopuffer: async () => {},
      deletePageFromTurbopuffer: async () => {},
    },
    '@/utils/helperFunctions/markdownToHtml': { markdownToHtml: (value) => `<p>${value}</p>` },
    '@/utils/helperFunctions/sanitizeRichHtml': { sanitizeRichHtml: (value) => value },
    './htmlCanvas': {
      decodeHtmlCanvas: () => null,
      extractCanvasText: (value) => value,
      wrapHtmlCanvas: (value) => value,
    },
  });
}

function pageRoute(service, prisma) {
  return load('src/app/api/pages/[publicId]/route.ts', {
    '@/lib/auth/currentUser': { loadCurrentUser: async () => ({ userId: 7 }) },
    '@/lib/api/rateLimit': { checkRestRateLimit: async () => null },
    '@/lib/prisma': { default: prisma },
    '@/utils/controllers/pages/standalonePagesEnabled': { standalonePagesEnabled: async () => true },
    '@/utils/controllers/pages/pageService': service,
    'next/headers': { cookies: async () => ({ get: () => ({ value: 'synthetic' }) }) },
    '@/utils/edgeHelpers': { isValidUser: () => ({ isValid: true, user: { id: 7 } }) },
  });
}

test('PATCH title and content with stale if_version leaves title untouched and snapshots old title on success', async () => {
  const current = {
    id: 1,
    publicId: 'page-1',
    title: 'Old title',
    contentHtml: '<p>old</p>',
    contentText: 'old',
    version: 2,
    archived: false,
    projectId: 20,
  };
  const locks = [];
  const snapshots = [];
  const standaloneWrites = [];
  const tx = {
    $queryRaw: async (strings, ...values) => {
      locks.push({ sql: strings.join('?'), values });
      return [{ id: 1 }];
    },
    page: {
      findUnique: async () => ({ ...current }),
      updateMany: async ({ where, data }) => {
        if (where.version !== undefined && where.version !== current.version) return { count: 0 };
        if (data.title !== undefined) current.title = data.title;
        if (data.contentHtml !== undefined) current.contentHtml = data.contentHtml;
        if (data.contentText !== undefined) current.contentText = data.contentText;
        if (data.version?.increment) current.version += data.version.increment;
        current.updatedAt = data.updatedAt;
        return { count: 1 };
      },
      update: async () => assert.fail('standalone page update must not run'),
    },
    docVersion: {
      create: async ({ data }) => {
        snapshots.push(data);
        return data;
      },
    },
  };
  const prisma = {
    page: {
      update: async () => {
        standaloneWrites.push(true);
        assert.fail('standalone title update must not run');
      },
    },
    $transaction: async (callback) => callback(tx),
  };
  const service = { ...loadPageService(prisma), getPage: async () => ({ ...current }) };
  const route = pageRoute(service, prisma);
  const call = (body) => route.PATCH(
    { headers: new Headers(), json: async () => body },
    { params: Promise.resolve({ publicId: 'page-1' }) }
  );

  const stale = await call({ title: 'New title', content: '<p>new</p>', content_type: 'html', if_version: 1 });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), {
    error: 'version_conflict',
    current_version: 2,
    current_html: '<p>old</p>',
  });
  assert.equal(current.title, 'Old title');
  assert.equal(current.version, 2);
  assert.equal(snapshots.length, 0);
  assert.equal(standaloneWrites.length, 0);
  assert.deepEqual(locks[0], {
    sql: 'SELECT id FROM "Page" WHERE id = ? FOR UPDATE',
    values: [1],
  });

  const saved = await call({ title: 'New title', content: '<p>new</p>', content_type: 'html', if_version: 2 });
  assert.equal(saved.status, 200);
  assert.equal(current.title, 'New title');
  assert.equal(current.contentHtml, '<p>new</p>');
  assert.equal(current.version, 3);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].title, 'Old title');
  assert.equal(snapshots[0].version, 2);
});

test('restorePageVersion locks the page row without teamScope and snapshots the live state', async () => {
  const current = {
    id: 2,
    publicId: 'page-2',
    title: 'Fresh title',
    contentHtml: '<p>fresh</p>',
    contentText: 'fresh',
    version: 3,
    archived: false,
  };
  const locks = [];
  const snapshots = [];
  const tx = {
    $queryRaw: async (strings, ...values) => {
      locks.push({ sql: strings.join('?'), values });
      return [{ id: 2 }];
    },
    page: {
      findUnique: async () => ({ ...current }),
      update: async ({ data }) => {
        if (data.title !== undefined) current.title = data.title;
        if (data.contentHtml !== undefined) current.contentHtml = data.contentHtml;
        if (data.contentText !== undefined) current.contentText = data.contentText;
        if (data.version?.increment) current.version += data.version.increment;
        return { ...current };
      },
    },
    docVersion: {
      findFirst: async ({ where }) => where.id === 9 && where.entityId === 2
        ? { id: 9, version: 1, title: 'Old title', contentHtml: '<p>old</p>', contentText: 'old' }
        : null,
      create: async ({ data }) => {
        snapshots.push(data);
        return data;
      },
    },
  };
  const prisma = { $transaction: async (callback) => callback(tx) };
  const { restorePageVersion } = loadPageService(prisma);

  const restored = await restorePageVersion({ pageId: 2, versionId: 9, userId: 7 });
  assert.deepEqual(locks[0], {
    sql: 'SELECT id FROM "Page" WHERE id = ? FOR UPDATE',
    values: [2],
  });
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].title, 'Fresh title');
  assert.equal(snapshots[0].version, 3);
  assert.equal(restored.title, 'Old title');
  assert.equal(restored.version, 4);
});

test('updatePage, restorePageVersion and PATCH reject archived pages without writing', async () => {
  const current = {
    id: 3,
    publicId: 'page-3',
    title: 'Archived title',
    contentHtml: '<p>archived</p>',
    contentText: 'archived',
    version: 4,
    archived: true,
    projectId: 20,
  };
  const snapshots = [];
  const writes = [];
  const tx = {
    $queryRaw: async () => [{ id: 3 }],
    page: {
      findUnique: async () => ({ ...current }),
      updateMany: async () => {
        writes.push('updateMany');
        return { count: 1 };
      },
      update: async () => {
        writes.push('update');
        return { ...current };
      },
    },
    docVersion: {
      findFirst: async () => ({ id: 9, version: 1, title: 'Old', contentHtml: '<p>old</p>', contentText: 'old' }),
      create: async ({ data }) => {
        snapshots.push(data);
        return data;
      },
    },
  };
  const prisma = { $transaction: async (callback) => callback(tx) };
  const service = loadPageService(prisma);

  await assert.rejects(
    service.updatePage({ id: 3, title: 'Changed', userId: 7 }),
    (error) => error instanceof service.PageArchivedError && /archived/.test(error.message)
  );
  await assert.rejects(
    service.restorePageVersion({ pageId: 3, versionId: 9, userId: 7 }),
    (error) => error instanceof service.PageArchivedError && /archived/.test(error.message)
  );
  assert.equal(snapshots.length, 0);
  assert.deepEqual(writes, []);

  const route = pageRoute({ ...service, getPage: async () => ({ ...current }) }, prisma);
  const response = await route.PATCH(
    { headers: new Headers(), json: async () => ({ title: 'Changed' }) },
    { params: Promise.resolve({ publicId: 'page-3' }) }
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: 'page_archived' });
  assert.equal(snapshots.length, 0);
  assert.deepEqual(writes, []);
});

test('archivePage increments version so each DocVersion number stays unique', async () => {
  const current = {
    id: 4,
    publicId: 'page-4',
    title: 'Archive me',
    contentHtml: '<p>body</p>',
    contentText: 'body',
    version: 6,
    archived: false,
  };
  const snapshots = [];
  const tx = {
    $queryRaw: async () => [{ id: 4 }],
    page: {
      findUnique: async () => ({ ...current }),
      update: async ({ data }) => {
        current.archived = data.archived;
        if (data.version?.increment) current.version += data.version.increment;
        return { ...current };
      },
    },
    docVersion: {
      create: async ({ data }) => {
        snapshots.push(data);
        return data;
      },
    },
  };
  const prisma = { $transaction: async (callback) => callback(tx) };
  const { archivePage } = loadPageService(prisma);

  const archived = await archivePage({ id: 4, userId: 7 });
  assert.equal(archived.archived, true);
  assert.equal(archived.version, 7);
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].version, 6);

  await archivePage({ id: 4, userId: 7 });
  assert.equal(snapshots.length, 1);
});

test('DELETE links rotates Page.taskId to the earliest active link or null when unlinking the primary task', async () => {
  async function setup() {
    const page = { id: 20, publicId: 'page', taskId: 10, projectId: 1 };
    const links = [
      { id: 2, pageId: 20, taskId: 11, createdAt: new Date(1), removedAt: null },
      { id: 1, pageId: 20, taskId: 10, createdAt: new Date(0), removedAt: null },
      { id: 3, pageId: 20, taskId: 12, createdAt: new Date(2), removedAt: null },
    ];
    const tasks = new Map([[10, { id: 10, status: 'Normal' }], [11, { id: 11, status: 'Normal' }], [12, { id: 12, status: 'Normal' }]]);
    const locks = [];
    const tx = {
      $queryRaw: async (strings, ...values) => {
        locks.push({ sql: strings.join('?'), values });
        return [{ id: 20 }];
      },
      page: {
        findFirst: async ({ where }) => where.publicId === page.publicId
          ? { id: page.id, taskId: page.taskId, project: { teamId: 'team' } }
          : null,
        update: async ({ where, data }) => {
          if (where.id === page.id) page.taskId = data.taskId;
          return { ...page };
        },
      },
      pageTaskLink: {
        updateMany: async ({ where, data }) => {
          let count = 0;
          for (const link of links) {
            if (link.pageId !== where.pageId) continue;
            if (where.taskId !== undefined && link.taskId !== where.taskId) continue;
            if (where.removedAt === null && link.removedAt !== null) continue;
            link.removedAt = data.removedAt;
            count++;
          }
          return { count };
        },
        findFirst: async ({ where }) => {
          const active = links
            .filter((link) => link.pageId === where.pageId && link.removedAt === null)
            .filter((link) => tasks.get(link.taskId)?.status !== 'Deleted')
            .sort((left, right) => left.createdAt - right.createdAt || left.id - right.id);
          return active[0] ? { taskId: active[0].taskId } : null;
        },
      },
    };
    const prisma = { $transaction: async (callback) => callback(tx) };
    const route = load('src/app/api/pages/[publicId]/links/route.ts', {
      '@/lib/auth/currentUser': { loadCurrentUser: async () => ({ userId: 7 }) },
      '@/lib/api/rateLimit': { checkRestRateLimit: async () => null },
      '@/lib/prisma': { default: prisma },
      '@/utils/controllers/projects/getAllIncludes': { taskWriteAccessWhere: () => ({}) },
      'next/headers': { cookies: async () => ({ get: () => ({ value: 'synthetic' }) }) },
      '@/utils/edgeHelpers': { isValidUser: () => ({ isValid: true, user: { id: 7 } }) },
    });
    const unlink = (taskId) => route.DELETE(
      { headers: new Headers(), json: async () => ({ task_id: taskId }) },
      { params: Promise.resolve({ publicId: page.publicId }) }
    );
    return { page, links, locks, unlink };
  }

  const primary = await setup();
  const first = await primary.unlink(10);
  assert.equal(first.status, 200);
  assert.equal(primary.page.taskId, 11);
  assert.ok(primary.links.find((link) => link.taskId === 10).removedAt instanceof Date);
  assert.deepEqual(primary.locks[0], {
    sql: 'SELECT "id" FROM "Page" WHERE "publicId" = ? FOR UPDATE',
    values: ['page'],
  });

  const second = await primary.unlink(11);
  assert.equal(second.status, 200);
  assert.equal(primary.page.taskId, 12);

  const third = await primary.unlink(12);
  assert.equal(third.status, 200);
  assert.equal(primary.page.taskId, null);
});
