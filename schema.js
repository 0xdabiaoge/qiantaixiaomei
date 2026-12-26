const statements = [
`CREATE TABLE IF NOT EXISTS users(
 id INTEGER PRIMARY KEY, topic INTEGER UNIQUE, trusted INTEGER DEFAULT 0,
 blocked INTEGER DEFAULT 0, verified INTEGER DEFAULT 0,
 nonce TEXT UNIQUE, expires INTEGER DEFAULT 0, fails INTEGER DEFAULT 0,
 cooldown INTEGER DEFAULT 0, window INTEGER DEFAULT 0, hits INTEGER DEFAULT 0,
 original TEXT, caption TEXT, pending INTEGER, sample TEXT, fingerprint TEXT, seen INTEGER DEFAULT 0,
 review INTEGER DEFAULT 0, lease INTEGER DEFAULT 0
)`,
`CREATE INDEX IF NOT EXISTS pending_review ON users(review,fingerprint)`,
`CREATE INDEX IF NOT EXISTS recent ON users(fingerprint,seen)`,
`CREATE TABLE IF NOT EXISTS updates(id INTEGER PRIMARY KEY, ts INTEGER)`,
`CREATE TABLE IF NOT EXISTS delivered(uid INTEGER, mid INTEGER, ts INTEGER, PRIMARY KEY(uid,mid))`
]

const databases = new WeakMap()

export async function initialize(db) {
  if (!databases.has(db)) {
    const ready = db.batch(statements.map(query=>db.prepare(query))).catch(error=>{
      databases.delete(db)
      throw error
    })
    databases.set(db,ready)
  }
  await databases.get(db)
}
