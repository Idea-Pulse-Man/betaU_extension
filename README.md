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

### betaU from romva (2.7.0, PLAN.md section 3 C)

- **Build + upload in one go:** double-click `upload.bat`. It runs the build below, then sends the zip to romva
  (`POST /api/upwork/betau`, as Upwork → Tokens does). It signs in with an **Upwork token of an Upwork Admin**
  (romva → Upwork → Tokens → make one for an Upwork Admin); a user's token is refused. The first time it asks for the
  token and keeps it in `%USERPROFILE%\.betau-upload.json` (never in this folder), so later runs ask nothing; a revoked
  or expired token is forgotten and asked for again. `BETAU_UPLOAD_TOKEN` instead of asking. Another server:
  `upload.bat http://localhost:4000` or `ROMVA_URL`.
- **Making a release:** double-click `build.cmd` (or `node tools/build.mjs`). It empties `production/` and writes
  `production/betaU/` (the built extension, for chrome://extensions → Load unpacked) and
  `production/betaU-<version>.zip`: only the extension's own files (the manifest, scripts, pages, styles, icons), the
  scripts without comments or spacing (esbuild, every name kept). Upload the zip on romva: **Upwork → Tokens → betaU → Upload a new betaU (.zip)**. romva keeps only those files even from a zip of
  the whole folder (no .git, tests or notes).
- **Getting it:** each Upwork user downloads the newest on the **Upwork Dashboard** (**Download betaU**), as their own
  copy: `romva-copy.json` carries its id, and betaU sends it with every call (`X-BetaU-Copy`). The Tokens page says
  when a token is used with another user's copy.
- **New version:** romva's token answer says the newest betaU on romva (asked again every 30 minutes); when it is
  newer, the dashboard shows **betaU X is on romva: Download** (to the Upwork Dashboard). Unzip it over the old
  folder and press **Reload** in `chrome://extensions`.

## Use

| What | How |
|---|---|
| Save one job | Open a job on Upwork (its own page, or the details panel of a search / Find Work page), then click the green romva button (bottom left; drag it anywhere, the place is remembered), or press **Alt+Shift+S**, or **Save this job** on the dashboard |
| Watch pages | 1.8.0: **several pages at once** (up to 6), each with its own Watch rules. Open an Upwork search (set Upwork's own filters there: keywords, category, budget…) or a Find Work page, then press the **romva button** on that page (blue ring: not watched; green with a live dot: watched, click to stop) or **Alt+W**, or press **Watch** next to it under *Pick a page to watch* on the dashboard (the betaU icon opens it). betaU reads each new job that matches your filters (in its preview by default: no job tab), saves it, and refreshes the page every few minutes. Changing Upwork's filters on a watched page: the watch follows the new address. A job on two watched pages is read once. **Stop** on the page's card (or **Stop all**), the romva button, or close that tab. **Open an Upwork search with my filters** opens one, not watched yet |
| Waiting jobs | Dashboard → **Waiting jobs** (1.6.8, shown when any wait): each job's title (a link to it on Upwork), what it waits for (*to open*: the watch has not opened it yet; *waiting for / asking Gemini*: read, its quick find in betaU's window; *romva asking …*: the quick find with your API key), and **Remove**: not opened or saved, and kept as seen so the watch does not queue it again (the one asked now has its AI window closed) |
| Filters | Dashboard → the **Filters** sidebar on the left (saved as you change it). A watch saves only the jobs that match. they are shared by every watched page |
| Watch rules | Each watched page's card → **Watch rules** (1.8.0: per page; *Rules for new pages* = what a page starts with): read each new job in **Preview (no tab)** (default, 1.7.0) or **New tab**; refresh the watched page every 2 / 5 / 10 / 15 / 30 / 60 minutes or any other (2–240, default 10); job tabs open at once 1–5 (default 1; New tab only); open the next job (tab) every 4 s (at once) / 10 s / 30 s / 1 / 2 / 5 min or any other (4–600 s), e.g. 5 tabs, one a minute = 5 jobs over 5 minutes; refresh method **Whole page** (reload) or **Search box ( / )** (1.6.3: betaU writes `/`, next time ``, at the end of the search page's search box and presses Enter, so Upwork searches again without a reload; Upwork ignores the sign; if the search does not start, the same search is loaded as an address; the Find Work feed has no search box, so it is reloaded) (2.0.0: **Upwork API** is no longer a refresh method: it is its own watch, see below) |
| Proposal steps | 1.8.3: romva's job page → **Proposal** tab. A step that runs in the AI's window (not on an API key) is asked here, like Find people: in a temporary chat, with the AI's web search **off** (romva says so; step 1 only searches when its switch is on, on My profile → AI per method). The log says *Proposal step 2 (Claude)*. **Run all**'s later steps open in a window that does not take the focus |
| Screening questions | 1.8.5: each saved job also sends the questions Upwork asks with a proposal ("You will be asked to answer the following questions…"), from Upwork's own data or the page's text; none read = "none". romva's proposal step 2 answers them after the cover letter. Jobs saved before 1.8.5: open the job on Upwork and save it again |

A job saved again is updated on romva. Its status and notes there are kept.

### Filters

The dashboard's sidebar (1.6.0, like Vollna's filters), in collapsible sections with a count of what is chosen in each:

- **Keywords**: words or phrases (tags, or one per line), searched in title / description / skills; exclude keywords
  (a switch) and where; **Advanced search mode**: `AND`, `OR`, `NOT`, `"exact phrase"`, `( )`, `word*` (a bad query
  is shown in red and not used).
- **Job terms**: hourly / fixed, hourly rate min–max, fixed budget min–max, hide projects without budget, placeholder
  budgets ($5 or less), filter by the lower value of an hourly range, required Connects min–max.
- **Client details**: client rank (Risky / Medium / Good / Excellent: betaU's own score, 0–100, from payment verified,
  spend, hires, hire rate, rating and reviews; ⓘ in the sidebar shows how), payment verified, spend, hires, rating,
  reviews, hire rate, average hourly rate paid, new clients, preferred / avoided client countries.
- **Freelancer location**: U.S.-only and U.K.-only jobs (include / exclude / only), preferred / avoided location
  qualifications, jobs without a preferred location, your account's country.
- **Freelancer qualifications** (job page only): talent type, English level, Job Success Score, languages.
- **Advanced job preferences**: featured, experience level, project length, hours per week, screening questions,
  attachments.
- **Categories**: Upwork categories to include / exclude. A category takes in all its subcategories (Upwork labels a job with its subcategory: *Web, Mobile & Software Dev* includes *Mobile Development*, *Scripts & Utilities*, *Ecommerce Development*…). Names with a comma of their own stay whole (2.0.1: they were saved cut in two before; such a saved list is joined again when read).
- **Advanced filters**: description length, client registration date (more / less than N months, or dates).
- **Competition and time**: proposals so far, posted in the last N hours.

A job must match every option chosen.

- A job is checked on the list first. When its card already rules it out, it is not opened. Otherwise it is opened and
  checked in full before it is saved.
- A detail the job does not state does not rule it out. Two switches differ: jobs that show no pay (kept unless
  switched off), and new clients with no reviews, hires or spend (left out by any client minimum unless switched on).
- A job that does not match is skipped **before any AI and before romva hears of it**: no quick find, nothing sent.
  The log says `Skipped: <why> · <title>`; it stays in this Chrome.
- Jobs that did not match are not opened again until the filters change; then they get another look.
- Saving a job by hand always saves it and sends it to romva; the toast says when it does not match your filters.
- Talent type, English level, JSS, languages, screening questions, attachments and "featured" are read from the job
  page for the filters only; they are not sent to romva.
- The Upwork search carries only the options Upwork has itself (`searchUrl` in `lib/filter.js`); the rest are checked
  by betaU.

betaU remembers the jobs this Chrome has seen: saved ones, ones it could not read, and ones already on romva when you
sign in. It never opens those again, so a job you delete on romva stays deleted. **Forget the jobs this Chrome has
seen** in Watch settings clears that list.

The dashboard (a full tab since 1.5.3; it was the side panel) shows how many jobs were saved today, the watch's counts (saved, waiting, open, no match, failed), the last job with
how many of its details were found (and which were not), and an activity log with **Clear**.

## How a job is read

Two sources, merged in `lib/upwork-parse.js`:

1. Upwork's own page data (`window.__NUXT__`), read in the page's world (`grabState` in `background.js`).
2. The page's visible text ("Proposals: 10 to 15", "$45.00 - $70.00 Hourly", "Payment method verified", ...) and a
   few page elements (title, description, skills, client country), read by `content.js`.

**Who the client is is read on romva (2.6.0, PLAN.md section 3 B), not here.** Upwork does not show the client's
name; romva's rules (no AI) read it from "Client's recent history" and the description, and the company from the
description when Upwork's own data has none. betaU only sends what the page shows: Upwork's data, the description, the
client's box, and the history as shown (`context.history`, with the "To freelancer:" parts; from the Upwork API refresh,
`context.historyItems`: each review and its freelancer). It sends no name, and no company of its own reading.
Before a job is saved, every review is opened first (`lib/reviews.js`): "View more" is pressed until no more come, for up
to 20 seconds. Only buttons in "Client's recent history" are pressed. A watch does this only for jobs that match the filters.
The industry, company size, city and country ("Sales & Marketing", "Small company (2-9 people)") are read only from what
"About the client" shows. Reading and saving jobs uses no AI and sends nothing to one.

What needs who the client is is decided by romva too: "Hide clients known only by their country" (the switch stays on
the dashboard; betaU sends it with the job), a client searched before with nobody found, and a watch's job whose quick
find found nothing (or did not answer) and that names nobody. romva answers `skip` (before the save) or `skipped` (in
the save's answer), and betaU logs it as a job that does not match.

Upwork changes its pages from time to time. When the dashboard's last job says details were "Not found on the page",
those are the parts to update in `lib/upwork-parse.js` (and `readDom` in `content.js`).

## AI searches you start on romva

On romva's Upwork Jobs, **Find people** (and **Find contact info** with an AI) asks your preferred AI: ChatGPT, Gemini,
Claude, DeepSeek or Grok. With your API key for that AI (Upwork → My profile), romva asks it itself. Without one, betaU asks it
in a new window of this Chrome:

1. The romva page gives betaU only the search's id (`romva-bridge.js`, on romva.space only).
2. betaU reads the question from romva with its own token (`GET /api/upwork/ai-tasks/:id`): only searches of the account
   it is signed in as. A romva page signed in as someone else is told so, and nothing is asked.
3. It opens the AI in a new window, with web search on where it can be (ChatGPT's search hint, DeepSeek's Search switch),
   types the question and waits for the whole answer (`lib/ai-ask.js`).
4. It hands the answer to romva (`POST /api/upwork/ai-tasks/:id/answer`) and closes the window. romva checks it. An answer
   that is not the JSON asked for is asked for once more, in a new chat.

### The quick find before the save (1.5.0)

betaU saves a job in this order:

1. It reads the job by its rules (no AI): the job, the client's box ("About the client": payment, rating, place, jobs
   posted, hire rate, open jobs, spent, hires, average rate, hours, company size, member since) and all their reviews
   (the freelancers' reviews of the client only: the "To freelancer:" part is left out, 1.5.1). The freelancers' reviews of
   the client are also sent apart, one per job with its dates, freelancer and rating, as `context.freelancerReviews`, for
   romva's "Copy reviews" (2.3.1; 2.2.0–2.3.0 sent the client's own "To freelancer:" reviews there, the wrong way round).
   Each past job with both reviews and ratings, marked apart (`byFreelancer`, `byClient`), goes as `context.pastJobs`
   (3.1.3): romva keeps them on the client, for the two copy buttons and the client analysis, never for finding a contact.
   It also sends Upwork's own id of the client's account (`clientUpworkId`, 2.3.0), so romva knows the client again.
   A client romva knows from another job of theirs is never asked about again: `why: 'known'` (people found then) or
   `'nobody'` (nobody found then: a watch skips the job when its page names nobody) — the job is saved at once and romva
   fills in the client's saved name, company, city, people and contact. A watch's job skipped because the AI found
   nothing is told to romva (`POST /api/upwork/quick-find/nobody`), so that client is not asked about again either.
2. It asks romva what to ask your quick-find AI (`POST /api/upwork/quick-find/question`). The question has the title,
   description, the client's box and numbers, and their reviews, and asks for the poster's name, company, city and
   country, and the poster's and the company's CEO or founders with LinkedIn, email and phone.
3. It asks that AI in a window that does not take the focus, then sends the job **once**, with the answer
   (`quickFind: { site, answer }`). romva fills the poster's name, company, city and country where the rules found
   nothing (never over what they found), adds the people, and asks nothing more for the job.

No question (quick find Off, an API key romva uses itself, the job searched before, the client known from another job,
or an older romva): the job is saved at once, as before. Jobs wait one at a time per AI, 15 at most, 30 minutes at most; the AI
has 5 minutes per job. A signed-out AI, a full list or a long wait: the job is saved right away with the reason
(`quickFind: { site, failed }`), shown on romva as the quick find's failure. A watch closes each job's tab when it is
read; its job is saved when its AI answers. A search you start on romva goes first; the waiting job goes back in line.

**Nothing found, skipped (1.6.6).** A watch's job is **not sent to romva** when the quick find answered but found nothing
about the client: no name, poster, company, website, company LinkedIn / email / phone, and nobody under "people" (a city or
country alone does not count), or no JSON at all. The log says "Skipped: … found nothing about the client"; the job stays
seen, so the watch does not open it again. A client name or company betaU read on the page itself counts as found. A job
you save by hand is always saved. An AI that did not answer (signed out, a check, no window, a full list) is not a finding:
the job is saved with the reason, as before.

**With your API key too (1.6.7).** When romva would ask your quick-find AI with your API key (`why: 'key'`), it now asks
**before** the save as well: betaU starts it (`POST /api/upwork/quick-find/run` → a run id), asks for it every 3 seconds
(`GET /api/upwork/quick-find/run/:id`: an extension worker's request may not wait 30 s), then saves the job once with the
answer (`quickFind: { site, answer, via: 'api' }`) or skips it as above. The runs wait in `storage.session` (`apiRuns`), so a
restarted worker goes on with them. romva's search failed: saved with the reason. romva restarted (404): saved at once, and
romva searches after the save. More than 6 minutes, or an older romva: saved without it.

**The quick find's backup (2.1.0).** On romva, My profile → AI per method → **Quick find · backup** (Off until you pick an AI):
the AI that takes a job while the quick find's own AI is busy. romva sends it with the question (`backup: { site, via:
'window', choice }`, or `{ site, via: 'key' }`). The line then has two lanes, one job each at a time:

- A waiting job takes its own AI's window when that is free, else the backup: another AI's window (the same question), or
  your API key on the backup, which romva asks with (`POST /api/upwork/quick-find/run` with `backup: true`). The backup in
  the very window the quick find already uses is no second lane, and is not used.
- A job one lane could not answer (5 minutes, signed out, a check, its window closed, the key failed) goes back to the front
  of the line for the other lane, instead of being saved (or a watch's skipped) without an answer.
- Jobs you save by hand go ahead of the watch's jobs in the line. One already waiting, or asked now, that you save by hand
  is not asked twice: it becomes yours (saved even when nothing is found) and moves ahead.
- The Jobs tab says **Waiting for AI** for a job in line and **Asking AI** only for the one each lane asks now.
- When an AI's window has not answered in its time, the log notes what the window showed first (the page hidden or not,
  questions sent, answers, whether the answer has its end buttons, whether the question is still in the box).

### The quick find romva queues (1.4.0, older betaU)

For a job saved without the question above (an older betaU), after each save romva finds the job poster and the company's CEO or founders without AI, then
asks your quick-find AI (Gemini unless you chose another on My profile, or Off) at the **light** level. With that AI's key
romva asks it itself; without one, the search waits for betaU. betaU takes it a few seconds after the save, and every
minute (`GET /api/upwork/ai-tasks/next`), in a window that does not take the focus, with a light model: ChatGPT GPT-6.2 Sol at
low effort, Claude and DeepSeek without deep thinking; Gemini and Grok with their own default. A search you start on romva
is deep (thinking on, high effort) and goes first: a quick find running then is stopped. When an AI is signed out (or wants
a "verify you are human" check), quick finds wait 30 minutes; romva sends the Telegram alert once. A quick find not taken
in 2 hours is given up.

Since 1.5.2 the model and effort in the window are the ones set on romva's Upwork → My profile → **AI models**, apart for
the quick find and for Find people / Find contact info (romva sends them as `choice` with each search). The light / deep
choices above are only used with an older romva that sends none.

Every call says betaU's version (`X-BetaU-Version`). romva's study log notes the jobs where an AI found the client's
name, company or website in the job's own text and romva's rules missed it; the rules are fixed on romva (one
update.bat), with no new betaU.

One search per AI at a time, 10 minutes at most; different AIs run side by side (1.6.1: a Gemini quick find does not wait for a ChatGPT Find people). When the AI is signed out, or wants a "verify you are human" check, the window
stays open: sign in there and search again. Sign in to your AIs in this Chrome first.

`lib/ai-ask.js` is altv's `ai-ask.js` with betaU's own message names. After altv's changes, make it again with
`node tools/sync-ai-ask.mjs`; never edit it by hand.

OpenAI's terms list automatically extracting ChatGPT's answers as not allowed, so the account could be limited. An API
key on My profile avoids the new window.

## Cloudflare's check (1.6.4)

Upwork sometimes shows Cloudflare's "Just a moment…" / "Verify you are human" page in place of a job or the
watched search page. betaU waits for it instead of skipping the job:

- it usually passes by itself in a few seconds; then the watch goes on by itself (the job is read and saved, the
  next job tab opens);
- no new job tab opens while a check is up (it would only meet the check too);
- still there after 15 s: that tab comes to the front, and the log says to click its box; betaU goes on once it passes;
- a job tab still held after 3 minutes is closed and its job opened once more at the end of the queue (not marked
  seen); held a second time, it is skipped like a page that did not load.

## Filters on the card first (1.7.1)

Before a job is clicked, its card is checked with the search page's own data for it (Upwork keeps it behind each
card: the whole description, every skill, the exact posted time, pay, level, duration, workload, proposals, the
client's country, payment verified, spent, reviews and rating). A card that does not match is never clicked or
opened; the log says "Skipped from the card: title (why)". With that data the card also rules on your words (the whole
description, not only the start the card shows), the description's length and a missing rate. Only what the job
itself shows waits for its preview: the client's rank, hires and hire rate, the freelancer location, qualifications,
screening questions and attachments. A card whose data cannot be read is checked on its text, as before.

## A job read in its preview (1.7.0)

The user's choice: no job tab. One job at a time, the Watch rules' gap apart:

1. betaU clicks the job's card on the watched page, as a person would; Upwork opens its preview (the panel on the right)
   with the full description, the client's box and their reviews;
2. betaU waits until the preview shows that job's title and "About the client", then up to 4 s for "Client's recent
   history"; it presses "View more" there, reads the job (the preview's text, and Upwork's own data for that job's id
   only) and saves it as from a job tab: filters, quick find, romva;
3. it closes the preview: its back/close button, else Escape, else the browser's Back; still open: the watched page is
   loaded again.

The job's card gone from the page (a refresh), or its preview not drawn in 30 s: that job is opened in a new tab
instead ("Not read in its preview … opening it in a new tab instead" in the log). The page is not refreshed while a job
is in the preview. The watched page is usually a hidden tab, where Chrome slows the page's own timers: betaU's
background keeps the time for the waits there.

Tested on a stand-in search page in headless Chrome (real content.js and background.js), not yet on live Upwork:
Upwork's preview panel and its close button were matched from the user's screenshot.

## Watch by Upwork API (1.9.0; 2.0.0 its own panel)

Upwork's search page asks Upwork's API itself: `POST https://www.upwork.com/api/graphql/v1?alias=userJobSearch`,
signed in as you (your cookies, and the headers the page sends). A job's preview or page makes another request for the
job's details. A page watched from the dashboard's **Watch by Upwork API** panel (next to *Pick a page to watch*;
press **Watch by API**: it opens the saved search page in a new tab, 2.8.0; the page is kept in the box above the button and can be changed) is not refreshed: betaU sends those same requests again from that
tab, in the page's own world, instead of reloading the page and clicking each job. Its card says **Upwork API** and its
rules are only *Check for new jobs every …* and *Read the next job every …*; *Rules for new API watches* holds what a
new one starts with (default 5 min and 30 s). A page watch (Watch, the romva button, Alt+W) refreshes by *Whole page*
or *Search box* only. Before 2.0.0 "Upwork API" was a page's refresh method: such a running watch is an API watch, and
a saved default of it became the API watch's minutes (page watches then default to *Search box*).

1. every *Check for new jobs every …* minutes: the page's own search request again. Nothing new: nothing happens on the
   page (no reload, so no Cloudflare check on it). New jobs come with their whole card data and go through the filters
   on the card, as before;
2. each new job that matches: the page's own job-details request, with that job's id. The answer has the job, the
   client's numbers and their whole history (the reviews, for the client's name), and is saved like a job read in its
   preview (filters, quick find, romva). No preview, no job tab.

betaU learns both requests from the page (`gql-hook.js` notes them in the page; the sign-in headers are kept only in
Chrome's session memory, never on disk). The dashboard's watched page says what it has seen: *Upwork API: ✓ job
search · ✓ job details*. Not seen yet, the page's way is used once: the first check searches by the search box, the
first new job is read in its preview; the requests the page makes then are used from then on. A request that stops
working (signed out, Cloudflare's check, an expired sign-in) goes the page's way for that check or that job, and heals
by itself when the page makes the request again.

1.9.1, after thinking it through against the shapes Upwork's web app is known to use:

- the job-details answer (`jobAuthDetails`) is read with the title and id under `opening.info`, the skills under
  `opening.sandsData`, and the questions and qualifications next to `opening` (1.9.0 would not have found the title
  there and gone the page's way for every job);
- when Upwork asks the client's history apart from the job (another request), betaU learns that request too: it
  carries the client's id from the job's answer, so for the next job it is made with that job's client id. Without it
  the client's name comes from the description only (the log says so once, with what to do);
- of several details requests, the one whose answer holds the most (description, client, history) is used;
- the search is asked from its first page with 50 jobs (a page left on page 2, or 10 a page, would miss new jobs);
  a search sorted by relevance is said once in the log (sort it by Most recent);
- Upwork's "too many requests" (429): nothing is reloaded; the check or the job is tried again a minute later;
- refused as signed out: once more with the newest sign-in the page used, before the page's way;
- ids written `%7E…` in a request's address are changed too.

A short copy of each search, details and history answer (no headers, lists cut to 3) is kept in
`chrome.storage.local` `gqlSamples`; for any other request only its name and its answer's top names (they can hold
your messages or profile), to
check betaU's reading of Upwork's fields against the live shapes. `lib/upwork-api.js` reads the answers;
`test/api.test.mjs` tests it on the shapes known so far.

## The API watch is the main one; Keep watching (2.9.0)

The romva button and Alt+W on an Upwork search page now start a *Watch by Upwork API* (on a Find Work page they open
your saved search page and watch that). *Watch as a page* is the second way, on the dashboard.

**Keep watching** (on by default, a switch in the API panel) keeps an API watch going until you press Stop or sign betaU
out (`keep.js`, local `keeps`):

- Chrome restarted, or betaU reloaded or updated: the same search page is watched again (the tab Chrome reopened, or a
  new background tab);
- the watched tab closed, crashed or left Upwork: reopened a minute later (*Forget* on the dashboard lets it go);
- signed out of Upwork: one Telegram alert; the sign-in tab is not touched while it is in front of you; as soon as it
  leaves Upwork's sign-in page, the watch starts again;
- watchdog: no check worked for 3 checks (10 min at least): the tab is reloaded; still nothing: closed and opened fresh.

While it brings a watch back, romva hears "watching" (no alert). Three failed tries in a row are one alert, and it keeps
trying (every 15 min at most).

**The page's sign-in.** Upwork refuses it after a while (401). Then the page searches again in place (a new sign-in),
rechecked a minute later; refused again: the tab is reloaded. How long each sign-in lasted is kept (local `signInLife`,
the last 8, no token). From then on, when the newest one is expected to end before the next check, the page searches
again in place just before. If that gave no new sign-in, betaU stops renewing early on that page. The API card shows the
checks by the API and those that went the page's way, and Keep watching's restarts; the panel shows the sign-in's age
and expected end.

2.9.1, learning how the page renews its sign-in (PLAN.md section 5 3B): each Upwork request's path (a GraphQL one
with its alias), method, status and the names of the cookies its answer sets stay a minute in the worker's memory.
When the page sends a sign-in not seen before, or an answer sets a sign-in cookie, the 20 seconds before are kept in
`chrome.storage.local` `signInRenewals` (the last 20). No address values, headers, cookie values or tokens are kept.

## An API watch reads with betaU's own queries (2.0.6)

After the live test passed (50 jobs, a job in full with 28 of 33 details, the client's name from the reviews), a
*Watch by Upwork API* uses betaU's own queries, not requests learned from the page: every *Check for new jobs every …*
minutes the search with the page's settings (`apiSearch(tabId, pageUrl)`), and each new job that passes the filters on
its card is read in full by `jobAuthDetails` (`readJobFromApi`, only its id is needed, so a job the page's cards showed
is read the same way), then filters, quick find and romva as from a preview. Both are signed in with the page's own
sign-in (noted from Chrome's record of the page's requests; the one that worked last is tried first). No page sign-in
noted yet (betaU or Chrome just started): that check searches once by the page's search box, which notes it. Upwork
refuses every sign-in, or Cloudflare's check: that check goes the page's way, that job is read in its preview. Upwork's
429: the job waits a minute. Watch by API takes search pages only (the Find Work feed has no search settings).
2.0.7: the page's sign-in expired (Upwork answers 401; an API watch never reloads the page, so the page does not renew it
by itself): the page searches once by its search box, which renews it, and the job is read by the API again before any
preview.
Interviewing and invites come in the job in full (`clientActivity`; empty until Upwork counts any).
2.0.9: each job's Connects price is read by the page's own connects query (`gql-query-get-connects-data`,
`jobConnectsPriceFreelancer` with the job's number), and where the freelancer must be (Worldwide / U.S. only / Only
freelancers located in …) from the job's `qualifications` and `workLocation`.

## Test Upwork API (2.0.2)

Upwork's search page sends its search (`userJobSearch`) and a preview sends the job in full (`jobAuthDetails`, alias
`gql-query-get-auth-job-details-v2`) in a way `gql-hook.js` does not see, so a watch could not learn them. betaU now has
Upwork's own queries (`lib/upwork-queries.js`, copied from a signed-in page) and sends them itself. **Test Upwork API**
on the dashboard's *Watch by Upwork API* panel, from your last-used Upwork search tab: the search with that page's
settings (`searchVariablesFromUrl`: `amount`, `category2_uid`, `subcategory2_uid`, `t`, `q`, `sort`; other filters sent by
Upwork's facet names and listed as "to check"), then the newest job in full and its Connects price. Each is tried with every sign-in the tab has (the page's recorded requests, then
its token cookies) until Upwork answers; the result shows which one worked (never the token), how many jobs, and which
of the 33 details came. 2.0.9: the details that did not come are split in two: *Not read* (betaU's fault) and *Upwork
has none for this job* (empty in Upwork's own answer: the other pay type's budget, no rate range set, a client with no
city, company name, average rate, rating or reviews yet, no activity counted yet). The activity query
(`gql-query-get-visitor-job-details`, `jobPubDetails`) is gone: it is the signed-out visitor's query and Upwork refuses
it to signed-in pages, the page's own request included; the test reads the Connects price instead. Nothing is saved to romva and no job is marked seen; the result is kept in `apiTest` and logged. 2.0.3: the search asks no `facets` (Upwork refuses them to the page's tokens). 2.0.4: the tokens a page shows its scripts (`oauth2_global_js_token` …) are refused the job search and the client's details ("not enough oauth2 permissions/scopes"); the page itself uses another sign-in, which betaU now notes from Chrome's own record of the page's requests (`webRequest`, `extraHeaders`; session memory only, `gqlAuth`) and tries first. betaU's own requests carry `x-betau` and are not noted.

## Activity: Jobs and Log (1.9.2)

The dashboard's right column has two tabs:

- **Jobs**: one row per job, newest first. Each row has its status (*Waiting*, *Reading*, *Retrying*, *Asking AI*,
  *Saved*, *Updated*, *Skipped*, *Failed*, *Removed*), its title (a link to it on Upwork) and how it went: read by
  **Upwork API**, in its **Preview**, in a **New tab**, or **Saved by you**. It also shows how its quick find ran (for
  example *Gemini (your API key)* or *Gemini (window)*), the watched page, and the last word (why it was skipped, what
  failed, what comes next). Click a row for its steps, each with its time. Filters: All, In progress, Saved, Skipped,
  Failed. The newest 300 jobs are kept (`chrome.storage.local` `board`). *Clear jobs* empties only this list.
- **Log**: every event, grouped by day, each with a badge (*Problem*, *Saved*, *Skipped*, *AI*, *API*, *Info*); the
  part before the first colon is in bold. The same line several times in a row is shown once with ×N. Filters: All,
  Problems, Saved, Skipped, AI, Upwork API. The tab shows how many problems the last hour had. The newest 400 lines
  are kept.

The tab and filters you pick are remembered. The lists are redrawn only when something changes, so an open row and
the scroll stay where they are.

## Proposal emails from the mail signed in in this Chrome (2.5.0)

On romva (My profile → Mail, or the ▾ beside **Apply** on a job's Proposal tab) a mailbox can be **Mail signed in in
this browser**: Gmail, Outlook.com or Outlook for work or school, with no password. **Apply** with it (or its **Test**):

1. romva makes the email (the final letter in the job's HTML style, the title as the subject, the US cold-email
   footer) and the page gives betaU only its id (`romva-bridge.js`).
2. betaU takes it from romva with its token (`GET /api/upwork/mail-tasks/:id`): once only, so a click never sends
   twice (`mail.js`).
3. It opens the compose page in a window (`lib/mail-compose.js`): Gmail as that account (`authuser`), or Outlook's
   compose link, with To and Subject in the address.
4. In the page (`lib/mail-send.js`): Gmail must be signed in as the mailbox's address (the page title says which); the
   letter goes in as HTML (a paste, else inserted HTML, else written in; never twice); Send is pressed; betaU waits
   until the page shows it went (Gmail's "Message sent", or the compose page closing) and while "Undo" can still take it
   back.
5. It tells romva (`POST …/sent`: the job is marked Applied there; or `…/failed` with the reason) and closes the window.

Signed out (a sign-in page instead of the mailbox) or signed in as another account: nothing is sent, the window stays
in front to sign in there, and romva says why. Send pressed but not seen going out: the window stays, and the reason
says to look in the Sent folder before sending again. One email at a time, 4 minutes at most. The log's **Mail** chip
shows each step.

The email goes out under the account's own name (not the bidder's), with no List-Unsubscribe header; the footer's
"no more emails" line is in every email. Gmail and Outlook may change some of the HTML's look. Tested on stand-in pages
only (`node test/mail-send-page.mjs`), not yet on live Gmail or Outlook.

## The watch and Telegram

While a page is watched, betaU tells romva every minute (`POST /api/upwork/watch`), and once when it stops. A stop you
did not ask for (the watched tab closed, signed out of Upwork), or no word for 15 minutes (Chrome closed), is a
"betaU stopped" Telegram alert on romva (Upwork → My profile → Telegram). Pressing Stop sends nothing.
2.9.0: an API watch Keep watching brings back sends no alert while it does; signed out of Upwork, or 3 failed tries, is
one alert.

## Tests

```bash
node --test test/*.test.mjs
node test/hidden-ai-window.mjs    # 2.4.0, needs Chrome + puppeteer-core
node test/mail-send-page.mjs      # 2.5.0, needs Chrome + puppeteer-core
```

## Files

| File | |
|---|---|
| `manifest.json` | Chrome extension manifest (MV3) |
| `background.js` | Sign-in with a token, reading and saving a job |
| `watch.js` | Watching pages (1.8.0: several, each with its own rules): cards, filters on the card, preview or tab, refresh, Cloudflare, Alt+W |
| `content.js`, `content.css` | On upwork.com: the Save button, the job's visible details, a page's job links |
| `keep.js` | 2.9.0, Keep watching: an API watch brought back until Stop (restarts, closed tab, Upwork sign-in), the watchdog |
| `gql-hook.js`, `gql.js`, `lib/upwork-api.js` | 1.9.0, refresh method "Upwork API": the page's own Upwork API requests noted (page world), sent again from the watched tab, their answers read |
| `lib/upwork-parse.js` | Reading a job from Upwork's data and from its text; shared by both |
| `lib/filter.js` | The filter options, checking a job against them, and the Upwork search link |
| `lib/reviews.js` | Opens every review of the client ("View more") before a job is read |
| `ai.js` | An AI asked in a new window, for a search started on romva |
| `romva-bridge.js` | On romva.space: says betaU is here and whose it is, passes a search's id (and an email's id) on |
| `mail.js`, `lib/mail-compose.js`, `lib/mail-send.js` | 2.5.0: a proposal email sent from the Gmail or Outlook signed in in this Chrome |
| `lib/ai-ask.js`, `tools/sync-ai-ask.mjs` | Typing into an AI and reading its answer: altv's copy, made by the script |
| `filter-panel.js` | The dashboard's filter sidebar |
| `popup.html`, `popup.js`, `popup.css` | The dashboard, a full tab (the betaU icon opens it, or brings the open one to the front) |
| `icons/` | Icons (`python icons/make_icons.py` draws them) |

## Open on Upwork (1.4.1)

romva's **Open on Upwork** buttons ask betaU (through `romva-bridge.js`) to open the job's page in a tab right behind
romva's: romva keeps the focus. Only `https://www.upwork.com/` pages. Without betaU, the browser opens a usual new tab.

## romva API used

`GET /api/upwork/token`, `GET /api/upwork/jobs/ids`, `POST /api/upwork/jobs`, `GET /api/upwork/ai-tasks/next`, `GET /api/upwork/ai-tasks/:id`,
`POST /api/upwork/ai-tasks/:id/answer`, `POST /api/upwork/ai-tasks/:id/failed`, `GET /api/upwork/mail-tasks/:id`,
`POST /api/upwork/mail-tasks/:id/sent`, `POST /api/upwork/mail-tasks/:id/failed` (2.5.0) and `POST /api/upwork/watch`, each with
`Authorization: Bearer rmu_…`. The token opens nothing else. See the backend README, section 6.13.
