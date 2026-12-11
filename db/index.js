// MYSQL_HOST selects the Wampserver adapter. Local development can fall back to SQLite.
async function createDatabase({ filename, mysql, postgres, searchText }) {
  if (postgres) {
    return require('./postgres').connectPostgres(postgres);
  }
  if (mysql) {
    return require('./mysql').connectMysql(mysql);
  }
  return require('./sqlite').connectSqlite(filename, searchText);
}

module.exports = { createDatabase };
