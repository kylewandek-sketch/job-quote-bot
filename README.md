# job-quote-bot

A customer sends a WhatsApp message describing a home improvement job. Claude
writes an itemized materials quote. The quote goes back to them on WhatsApp.

Quotes use approximate Lowe's retail prices for the Columbus, Ohio area, add
10 percent for waste, and apply 7.5 percent tax.

```
WhatsApp (or SMS) message
    -> doPost writes a row to the Sheet, returns 200 immediately
    -> a one-minute trigger picks up PENDING rows
    -> Claude Haiku 4.5 writes the quote
    -> verifyQuote re-checks every number
    -> the quote goes back on the channel it came in on
    -> reply with an email address and it is sent to the customer
       on letterhead
```

The operator is a handyman, not the customer. He asks for a quote, adjusts it
by replying, and only then forwards it. He is the review step, so the design
aim is to make a wrong quote obvious to him rather than to pretend one can
never be produced.

## The whole system

One Apps Script file and one Google Sheet. There is no server, no tunnel, and
nothing to keep running on a laptop.

| Piece | What it does |
| --- | --- |
| `Code.gs` | The entire backend. Paste it into the Sheet's Apps Script project. |
| A Google Sheet | Storage, conversation memory, the work queue, and the settings. |
| Meta WhatsApp Cloud API | Sends and receives the messages. |
| Anthropic API | Claude Haiku 4.5 writes the quotes. |
| Gmail | Sends the finished quote to the customer. |
| Twilio | Optional second channel for SMS. Dormant until configured. |

### The three tabs

**Quotes** is the work queue, one row per inbound message.

**Company Info** is the letterhead and a few settings: business name, tagline,
phone, email, location, brand colour, sender address, and how long a gap counts
as a new conversation. Everything identifying the business lives here rather
than in the code, so handing this to another contractor means editing cells.

**Materials** fills itself. Every material quoted is recorded with its unit,
the coverage it claimed, its last price and a running count. Nobody is going to
write out every material a handyman might buy, so this collects them from real
jobs instead. A row marked `Verified` is never overwritten.

The Sheet has one tab, `Quotes`, with these columns:

`Time | From | Message | Quote | Status | MessageId | Attempts | Channel | Context`

Status moves `PENDING` -> `DONE`, or `PENDING` -> `ERROR` after three failed
attempts. Photos and voice notes are recorded as `UNSUPPORTED`, answered with a
short reply asking for text, then marked `SKIPPED` so they stay out of the
conversation history sent to Claude. `EMAILED` marks a request to forward a
quote, and `ASKED` a message waiting on an answer about which job it belongs
to.

### Which job are we talking about

Conversation memory is keyed on the phone number, which was right when every
customer had their own. One handyman quoting everything from one phone breaks
that: a kitchen inherits the bathroom he quoted that morning.

A gap in time is the honest signal, so a message more than `Stale Minutes`
after the previous one gets a question first:

> Before I price that up: is this the same job as "Bathroom Subfloor
> Replacement", or a new one? Reply SAME or NEW.

`SAME` carries the thread on. `NEW` marks a boundary in the `Context` column
that history never reaches back past. The description he already sent is kept
and quoted as soon as he answers, so he never types it twice.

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

Whether the materials suit the job, or whether a stated specification is real.
A quote for outdoor carpet came back claiming 25 square feet per roll, which no
carpet is sold as, and every number after that agreed with it perfectly.

Telling the model to ask instead of assume does not fix this. It asks well
enough when a fact is missing from the request, but an invented specification
does not feel uncertain to it, so there is nothing to prompt a question.

Two things work on it instead.

**Every quote ends with its assumptions**, split in two because the two are
corrected differently:

```
Assumptions
Materials
- Outdoor carpet sold in 12 ft wide rolls of 25 sq ft each
Job
- No underlayment needed over the existing concrete
```

A Materials line is a fact about the product, true on every job, worth
correcting once and keeping. A Job line is true of this job only; learning it
as a permanent rule would be worse than learning nothing. This does not prevent
the mistake, it puts it where a tradesman spots it in a second. Both are
stripped from the customer's copy.

**And the Materials tab collects ground truth** as jobs come in, which is what
a later version can check coverage claims against. That is the step that turns
an invented specification from a judgement call into something code can catch.

## Sending a quote to the customer

Reply to a quote with an email address and it goes to that address as a
formatted estimate: letterhead with the logo, the line items in a table, the
totals set apart, in the brand colour from Company Info. The plain text version
rides along for clients that refuse HTML.

The logo is embedded in the message rather than linked, because mail clients
block remote images by default and a broken letterhead looks worse than none.
A `Logo URL` in Company Info overrides the copy built into the script.

Gmail sends as whoever owns the script, so the business address must be a
verified "Send mail as" alias in that account. `testEmailSetup` says which
case you are in without sending anything.

The assumptions and the closing instruction line are always stripped from the
customer's copy. There is deliberately no setting to send them: the handyman
finalises a quote by replying until it is right, and the customer receives only
the finished thing.

## SMS

Built and dormant. `doPost` tells the channels apart by shape, since Twilio
posts a form with a `MessageSid` and Meta posts JSON with an `entry` array, and
replies go back out on whichever channel they arrived on. Phone numbers are
compared on digits alone so `19375551234` and `+19375551234` are one person.

To switch it on, add `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and
`TWILIO_PHONE_NUMBER` to Script Properties and point a Twilio number's webhook
at the same `/exec` URL. It stays inert until then.

Worth knowing before you do: SMS costs a few cents per quote where a WhatsApp
reply inside the 24 hour window is free, and A2P 10DLC registration is
paperwork measured in days. Only worth it if the operator will not use
WhatsApp.

Apps Script cannot read request headers, so Twilio signature validation is not
possible here. Neither is Meta's `X-Hub-Signature-256`.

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
| `testEmailSetup` | Prints the Company Info tab and says whether the business address can be used as the sender. Sends nothing. |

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
- The Materials tab is collected but not yet read back into the prompt.
- Claude words the same material differently between quotes, so near duplicate
  rows can appear in the catalogue. They are harmless and easy to merge.
