const { DatabaseSync } = require('node:sqlite');

function connectSqlite(filename, searchText) {
  const database = new DatabaseSync(filename);
  database.function('search_text', { deterministic: true }, searchText);
  const direct = {
    get: (sql, ...params) => database.prepare(sql).get(...params),
    all: (sql, ...params) => database.prepare(sql).all(...params),
    run: (sql, ...params) => database.prepare(sql).run(...params),
    insert(sql, params, conflictColumns = []) {
      const conflict = conflictColumns.length ? ` ON CONFLICT(${conflictColumns.join(', ')}) DO NOTHING` : '';
      return database.prepare(`${sql}${conflict} RETURNING id`).get(...params)?.id;
    },
    exec: sql => database.exec(sql),
    lock: () => {}
  };

  // Keep every call on the same queue so an await inside a transaction cannot
  // let another request use the open SQLite transaction.
  let pending = Promise.resolve();
  function queue(work) {
    const result = pending.then(work);
    pending = result.catch(() => {});
    return result;
  }

  return {
    dialect: 'sqlite',
    get: (...args) => queue(() => direct.get(...args)),
    all: (...args) => queue(() => direct.all(...args)),
    run: (...args) => queue(() => direct.run(...args)),
    insert: (...args) => queue(() => direct.insert(...args)),
    exec: (...args) => queue(() => direct.exec(...args)),
    transaction: work => queue(async () => {
      database.exec('BEGIN IMMEDIATE');
      try {
        const result = await work(direct);
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }),
    close: () => queue(() => database.close())
  };
}

module.exports = { connectSqlite };
