# SafeLinks security audit — free internet / unpaid fees / tampering

Tested on the local copy (backend + Postgres + virtual MikroTik CHR 7.25 + a test phone).
"Fixed" means the attack was run again after the fix and failed.

| # | Attack | Who | Before | Now |
|---|--------|-----|--------|-----|
| 1 | Reseller approves cash/transfer payments in "Pending payments": customer online, no fee | Reseller | No fee recorded | Fee owed on every approval (tested: ₦150 on a 30-day plan) |
| 2 | List a plan at ₦1, print vouchers, sell for ₦100 cash | Reseller | Fee 5% of ₦1 | Minimum fee per voucher and per day of access, set by Super Admin per plan (default ₦2 / ₦5 per day) |
| 3 | Change plan price after printing vouchers | Reseller | Fee on new price | Price fixed when printed |
| 4 | 100% (or 99%) promo code + collect cash in hand | Reseller | No fee | Fee owed on the discounted part |
| 5 | Bind many devices to one voucher (Clients page) | Reseller | Unlimited, no fee for printed vouchers | Limited to the plan's device count; a printed voucher counts as sold |
| 6 | Switch an expired voucher or unsold scratch card back on | Reseller | Allowed | Refused |
| 7 | Read the router admin password (dashboard, setup file) and change the router by hand | Reseller | Shown on dashboard and inside the setup file | Router makes its own password and reports it only to SafeLinks; only Super Admin can see it |
| 8 | Add a router by hand and get its secret key ("Run installer" manual path) | Reseller | Allowed | Refused; only the SafeLinks setup adds routers |
| 9 | Block SafeLinks at the modem so disconnect orders never arrive | Reseller | Customers stay online forever | After 3 hours without contact, vouchers nobody has started stop working (no new sales); paid customers finish their time. If Supabase says SafeLinks is down for everyone, nothing is paused. Count survives reboot; everything returns when contact does |
| 10 | Re-pair the router, reconnect, or push logins while service is paused for unpaid fees | Reseller | Several paths put customers back online | Blocked at one central point |
| 11 | Move the router to a new account to leave fees behind | Reseller | Allowed | Refused while fees are unpaid |
| 12 | Print vouchers before a fixed licence expires and sell them for months | Reseller | Worked | Unsold printed vouchers stop when the licence lapses, work again on renewal |
| 13 | Share one paid login through a second router / phone hotspot | Customer | Worked | Blocked (packets leave the router with TTL 1) |
| 14 | Reach the router's login (Winbox/SSH) from the WiFi without paying | Customer | Open | Closed; telnet, FTP, API, MAC-Winbox, discovery off |
| 15 | Guess voucher codes | Customer | No limit | Limited per network and per business |
| 16 | Payment verify accepting less than the price / another provider | Customer | Not checked | Amount, currency and provider must match |
| 17 | Guess the Super Admin password from many addresses (fake X-Forwarded-For) | Anyone | Limit bypassable | Per-account lock (8 tries / 15 min) and the faked header is ignored |
| 19 | Open a new account to walk away from unpaid fees | Reseller | Just sign up again | Each account must verify a WhatsApp number and email by code; a verified number or email can only belong to one account |
| 20 | Printed voucher used and logged out before the router reports it | Reseller | Never counted | Router reports every used login every 10 minutes |
| 18 | Forge a login token if JWT_SECRET is missing | Anyone | Public default secret | Random secret in production |
| 21 | Pay ₦1 for any reseller's top subscription plan | Anyone | Subscription payment took the price, plan and reseller from the browser, with no login | Login required; price and plan worked out on the server; activates only the logged-in reseller |
| 22 | Buy a WiFi plan for ₦1 through the general payment endpoint, money skipping the reseller | Anyone | Same endpoint accepted customer "voucher" payments | Closed; customers pay only through the WiFi page, priced on the server and split through the reseller's subaccount |
| 23 | Customer money landing in SafeLinks' account | Reseller without a payout account | Online payments ran without a subaccount | A payout bank account (Paystack subaccount) is a required verification step; without one the WiFi page offers vouchers only |
| 24 | New account with the same bank account to dodge fees | Reseller | Just sign up again | A payout bank account can belong to one SafeLinks account only |

Earlier this session: admin plan editing and the live router list had no login check (fixed).

## What software cannot stop
- Someone with the router in their hands can hold the reset button. That wipes SafeLinks completely: no portal, no payments, and the router shows offline to Super Admin. They are then running their own WiFi without SafeLinks.
- A paid customer's device MAC address can be copied by another device on the same WiFi (true of every hotspot).
- Very technical customers can tunnel slowly through DNS before paying.

## After deploying
Routers set up before this update still have their old settings (and the old password resellers may have seen). Press **Reset & lock** next to each router in Super Admin → Routers (or the reseller presses "Reset & set up again") to give them the locked setup.

## Outage protection (how the router tells "SafeLinks down" from "SafeLinks blocked")
Supabase checks https://safelinks.com.ng/health every minute (pg_cron + pg_net) and publishes only the age of the last good check (view `safelinks_status`). A router that can't reach SafeLinks asks Supabase over HTTPS with certificate checking. Last good check under 10 minutes ago means only this router is cut off, so it counts. Otherwise it's a real outage and nothing is counted.

## Reseller verification setup
WhatsApp codes need ONE of these in the hosting settings (.env):
- Meta WhatsApp Cloud API: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and an approved *Authentication* template named `safelinks_code` (or set `WHATSAPP_OTP_TEMPLATE`).
- or Termii: `TERMII_API_KEY` (WhatsApp channel, falls back to SMS).

Email codes use `SMTP_*` settings, or the hosting's own mail server when none are set.
Until a WhatsApp option is set, resellers are not asked for that step (Super Admin shows a warning). Super Admin can also mark a reseller verified: `POST /api/admin/resellers/:id/verified`.
