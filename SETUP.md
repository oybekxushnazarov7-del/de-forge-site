# DE Forge setup

One person (the owner) does this once. Everyone else just opens the link and creates an account.
Allow about 30 minutes. You need: a GitHub account, a free Supabase account, and for SQL tasks a Windows PC with SQL Server and Python 3.11+.

Your site address will be `https://<github-username>.github.io/de-forge-site/`. Wherever this guide says SITE URL, use that address.

## 1. Create the Supabase project (accounts and sync)

1. Go to https://supabase.com/dashboard and create a **New project** (any name, for example `de-forge`). Choose a database password (you will not need it again) and the region closest to you. Wait until the project is ready.
2. Open **SQL Editor**, choose **New query**, paste the whole content of `setup/supabase_setup.sql`, press **Run**. The result should show `rows_in_forge_progress = 0`.
3. Open **Authentication**, then **Sign In / Providers**, then **Email**. Switch **Confirm email** OFF and save.
   Why: the free Supabase mail service sends only 2 e-mails per hour, so confirmation mails would block sign-ups. Password-reset mails still work.
4. Open **Authentication**, then **URL Configuration**. Set **Site URL** to your SITE URL, and add the same address under **Redirect URLs**.

## 2. Put your Supabase keys into the site

1. In the Supabase project press **Connect** (top of the page), or open **Settings**, then **API Keys**. Copy the **Project URL** and the **Publishable key** (it starts with `sb_publishable_`; the older `anon` key also works).
2. Open `js/config.js` in VS Code and fill in the two values:

   ```js
   supabaseUrl: "https://xxxxxxxxxxxx.supabase.co",
   supabaseKey: "sb_publishable_xxxxxxxxxxxxxxxx",
   ```

   Both values are meant to be public. Each person's data is protected by the row-level security rules from step 1.

## 3. First test on your own computer (before publishing)

1. Open the `bridge` folder and double-click `start_bridge.bat`. The first start installs one Python package (`pyodbc`), finds your SQL Server and prints `Bridge is running`.
2. In Chrome open **http://127.0.0.1:8765/** (the bridge serves a local copy of the site).
3. Create your account, then open **System check**. Press **Build practice database** when it offers to.
4. When every line says `ready`, press **Verify all tasks**. If anything fails, press **Copy report** and send the report to the course author.

## 4. Publish the site on GitHub Pages

1. On GitHub create a **public** repository named `de-forge-site` (no README needed).
2. On the repository page choose **uploading an existing file** and drag in **everything inside** the DE Forge folder (`index.html`, `css`, `js`, `vendor`, `content`, `bridge`, `setup`, the `.md` files). Commit.
3. Open the repository **Settings**, then **Pages**. Under **Build and deployment** choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save. After a minute or two the site is live at your SITE URL.
4. Open the SITE URL in Chrome and sign in. Open **System check**. Chrome asks once whether the site may reach apps on your device: choose **Allow** (this is how the page talks to the bridge).

The bridge trusts only `https://oybekxushnazarov7-del.github.io`. If you host the site under another address, start the bridge with `python de_forge_bridge.py --origin https://your-address`.

## 5. GitHub publishing (solutions repository)

Every learner can connect GitHub in **Settings**. There are two ways.

**Token (works immediately, no owner setup).** In Settings, open *Connect with a personal access token* and follow the three steps shown there. The token can write to one repository only.

**"Connect GitHub" button (optional, nicer for other people).** The owner sets this up once:

1. GitHub: **Settings**, **Developer settings**, **OAuth Apps**, **New OAuth App**.
   - Application name: `DE Forge`
   - Homepage URL: your SITE URL
   - Authorization callback URL: `https://<your-project-ref>.supabase.co/auth/v1/callback` (Supabase shows the exact address in the next step)
   - Leave **Enable Device Flow** unticked. Register, then copy the **Client ID** and generate a **Client secret**.
2. Supabase: **Authentication**, **Sign In / Providers**, **GitHub**: switch it on, paste the Client ID and Client secret, save.
3. Supabase: on the same **Sign In / Providers** page switch on **Allow manual linking**.
4. In `js/config.js` set `githubOAuth: true` and upload the file again.

With the button, GitHub grants the site write access to the learner's public repositories. The access key stays in that learner's browser and is never stored on a server. The token way is narrower: one repository only.

## Updating the course content

An update is a zip with the changed files. It never contains `js/config.js`, so your Supabase keys stay as they are.

1. Unzip it. On the `de-forge-site` repository page choose **Add file**, **Upload files**, and drag in **everything inside** the unzipped folder (not the folder itself). Commit.
2. Wait a minute or two for GitHub Pages, then open the site and press **Ctrl+F5**.
3. Start the bridge and open **System check**. If the practice database is older than the content, press the button that updates it.
4. Press **Verify all tasks** once.

Progress is stored per account in Supabase and is not affected. Tables that you created yourself in the schema `lab` are removed when the practice database is rebuilt.

## Troubleshooting

| What you see | What to do |
|---|---|
| System check: "Supabase is not configured" | `js/config.js` on the site still has empty values. Fill them in and upload the file again. Wait a few minutes for GitHub Pages to refresh. |
| "The progress table is missing" | Run `setup/supabase_setup.sql` in the Supabase SQL Editor (step 1.2). |
| Sign-up says to confirm an e-mail | Switch **Confirm email** off (step 1.3). |
| "No answer from the bridge" | Start `start_bridge.bat` and keep its window open. In Chrome, click the icon left of the address bar, open **Site settings**, and allow access to apps on this device (local network access). |
| Bridge window: "REFUSED request from ..." | The site runs under an address the bridge does not trust. Start the bridge with the `--origin` shown in that message. |
| Bridge: "No SQL Server ODBC driver was found" | Install "ODBC Driver 18 for SQL Server" from Microsoft, then start the bridge again. |
| Bridge cannot find SQL Server | Open SSMS, copy the **Server name** from the Connect window and run `python de_forge_bridge.py --server "THAT-NAME"`. Make sure the Windows service "SQL Server (SQLEXPRESS)" is running. |
| Python tasks do not start | The Python runtime is downloaded from `cdn.jsdelivr.net` on first use (about 10 MB). Check that this address opens on your network. |
| A Supabase free project was paused | Free projects pause after about a week without use. Open the Supabase dashboard and press **Restore**. Work done meanwhile is kept in the browser and syncs afterwards. |
