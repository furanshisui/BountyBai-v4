# BountyBai

A local job board for Mati City, Davao Oriental. Employees find and apply for work, employers post jobs and manage applications, and moderators review IDs.

## Run locally

Use Node.js 24 or newer. From this folder, run `npm ci`, then `npm start`, and open <http://127.0.0.1:3000>. The start command loads `.env` if it exists. Use [.env.example](.env.example) as the template when setting up another copy of the project. Local development uses SQLite when `MYSQL_HOST` is blank.

If this copy uses the portable MariaDB configured in your Windows profile, open [start-local-db.cmd](wamp/start-local-db.cmd) after restarting Windows, then run `npm start` in a separate terminal. The database uses port `33306`. If you use Wampserver, start its database from the Wampserver tray menu.

The app includes nine sample listings for browsing. Verified employers can publish live listings in Mati City. Starting the updated app refreshes the sample listings in an existing database. Earlier live listings outside Mati City stay accessible through existing job links and application records.

Use **Explore map** to see the labeled Mati City overview and how many listings match the current filters. In **Post a job**, use the same location in the description and **Workplace map**. A landmark search previews a nearby reference. Choose **Use landmark as exact meeting point** when the job really meets there, or place a pin using the map or coordinates. A barangay search highlights the area. Add a purok separately or search a local address such as `Purok 3, Dahican`. Use **Street map** to check roads and the saved point in OpenStreetMap.

Job details label directions by destination. **Get directions** goes to the workplace pin, and **Directions to landmark** goes to the nearby reference. Barangay areas ask the job seeker to confirm the exact location with the employer. An older pin that conflicts with its listed barangay is flagged for confirmation.

Map boundaries come from [NAMRIA and PSA via OCHA](https://data.humdata.org/dataset/philippines-administrative-levels-0-to-3), licensed under [CC BY 3.0 IGO](https://creativecommons.org/licenses/by/3.0/igo/). The 26 barangay names follow the [PSA’s Mati City list](https://psa.gov.ph/classification/psgc/barangays/1102509000). Barangay pins and validation use simplified geometries from [philippines-json-maps](https://github.com/faeldon/philippines-json-maps/blob/master/README.md). Landmark references use [OpenStreetMap](https://www.openstreetmap.org/copyright) and the [Mati Baywalk Park listing](https://www.mypacer.com/parks/244989/baywalk-mati).

### Create a moderator

Set `JOB_FINDER_ADMIN_EMAIL` and `JOB_FINDER_ADMIN_PASSWORD` in `.env`, then start the site with `npm start`. The server creates the moderator the first time that email is configured in the active database. Existing moderator accounts keep their saved password. Sign in and choose **Review IDs**. A declined applicant can upload a replacement from **Account**. For a local walkthrough, submit a synthetic JPG, PNG, or PDF as a test ID.

For local testing, set `JOB_FINDER_LOCAL_ADMIN_PASSWORD=admin123` in `.env` before the account is created. Open **Log in → Admin login** and enter the username `admin` and password `admin123`. This option is available when the site runs on `127.0.0.1` in development. Use the email-based moderator account for a deployment.

To update the local login, open **Account → Change admin credentials** and enter your current password. You can change the username, the password, or both. Saving signs the local admin out of all sessions. The updated credentials are saved in the database and used after restarts. The value in `.env` enables the feature and supplies the initial password when the account is first created.

### Try the job flow

1. Register one employer and one employee, then approve both as the moderator.
2. As the employer, post a job in Mati City with a category, schedule, description, and daily or package pay.
3. As the employee, find the listing and apply.
4. As the employer, open **Account → Manage applications**, accept the application, and mark it completed when the work is done.
5. Open **My applications** or **Manage applications** to submit feedback. It appears immediately on the other person’s profile. An employee can also rate the job itself. Each side can submit one permanent review per completed application.

Three failed sign-in attempts for the same email lock that login for ten minutes. Only a moderator can access submitted IDs, and the app removes each upload after a decision. Local SQLite records live in `.data/jobs.sqlite`. Set `JOB_FINDER_DATA_DIR` to use another private directory.

### Chat about an application

Once a verified employee applies, the employer and employee can open **Chat** on the application. Employees use **My applications** or **Chat with employer** on the job page. Employers use **Manage applications**. Each chat is private to those two accounts and can be used to confirm the exact meeting point or work schedule. New replies appear while the chat is open.

## Use Wampserver on Windows

1. Start Wampserver and open **phpMyAdmin** from its tray menu. Choose the MySQL or MariaDB server you want BountyBai to use. [Wampserver](https://wampserver.net/)
2. Open the server’s **SQL** tab. Copy the entire [BountyBai SQL script](wamp/bountybai.sql), paste it there, and click **Go**. It creates the `bountybai` database and tables for accounts, ID submissions, sessions, jobs, applications, and reviews. Refresh the sidebar to see the database.
3. From the project folder, run `npm ci`. If `.env` is missing, copy [.env.example](.env.example) to `.env`. Set the `MYSQL_` values to match the database server you selected in phpMyAdmin.
4. Run `npm start` and open <http://127.0.0.1:3000>. BountyBai creates the sample listings and any moderator configured in `.env` in the Wampserver database.

If you already imported the earlier SQL, run the current [script](wamp/bountybai.sql) again before starting this version. A successful import displays `schema_version = 6`.

| Setting | Local value |
| --- | --- |
| `MYSQL_HOST` | `127.0.0.1`. Leaving the setting blank uses SQLite for local development. |
| `MYSQL_PORT` | `3306` by default. Use the port shown for your selected MySQL or MariaDB service. |
| `MYSQL_USER` | `root` by default. Use an account with access to the `bountybai` database. |
| `MYSQL_PASSWORD` | The password for that database user. Leave it empty only if the account has no password. |
| `MYSQL_DATABASE` | `bountybai` |
| `JOB_FINDER_ADMIN_EMAIL`, `JOB_FINDER_ADMIN_PASSWORD` | Optional credentials for creating the first moderator |

Wampserver runs the database. The Node.js process serves the website and keeps database credentials on the server. The SQL script sets up the database structure. Transferring existing SQLite or Supabase records is a separate step.

For future deployment, use a MySQL or MariaDB server reachable from the Node.js host. Apply the same SQL script there and set the `MYSQL_` values in the host’s private settings. `NODE_ENV=production` requires `MYSQL_HOST` and enables secure session cookies, so serve the app over HTTPS. Set `HOST` and `PORT` as required by the hosting platform and use `npm start`.

## Run the checks

From the project folder, run `npm test` with Node.js 24 and Brave installed. Set `BOUNTYBAI_BROWSER` to the path to a Chromium-based browser if needed.

The API and browser checks use temporary SQLite databases and synthetic accounts. The MySQL adapter checks simulate database responses. The runner requires 100% JavaScript line coverage for the application and both database adapters and prints the location of the JSON report.

To check the SQL and the full workflow against MariaDB on Windows, run `node tests/wamp.cjs "C:\path\to\mariadb\bin"` with the `bin` folder from the portable Windows ZIP. The test starts its own database in a temporary folder. [MariaDB Windows ZIP setup](https://mariadb.com/docs/server/server-management/install-and-upgrade-mariadb/installing-mariadb/binary-packages/installing-mariadb-windows-zip-packages)

## Files

| File | Purpose |
| --- | --- |
| `server.js` | HTTP routes, authentication, and moderation |
| `db/` and `wamp/bountybai.sql` | SQLite and MySQL/MariaDB adapters and the SQL script for phpMyAdmin |
| `seed.js` | Sample listings, categories, locations, and education options |
| `public/index.html` and `public/styles.css` | Page layout and responsive styling |
| `public/app.js` and `public/ui.js` | Job search, navigation, and shared icons |
| `public/accounts.js` | Sign-in, registration, profiles, moderator review, and applications |
| `public/maps.js`, `public/maps-data.js`, and `public/maps.css` | Job area maps, boundaries, and styling |

The built-in image generator created `public/bountybai-cafe.jpg` from a prompt for candid editorial photography of two Filipino coworkers at an open-air café near Dahican, with tropical greenery and warm filtered daylight.

## Job lifecycle and registration update

- Registration now requires a phone number (7–15 digits, optional formatting). Existing records are preserved; phone numbers are still private to the account owner or an eligible accepted counterpart.
- Employees cannot submit applications to a job they reported while the report is unresolved or for seven days after submitting it, whichever is longer. The server enforces this rule, including direct requests. Existing application records are not automatically cancelled.
- Employers can fire an accepted employee from Manage applications. The confirmation records `fired` and releases only that employee’s slot. Completed applications also release their slots; reviews and application/chat history remain intact. The listing owner is unchanged.
- If a listing was closed when all positions were filled, it stays closed until the employer explicitly reopens it. Reopening uses the newly available slots; other accepted workers still occupy their slots. The existing one-application-per-worker-per-listing rule remains in place.
- WAMP/MySQL: back up your existing database and rerun `wamp/bountybai.sql` in phpMyAdmin before starting this release. The schema upgrade adds the `fired` application status and records schema version 6 without dropping existing records. SQLite upgrades automatically on startup; back up `.data` first. Keep your existing `.env`.
