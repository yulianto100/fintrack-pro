const { test } = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const { Database, load, userId, request } = require('./route-fixture.cjs');
const email = 'fixture@setup.invalid';
const password = 'Fixture-first-password-123';
const otherPassword = 'Fixture-other-password-456';
const p = relative => `users/${userId}/${relative}`;
function database() {
  const db = new Database({ profile: { id: userId, email, name: 'Google fixture', image: 'keep-image', profileCompleted: false },
    auth: { sessionVersion: 7, futureField: 'keep' }, transactions: { keep: { amount: 123 } } });
  db.data.users.other = { profile: { email: 'other@setup.invalid' }, auth: { passwordHash: 'other-hash' } };
  return db;
}
function handler(db, kind, globals = {}) {
  return load(kind === 'complete' ? 'app/api/auth/complete-profile/route.ts' : 'app/api/profile/set-password/route.ts', db,
    { 'next-auth': { getServerSession: async () => ({ user: { id: userId, provider: 'google', email } }) } }, globals);
}
function input(kind, value = password, username = 'fixture_setup') {
  return request(kind === 'complete' ? { username, password: value } : { newPassword: value, confirmPassword: value });
}
function pausePublication(db) {
  let enter, resume; const reached = new Promise(resolve => { enter = resolve; }); const gate = new Promise(resolve => { resume = resolve; });
  const original = db.ref.bind(db); let paused = false;
  db.ref = (relative = '') => {
    const ref = original(relative);
    if (!relative) {
      const update = ref.update;
      ref.update = async updates => { if (!paused) { paused = true; enter(); await gate; } return update(updates); };
    }
    return ref;
  };
  return { reached, resume };
}
for (const [first, second] of [['complete', 'set'], ['set', 'complete'], ['set', 'set'], ['complete', 'complete']]) {
  test(`${first} pending blocks concurrent ${second} from installing a different first password`, async () => {
    const db = database(); const pause = pausePublication(db);
    const pending = handler(db, first).POST(input(first));
    await pause.reached;
    let loser;
    try { loser = await handler(db, second).POST(input(second, otherPassword, 'fixture_loser')); }
    finally { pause.resume(); }
    const winner = await pending;
    assert.equal(winner.status, 200); assert.equal(loser.status, 409);
    assert.equal(await bcrypt.compare(password, db.get(p('auth/passwordHash'))), true);
    assert.equal(await bcrypt.compare(otherPassword, db.get(p('auth/passwordHash'))), false);
    assert.equal(db.get(p('auth/futureField')), 'keep');
    assert.equal(db.get(p('transactions/keep/amount')), 123); assert.equal(db.get('users/other/auth/passwordHash'), 'other-hash');
    const version = db.get(p('auth/sessionVersion'));
    if (first === 'complete') assert.equal(version, 7); else assert.ok(version > 7);
  });
}

test('expired completion request cannot overwrite a newer first-password winner or revive its old session', async () => {
  const db = database(); const pause = pausePublication(db); let time = 1_800_000_000_000;
  class Clock extends Date { static now() { return time; } }
  const pending = handler(db, 'complete', { Date: Clock }).POST(input('complete'));
  await pause.reached; time += 300_001;
  let winner;
  try { winner = await handler(db, 'set', { Date: Clock }).POST(input('set', otherPassword)); }
  finally { pause.resume(); }
  const stale = await pending;
  assert.equal(winner.status, 200); assert.equal(stale.status, 409);
  assert.equal(await bcrypt.compare(otherPassword, db.get(p('auth/passwordHash'))), true);
  assert.ok(db.get(p('auth/sessionVersion')) > 7);
  const { authOptions } = load('lib/auth.ts', db);
  await assert.rejects(() => authOptions.callbacks.jwt({ token: { uid: userId, sessionVersion: 7 }, user: undefined }));
});

for (const kind of ['complete', 'set']) test(`${kind} cannot recreate identity removed during setup`, async () => {
  const db = database(); const pause = pausePublication(db);
  const pending = handler(db, kind).POST(input(kind)); await pause.reached;
  db.put(`users/${userId}`, null); pause.resume();
  assert.equal((await pending).status, 409);
  assert.deepEqual(Object.keys(db.get(`users/${userId}`) || {}), []);
});

for (const kind of ['complete', 'set']) test(`${kind} refuses a session-version change after setup validation`, async () => {
  const db = database(); const pause = pausePublication(db);
  const pending = handler(db, kind).POST(input(kind)); await pause.reached;
  db.put(p('auth/sessionVersion'), 99); pause.resume();
  assert.equal((await pending).status, 409); assert.equal(db.get(p('auth/sessionVersion')), 99);
  assert.equal(db.get(p('auth/passwordHash')), undefined);
});

for (const kind of ['complete', 'set']) test(`${kind} preserves concurrent metadata and required login indexes`, async () => {
  const db = database(); const pause = pausePublication(db);
  const pending = handler(db, kind).POST(input(kind)); await pause.reached;
  db.put(p('auth/futureField'), 'new-metadata'); db.put(p('profile/image'), 'new-image'); pause.resume();
  assert.equal((await pending).status, 200);
  assert.equal(db.get(p('auth/futureField')), 'new-metadata'); assert.equal(db.get(p('profile/image')), 'new-image');
  const { emailHashKey } = load('lib/email-index.ts', db);
  assert.equal(db.get('emailIndex/' + emailHashKey(email)), userId);
  if (kind === 'complete') { assert.equal(db.get('usernameIndex/fixture_setup'), userId); assert.equal(db.get(p('profile/profileCompleted')), true); }
  assert.equal(db.get(p('profileCompletionClaim')), undefined);
});

for (const kind of ['complete', 'set']) test(`${kind} publication failure leaves password unset and permits retry`, async () => {
  const db = database(); db.failAt = 1;
  const first = await handler(db, kind).POST(input(kind)); assert.equal(first.status, 500);
  assert.equal(db.get(p('auth/passwordHash')), undefined); assert.equal(db.get(p('auth/sessionVersion')), 7);
  assert.equal(db.get(p('profile/profileCompleted')), false);
  assert.equal(db.get(p('profileCompletionClaim')), undefined);
  assert.equal((await handler(db, kind).POST(input(kind))).status, 200);
});

for (const kind of ['complete', 'set']) test(`${kind} refuses expired lease without a replacement writer`, async () => {
  const db = database(); const pause = pausePublication(db); let time = 1_800_000_000_000;
  class Clock extends Date { static now() { return time; } }
  const pending = handler(db, kind, { Date: Clock }).POST(input(kind)); await pause.reached;
  time += 300_001; pause.resume();
  assert.equal((await pending).status, 409); assert.equal(db.get(p('auth/passwordHash')), undefined);
  assert.equal(db.get(p('auth/sessionVersion')), 7); assert.equal(db.get(p('profileCompletionClaim')), undefined);
});

for (const kind of ['complete', 'set']) test(`${kind} refuses a changed identity email without installing credentials`, async () => {
  const db = database(); const pause = pausePublication(db);
  const pending = handler(db, kind).POST(input(kind)); await pause.reached;
  db.put(p('profile/email'), 'changed@setup.invalid'); pause.resume();
  assert.equal((await pending).status, 409); assert.equal(db.get(p('auth/passwordHash')), undefined);
  assert.equal(db.get(p('profile/email')), 'changed@setup.invalid');
});

test('conflicting account email and username indexes are never overwritten', async () => {
  const db = database(); const { emailHashKey } = load('lib/email-index.ts', db);
  db.put('emailIndex/' + emailHashKey(email), 'other');
  assert.equal((await handler(db, 'set').POST(input('set'))).status, 409);
  assert.equal(db.get('emailIndex/' + emailHashKey(email)), 'other'); assert.equal(db.get(p('auth/passwordHash')), undefined);
  const second = database(); second.put('usernameIndex/fixture_setup', 'other');
  assert.equal((await handler(second, 'complete').POST(input('complete'))).status, 409);
  assert.equal(second.get('usernameIndex/fixture_setup'), 'other'); assert.equal(second.get(p('auth/passwordHash')), undefined);
});
