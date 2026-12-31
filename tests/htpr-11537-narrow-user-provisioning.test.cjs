const test = require('node:test')
const assert = require('node:assert/strict')
const { loadModule } = require('./helpers/loadModule.cjs')

const idOnly = { id: true }

function pick(row, select) {
  if (!select) return { ...row }
  return Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]]))
}

function loadProvisioning() {
  const queries = { activity: [], setting: [], picture: [], announcements: [], userUpdates: [], announcementRows: [] }
  const user = { id: 7, email: 'new@example.test', accountId: null, stripe_customer_id: null }
  const setting = { id: 'setting-1', userId: 7, notification: true }
  const record = (list, row) => async (query) => {
    list.push(query)
    return pick(row, query.select)
  }
  const tx = {
    $executeRaw: async () => 1,
    user: {
      findUnique: async ({ select }) => pick(user, select),
      update: async (query) => {
        queries.userUpdates.push(query)
        Object.assign(user, query.data)
        const row = query.include?.UserSetting ? { ...user, UserSetting: setting } : user
        return pick(row, query.select)
      },
    },
    user_Activity: { upsert: record(queries.activity, { id: 1, userId: 7 }) },
    userSetting: { upsert: record(queries.setting, setting) },
    userPicture: { upsert: record(queries.picture, { id: 'picture-1', userId: 7 }) },
    logs: { findFirst: async () => ({ id: 1 }) },
    announcments: {
      findMany: async (query) => {
        queries.announcements.push(query)
        return [{ id: 1, body: {} }, { id: 2, body: {} }].map((row) => pick(row, query?.select))
      },
    },
    userAnnouncement: {
      createMany: async ({ data }) => {
        queries.announcementRows.push(...data)
        return { count: data.length }
      },
    },
    googleAccount: {
      findFirst: async () => null,
      create: async ({ data }) => ({ id: 'ga-1', ...data }),
      updateMany: async () => ({ count: 1 }),
    },
  }
  const { provisionNewUser } = loadModule('src/utils/controllers/users/provisionNewUser.ts', {
    '@prisma/client': { LogType: { Signup: 'Signup' }, Status: { Normal: 'Normal' } },
    '@/lib/prisma': { $transaction: async (work) => work(tx) },
    '@/lib/subscription': { stripe: { customers: { create: async () => ({ id: 'cus_new' }) } } },
    '../logs/createLog': async () => {},
    './autoJoinByEmailDomain': async () => {},
  })
  return { provisionNewUser, queries }
}

const provisionArgs = {
  userId: 7,
  email: 'new@example.test',
  displayName: 'New',
  photoURL: 'p',
  stripeCustomerNameEmail: 'new@example.test',
  shouldSkipInteractive: false,
  skipOnboarding: false,
  isVerified: false,
}

test('provisioning reads back only ids from its intermediate queries', async () => {
  const { provisionNewUser, queries } = loadProvisioning()
  await provisionNewUser(provisionArgs)
  for (const name of ['activity', 'setting', 'picture', 'announcements']) {
    assert.equal(queries[name].length, 1, name)
    assert.deepEqual(queries[name][0].select, idOnly, name)
  }
  assert.deepEqual(queries.userUpdates.slice(0, -1), [
    { where: { id: 7 }, data: { UserSettingId: 'setting-1' }, select: idOnly },
    { where: { id: 7 }, data: { accountId: 'ga-1' }, select: idOnly },
  ])
  assert.deepEqual(queries.announcementRows, [
    { userId: 7, announcementId: 1 },
    { userId: 7, announcementId: 2 },
  ])
})

test('the final update joins the user setting and returns the full user', async () => {
  const { provisionNewUser, queries } = loadProvisioning()
  const user = await provisionNewUser(provisionArgs)
  assert.deepEqual(queries.userUpdates.at(-1), {
    where: { id: 7 },
    data: { stripe_customer_id: 'cus_new', accountId: 'ga-1' },
    include: { UserSetting: true },
    relationLoadStrategy: 'join',
  })
  assert.equal(user.email, 'new@example.test')
  assert.equal(user.stripe_customer_id, 'cus_new')
  assert.equal(user.UserSetting.id, 'setting-1')
})
