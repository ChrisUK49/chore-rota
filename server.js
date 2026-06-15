'use strict';

const express = require('express');
const webpush = require('web-push');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');

// Upstash Redis (durable storage for hosting). If these env vars are set we
// persist to Redis; otherwise we fall back to a local JSON file (dev/testing).
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const USE_REDIS = Boolean(UPSTASH_URL && UPSTASH_TOKEN);
const REDIS_KEY = 'chore-rota:db';

if (!USE_REDIS) fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------------------
// Date helpers (work in whole local days, stored as YYYY-MM-DD strings)
// ---------------------------------------------------------------------------
function todayStr(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}
function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return todayStr(d);
}
function daysBetween(a, b) {
  const ms = new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00');
  return Math.round(ms / 86400000);
}

// ---------------------------------------------------------------------------
// VAPID keys for Web Push.
// Priority: env vars (best for hosting — stable across restarts) -> local file
// -> generate. Push subscriptions are tied to these keys, so on a host you MUST
// set VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY as env vars or they'd change on every
// deploy and silently break notifications.
// ---------------------------------------------------------------------------
let vapid;
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
  vapid = {
    publicKey: process.env.VAPID_PUBLIC_KEY,
    privateKey: process.env.VAPID_PRIVATE_KEY,
  };
} else if (fs.existsSync(VAPID_FILE)) {
  vapid = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
} else {
  vapid = webpush.generateVAPIDKeys();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(VAPID_FILE, JSON.stringify(vapid, null, 2));
  console.log('Generated new VAPID keys ->', VAPID_FILE);
}
const PUSH_CONTACT = process.env.PUSH_CONTACT || 'mailto:chris@csnpp.com';
webpush.setVapidDetails(PUSH_CONTACT, vapid.publicKey, vapid.privateKey);

// ---------------------------------------------------------------------------
// Tiny JSON "database"
// ---------------------------------------------------------------------------
const DEFAULT_CHORES = [
  // name, every N days
  ['Wash up / load & run dishwasher', 1],
  ['Empty the dishwasher', 1],
  ['Wipe down kitchen surfaces', 1],
  ['Cook dinner', 1],
  ['Tidy the living room', 2],
  ['Take out bins & recycling', 3],
  ['Laundry — wash, dry & fold', 3],
  ['Clean the toilet', 3],
  ['Water the plants', 3],
  ['Hoover / vacuum downstairs', 7],
  ['Clean the bathroom', 7],
  ['Mop the kitchen floor', 7],
  ['Do the food shop', 7],
  ['Change the bed sheets', 14],
  ['Dusting', 14],
  ['Clean the fridge', 30],
];

function seedDb() {
  const t = todayStr();
  const chores = DEFAULT_CHORES.map((c, i) => ({
    id: 'c' + (i + 1),
    name: c[0],
    frequencyDays: c[1],
    // Alternate the starting assignment so the initial split is even
    assignee: i % 2 === 0 ? 'u1' : 'u2',
    dueDate: t,
    lastDoneBy: null,
    lastDoneAt: null,
  }));
  return {
    users: [
      { id: 'u1', name: 'Chris' },
      { id: 'u2', name: 'Kate' },
    ],
    chores,
    subscriptions: { u1: [], u2: [] },
    history: [],
    meta: {},
  };
}

// ---------------------------------------------------------------------------
// Storage: Upstash Redis REST (durable, for hosting) or local file (dev).
// The whole DB is a single JSON blob — fine for a two-person app. We keep it in
// memory (`db`) as the source of truth and write through on every change.
// ---------------------------------------------------------------------------
async function redisCmd(args) {
  const res = await fetch(UPSTASH_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${UPSTASH_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    throw new Error(`Upstash ${res.status}: ${await res.text()}`);
  }
  return (await res.json()).result;
}

async function loadDb() {
  if (USE_REDIS) {
    const raw = await redisCmd(['GET', REDIS_KEY]);
    return raw ? JSON.parse(raw) : null;
  }
  if (fs.existsSync(DB_FILE)) return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  return null;
}

async function save() {
  if (USE_REDIS) {
    await redisCmd(['SET', REDIS_KEY, JSON.stringify(db)]);
  } else {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  }
}

let db;

function userName(id) {
  const u = db.users.find((x) => x.id === id);
  return u ? u.name : 'Someone';
}
function otherUser(id) {
  const other = db.users.find((x) => x.id !== id);
  return other ? other.id : id;
}

// ---------------------------------------------------------------------------
// Push helpers
// ---------------------------------------------------------------------------
async function pushToUser(userId, payload) {
  const subs = db.subscriptions[userId] || [];
  if (!subs.length) return;
  const data = JSON.stringify(payload);
  const stillValid = [];
  for (const sub of subs) {
    try {
      await webpush.sendNotification(sub, data);
      stillValid.push(sub);
    } catch (err) {
      // 404 / 410 mean the subscription is dead — drop it. Keep others.
      if (err.statusCode === 404 || err.statusCode === 410) {
        console.log('Removing expired subscription for', userId);
      } else {
        console.warn('Push error for', userId, err.statusCode || err.message);
        stillValid.push(sub);
      }
    }
  }
  db.subscriptions[userId] = stillValid;
  await save();
}

// ---------------------------------------------------------------------------
// HTTP API
// ---------------------------------------------------------------------------
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Decorate chores with derived status for the client
function decorate(chore) {
  const overdueBy = daysBetween(chore.dueDate, todayStr());
  return {
    ...chore,
    overdueBy, // <0 not due yet, 0 due today, >0 overdue
    status: overdueBy > 0 ? 'overdue' : overdueBy === 0 ? 'due' : 'upcoming',
  };
}

app.get('/api/state', (req, res) => {
  res.json({
    users: db.users,
    chores: db.chores.map(decorate),
    vapidPublicKey: vapid.publicKey,
    today: todayStr(),
  });
});

// Mark a chore done -> rotate to the other person, reset due date, notify them
app.post('/api/chores/:id/complete', async (req, res) => {
  const chore = db.chores.find((c) => c.id === req.params.id);
  if (!chore) return res.status(404).json({ error: 'No such chore' });
  const by = (req.body && req.body.by) || chore.assignee;

  const next = otherUser(by);
  chore.lastDoneBy = by;
  chore.lastDoneAt = new Date().toISOString();
  chore.assignee = next;
  chore.dueDate = addDays(todayStr(), chore.frequencyDays);

  db.history.unshift({
    choreId: chore.id,
    name: chore.name,
    by,
    at: chore.lastDoneAt,
  });
  db.history = db.history.slice(0, 200);
  await save();

  // Tell the partner it's done and now their turn
  pushToUser(next, {
    title: `✅ ${userName(by)} did "${chore.name}"`,
    body: `Nice one — it's your turn next.`,
    tag: 'done-' + chore.id,
    url: '/',
  });

  res.json(decorate(chore));
});

// Add a custom chore
app.post('/api/chores', async (req, res) => {
  const { name, frequencyDays, assignee } = req.body || {};
  if (!name || !frequencyDays) {
    return res.status(400).json({ error: 'name and frequencyDays required' });
  }
  const id = 'c' + (Date.now().toString(36));
  const chore = {
    id,
    name: String(name).trim(),
    frequencyDays: Math.max(1, parseInt(frequencyDays, 10) || 1),
    assignee: assignee === 'u2' ? 'u2' : 'u1',
    dueDate: todayStr(),
    lastDoneBy: null,
    lastDoneAt: null,
  };
  db.chores.push(chore);
  await save();
  res.json(decorate(chore));
});

// Edit a chore (name / frequency / assignee)
app.put('/api/chores/:id', async (req, res) => {
  const chore = db.chores.find((c) => c.id === req.params.id);
  if (!chore) return res.status(404).json({ error: 'No such chore' });
  const { name, frequencyDays, assignee } = req.body || {};
  if (name != null) chore.name = String(name).trim();
  if (frequencyDays != null)
    chore.frequencyDays = Math.max(1, parseInt(frequencyDays, 10) || 1);
  if (assignee === 'u1' || assignee === 'u2') chore.assignee = assignee;
  await save();
  res.json(decorate(chore));
});

app.delete('/api/chores/:id', async (req, res) => {
  const i = db.chores.findIndex((c) => c.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'No such chore' });
  db.chores.splice(i, 1);
  await save();
  res.json({ ok: true });
});

// Rename the two people
app.put('/api/users', async (req, res) => {
  const updates = (req.body && req.body.users) || [];
  for (const u of updates) {
    const existing = db.users.find((x) => x.id === u.id);
    if (existing && u.name) existing.name = String(u.name).trim();
  }
  await save();
  res.json({ users: db.users });
});

app.get('/api/history', (req, res) => {
  res.json({ history: db.history.slice(0, 50) });
});

// Push subscription management
app.post('/api/subscribe', async (req, res) => {
  const { userId, subscription } = req.body || {};
  if (!db.subscriptions[userId] || !subscription) {
    return res.status(400).json({ error: 'userId and subscription required' });
  }
  const list = db.subscriptions[userId];
  if (!list.find((s) => s.endpoint === subscription.endpoint)) {
    list.push(subscription);
    await save();
  }
  res.json({ ok: true });
});

app.post('/api/unsubscribe', async (req, res) => {
  const { userId, endpoint } = req.body || {};
  if (db.subscriptions[userId]) {
    db.subscriptions[userId] = db.subscriptions[userId].filter(
      (s) => s.endpoint !== endpoint
    );
    await save();
  }
  res.json({ ok: true });
});

app.post('/api/test-notification', async (req, res) => {
  const { userId } = req.body || {};
  await pushToUser(userId, {
    title: '🔔 Notifications are on',
    body: "You'll get a buzz when your partner ticks off a chore.",
    tag: 'test',
    url: '/',
  });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Boot: load (or seed) the DB from the configured store, then start serving.
// ---------------------------------------------------------------------------
(async function start() {
  try {
    db = await loadDb();
    if (!db) {
      db = seedDb();
      await save();
      console.log('Seeded a fresh chore list.');
    }
    // Make sure the subscriptions map exists for both users (older data safety)
    db.subscriptions = db.subscriptions || {};
    for (const u of db.users) db.subscriptions[u.id] = db.subscriptions[u.id] || [];

    app.listen(PORT, () => {
      console.log(`Chore Rota running at http://localhost:${PORT}`);
      console.log(`Storage: ${USE_REDIS ? 'Upstash Redis' : 'local file (' + DB_FILE + ')'}`);
    });
  } catch (err) {
    console.error('Failed to start:', err);
    process.exit(1);
  }
})();
