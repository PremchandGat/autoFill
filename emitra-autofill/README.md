# e-Mitra Form Autofill (Chrome extension) — version 0.1.0

A Chrome / Edge side-panel extension for e-Mitra shops. It reads a customer's documents once, keeps a customer profile, and fills **any** web form step by step, typing like a person. The customer's documents stay open beside the form so the operator can check each value and copy text from them.

The operator stays in charge: the extension never types captchas or OTPs, never ticks declaration boxes, and never presses Submit.

## Load it in Chrome (2 minutes)

1. Copy the `extension` folder to the shop PC.
2. Open `chrome://extensions` (Edge: `edge://extensions`).
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the `extension` folder.
5. Pin the extension and click its icon. The side panel opens on the right.

Needs Chrome or Edge 120 or newer. To try it without any portal, open `test/forms/portal-like.html` (a 3-step income certificate form with Hindi labels, dependent dropdowns, a captcha and a declaration). `test/forms/big-form.html` is a 180-field scholarship form with marks for every subject; `test/forms/sample-marksheet.png` is a made-up marksheet to scan for it. For a `file://` page, turn on **Allow access to file URLs** on the extension's details page.

## How the operator uses it

1. **Customer** tab: press **New customer** (or search), drop in the customer's PDFs, photos and Word files, tick the consent box beside the button, and press **Scan with AI**. The details fill in by themselves, with names and places in both Hindi and English (a spelling the AI wrote itself is marked **AI spelling**); anything the documents disagree on is listed so you can pick. Check or edit the details below: changes save by themselves.
   Many customers at once: **Customer** → **Add many customers**, drop everyone's documents together, tick consent and press **Read all and make profiles**. The AI works out whose document is whose; move any document that landed with the wrong person, then press **Save customers** once. Pick any of them later from the customer list at the top.
2. First time only: **Create account** with your shop name, email and password, then verify the email. After that, sign in with the email and password. Every new shop can scan 10 documents free; after that, choose a plan (**Settings** → your account). Filling forms with saved customers never costs anything.
3. Open the portal form. The **Fill** tab scans the page by itself, shows every field with the value it will use (fields its rules can't place are matched by AI from their labels alone, once per form), and the customer's documents underneath. Untick or change anything, then press **Fill ticked fields**.
   Upload boxes (photo, signature, caste certificate…) get the right document, fitted by itself to what the form asks (JPG/PNG/PDF, KB limits, pixel size). The photo and signature are cut out of the Aadhaar, PAN or marksheet if none was uploaded; press **Crop** on the row to adjust.
4. Type the captcha or OTP yourself and click Next. The new step is picked up by itself; fill it the same way.
5. After you submit, press **Read number from page** to save the application number and your charge to **History**.
6. **Tools** tab: drop photos or PDFs to crop, save as JPG or PNG within a size (KB), join pictures into one PDF (drag to set the order), or make a PDF smaller. Download the result or add it to the customer.

The next time any operator fills the same form, it remembers which field took which detail.

## How it works

| Part | File | What it does |
|---|---|---|
| Form reader and filler | `extension/content/content.js` | Runs in every frame. Finds inputs, dropdowns, radios, checkboxes, text areas and file inputs, including inside iframes and shadow DOM. Works out each field's label from `<label>`, aria, the table cell beside it, nearby text, placeholder or name. Watches the page for new steps (DOM changes and URL changes). Fills by focusing, setting the value through the browser's own setter, and firing key, input, change and blur events with small human-like pauses. Waits for dependent dropdowns (district, then tehsil) to load. Leaves captcha, OTP, password and declaration fields alone. Highlights filled fields green (yellow when the value needs a check). **Undo** puts the step back. |
| Real keystrokes | `extension/background.js` | A few pages refuse values that scripts set. For those fields, **Type with real keys** uses Chrome's debugger protocol (`Input.insertText`), which the page can't tell apart from a keyboard. Chrome asks for the permission once and shows a "started debugging this browser" bar while it types. Settings can make it automatic or turn it off. |
| Matching | `extension/lib/matcher.js`, `details.js`, `profile-keys.js` | About 55 standard details (name, father's name, date of birth, Jan Aadhaar, address parts, bank, marks…) with English and Hindi words for each. Picks Hindi or English by the field's label, formats dates the way the field asks, matches dropdown options in either language, and learns each form from confirmed fills. In a grid ("Subject / Maximum / Obtained") each field is named by its row and column. `details.js` puts the other details of the documents into the form: marks per subject, totals, certificate numbers. It needs the same class or document, subject and kind of mark, and leaves a field empty with a note when that is not certain. **Ask AI** matches the leftovers by sending only the names of the fields and of the document details, never the values. |
| Documents beside the form | `extension/lib/docs.js` | PDFs drawn page by page with a selectable text layer (pdf.js), so text can be copied straight from the page. Word files shown as text. Photos with zoom and rotate, with the text AI read from them underneath. Above each document, everything AI read from it shows as tags (`lib/tags.js`), marks per subject and totals included: click a tag to copy it, or drag it onto a field of the web page to fill that field. **Pop out** opens the documents in their own window for a wide screen. |
| Photo and signature | `extension/lib/docs.js` | Reads the limit from the field (for example "JPG, max 100 KB" or "20-50 KB") and resizes and compresses the photo to fit before attaching it. |
| Storage | `extension/lib/store.js` | Supabase: sign-in, tables with row level security per shop, and a private bucket for documents. Customers saved on the PC by the first version are moved into the account from the **Customer** tab (`lib/old-local.js`). |
| AI reading | `extension/lib/ai.js`, `lib/prompts.js`, `supabase/functions/emitra-ai`, `_shared/providers.js` | Reads images and PDFs (Hindi and English) and returns the document type, the full text and the details found. The server calls the provider picked in the super admin portal (Claude, OpenAI, Gemini or DeepSeek), so no key is ever in the extension, and each call is charged by the tokens it used. Every answer is saved in the database, even if the panel is closed meanwhile: the same file or form asked again comes back at once and free. **Scan again** reads afresh. |
| Accounts and plans | `extension/sidepanel/account.js`, `supabase/functions/emitra-billing` | Sign-up, email verification, sign-in by email, password reset, balance, and plan payment through Razorpay. |

### Privacy defaults

- The full Aadhaar number is kept only until the browser closes; the saved profile keeps the last 4 digits and a salted hash. A setting can keep it for repeat customers.
- Documents, and the details read from them, delete themselves after 30 days (changeable 1–365). The saved AI answer behind them goes after 7 days or with the document, and never holds a full Aadhaar number. Customers with no fill for a year are deleted.
- History keeps the form, date, application number and charge, never the values typed.
- Every shop sees only its own customers and files (tested, see below).

## Super admin portal

Open `admin/index.html` in Chrome (double-click it), or put the `admin` folder on any web host. It is not part of the extension. It shows nothing without a super admin's sign-in: the `emitra-admin` server function checks every request against the `emitra_admins` table.

- **Overview**: what the AI cost you, money received, balance used and documents scanned, by day and by model, and the latest AI problems.
- **Shops**: every shop with its balance, documents, forms filled, AI cost and payments. **Renew** adds a plan or any amount by hand (UPI, cash), with a note only you see. A minus takes balance back.
- **AI and prices**: the AI provider, model and key, what the provider charges you, what shops pay, and the free documents for a new shop. The key is kept encrypted in Supabase Vault and is never sent back; the portal shows its last 4 letters.

It never shows customers or their documents. AI cost is worked out from the tokens used and the prices saved at that time; the provider's bill is the final figure.

To make someone a super admin, they first need an account with a verified email. Then, in the SQL Editor:

```sql
insert into public.emitra_admins (user_id) select id from auth.users where email = 'name@example.com';
```

## Setting up the server (Supabase)

The extension uses the project `iyttgillvcfhurjjjeps`, which it shares with another app: everything here is named `emitra_…` (files in the private `emitra-docs` bucket), so the two don't touch each other. They do share one list of sign-in accounts. Steps 1, 2 and 5 are done on that project; don't run the SQL again there. Steps 3 and 4 are for the project's owner.

1. **Tables.** Dashboard → **SQL Editor** → run each file in `supabase/migrations`, in order. If any line fails, nothing in that file is applied.
2. **Functions.** From this folder:
   ```
   supabase login
   supabase functions deploy emitra-ai emitra-admin emitra-billing emitra-cleanup --use-api --project-ref iyttgillvcfhurjjjeps
   ```
3. **Super admin and AI key.** Make yourself a super admin (above), then paste the AI key in the portal under **AI and prices**.
4. **Payments.** Dashboard → **Edge Functions** → **Secrets**: `EMITRA_RAZORPAY_KEY_ID` and `EMITRA_RAZORPAY_KEY_SECRET` (start with the test ones). Optional: `EMITRA_CRON_SECRET`, only for the daily clean-up (commented `cron.schedule` at the end of the first SQL file).
5. **Email.** Done: custom SMTP is set up, and the templates in `supabase/templates` are live. Every email carries the code; the link stays for the other app (SnapPrint), except for people who signed up in the extension. To change them, edit and run `build.py` there, then paste the files into Dashboard → **Authentication** → **Emails**. The sender name is one setting for both apps.

### Free documents, plans and prices

- A shop is created on the first sign-in after the email is verified, with 10 free documents. A very long document (over 40,000 input tokens) isn't covered by the free allowance.
- A plan is a one-time payment that adds balance. It does not renew by itself and the balance does not expire. Each scan takes off what it really used: input tokens and output tokens, each at its own rate.
- Change the free allowance and the rates in the portal, and the plans in the `emitra_plans` table. When you change the AI model, set the prices to match it.
- Shops can also write to the email on the plan screen (`SUPPORT_EMAIL` in `extension/lib/config.js`) and pay by UPI or cash; add their balance with **Renew** in the portal.
- There is no payment webhook: the panel asks the server to check with Razorpay after a payment, and again the next time it opens.

Expired documents are deleted whenever a signed-in panel opens.

## Tests

```
cd test
npm install
npm test            # 59 checks: forms, uploads, PDFs, side panel, accounts and plans, super admin portal, AI providers, database rules
npm run sync        # copy prompts.js, profile-keys.js and mask.js to the server functions after changing them
```

What the tests cover: label reading in table layouts with Hindi/English text, matching (including Jan Aadhaar vs Aadhaar), Hindi field detection, date format, radio buttons, district → tehsil dropdowns that load after a delay, captcha and declaration left alone, React-controlled inputs, application number capture, undo, the side panel's new-customer → document → fill → history flow, Aadhaar not stored in full, that one shop can't read or write another shop's data, the free allowance and charging, and that a payment is credited once.

Not covered yet: real government portals, and a real email, AI scan or payment. The tables and functions are live on the project since 23 Dec 2026, and the per-shop access rules and the 10-document limit were checked there.

## Folder map

```
extension/            load this folder in Chrome
  manifest.json
  background.js       side panel, frame scanning, real-keystroke typing
  content/content.js  form reader + filler (runs in every page frame)
  sidepanel/          the panel UI and the pop-out document window
  lib/                matcher, profile keys, documents, storage, AI calls
  vendor/             pdf.js 6.5.438, supabase-js 2.120.1, mammoth 1.13.1 (with licences)
admin/                super admin portal (a web page; never give it to shops)
supabase/
  migrations/         tables, row level security, storage bucket, balance and charging
  templates/          sign-in emails
  functions/          emitra-ai, emitra-admin, emitra-billing, emitra-cleanup
test/
  forms/              local multi-step test portal
  unit/               jsdom and database tests
  sql/                stand-in for Supabase's own tables, used by the database tests
```
