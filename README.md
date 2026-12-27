# DE Forge

A 21-day, hands-on training site for data engineers: T-SQL on a real SQL Server and Python in the browser, with accounts, cross-device sync, spaced-repetition reviews and automatic publishing of solved tasks to each learner's GitHub.

- **Set it up:** see [SETUP.md](SETUP.md).
- **Use it:** open the site, create an account, start with *Setup* on the Today page.

## What is in this repository

| Path | Purpose |
|---|---|
| `index.html`, `css/`, `js/`, `vendor/` | The site (static files, no build step) |
| `js/config.js` | The only file you edit: Supabase URL and key |
| `content/` | Course content: one JSON file per day, the data dictionary and the practice database |
| `bridge/` | The helper that lets the site run SQL on the learner's own SQL Server |
| `setup/supabase_setup.sql` | Creates the progress table and its security rules in Supabase |

## How it works

- **Python tasks** run inside the browser (Pyodide) and are checked by automated tests.
- **SQL tasks** are sent to the learner's local SQL Server through the bridge. The learner's result is compared with the result of a reference query executed on the same server. Every run happens inside a transaction that is rolled back, so the practice data stays intact.
- **Progress** is stored per account in Supabase (one row per task, protected by row-level security) and cached in the browser, so work continues offline and syncs later.
- **Formats:** ordinary tickets, *fix the bug*, *predict the output*, spoken interview questions, SSMS labs, and projects in VS Code whose result is checked in SQL Server.
- **Exams:** timed, without hints, on days 7, 14 and 21.
- **Reviews:** tasks marked as drills return after 1, 3 and 7 days to be rewritten from a blank editor.
- **Interview bank:** all spoken questions of the course; the ones you do not know yet come first.
- **GitHub publishing:** each solved task becomes one commit (solution file plus an updated README) in the learner's own repository.
