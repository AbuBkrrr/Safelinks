SAFE_Links on shared hosting (cPanel / similar) with an outside database
========================================================================

This folder is the whole app: the website (public/), the backend (src/),
the startup file (app.cjs) and setup.sh. The database is PostgreSQL, either
outside (Supabase / Neon) or on the hosting if it offers PostgreSQL.

1. Test that the hosting may reach an outside database (Terminal):
     for p in 5432 6543; do timeout 6 bash -c "</dev/tcp/aws-0-eu-west-2.pooler.supabase.com/$p" 2>/dev/null && echo "port $p OPEN" || echo "port $p BLOCKED"; done
   Port 5432 must be OPEN.

2. Supabase: New project (region closest to your users, e.g. London).
   Use a database password of letters and numbers only. Then Connect >
   "Session pooler" and copy the connection string; put your password in
   place of [YOUR-PASSWORD].

3. Fill it from the VPS (SSH into the VPS):
     URL='paste-the-session-pooler-string-here'
     docker exec safelinks_db sh -c 'pg_dump --no-owner --no-acl -U "$POSTGRES_USER" "$POSTGRES_DB"' | docker exec -i safelinks_db psql "$URL?sslmode=require" -q 2>&1 | grep -c ERROR
   It prints the number of errors (0 is ideal).

4. File Manager: upload safelinks-cpanel.zip to your home folder and Extract,
   giving /home/<you>/safelinks-cpanel. Put the safelinks-export folder (from
   the VPS export) inside it to reuse your keys and super admin login.

5. Setup Node.js App > Create Application:
     Node.js version: newest offered (18+)   Mode: Production
     Application root: safelinks-cpanel       Startup file: app.cjs
     Application URL: your domain (leave the path empty)
   Press Create, then Run NPM Install.

6. Terminal: paste the "Enter to the virtual environment" command shown at
   the top of the Node.js app page, then:   bash setup.sh
   Paste the Supabase connection string when asked. Then press Restart.
   Check: https://<your domain>/health  should say {"ok":true,...}

7. Cron Jobs, every 5 minutes (keeps background jobs running):
     curl -s https://<your domain>/health > /dev/null

8. Switch: just before, run step 3 again on an emptied database so no sales
   are lost. Point the domain's DNS at the hosting, turn on SSL, and delete
   the safelinks-export folder/file from the hosting.

Settings live in .env in this folder. After editing it, press Restart.
