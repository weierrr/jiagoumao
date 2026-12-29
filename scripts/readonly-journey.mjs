// Standalone replacement for api/journey.mjs in a separate rollback artifact.
// Deliberately imports no Worker, browser, storage, credentials or shared handlers.
export default function paused(_req, res) {
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-journey-busy', 'paused')
  return res.status(503).json({ error: '购买路径验证已暂停。' })
}
