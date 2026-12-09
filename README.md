# School Planner

Your own school app for iPhone. It:

- **alerts you before each lesson** from your own timetable ("Maths starts in 5 min · B12")
- **sorts your work into sections** (one per subject, plus any you create, like *Revision* or *Clubs*)
- **reminds you about deadlines** (3 days before, 1 day before and the morning it's due, all adjustable)
- **brings in Google Classroom work** and alerts you when a teacher posts something new
- **alerts you when an email arrives** in your school Gmail (optionally only from your school's address)

---

## How it fits together

```
  Your iPhone                         Your server (always on)                 Google
 ┌─────────────────────────┐  HTTPS  ┌───────────────────────────────┐       ┌───────────┐
 │ Home Screen app         │ ──────► │ server/index.js     the API   │ ────► │ Classroom │
 │  public/app.js  screens │         │ server/scheduler.js the clock │ every │ Gmail     │
 │  public/sw.js   alerts  │ ◄────── │ data/db.json        your data │ 2–15  └───────────┘
 └─────────────────────────┘  push   └───────────────────────────────┘ min
```

The **app** on your phone shows your timetable and work. It's a web app added to your Home Screen,
so it opens like a normal app.

The **server** runs all the time. Every 30 seconds it checks whether a lesson or deadline alert is due.
Every 2 minutes it checks Gmail, and every 15 minutes it checks Classroom. When something
happens it sends a **push notification** to your phone, which shows it even when the app is closed.

### What each file does

| File | What it's for |
|---|---|
| `server/index.js` | Starts the web server and lists every API route (add lesson, edit task, settings…). |
| `server/db.js` | Saves all your data in one readable file, `data/db.json`. Default settings live here. |
| `server/reminders.js` | Decides **when** to alert you, and the wording. The most important logic, and fully tested. |
| `server/scheduler.js` | The clock: runs the checks above on a timer and sends the alerts. |
| `server/push.js` | Sends notifications to your devices. |
| `server/google.js` | Google sign-in, Classroom sync and Gmail checks ("Connect Google"). |
| `server/importer.js` | Turns Classroom work and emails into tasks and alerts, whichever way they arrive. |
| `server/apps-script.gs` | The sync script for your school Google account (for schools that block "Connect Google"). |
| `server/auth.js` | The password that keeps the app private. |
| `public/index.html` | The app's page: the tab bar and the pop-up form. |
| `public/app.js` | Everything you see and tap: Today, Timetable, Work and Settings. |
| `public/styles.css` | How it looks. Colours are at the top; dark mode follows your phone. |
| `public/sw.js` | The *service worker*: the background part that shows notifications. |
| `public/manifest.json` | Tells the iPhone the app's name and icon for the Home Screen. |
| `test/` | Automatic checks. Run `npm test` after you change something. |

No frameworks: just HTML, CSS and JavaScript, plus two small libraries
(`express` for the web server and `web-push` for notifications).

---

## 1. Run it on your computer

You need **Node.js 22 or newer** ([nodejs.org](https://nodejs.org)).

```bash
npm install
```

```bash
cp .env.example .env
```

Open `.env` and set at least `TZ` (your time zone) and `APP_PASSWORD`. Then:

```bash
npm run dev
```

Open <http://localhost:3000>, log in and add your timetable. `npm run dev` restarts the server
whenever you save a code change.

Run the automatic checks any time:

```bash
npm test
```

> Notifications on your iPhone need the app on a real `https://` address, so the
> computer version is for building and trying things out. Step 2 puts it online.

---

## 2. Put it online

The server has to run **all the time** (otherwise it can't send alerts) at an **https** address.
Any host that runs a Docker app and keeps a small disk ("volume") works. These steps use
[Railway](https://railway.com) because it's simple. Button names may differ slightly.

1. Put this folder in a **private** GitHub repository (`data/` and `.env` are already excluded by `.gitignore`).
2. On Railway: **New Project → Deploy from GitHub repo** and pick it. It finds the `Dockerfile` by itself.
3. Add a **Volume** to the service with mount path **`/data`**. This is where your timetable and work are saved;
   without it they'd be wiped on every update.
4. In **Settings → Networking**, click **Generate Domain**. You get something like `https://school-planner-production.up.railway.app`.
5. In **Variables**, add:
   - `TZ` = your time zone, e.g. `Europe/London`
   - `APP_PASSWORD` = a long password
   - `BASE_URL` = the address from step 4 (no slash at the end)
   - `VAPID_SUBJECT` = `mailto:` followed by your email address
6. It redeploys by itself. Open the address and log in.

Railway charges a small monthly amount (check their current pricing). Other options: Fly.io, Render
(a **paid** plan: free plans that "sleep" when unused would stop your alerts), a small VPS,
or a Raspberry Pi at home with a Cloudflare Tunnel.

---

## 3. Install it on your iPhone

1. Open your app's address in **Safari** and log in.
2. Tap **Share** (the square with an arrow) → **Add to Home Screen** → **Add**.
3. Open **Planner** from your Home Screen and log in once more (Home Screen apps keep their own login).
4. Go to **Settings → Turn on notifications** → **Allow**.
5. Tap **Send a test notification**. You should get one within a few seconds.

Needs iOS 16.4 or newer. If a Focus mode is on, add Planner to its allowed apps.

---

## 4. Connect Google Classroom and Gmail

> **Read this first: your school decides.** School Google accounts are managed by the school's
> IT admin, who controls which apps can connect to them. For students under 18, Google blocks
> apps the school hasn't approved by default. If you see **"Access blocked"** or
> **"admin_policy_enforced"**, ask your school IT team to allow the app: give them the
> *Client ID* from step 7 below. Everything else in the app works without Google, and you can
> add Classroom work by hand.
>
> This also assumes your school email is Gmail, which is usual for schools on Google Classroom.

### Create your Google "app" (one time, about 10 minutes)

1. Go to <https://console.cloud.google.com>. Use a **personal** Google account: school accounts
   usually aren't allowed to create projects.
2. Create a project called **School Planner**.
3. **APIs & Services → Library**: search for and **Enable** both **Google Classroom API** and **Gmail API**.
4. **OAuth consent screen** (newer consoles call it **Google Auth Platform**):
   - App name **School Planner**, your email as the support and contact email.
   - Audience / user type: **External**.
   - Under **Test users**, add your **school email address**.
5. **Credentials** (or **Clients**) → **Create credentials → OAuth client ID** → type **Web application**.
6. Under **Authorized redirect URIs** add:
   - `https://YOUR-APP-ADDRESS/auth/google/callback` (your address from step 2)
   - `http://localhost:3000/auth/google/callback` (for trying it on your computer)
7. Copy the **Client ID** and **Client secret** into the `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
   variables (Railway → Variables, or your `.env` file). The app restarts.

### Connect

In the app: **Settings → Connect Google** → choose your **school** account.

Google will say **"Google hasn't verified this app"**. That's expected, because it's your own app.
Tap **Advanced → Go to School Planner** and allow access. Your Classroom work appears in **Work**
within a minute, one section per class.

**What the app can see:** your Classroom assignments, plus the sender and subject of new emails.
It can't open or send emails, or change anything in Classroom.

### Stop Google logging you out every week

While your Google project is in **Testing**, Google ends the sign-in after 7 days. The app
notifies you ("Reconnect Google") when that happens. To stop it, go to the **Audience** page and
click **Publish app**. An app only you use doesn't need Google's review; you just keep seeing the
"unverified" warning when you connect.

### If your school blocks "Connect Google": use the sync script

Many schools block outside apps from student accounts ("Access blocked … access_not_configured").
A small Google Apps Script that runs *inside* your school account usually still works, and does the same job:
every 10 minutes it sends your Classroom work (and whether you've handed it in) plus the sender and
subject of new emails to your Planner. The code is in `server/apps-script.gs`, and the Planner receives it at
`/api/import`, protected by a secret import key.

1. On a computer, open your Planner, log in and go to **Settings → Google Classroom & Gmail**.
2. Click **Copy script**: it has your Planner's address and import key filled in.
3. At **script.google.com** (signed in with your school account) create a project and paste the script over the code.
4. Next to **Services**, click **+** and add **Google Classroom API**.
5. **Save**, choose **setup** in the function menu, click **Run** and allow access.

To check it's working, look at **Executions** in the script editor, or "Last sync" in the Planner's Settings.
To stop it, run **stop**. If the key ever leaks, click **New key** in Settings and copy the script again.

---

## Making changes yourself

| I want to… | Look in |
|---|---|
| Change the wording of an alert | `server/reminders.js` (lessons and deadlines), `server/scheduler.js` (email and Classroom) |
| Change when alerts happen by default | `DEFAULT_SETTINGS` in `server/db.js` |
| Add a new setting | `DEFAULT_SETTINGS` in `server/db.js` → the `PUT /api/settings` route in `server/index.js` → `viewSettings()` in `public/app.js` |
| Check email or Classroom more or less often | `startScheduler()` in `server/scheduler.js` |
| Change colours | the top of `public/styles.css` (and `PALETTE` in `public/app.js` for subject colours) |
| Change a screen | `viewToday()`, `viewTimetable()`, `viewWork()`, `viewSettings()` in `public/app.js` |
| See everything the app has stored | `data/db.json` |

A good habit: after a change, run `npm test`, then try it in the browser with `npm run dev`.
If you change `public/sw.js`, bump `CACHE` at its top (e.g. `planner-v2`) so phones pick up the new version.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| No notifications at all | Opened from the **Home Screen** (not Safari)? iOS 16.4+? iPhone **Settings → Notifications → Planner** allowed? Try **Send a test notification**. |
| Alerts come at the wrong time | Set `TZ` to your time zone, e.g. `Europe/London`. |
| Notifications stopped after reinstalling the app | Open it and tap **Turn on notifications** again. |
| Logged out on every device | Changing `APP_PASSWORD` logs everyone out on purpose. Log in again. |
| "Reconnect Google" alert | Settings → **Reconnect Google** (see "Stop Google logging you out every week"). |
| Connecting Google fails inside the Home Screen app | Open the site in Safari, log in and connect there. You only need to do it once. |

## Ideas for next steps

- Week A / Week B timetables (common in UK schools)
- Term dates, so lesson alerts switch off by themselves in the holidays
- Choose your own colour for each subject
- A "focus timer" for homework sessions
