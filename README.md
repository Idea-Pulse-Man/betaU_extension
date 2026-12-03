# betaU

The romva.space Upwork scraper (Chrome extension). It reads Upwork jobs (title, description, pay, skills, activity and
the client) and saves them to your romva account. They show up on romva's **Upwork Jobs** and **Upwork Dashboard**
pages.

## Branches

- `dev`: development. All work goes here.
- `main`: deploy. Merge `dev` into `main` to release.

## Install

1. Chrome → `chrome://extensions` → turn on **Developer mode**.
2. **Load unpacked** → choose this `betaU` folder.
3. Click the betaU icon, paste your **Upwork token** (it starts with `rmu_`) and click **Sign in**. There is no email or
   password.

An Upwork Admin makes the token on romva: **Upwork → Tokens** → choose the user → **Generate token**. It is shown once.
The jobs saved with it belong to that user. When it expires or is revoked, or the user loses Upwork access, betaU signs
out, stops watching and says why. **Sign out** only forgets the token in this Chrome; revoke it on romva to stop it.

The romva address is `https://romva.space`. To use a local server, open **Server** on the sign-in form (for example
`http://localhost:4000`).

## Use

| What | How |
|---|---|
| Save one job | Open a job on Upwork (its own page, or the details panel of a search / Find Work page), then click the green **Save to romva** button at the bottom right, or press **Alt+Shift+S**, or use the popup |
| Watch a page | Open an Upwork search or Find Work page → popup → **Watch this page**. betaU opens each job it has not seen, a few tabs at a time, saves it, closes it, and reloads the page every few minutes for new ones. **Stop watching** in the popup, or close that tab |
| Filters | Popup → **Filters** → **Edit**. A watch saves only the jobs that match. **Search Upwork with these and watch** opens an Upwork search made from them and watches it |
| Settings | Popup → **Watch settings**: tabs at once (1–5, default 1), reload every 5–60 minutes (default 10) |

A job saved again is updated on romva. Its status and notes there are kept.

### Filters

Keywords (any of / none of), job terms (hourly or fixed, pay, period, hours, experience), client details (payment
verified, review score, reviews, spend, hires, hire rate, country), freelancer location, and competition and time
(proposals, posted time, Connects). A job must match every option chosen.

- A job is checked on the list first. When its card already rules it out, it is not opened. Otherwise it is opened and
  checked in full before it is saved.
- A detail the job does not state does not rule it out. Two switches differ: jobs that show no pay (kept unless
  switched off), and new clients with no reviews, hires or spend (left out by any client minimum unless switched on).
- Jobs that did not match are not opened again until the filters are saved again; then they get another look.
- Saving a job by hand ignores the filters.
- The Upwork search carries only the options Upwork has itself (`searchUrl` in `lib/filter.js`); the rest are checked
  by betaU.

betaU remembers the jobs this Chrome has seen: saved ones, ones it could not read, and ones already on romva when you
sign in. It never opens those again, so a job you delete on romva stays deleted. **Forget the jobs this Chrome has
seen** in Watch settings clears that list.

The popup shows how many jobs were saved today, the watch's counts (saved, waiting, open, no match, failed), the last job with
how many of its details were found (and which were not), and an activity log with **Clear**.

## How a job is read

Two sources, merged in `lib/upwork-parse.js`:

1. Upwork's own page data (`window.__NUXT__`), read in the page's world (`grabState` in `background.js`).
2. The page's visible text ("Proposals: 10 to 15", "$45.00 - $70.00 Hourly", "Payment method verified", ...) and a
   few page elements (title, description, skills, client country), read by `content.js`.

Upwork does not show the client's name. It is taken from "Client's recent history": the first name most freelancers use
in their reviews ("Allan is one of the best clients…"). What the client wrote ("To freelancer: …") is left out, so a
freelancer's name is not taken. When no review names the client clearly, the name stays empty.
Before a job is saved, every review is opened first (`lib/reviews.js`): "View more" is pressed until no more come, for up
to 20 seconds. Only buttons in "Client's recent history" are pressed. A watch does this only for jobs that match the filters.
The company comes from Upwork's own data when it is there, else from the description when it says it outright
("Company: Acme", "At Acme, we…"). The industry and company size ("Sales & Marketing", "Small company (2-9 people)") are read only
from what "About the client" shows. All are plain text rules: betaU uses no AI and sends nothing to one.

Upwork changes its pages from time to time. When the popup's last job says details were "Not found on the page",
those are the parts to update in `lib/upwork-parse.js` (and `readDom` in `content.js`).

## Tests

```bash
node --test test/*.test.mjs
```

## Files

| File | |
|---|---|
| `manifest.json` | Chrome extension manifest (MV3) |
| `background.js` | Sign-in with a token, saving a job, watching a page |
| `content.js`, `content.css` | On upwork.com: the Save button, the job's visible details, a page's job links |
| `lib/upwork-parse.js` | Reading a job from Upwork's data and from its text; shared by both |
| `lib/filter.js` | The filter options, checking a job against them, and the Upwork search link |
| `filters.html`, `filters.js`, `filters.css` | The Filters page |
| `popup.html`, `popup.js`, `popup.css` | The popup |
| `icons/` | Icons (`python icons/make_icons.py` draws them) |

## romva API used

`GET /api/upwork/token`, `GET /api/upwork/jobs/ids`, `POST /api/upwork/jobs`, each with
`Authorization: Bearer rmu_…`. See the backend README, section 6.13.
