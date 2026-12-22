const pool = require('../config/dbconfig');

const MIGRATIONS = [
  { table: 'users', column: 'highest_education', def: 'VARCHAR(100) NULL' },
  { table: 'users', column: 'whatsapp_updates', def: 'TINYINT(1) NOT NULL DEFAULT 1' },
  { table: 'users', column: 'area', def: 'VARCHAR(150) NULL' },
  { table: 'users', column: 'pincode', def: 'VARCHAR(20) NULL' },
  { table: 'users', column: 'school_medium', def: 'VARCHAR(50) NULL' },
  { table: 'user_education', column: 'is_pursuing', def: 'TINYINT(1) NOT NULL DEFAULT 0' },
  { table: 'user_education', column: 'end_month', def: 'VARCHAR(20) NULL' },
  { table: 'user_education', column: 'school_medium', def: 'VARCHAR(50) NULL' },
  { table: 'user_professional', column: 'industry', def: 'VARCHAR(255) NULL' },
];

(async () => {
  try {
    for (const { table, column, def } of MIGRATIONS) {
      const [rows] = await pool.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
      if (rows.length === 0) {
        await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${def}`);
        console.log(`ADDED: ${table}.${column} (${def})`);
      } else {
        console.log(`EXISTS: ${table}.${column}`);
      }
    }
    console.log('Migration complete.');
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exitCode = 1;
  } finally {
    process.exit();
  }
})();
