import { connect, migrate } from './db.js';

const db = connect(process.env.DATABASE_URL ?? '');
const applied = await migrate(db);
console.log(applied.length ? `applied ${applied.join(', ')}` : 'up to date');
await db.end();
