# job-quote-bot

A customer sends a WhatsApp message describing a home improvement job. Claude
writes an itemized materials quote. The quote goes back to them on WhatsApp.

Quotes use approximate Lowe's retail prices for the Columbus, Ohio area, add
10 percent for waste, and apply 7.5 percent tax.

```
customer WhatsApp message
    -> doPost writes a row to the Sheet, returns 200 immediately
    -> a one-minute trigger picks up PENDING rows
    -> Claude Haiku 4.5 writes the quote
    -> verifyQuote re-checks every number
    -> the quote is sent back over the WhatsApp Cloud API
```

## The whole system

One Apps Script file and one Google Sheet. There is no server, no tunnel, and
nothing to keep running on a laptop.

| Piece | What it does |
| --- | --- |
| `Code.gs` | The entire backend. Paste it into the Sheet's Apps Script project. |
| A Google Sheet | Storage, conversation memory, and the work queue, all three. |
| Meta WhatsApp Cloud API | Sends and receives the messages. |
| Anthropic API | Claude Haiku 4.5 writes the quotes. |

The Sheet has one tab, `Quotes`, with these columns:

`Time | From | Message | Quote | Status | MessageId | Attempts`

Status moves `PENDING` -> `DONE`, or `PENDING` -> `ERROR` after three failed
attempts. Photos and voice notes are recorded as `UNSUPPORTED`, answered with a
short reply asking for text, then marked `SKIPPED` so they stay out of the
conversation history sent to Claude.

### Why the webhook and the work are split

`doPost` only writes a row and returns. If it called Claude synchronously the
response would take several seconds, Meta would treat that as a failure and
retry, and the customer would get two quotes. Inbound messages are deduplicated
on Meta's `wamid`, and `LockService` stops two trigger runs from processing the
same row at once.

## Checking Claude's arithmetic

Claude writes the quote, so the prices and quantities are its judgment. What the
script can do is re-do every calculation the quote states and refuse to send one
that contradicts itself. `verifyQuote` checks:

- every line total equals quantity times unit price
- the subtotal equals the sum of the line items
- the tax equals 7.5 percent of the subtotal
- the total equals subtotal plus tax
- the quantity matches the stated coverage: waste-adjusted area divided by the
  coverage of one unit, rounded up
- the geometry: a room W by L has a perimeter of 2(W+L) and a floor area of WxL,
  and the waste-adjusted figure is 10 percent above the base area

The geometry check exists because Claude once called 468 the "linear feet of
wall" in a 12x14 room, when 468 is the wall *area* and the perimeter is 52, then
multiplied by the 9 foot ceiling a second time. Every later number agreed with
that figure, so an arithmetic-only check passed an $854 quote for a $158 job.

A quote that fails any check is regenerated rather than sent, up to three
attempts.

**Only definite contradictions are flagged.** A line that cannot be parsed, or
that states no coverage, is left alone. Otherwise a good quote would be blocked
whenever Claude worded something unexpectedly, and the reason would be invisible.

### What it cannot catch

Whether the materials suit the job. A quote listing thinset mortar for a subfloor
replacement is arithmetically perfect and completely wrong. That needs either a
curated material list per job type in the prompt, or a human approving quotes
before they send.

## Setup

### 1. The Sheet

Open the Sheet, `Extensions > Apps Script`, delete everything in `Code.gs`, and
paste this repo's `Code.gs` in its place.

### 2. Secrets

`Project Settings` (gear) `> Script Properties`. Add four:

| Property | Where it comes from |
| --- | --- |
| `ANTHROPIC_API_KEY` | console.anthropic.com |
| `META_ACCESS_TOKEN` | Meta, see below |
| `META_PHONE_NUMBER_ID` | Meta, see below |
| `META_VERIFY_TOKEN` | any random string you invent |

Script Properties live outside the code, so re-pasting `Code.gs` never wipes
them. Property changes take effect on the next run with no redeploy.

### 3. The trigger

Run `setupTrigger` once from the editor and authorize it. That starts the
one-minute processing loop and creates the Sheet tab.

### 4. Meta

At developers.facebook.com, create an app and add the WhatsApp product.
`WhatsApp > API Setup` gives you a test number, its Phone Number ID, and an
access token. Add your own mobile number as a test recipient and confirm the
code. Development mode allows five.

Deploy the script as a Web app (`Execute as: Me`, `Who has access: Anyone`) and
copy the `/exec` URL. Paste it as the webhook Callback URL with your
`META_VERIFY_TOKEN`, then subscribe to the `messages` field.

### 5. Subscribe your WhatsApp Business Account to your app

This step is not in Meta's onboarding flow and its absence is invisible.

Saving the callback URL and subscribing to the `messages` field are **not**
enough. The WhatsApp Business Account itself has to be subscribed to your app.
In the Graph API Explorer, with your app selected:

```
POST {WABA_ID}/subscribed_apps
```

Then `GET` the same path and confirm your app is listed. Meta's own
`WA DevX Webhook Events 1P App` may be there too, which is harmless.

Without this, everything looks correctly configured and real inbound messages
are silently dropped. The symptoms are distinctive:

- the webhook Test button **does** reach `doPost`, because it posts straight to
  your URL and bypasses subscriptions
- outbound sends **do** work, because they use the token and phone number ID and
  involve no webhook
- real incoming messages produce nothing at all, with no error anywhere

## Verifying it works

Run these from the Apps Script editor.

| Function | What it proves |
| --- | --- |
| `testConfiguration` | The four secrets are present and the Sheet is ready. |
| `testClaudeOnly` | Claude works and the quote passes `verifyQuote`. Needs no Meta setup. |
| `testMyOwnJob` | Same, with a job description you can edit. |

`testConfiguration` only confirms a value exists, not that it is valid. The only
real proof of a token is a send that succeeds.

## Cost

- **Hosting** is free. Apps Script.
- **Claude** is roughly $0.002 to $0.004 per quote on Haiku 4.5. There is no
  free tier.
- **WhatsApp** service conversations, where the customer messages first and you
  reply within 24 hours, have a free allowance on Meta's Cloud API. This is why
  the channel is WhatsApp and not SMS: every SMS provider charges per message and
  US carriers require toll-free verification or 10DLC registration.

## Known limits

- The access token from `WhatsApp > API Setup` expires after about 24 hours. A
  permanent one comes from a System User in Business Settings.
- A row is marked `DONE` before the WhatsApp send is attempted, so a failed send
  retries the row and calls Claude a second time.
- `GRAPH_API_VERSION` is pinned. Meta retires versions after about two years.
- Material selection is unverified, as described above.
