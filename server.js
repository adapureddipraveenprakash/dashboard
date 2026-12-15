require('dotenv').config();

const express = require('express');
const multer = require('multer');
const { MongoClient, ObjectId } = require('mongodb');
const XLSX = require('xlsx');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 }
});
const client = new MongoClient(process.env.MONGODB_URI || 'mongodb://localhost:27017/');
const dbName = process.env.MONGODB_DB || 'dashboard';
const collectionName = process.env.MONGODB_COLLECTION || 'excel';
let members;

// Browsers subscribe here to learn when records change.
const realtimeClients = new Set();
let realtimeTimer;
let realtimeSignature;
let realtimeCheckRunning = false;

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Excel headings mapped to the field names stored in each MongoDB document.
const columnMap = {
  Chapter: 'chapter',
  'First Name': 'firstName',
  'Last Name': 'lastName',
  P: 'p', A: 'a', L: 'l', M: 'm', S: 's',
  RGI: 'rgi', RGO: 'rgo', RRI: 'rri', RRO: 'rro', V: 'v',
  '1-2-1': 'oneToOne', TYFCB: 'tyfcb', CEU: 'ceu', T: 't'
};
const numericFields = new Set([
  'p', 'a', 'l', 'm', 's', 'rgi', 'rgo', 'rri', 'rro', 'v',
  'oneToOne', 'tyfcb', 'ceu', 't'
]);

// Tell connected pages to reload their member list.
function publishMembersChanged() {
  for (const response of realtimeClients) response.write('event: members-changed\ndata: {}\n\n');
}

// Create a stable fingerprint so edits made directly in Compass are detected.
async function getMembersSignature() {
  const hash = crypto.createHash('sha256');
  const cursor = members.find({}).sort({ _id: 1 });
  for await (const member of cursor) hash.update(JSON.stringify(member));
  return hash.digest('hex');
}

function startRealtimeMonitor() {
  if (realtimeTimer) return;
  const check = async () => {
    if (realtimeCheckRunning || realtimeClients.size === 0) return;
    realtimeCheckRunning = true;
    try {
      const nextSignature = await getMembersSignature();
      if (realtimeSignature !== undefined && realtimeSignature !== nextSignature) {
        publishMembersChanged();
      }
      realtimeSignature = nextSignature;
    } catch (error) {
      console.error('Realtime database check failed:', error.message);
      for (const response of realtimeClients) response.write('event: database-error\ndata: {}\n\n');
    } finally {
      realtimeCheckRunning = false;
    }
  };
  check();
  realtimeTimer = setInterval(check, 2000);
  realtimeTimer.unref?.();
}

function cleanNumber(value) {
  if (value === undefined || value === null || value === '') return 0;
  const number = Number(String(value).replace(/,/g, ''));
  return Number.isFinite(number) ? number : 0;
}

// Read Excel rows and turn valid member rows into database-ready records.
function workbookMembers(buffer) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const sheet = workbook.Sheets.Report || workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error('No worksheet was found in this workbook.');
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });
  return rows.map(row => {
    const member = {};
    for (const [heading, key] of Object.entries(columnMap)) {
      const value = row[heading];
      member[key] = numericFields.has(key) ? cleanNumber(value) : String(value ?? '').trim();
    }
    member.fullName = [member.firstName, member.lastName].filter(Boolean).join(' ').trim();
    member.importedAt = new Date();
    return member;
  }).filter(member =>
    member.firstName && member.lastName && member.chapter &&
    !/^visitors?$/i.test(member.lastName)
  );
}

function parseInteger(value, label) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${label} must be a whole number of 0 or more.`);
  return n;
}

function normalizeInput(input) {
  const firstName = String(input.firstName || '').trim();
  const lastName = String(input.lastName || '').trim();
  const chapter = String(input.chapter || '').trim();
  if (!firstName || !lastName || !chapter) {
    throw new Error('First name, last name, and chapter are required.');
  }
  const record = { firstName, lastName, chapter, fullName: `${firstName} ${lastName}` };
  for (const key of numericFields) record[key] = parseInteger(input[key] ?? 0, key.toUpperCase());
  return record;
}

// API: report whether MongoDB finished connecting.
app.get('/api/health', (_req, res) => res.json({ connected: Boolean(members) }));

// API: stream change notifications to open browser pages.
app.get('/api/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write('event: connected\ndata: {}\n\n');
  realtimeClients.add(res);
  startRealtimeMonitor();
  const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 25000);
  req.on('close', () => {
    clearInterval(heartbeat);
    realtimeClients.delete(res);
    if (realtimeClients.size === 0 && realtimeTimer) {
      clearInterval(realtimeTimer);
      realtimeTimer = undefined;
      realtimeSignature = undefined;
    }
  });
});

// API: search and filter members, and return values used to fill filter menus.
app.get('/api/members', async (req, res, next) => {
  try {
    const { search = '', chapter = '', rgo = '', rri = '' } = req.query;
    const filter = {};
    if (chapter) filter.chapter = chapter;
    if (rgo !== '') filter.rgo = Number(rgo);
    if (rri !== '') filter.rri = Number(rri);
    if (search.trim()) {
      const escaped = search.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = ['firstName', 'lastName', 'fullName'].map(key => ({ [key]: { $regex: escaped, $options: 'i' } }));
    }
    const [items, count, chapters, totals, rgoValues, rriValues] = await Promise.all([
      members.find(filter).sort({ firstName: 1, lastName: 1 }).limit(500).toArray(),
      members.countDocuments(filter),
      members.distinct('chapter'),
      members.aggregate([{
        $group: {
          _id: null,
          count: { $sum: 1 },
          rgo: { $sum: '$rgo' },
          rri: { $sum: '$rri' }
        }
      }]).toArray(),
      members.distinct('rgo'),
      members.distinct('rri')
    ]);
    const summary = totals[0] || { count: 0, rgo: 0, rri: 0 };
    res.json({
      members: items.map(item => ({ ...item, _id: String(item._id) })),
      count,
      total: summary.count,
      rgoTotal: summary.rgo,
      rriTotal: summary.rri,
      chapters: chapters.filter(Boolean).sort(),
      rgoValues: rgoValues.filter(Number.isFinite).sort((a, b) => a - b),
      rriValues: rriValues.filter(Number.isFinite).sort((a, b) => a - b)
    });
  } catch (error) {
    next(error);
  }
});

// API: add one member entered in the website.
app.post('/api/members', async (req, res, next) => {
  try {
    const record = normalizeInput(req.body);
    record.createdAt = new Date();
    const result = await members.insertOne(record);
    publishMembersChanged();
    res.status(201).json({ ...record, _id: String(result.insertedId) });
  } catch (error) {
    next(error);
  }
});

// API: delete a member by its MongoDB document ID.
app.delete('/api/members/:id', async (req, res, next) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ error: 'Invalid member ID.' });
    const result = await members.deleteOne({ _id: new ObjectId(req.params.id) });
    if (!result.deletedCount) return res.status(404).json({ error: 'Member not found.' });
    publishMembersChanged();
    res.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Import or update all members from an Excel workbook buffer.
async function importBuffer(buffer) {
  const data = workbookMembers(buffer);
  if (!data.length) throw new Error('No named members were found in the workbook.');
  const operations = data.map(record => ({
    updateOne: {
      filter: { chapter: record.chapter, firstName: record.firstName, lastName: record.lastName },
      update: { $set: record }, upsert: true
    }
  }));
  const result = await members.bulkWrite(operations, { ordered: false });
  return { imported: data.length, added: result.upsertedCount, updated: result.modifiedCount };
}

// API: receive the workbook uploaded from the website.
app.post('/api/import', upload.single('workbook'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose an .xls or .xlsx workbook first.' });
    const result = await importBuffer(req.file.buffer);
    publishMembersChanged();
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(400).json({ error: error.message || 'Something went wrong.' });
});

// Connect to MongoDB, prepare the collection, and start the website or one-time import.
async function main() {
  await client.connect();
  members = client.db(dbName).collection(collectionName);
  await members.createIndex({ chapter: 1, firstName: 1, lastName: 1 }, { unique: true });
  if (process.argv.includes('--import')) {
    const workbookPath = path.join(__dirname, 'Region_Summary_PALMS_Report_15-12-2026_11-15_AM.xls');
    if (!fs.existsSync(workbookPath)) throw new Error(`Workbook not found: ${workbookPath}`);
    const result = await importBuffer(fs.readFileSync(workbookPath));
    console.log(`Imported ${result.imported} named records (${result.added} added, ${result.updated} updated).`);
    await client.close();
    return;
  }
  const port = Number(process.env.PORT || 3000);
  app.listen(port, () => console.log(`PALMS directory is running at http://localhost:${port}`));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
