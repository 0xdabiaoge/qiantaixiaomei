const statements = [
`CREATE TABLE IF NOT EXISTS inbox(
 seq INTEGER PRIMARY KEY AUTOINCREMENT,
 uid INTEGER NOT NULL, mid INTEGER NOT NULL,
 original TEXT, caption TEXT, sample TEXT NOT NULL, ts INTEGER NOT NULL,
 UNIQUE(uid,mid)
)`,
 `CREATE TABLE IF NOT EXISTS users(
 id INTEGER PRIMARY KEY, topic INTEGER UNIQUE, trusted INTEGER DEFAULT 0,
 blocked INTEGER DEFAULT 0, verified INTEGER DEFAULT 0,
 nonce TEXT UNIQUE, expires INTEGER DEFAULT 0, fails INTEGER DEFAULT 0,
 cooldown INTEGER DEFAULT 0, window INTEGER DEFAULT 0, hits INTEGER DEFAULT 0,
 original TEXT, caption TEXT, pending INTEGER, sample TEXT, fingerprint TEXT, seen INTEGER DEFAULT 0,
 review INTEGER DEFAULT 0, lease INTEGER DEFAULT 0
)`,
// First deployment over the single-message schema: copy its pending records once.
`INSERT OR IGNORE INTO inbox(uid,mid,original,caption,sample,ts)
 SELECT id,pending,original,caption,coalesce(sample,'[媒体]'),seen FROM users
 WHERE pending IS NOT NULL`,
`CREATE INDEX IF NOT EXISTS pending_review ON users(review,fingerprint)`,
`CREATE INDEX IF NOT EXISTS recent ON users(fingerprint,seen)`,
`CREATE TABLE IF NOT EXISTS updates(id INTEGER PRIMARY KEY, ts INTEGER)`,
`CREATE TABLE IF NOT EXISTS delivered(uid INTEGER, mid INTEGER, ts INTEGER, PRIMARY KEY(uid,mid))`
]

const databases = new WeakMap()

export async function initialize(db) {
  if (!databases.has(db)) {
    const ready = Promise.resolve(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .bind('inbox').first()).then(table=>{
        if(!table) return db.batch(statements.map(query=>db.prepare(query)))
      }).catch(error=>{
      databases.delete(db)
      throw error
    })
    databases.set(db,ready)
  }
  await databases.get(db)
}
