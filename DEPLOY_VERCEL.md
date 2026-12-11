# Deploy BountyBai to Vercel with Supabase

## 1. Set up Supabase
1. Create a **new** project at https://supabase.com, region **Southeast Asia (Singapore)**. Save the database password.
2. Open **SQL Editor**, paste all of `supabase/schema.sql`, and click **Run**. It should show `schema_version = 6`.
3. Click **Connect** and copy the **Transaction pooler** string (port 6543).
4. Replace `[YOUR-PASSWORD]` in it with your database password. If the password has symbols
   such as `@ # / ?`, reset it to one with letters and numbers only.

## 2. Set up Vercel
1. Push this folder to GitHub.
2. In Vercel, open the project, then **Settings > Environment Variables**. Add:
   - `DATABASE_URL`: the string from step 1
   - `JOB_FINDER_ADMIN_EMAIL`: your moderator email
   - `JOB_FINDER_ADMIN_PASSWORD`: 8 characters or more
3. Delete any `MYSQL_` variables, then **redeploy**.
4. Open `https://<your-site>/api/health`. It should show `"ok":true`.

Sign in as moderator with the email account, not "Admin login".

## Optional: verify the database certificate
Without `DATABASE_CA` the connection is encrypted but the server certificate is not
checked. To check it, download the certificate from Supabase **Database Settings** and
paste its contents into a `DATABASE_CA` variable in Vercel.

## Run locally
Leave `DATABASE_URL` unset to use SQLite or WampServer as before. Setting it in `.env`
makes your computer use the same Supabase data as the live site.
