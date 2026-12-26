SAFE_Links on cPanel
====================

This folder is the whole app: the website (public/), the backend (src/),
the startup file (app.cjs) and setup.sh.

0. If safelinks.name.ng isn't in this cPanel account yet, add it under
   Domains (as an addon domain). Don't change DNS until step 7.

1. PostgreSQL Databases: create a database (e.g. safelinks), a user with a
   strong password, and add the user to the database with ALL PRIVILEGES.

2. File Manager: upload safelinks-cpanel.zip to your home folder and Extract.
   You get a folder named safelinks-cpanel. Upload safelinks-export.tar.gz
   (from the VPS) into that folder too.

3. Setup Node.js App > Create Application:
     Node.js version:        the newest offered (18 or higher)
     Application mode:       Production
     Application root:       safelinks-cpanel
     Application URL:        safelinks.name.ng   (leave the path empty)
     Application startup file: app.cjs
   Press Create. Copy the "Enter to the virtual environment" command at the top.

4. Terminal: paste that command, then run:
     bash setup.sh
   It asks for the database details, writes .env, and restores your data.

5. Back in Setup Node.js App: Run NPM Install, then Restart.
   Check it before moving DNS (in Terminal):
     curl -sk --resolve safelinks.name.ng:443:127.0.0.1 https://safelinks.name.ng/health
   It should print {"ok":true,...}.

6. Cron Jobs (keeps background jobs running): every 5 minutes,
     curl -s https://safelinks.name.ng/health > /dev/null

7. Do a fresh export on the VPS and run setup.sh again just before switching,
   so no sales made in between are lost (it won't overwrite a filled database:
   empty it first). DNS: point safelinks.name.ng (and www) at the cPanel server's IP. Then turn
   on SSL in cPanel > SSL/TLS Status (AutoSSL).

Settings live in .env in this folder. After editing it, press Restart.
