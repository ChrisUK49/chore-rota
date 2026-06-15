'use strict';

const ME_KEY = 'chore-rota-me';
let state = { users: [], chores: [], vapidPublicKey: '', today: '' };
let me = localStorage.getItem(ME_KEY) || 'u1';

const $ = (sel) => document.querySelector(sel);

function nameOf(id) {
  const u = state.users.find((x) => x.id === id);
  return u ? u.name : '—';
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error((await res.json()).error || res.statusText);
  return res.json();
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 2600);
}

function dueLabel(c) {
  if (c.status === 'overdue')
    return { txt: `${c.overdueBy} day(s) overdue`, cls: 'overdue' };
  if (c.status === 'due') return { txt: 'Due today', cls: 'due' };
  return { txt: `Due in ${-c.overdueBy} day(s)`, cls: 'upcoming' };
}

function choreRow(c, { showAssignee }) {
  const li = document.createElement('li');
  li.className = 'chore';

  const check = document.createElement('button');
  check.className = 'check';
  check.textContent = '✓';
  check.title = 'Mark done';
  check.onclick = () => completeChore(c);

  const body = document.createElement('div');
  body.className = 'body';
  const dl = dueLabel(c);
  const assigneePill = showAssignee
    ? `<span class="pill assignee">${nameOf(c.assignee)}'s turn</span>`
    : '';
  body.innerHTML = `
    <div class="name">${escapeHtml(c.name)}</div>
    <div class="meta">
      <span class="pill ${dl.cls}">${dl.txt}</span>
      ${assigneePill}
      <span>every ${c.frequencyDays} day(s)</span>
      ${c.lastDoneBy ? `<span>last: ${nameOf(c.lastDoneBy)}</span>` : ''}
    </div>`;

  const more = document.createElement('button');
  more.className = 'icon-btn more';
  more.textContent = '⋯';
  more.onclick = () => editChore(c);

  li.append(check, body, more);
  return li;
}

function render() {
  // who selectors
  const meSel = $('#meSelect');
  meSel.innerHTML = state.users
    .map((u) => `<option value="${u.id}">${escapeHtml(u.name)}</option>`)
    .join('');
  meSel.value = me;

  const naSel = $('#newAssignee');
  naSel.innerHTML = state.users
    .map((u) => `<option value="${u.id}">${escapeHtml(u.name)}</option>`)
    .join('');

  $('#name1').value = state.users[0] ? state.users[0].name : '';
  $('#name2').value = state.users[1] ? state.users[1].name : '';

  // My turn
  const mine = state.chores
    .filter((c) => c.assignee === me)
    .sort((a, b) => a.overdueBy === b.overdueBy ? 0 : b.overdueBy - a.overdueBy);
  const dueNow = mine.filter((c) => c.overdueBy >= 0);
  const mineList = $('#mineList');
  mineList.innerHTML = '';
  mine.forEach((c) => mineList.append(choreRow(c, { showAssignee: false })));
  $('#mineEmpty').classList.toggle('hidden', dueNow.length > 0 || mine.length > 0);
  $('#mineSummary').textContent = dueNow.length
    ? `${dueNow.length} chore(s) need doing now · ${mine.length} assigned to you`
    : `${mine.length} chore(s) assigned to you, none due yet`;

  // All
  const all = [...state.chores].sort((a, b) => b.overdueBy - a.overdueBy);
  const allList = $('#allList');
  allList.innerHTML = '';
  all.forEach((c) => allList.append(choreRow(c, { showAssignee: true })));
}

async function load() {
  state = await api('GET', '/api/state');
  if (!state.users.find((u) => u.id === me)) me = state.users[0].id;
  render();
  updateNotifyBanner();
}

async function completeChore(c) {
  try {
    await api('POST', `/api/chores/${c.id}/complete`, { by: me });
    toast(`Done! "${c.name}" → ${nameOf(c.assignee === me ? otherId() : c.assignee)}`);
    await load();
  } catch (e) {
    toast('Could not save: ' + e.message);
  }
}

function otherId() {
  const o = state.users.find((u) => u.id !== me);
  return o ? o.id : me;
}

async function editChore(c) {
  const choice = prompt(
    `Edit "${c.name}"\n\nType:\n  a new name to rename,\n  "every N" to change frequency,\n  "swap" to reassign,\n  "delete" to remove.`,
    ''
  );
  if (choice == null) return;
  const v = choice.trim();
  if (!v) return;
  try {
    if (v.toLowerCase() === 'delete') {
      if (confirm(`Delete "${c.name}"?`)) {
        await api('DELETE', `/api/chores/${c.id}`);
        toast('Deleted');
      }
    } else if (v.toLowerCase() === 'swap') {
      await api('PUT', `/api/chores/${c.id}`, { assignee: otherIdOf(c.assignee) });
      toast('Reassigned');
    } else if (/^every\s+\d+$/i.test(v)) {
      const n = parseInt(v.split(/\s+/)[1], 10);
      await api('PUT', `/api/chores/${c.id}`, { frequencyDays: n });
      toast('Frequency updated');
    } else {
      await api('PUT', `/api/chores/${c.id}`, { name: v });
      toast('Renamed');
    }
    await load();
  } catch (e) {
    toast('Error: ' + e.message);
  }
}

function otherIdOf(id) {
  const o = state.users.find((u) => u.id !== id);
  return o ? o.id : id;
}

async function loadHistory() {
  const { history } = await api('GET', '/api/history');
  const list = $('#historyList');
  list.innerHTML = '';
  $('#historyEmpty').classList.toggle('hidden', history.length > 0);
  history.forEach((h) => {
    const li = document.createElement('li');
    const when = new Date(h.at);
    li.innerHTML = `<div>${escapeHtml(nameOf(h.by))} did <strong>${escapeHtml(
      h.name
    )}</strong></div><div class="when">${when.toLocaleString()}</div>`;
    list.append(li);
  });
}

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------
function updateNotifyBanner() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window;
  const banner = $('#notifyBanner');
  if (!supported || Notification.permission === 'denied') {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.toggle('hidden', Notification.permission === 'granted');
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function enableNotifications() {
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      toast('Notifications not allowed');
      updateNotifyBanner();
      return;
    }
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(state.vapidPublicKey),
      });
    }
    await api('POST', '/api/subscribe', { userId: me, subscription: sub });
    await api('POST', '/api/test-notification', { userId: me });
    toast('Notifications on 🔔');
    updateNotifyBanner();
  } catch (e) {
    toast('Could not enable: ' + e.message);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
document.querySelectorAll('.tab').forEach((tab) => {
  tab.onclick = () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.tabpane').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    $('#tab-' + tab.dataset.tab).classList.add('active');
    if (tab.dataset.tab === 'history') loadHistory();
  };
});

$('#meSelect').onchange = (e) => {
  me = e.target.value;
  localStorage.setItem(ME_KEY, me);
  render();
  // If notifications are already granted, register this device for the new "me"
  if (Notification.permission === 'granted') enableNotifications();
};

$('#enableNotify').onclick = enableNotifications;

$('#addChore').onclick = async () => {
  const name = $('#newName').value.trim();
  const frequencyDays = parseInt($('#newFreq').value, 10);
  const assignee = $('#newAssignee').value;
  if (!name) return toast('Give it a name first');
  await api('POST', '/api/chores', { name, frequencyDays, assignee });
  $('#newName').value = '';
  toast('Chore added');
  await load();
};

$('#saveNames').onclick = async () => {
  const users = [
    { id: 'u1', name: $('#name1').value.trim() || 'Person 1' },
    { id: 'u2', name: $('#name2').value.trim() || 'Person 2' },
  ];
  await api('PUT', '/api/users', { users });
  toast('Names saved');
  await load();
};

load();
// Refresh when the app regains focus (e.g. partner ticked something off)
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) load();
});
