const { test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { Database, load, userId, request } = require('./route-fixture.cjs');
const p = `users/${userId}/auth`;
const oldPassword = 'Fixture-old-password-123';
const nextPassword = 'Fixture-new-password-456';
async function database() {
  const db = new Database({ auth: { passwordHash: await bcrypt.hash(oldPassword, 4), username: 'fixture', email: 'fixture@audit.invalid', sessionVersion: 1, futureField: 'keep' },
    profile: { id: userId, name: 'Fixture' }, transactions: { keep: { amount: 123 } } });
  db.data.users.other = { auth: { passwordHash: 'other-untouched' } };
  return db;
}
function delayHash(db, action) {
  let reached, resume;
  const ready = new Promise(resolve => { reached = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  const route = load('app/api/profile/change-password/route.ts', db, { bcryptjs: { ...bcrypt, hash: async (...args) => { reached(); await gate; return bcrypt.hash(...args); } } });
  const pending = route.POST(request({ currentPassword: oldPassword, newPassword: nextPassword }));
  return ready.then(async () => { await action(); resume(); return pending; });
}

test('delayed password rotation cannot overwrite another completed rotation', async () => {
  const db = await database();
  const result = await delayHash(db, async () => {
    const winning = await load('app/api/profile/change-password/route.ts', db).POST(request({ currentPassword: oldPassword, newPassword: 'Fixture-owner-password-789' }));
    assert.equal(winning.status, 200);
  });
  assert.equal(result.status, 409);
  assert.equal(await bcrypt.compare('Fixture-owner-password-789', db.get(p + '/passwordHash')), true);
  assert.equal(await bcrypt.compare(nextPassword, db.get(p + '/passwordHash')), false);
  assert.equal(db.get(p + '/futureField'), 'keep');
  assert.equal(db.get(`users/${userId}/transactions/keep/amount`), 123);
  assert.equal(db.get('users/other/auth/passwordHash'), 'other-untouched');
});

test('rotation rejects a newer session version even when the password hash stayed unchanged', async () => {
  const db = await database(); const oldHash = db.get(p + '/passwordHash');
  const result = await delayHash(db, async () => { db.put(p + '/sessionVersion', 2); });
  assert.equal(result.status, 409);
  assert.equal(db.get(p + '/sessionVersion'), 2);
  assert.equal(db.get(p + '/passwordHash'), oldHash);
});

test('rotation never recreates an account deleted after password validation', async () => {
  const db = await database();
  const result = await delayHash(db, async () => { db.put(`users/${userId}`, null); });
  assert.equal(result.status, 409);
  assert.deepEqual(Object.keys(db.get(`users/${userId}`) || {}), []);
});

test('two successful rotations on the same clock each invalidate previously issued sessions', async () => {
  const db = await database(); const clock = 1_800_000_000_000;
  class Clock extends Date { static now() { return clock; } }
  db.put(p + '/sessionVersion', clock);
  const route = load('app/api/profile/change-password/route.ts', db, {}, { Date: Clock });
  const first = await route.POST(request({ currentPassword: oldPassword, newPassword: nextPassword }));
  assert.equal(first.status, 200); assert.equal(db.get(p + '/sessionVersion'), clock + 1);
  const firstVersion = db.get(p + '/sessionVersion');
  const second = await route.POST(request({ currentPassword: nextPassword, newPassword: 'Fixture-latest-password-789' }));
  assert.equal(second.status, 200); assert.equal(db.get(p + '/sessionVersion'), firstVersion + 1);
  const { authOptions } = load('lib/auth.ts', db);
  await assert.rejects(() => authOptions.callbacks.jwt({ token: { uid: userId, sessionVersion: firstVersion }, user: undefined }));
});

test('atomic rotation preserves concurrent non-credential metadata and rejects wrong passwords', async () => {
  const db = await database(); const before = JSON.stringify(db.data.users);
  const wrong = await load('app/api/profile/change-password/route.ts', db).POST(request({ currentPassword: 'wrong-password', newPassword: nextPassword }));
  assert.equal(wrong.status, 400); assert.equal(JSON.stringify(db.data.users), before);
  const result = await delayHash(db, async () => { db.put(p + '/username', 'renamed'); });
  assert.equal(result.status, 200);
  assert.equal(db.get(p + '/username'), 'renamed'); assert.equal(db.get(p + '/futureField'), 'keep');
  assert.equal(await bcrypt.compare(nextPassword, db.get(p + '/passwordHash')), true);
  const { authOptions } = load('lib/auth.ts', db);
  await assert.rejects(() => authOptions.callbacks.jwt({ token: { uid: userId, sessionVersion: 1 }, user: undefined }));
});
