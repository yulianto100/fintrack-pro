const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Database, load, userId } = require('./route-fixture.cjs');
function fixture() {
  const db = new Database({ auth: { username: 'fixture', email: 'fixture@login.invalid', passwordHash: 'fixture-hash', sessionVersion: 1 }, profile: { id: userId } });
  db.data.usernameIndex = { fixture: userId, Fixture: userId };
  const { emailHashKey } = load('lib/email-index.ts', db); db.data.emailIndex = { [emailHashKey('fixture@login.invalid')]: userId };
  return db;
}
function authorizer(db, compare) {
  const { authOptions } = load('lib/auth.ts', db, { bcryptjs: { compare } });
  const provider = authOptions.providers.find(p => p.id === 'credentials');
  return provider.options?.authorize || provider.authorize;
}
const req = { headers: { 'x-forwarded-for': '192.0.2.1' } };

test('username path aliases are rejected before index, limiter or bcrypt work', async () => {
  const db = fixture(); let refs = 0, compares = 0;
  const original = db.ref.bind(db); db.ref = (...args) => { refs++; return original(...args); };
  const authorize = authorizer(db, async () => { compares++; return false; });
  for (const identifier of ['fixture/', 'fixture//', '/fixture', 'fixture/name', 'fi.xture', 'fi#xture', 'fi$xture', 'fi[xture', 'fi]xture', 'fi\u0000xture', 'fi\nxture', 'fi\u007fxture', 'fi xture', 'ab', 'x'.repeat(21)]) {
    await assert.rejects(() => authorize({ identifier, password: 'wrong-password' }, req), /Email\/username atau password salah/);
  }
  assert.equal(compares, 0); assert.equal(refs, 0);
});

test('trim and case variants share the existing per-identifier login limit', async () => {
  const db = fixture(); let compares = 0;
  const authorize = authorizer(db, async () => { compares++; return false; });
  for (let i = 0; i < 15; i++) {
    const identifier = i % 2 ? ' Fixture ' : 'fixture';
    await assert.rejects(() => authorize({ identifier, password: 'wrong-password' }, req));
  }
  assert.equal(compares, 10);
});

test('valid usernames and email login retain existing trim/case lookup behavior', async () => {
  const db = fixture(); const authorize = authorizer(db, async () => true);
  for (const identifier of ['fixture', ' Fixture ', ' FIXTURE@LOGIN.INVALID ']) {
    const user = await authorize({ identifier, password: 'valid-fixture-password' }, req);
    assert.equal(user.id, userId); assert.equal(user.sessionVersion, 1);
  }
});
