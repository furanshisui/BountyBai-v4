const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');

const driver = require('mysql2/promise');
const createPool = driver.createPool;
const config = { host: '127.0.0.1', port: 3306, user: 'fixture', password: 'fixture', database: 'bountybai' };
const schemaQuery = 'SELECT version FROM schema_version WHERE version = 6';
const lockQuery = 'SELECT GET_LOCK(?, 10) AS acquired';
const unlockQuery = 'SELECT RELEASE_LOCK(?) AS released';
let nextPool;
let connectMysql;

try {
  driver.createPool = options => {
    nextPool.options = options;
    return nextPool.pool;
  };
  ({ connectMysql } = require('../db/mysql'));
} finally {
  driver.createPool = createPool;
}

function databaseError(code) {
  return Object.assign(new Error('Internal connection detail'), { code });
}

function fixture({ schema = [{ version: 6 }], connection } = {}) {
  const steps = [];
  const fixture = { steps, ended: false };
  fixture.pool = {
    async execute(sql, params) {
      if (sql === schemaQuery) {
        assert.deepEqual(params, []);
        if (schema instanceof Error) throw schema;
        return [schema];
      }
      return [runStatement(steps, sql, params)];
    },
    async query(sql) {
      return [runStatement(steps, sql, [])];
    },
    async end() {
      fixture.ended = true;
    },
    async getConnection() {
      assert.ok(connection);
      return connection;
    }
  };
  nextPool = fixture;
  return fixture;
}

function runStatement(steps, sql, params) {
  const [expectedSql, expectedParams, outcome] = steps.shift() || [];
  assert.deepEqual([sql, params], [expectedSql, expectedParams]);
  if (outcome instanceof Error) throw outcome;
  return outcome;
}

function transactionFixture(steps, rollbackError) {
  const events = [];
  const connection = {
    async execute(sql, params) {
      events.push(sql);
      return [runStatement(steps, sql, params)];
    },
    async beginTransaction() { events.push('begin'); },
    async commit() { events.push('commit'); },
    async rollback() {
      events.push('rollback');
      if (rollbackError) throw rollbackError;
    },
    destroy() { events.push('destroy'); },
    release() { events.push('release'); }
  };
  fixture({ connection });
  return events;
}

function lockName(key) {
  return createHash('sha256').update(`${config.database}:${key}`).digest('hex');
}

test('MySQL command results preserve rows, update counts, SQL parameters and duplicate handling', async () => {
  const { steps } = fixture();
  steps.push(
    ['one ?', [41], [{ id: 41 }]],
    ['all ?', ['Mati'], [{ id: 41 }, { id: 42 }]],
    ['update ?', ['approved'], { affectedRows: 2, insertId: 0 }],
    ['insert ?', ['test'], { insertId: '52' }],
    ['duplicate ?', ['test'], databaseError('ER_DUP_ENTRY')],
    ['unexpected duplicate', [], databaseError('ER_DUP_ENTRY')],
    ['unexpected error', [], databaseError('ER_BAD_NULL_ERROR')],
    ['bad ID', [], { insertId: 0 }],
    ['unsafe ID', [], { insertId: '9007199254740992' }],
    ['raw query', [], { affectedRows: 1 }]
  );
  const db = await connectMysql(config);
  assert.equal(db.dialect, 'mysql');
  assert.equal(nextPool.options.database, config.database);
  assert.equal(nextPool.options.flags, '-FOUND_ROWS');
  assert.equal(nextPool.options.decimalNumbers, true);
  assert.deepEqual(await db.get('one ?', 41), { id: 41 });
  assert.deepEqual(await db.all('all ?', 'Mati'), [{ id: 41 }, { id: 42 }]);
  assert.deepEqual(await db.run('update ?', 'approved'), { changes: 2, lastInsertRowid: 0 });
  assert.equal(await db.insert('insert ?', ['test']), 52);
  assert.equal(await db.insert('duplicate ?', ['test'], ['email']), undefined);
  await assert.rejects(db.insert('unexpected duplicate', []), { code: 'ER_DUP_ENTRY' });
  await assert.rejects(db.insert('unexpected error', [], ['email']), { code: 'ER_BAD_NULL_ERROR' });
  await assert.rejects(db.insert('bad ID', []), /did not return a usable ID/);
  await assert.rejects(db.insert('unsafe ID', []), /did not return a usable ID/);
  assert.deepEqual(await db.exec('raw query'), [{ affectedRows: 1 }]);
  assert.equal(steps.length, 0);
  await db.close();
  assert.equal(nextPool.ended, true);
});

test('MySQL startup closes the pool and gives actionable connection and schema errors', async () => {
  for (const [code, message] of [
    ['ER_BAD_DB_ERROR', /Paste wamp\/bountybai.sql/],
    ['ER_NO_SUCH_TABLE', /Paste wamp\/bountybai.sql/],
    ['ER_BAD_FIELD_ERROR', /Paste wamp\/bountybai.sql/],
    ['ER_ACCESS_DENIED_ERROR', /Check MYSQL_USER/],
    ['ER_DBACCESS_DENIED_ERROR', /Check MYSQL_USER/],
    ['ER_TABLEACCESS_DENIED_ERROR', /Check MYSQL_USER/],
    ['ECONNREFUSED', /Start MySQL or MariaDB/]
  ]) {
    const state = fixture({ schema: databaseError(code) });
    await assert.rejects(connectMysql(config), message);
    assert.equal(state.ended, true);
  }
  const state = fixture({ schema: [] });
  await assert.rejects(connectMysql(config), /Paste wamp\/bountybai.sql/);
  assert.equal(state.ended, true);
});

test('MySQL commits the work before releasing each named lock and reusing the connection', async () => {
  const steps = [
    [lockQuery, [lockName('employee')], [{ acquired: 1 }]],
    [lockQuery, [lockName('employer')], [{ acquired: 1 }]],
    ['update ?', ['complete'], { affectedRows: 1, insertId: 0 }],
    [unlockQuery, [lockName('employee')], [{ released: 1 }]],
    [unlockQuery, [lockName('employer')], [{ released: 1 }]]
  ];
  const events = transactionFixture(steps);
  const db = await connectMysql(config);
  const count = await db.transaction(async tx => {
    await tx.lock('employee');
    await tx.lock('employee');
    await tx.lock('employer');
    return (await tx.run('update ?', 'complete')).changes;
  });
  assert.equal(count, 1);
  assert.equal(steps.length, 0);
  assert.deepEqual(events, ['begin', lockQuery, lockQuery, 'update ?', 'commit', unlockQuery, unlockQuery, 'release']);
});

test('MySQL rolls back a timed out lock request and releases any previously held lock', async () => {
  const steps = [
    [lockQuery, [lockName('employee')], [{ acquired: 1 }]],
    [lockQuery, [lockName('employer')], [{ acquired: 0 }]],
    [unlockQuery, [lockName('employee')], [{ released: 1 }]]
  ];
  const events = transactionFixture(steps);
  const db = await connectMysql(config);
  await assert.rejects(db.transaction(async tx => {
    await tx.lock('employee');
    await tx.lock('employer');
  }), { message: /Please try again/, status: 503 });
  assert.equal(steps.length, 0);
  assert.deepEqual(events, ['begin', lockQuery, lockQuery, 'rollback', unlockQuery, 'release']);
});

test('MySQL discards a connection when rollback or lock cleanup fails', async () => {
  const workError = new Error('Work failed');
  const failure = new Error('Connection failed');
  const lockStep = [lockQuery, [lockName('employee')], [{ acquired: 1 }]];
  const rollbackSteps = [lockStep];
  const rollbackEvents = transactionFixture(rollbackSteps, failure);
  const db = await connectMysql(config);
  await assert.rejects(db.transaction(async tx => {
    await tx.lock('employee');
    throw workError;
  }), workError);
  assert.equal(rollbackSteps.length, 0);
  assert.deepEqual(rollbackEvents, ['begin', lockQuery, 'rollback', 'destroy']);

  for (const outcome of [[{ released: 0 }], failure]) {
    const steps = [
      lockStep,
      [lockQuery, [lockName('employer')], [{ acquired: 1 }]],
      [unlockQuery, [lockName('employee')], outcome]
    ];
    const events = transactionFixture(steps);
    const db = await connectMysql(config);
    await db.transaction(async tx => {
      await tx.lock('employee');
      await tx.lock('employer');
    });
    assert.equal(steps.length, 0);
    assert.deepEqual(events, ['begin', lockQuery, lockQuery, 'commit', unlockQuery, 'destroy']);
  }
});
