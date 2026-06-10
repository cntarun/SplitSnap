# SplitSnap

Snap a photo of any bill, split it by item or evenly, sort out tax/tip, and hand
everyone a UPI link to pay you back. Runs **entirely in the browser** — no account,
no server, no fees, and nothing ever leaves the device.

This is a web reimagining of the kind of bill-splitting app you'd find on the App
Store, built as a static site you can host anywhere (GitHub Pages, Netlify, or just
opening `index.html`).

## What it does

- **Scan a bill from a photo** — on-device OCR (Tesseract.js) reads the line items
  and prices; tax/tip get pulled out automatically where it can find them.
- **Two split modes** — assign each line to the people who shared it (down to the
  cent), or split the whole bill evenly.
- **Tax, tip & discount** — enter a flat amount or a percentage, spread either by
  each person's share of the bill or evenly.
- **Live receipt** — a running per-person breakdown that always sums exactly to the
  total (rounding handled to the cent).
- **Settle up over UPI** — pick who paid, add their UPI ID, and everyone else gets a
  one-tap "Pay via UPI" button with the exact amount pre-filled.
- **Guest links — no app needed** — share a link that opens a read-only summary with
  pay buttons. The whole split is encoded in the link itself; there's no backend.
- **Recent splits** — past splits are saved locally on the device.

### Intentionally *not* included (and why)

- **Card / Apple Pay / Google Pay processing.** Actually moving money needs a payment
  processor, a merchant account, and money-transmission licensing. SplitSnap uses UPI
  deep-links instead — direct person-to-person, no middleman, no fees.
- **Push-notification reminders & cloud accounts.** These need a server. Everything
  here is deliberately client-only for privacy. (See "Where a backend would plug in"
  below if you ever want them.)

## Run it locally

It's a static site — no build step. Either open `index.html` directly, or serve it
(recommended, so the camera and clipboard APIs behave):

```bash
# any one of these
python3 -m http.server 8080
npx serve .
```

Then visit `http://localhost:8080`.

Run the split-math tests:

```bash
node tests/calc.test.js
```

## Deploy to GitHub Pages

1. Create a new repository on GitHub (e.g. `splitsnap`).
2. From this folder, push the code:

   ```bash
   git init
   git add .
   git commit -m "SplitSnap: initial commit"
   git branch -M main
   git remote add origin https://github.com/<your-username>/splitsnap.git
   git push -u origin main
   ```

3. In the repo on GitHub: **Settings → Pages → Build and deployment → Source:**
   select **GitHub Actions**. The included workflow (`.github/workflows/deploy.yml`)
   publishes the site on every push to `main`.

   *(Alternatively, set Source to "Deploy from a branch" → `main` / `root`.)*

Your app will be live at `https://<your-username>.github.io/splitsnap/`.

## Customizing

- **Default currency** — in `app.js`, the `blankSplit()` function sets
  `currency: 'INR'`. Change it to any code in the `CURRENCIES` list.
- **Add a currency** — append to the `CURRENCIES` array in `app.js`.
- **Colors & type** — all design tokens live at the top of `styles.css` under
  `:root`. The single accent colour is `--accent`.
- **OCR accuracy** — Tesseract is free and private but imperfect; the parser in
  `parseReceiptText()` is heuristic. Always review scanned items. If you ever want
  near-perfect parsing, the cleanest swap is to send the photo to a vision model
  behind your own small proxy (see below) and have it return JSON line items.

## Where a backend would plug in (optional, later)

Three features need a server if you ever want them; the code is structured so each is
an isolated swap:

- **Cloud sync / accounts** — replace the `load()` / `persist()` functions in
  `app.js` (currently `localStorage`) with calls to your API.
- **Reminders / notifications** — add a tiny service that stores a split and emails or
  push-notifies the people who owe.
- **High-accuracy receipt parsing** — replace `handleReceipt()`'s Tesseract call with
  a request to a vision endpoint that returns structured items.

## Privacy

No analytics, no tracking, no network calls except loading the OCR engine from a CDN
the first time you scan. Bills, names, and amounts stay in your browser's local
storage on your own device.

## License

MIT — see [LICENSE](LICENSE).
