# 🧹 Chore Rota

A rotating household chore rota for two people. Tick a chore off and it
automatically flips to your partner; your partner gets a phone notification when
you've done one.

- **Rotating checklist** — completing a chore reassigns it to the other person
  and resets its next-due date based on how often it repeats.
- **Two phones, kept in sync** — both of you open the same web app; ticking on
  one phone updates the other.
- **Push notifications** — your partner gets *"✅ Chris did the washing up — your
  turn next"* the moment you finish.
- **Installable** — "Add to Home Screen" and it behaves like a normal app.

> **Reminders:** this build has the timed "your chore is overdue" reminders
> switched off, so it can run happily on a free host that sleeps when idle. The
> app still shows due/overdue status on screen, and completion notifications work
> fine (finishing a chore wakes the service and sends the push). If you later
> want scheduled reminders back, you'll need an always-on (paid) host — see
> `server.js` history.

## Storage

Everything (chores, history, names, push subscriptions) is a single JSON blob.

- **Locally:** stored in `data/db.json` — zero setup, just run it.
- **Hosted:** set `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` and it
  stores to Upstash Redis instead, so your data survives restarts/redeploys on a
  host with no persistent disk (like Render's free tier).

---

## Run it locally

```bash
npm install
npm start            # http://localhost:3000
```

Pick who you are (top-right), tick a chore, watch it move to the other person.
Notifications need HTTPS so they won't pop on plain localhost — deploy for those.

---

## Deploy free (Render + Upstash) — ~10 min

You'll use two free, no-credit-card services: **Upstash** (database) and
**Render** (hosting). Do them in this order.

### 1. Create the database (Upstash)

1. Sign up at <https://console.upstash.com> (GitHub/Google login, no card).
2. **Create Database** → Redis → any region near you → Free plan.
3. On the database page, find the **REST API** section and copy:
   - `UPSTASH_REDIS_REST_URL`
   - `UPSTASH_REDIS_REST_TOKEN`

### 2. Put the code on GitHub

Render deploys from a Git repo. Easiest if you don't use git day-to-day:

1. Create a new repo at <https://github.com/new> (public is fine), **no** README.
2. On the empty repo page, click **uploading an existing file** and drag in the
   contents of this folder **except** `node_modules`, `data`, and `bin`
   (those are git-ignored anyway). Commit.

   *Or*, from this folder with git:
   ```bash
   git init && git add . && git commit -m "Chore Rota"
   git branch -M main
   git remote add origin https://github.com/<you>/chore-rota.git
   git push -u origin main
   ```

### 3. Deploy on Render

1. Sign up at <https://render.com> (GitHub login, no card for the free tier).
2. **New → Web Service** → connect the GitHub repo.
3. Render reads `render.yaml` automatically. Confirm: Runtime **Node**, Build
   `npm install`, Start `npm start`, Plan **Free**.
4. Add the **environment variables** (Render will prompt for the ones marked
   "sync: false"):

   | Key | Value |
   | --- | --- |
   | `UPSTASH_REDIS_REST_URL` | *(from step 1)* |
   | `UPSTASH_REDIS_REST_TOKEN` | *(from step 1)* |
   | `VAPID_PUBLIC_KEY` | *(generate — see below)* |
   | `VAPID_PRIVATE_KEY` | *(generate — see below)* |
   | `PUSH_CONTACT` | `mailto:you@example.com` |

   Generate the VAPID pair once with:
   ```bash
   node -e "console.log(require('web-push').generateVAPIDKeys())"
   ```
   Setting them as env vars (rather than letting the app generate them) keeps
   them stable across deploys — otherwise push subscriptions would break on every
   redeploy.

5. **Create Web Service.** When it goes live you get a permanent URL like
   `https://chore-rota.onrender.com`.

### 4. On each phone

1. Open the Render URL.
2. Set **who you are** (top-right) — Chris on one phone, Kate on the other. Rename
   the two people from the **All chores** tab if needed.
3. **iPhone:** Share → **Add to Home Screen**, open it from the icon, *then* tap
   **Turn on notifications** (iOS only allows web push from an installed PWA,
   16.4+). **Android:** just tap **Turn on notifications**.
4. You'll get a test notification confirming it works.

> Free Render services sleep after ~15 min idle and take a few seconds to wake on
> the next visit — harmless here. Your data lives in Upstash, so nothing is lost.

---

## How the rotation works

Each chore repeats on an interval (e.g. *bins — every 3 days*). Marking it done
logs it to history, **flips the assignee** to the other person, and sets the
**next-due date** to today + the interval.

## Customising

- **Add / edit / delete chores:** the **All chores** tab. Tap **⋯** on a chore to
  rename it, change frequency (`every 5`), reassign (`swap`), or delete.
- **Starting chores** live in `DEFAULT_CHORES` in `server.js` (used only on first
  run, before the database has data).

## Files

| File | What it does |
| --- | --- |
| `server.js` | API, rotation logic, storage (Upstash/file), web-push sending |
| `public/` | The mobile web app (`index.html`, `app.js`, `styles.css`) |
| `public/sw.js` | Service worker that shows push notifications |
| `public/manifest.json` · `icon.svg` | Makes it installable as a PWA |
| `render.yaml` | Render deploy blueprint |
