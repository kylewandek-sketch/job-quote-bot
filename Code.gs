// ============================================================
// JOB QUOTE BOT — complete Apps Script backend
// Updated 2026-09-05
//
// Customer sends a WhatsApp message -> this script stores it in the
// Sheet -> Claude writes an itemized materials quote -> the quote is
// sent back to the customer on WhatsApp.
//
// The Sheet is the storage, the conversation memory, AND the work
// queue. Nothing else needs to be running. No server, no tunnel.
//
// ------------------------------------------------------------
// HOW TO INSTALL THIS UPDATE
//
// 1. Open the Sheet, Extensions > Apps Script.
// 2. Select everything in Code.gs and delete it. Paste this whole
//    file in its place.
// 3. Save (Cmd+S).
// 4. Run testConfiguration from the editor. It confirms your four
//    secrets are still set and adds the new "Attempts" header to
//    column G of your existing sheet.
// 5. Deploy > Manage deployments > pencil icon > Version: New version.
//
//    STEP 5 IS NOT OPTIONAL. The live webhook URL keeps running the
//    old code until you do it, and nothing warns you.
//
// Your secrets live in Script Properties, so pasting over the code
// never wipes them. You do not need to re-enter anything.
//
// ------------------------------------------------------------
// WHAT CHANGED IN THIS VERSION
//
// 1. Conversation memory was broken when a customer sent two messages
//    inside the same minute. Both landed in one trigger run, and the
//    second one could not see the first, so the customer got an
//    unrelated new quote instead of an updated one. Statuses now go
//    through setRowStatus, which updates the sheet and the in-memory
//    snapshot together so they cannot drift apart.
//
// 2. A failed row was marked ERROR and never tried again, so one
//    temporary Claude outage lost that customer for good. Rows now get
//    up to MAX_ATTEMPTS tries before giving up.
//
// 3. Photos and voice notes got total silence. They are now recorded
//    and answered with a short reply asking for a text description.
//
// 4. SYSTEM_PROMPT rewritten. It was letting two things through: markdown
//    (**bold**, --- dividers), which WhatsApp does not render so the
//    customer saw the raw characters; and guessed quantities, e.g. 12
//    sheets of plywood for a 168 sq ft floor that needs 6. Quantities are
//    now a forced procedure: area, then waste, then divide by the
//    coverage of one unit and round up.
//
// 5. Added verifyQuote. The prompt asks Claude to check its own work,
//    which is not a guarantee, so the script now re-does the arithmetic
//    itself: every line total, the subtotal, the tax, the total, and the
//    quantity implied by the stated coverage. A quote that contradicts
//    itself is regenerated instead of sent. This is what actually stops a
//    wrong gallon or sheet count from reaching a customer.
//
// 6. Two more prompt rules, after a test quote for a subfloor job came
//    back containing thinset mortar and tile underlayment. The numbers
//    were all correct, which is the point: verifyQuote cannot catch
//    materials that do not belong, only arithmetic that disagrees with
//    itself. So the prompt now forbids materials for a different job, and
//    requires the closing "Reply to add, remove, or change items." line
//    that Claude kept dropping. testClaudeOnly now runs verifyQuote too,
//    so a test in the editor shows what the live bot would decide.
//
// 7. checkGeometry, after a paint quote came back nine times too large.
//    Claude called 468 the "linear feet of wall" in a 12x14 room, when 468
//    is the wall AREA and the perimeter is 52, then multiplied by the 9
//    foot ceiling a second time. Every later number agreed with that
//    figure, so the arithmetic check passed a $854 quote for a $158 job.
//    The script now re-derives the perimeter and the floor area from the
//    room dimensions rather than trusting the Measurements line, and the
//    prompt spells out how wall area is calculated.
//
// 8. Emailing a quote. If a customer replies with an email address, the last
//    quote sent to that customer is emailed there and the address is confirmed
//    back over WhatsApp. The address is spotted in the trigger, before Claude
//    sees it, so it is never mistaken for a job description. The row is marked
//    EMAILED rather than DONE so the address stays out of the conversation
//    history. Needs a new Gmail authorisation the first time it runs.
//
// 9. The email is now a proper quote rather than a copy of the WhatsApp text:
//    letterhead with the logo, the line items in a table, and the totals set
//    apart. The "Reply to add, remove, or change items" line is stripped,
//    since it is an instruction to the handyman, not to his customer. A quote
//    that does not parse falls back to plain text inside the same letterhead
//    rather than being rendered wrongly.
//
// 10. The letterhead moved out of the code into a "Company Info" tab on this
//    spreadsheet: business name, tagline, phone, email, location, brand
//    colour, sender address and subject. Change the letterhead by editing a
//    cell. A blank cell falls back to the default in COMPANY_DEFAULTS, so
//    clearing one by accident cannot send an email with a hole in it. The tab
//    is created automatically the first time it is needed.
//
// 11. Two changes aimed at the one failure nothing could catch: a quote whose
//    arithmetic is perfect but whose premise was invented. A quote for outdoor
//    carpet came back claiming 25 square feet per roll, which no carpet is
//    sold as, and every number after that agreed with it.
//
//    Quotes now end with an Assumptions section listing every specification
//    that was not given by the customer. That does not stop the mistake, it
//    puts it where a tradesman will spot it in a second. It is stripped from
//    the customer's copy.
//
//    That section is split under Materials and Job headings, because the two
//    are corrected differently. How carpet is sold is true on every job and
//    is worth keeping once corrected. Whether this bathroom needs underlayment
//    is true of this job only. Learning the second kind as a permanent rule
//    would be worse than not learning at all.
//
//    And every material quoted is recorded to a Materials tab as it is used,
//    with its unit, coverage claim, price and a running count. The catalogue
//    builds itself out of real jobs instead of being written from memory, and
//    it is the ground truth a later version can check quotes against.
//
// 12. Conversation memory now ends at a job boundary. Keyed on phone number it
//    was right when every customer had their own; with one handyman quoting
//    everything from one phone, a kitchen inherited the bathroom he quoted
//    that morning. A message more than Stale Minutes after the last one now
//    gets "same job as X, or a new one?" first, and his answer either keeps
//    the thread or starts a clean one. The description he already sent is
//    kept and quoted once he answers, so he never types it twice.
//
// ------------------------------------------------------------
// FIRST-TIME SETUP (skip if the bot is already installed)
//
// Project Settings (gear) > Script Properties, add these four:
//   ANTHROPIC_API_KEY     your Claude API key (starts sk-ant-)
//   META_ACCESS_TOKEN     from Meta, see below
//   META_PHONE_NUMBER_ID  from Meta, see below
//   META_VERIFY_TOKEN     any random string you make up now
//
// Then run setupTrigger once to start the every-minute processing.
//
// Meta side, at developers.facebook.com: add the WhatsApp product,
// then WhatsApp > API Setup gives you the Phone Number ID and an
// access token. Deploy this script as a Web app (Execute as: Me,
// Who has access: Anyone), and paste the /exec URL into
// WhatsApp > Configuration > Webhook as the Callback URL with your
// META_VERIFY_TOKEN as the Verify Token. Then subscribe to the
// "messages" field — nothing arrives without that last step.
//
// An unpublished app still works. Development mode gives you a test
// phone number and up to 5 verified recipients, which is enough to
// run the whole bot. Note the token on the API Setup page expires
// after 24 hours; a permanent one comes from a System User in
// Business Settings.
// ============================================================


// ---------- Configuration ----------

var SHEET_NAME = 'Quotes';
var HEADERS = ['Time', 'From', 'Message', 'Quote', 'Status', 'MessageId',
  'Attempts', 'Channel', 'Context'];

// Column positions (1-based) so the code below stays readable.
var COL_TIME = 1;
var COL_FROM = 2;
var COL_MESSAGE = 3;
var COL_QUOTE = 4;
var COL_STATUS = 5;
var COL_MESSAGE_ID = 6;
var COL_ATTEMPTS = 7;
var COL_CHANNEL = 8;
var COL_CONTEXT = 9;

var STATUS_PENDING = 'PENDING';
var STATUS_DONE = 'DONE';
var STATUS_ERROR = 'ERROR';

// A photo or voice note. Gets a short canned reply, never goes to Claude.
var STATUS_UNSUPPORTED = 'UNSUPPORTED';
var STATUS_SKIPPED = 'SKIPPED';

// The customer replied with an email address, asking for the quote to be sent
// there. Not DONE, so buildHistory keeps the address out of Claude's context.
var STATUS_EMAILED = 'EMAILED';

// We asked whether this is the same job as last time and are waiting on the
// answer. The row keeps the job description until he replies.
var STATUS_ASKED = 'ASKED';

// Which way a message came in, and therefore which way the reply goes back.
// Rows written before SMS existed have a blank Channel and are treated as
// WhatsApp.
var CHANNEL_WHATSAPP = 'whatsapp';
var CHANNEL_SMS = 'sms';

// How many times to retry a row before giving up on it.
var MAX_ATTEMPTS = 3;

var UNSUPPORTED_REPLY = 'I can only read text messages right now. ' +
  'Please describe the job in a message and I will send you a quote.';

var NO_QUOTE_YET_REPLY = 'I do not have a quote for you yet. Describe the job ' +
  'and I will send one over, then reply with your email address.';

var CLAUDE_MODEL = 'claude-haiku-4-5-20251001';
var CLAUDE_MAX_TOKENS = 1024;

// Meta retires old Graph API versions after about two years. If sending
// starts failing with a version error, bump this. Current versions are
// listed at developers.facebook.com/docs/graph-api/changelog
var GRAPH_API_VERSION = 'v25.0';

// Emailing a quote. Apps Script sends as whoever owns this project, so the
// business address only appears on the email if it is set up as a "Send mail
// as" alias in that Gmail account. sendQuoteEmail checks and falls back to the
// owner's own address rather than failing. Run testEmailSetup to see which.

// The letterhead itself lives in the "Company Info" tab on this spreadsheet,
// not here. See the Company info section below.

// How close two money amounts must be to count as equal, in dollars.
// Covers ordinary rounding without letting a real error through.
var TOLERANCE = 0.02;

// How many past messages to send to Claude as conversation memory.
// Must be an even number so the history ends on an assistant message.
var MAX_HISTORY_MESSAGES = 4;

var SYSTEM_PROMPT = 'You are a home improvement job estimator. A customer describes a job over WhatsApp and you reply with an itemized materials quote.\n' +
  '\n' +
  'PLAIN TEXT ONLY. This is WhatsApp, not a web page. Never use asterisks, underscores, pound signs, backticks, or a line of dashes. WhatsApp does not render markdown, so the customer sees the raw characters and the quote looks broken. Write headings and totals as ordinary words.\n' +
  '\n' +
  'QUANTITIES. For any material sold in a fixed coverage unit (sheets, boxes, rolls, gallons, cartons, bundles), never estimate the count directly. Work it out:\n' +
  '  1. Find the area or length from the dimensions given.\n' +
  '  2. Add 10 percent for waste on flooring, tile, paint, drywall, lumber sheets, and any cut material.\n' +
  '  3. Divide by the coverage of ONE unit, then round up to a whole unit.\n' +
  'For walls, the area is the perimeter times the ceiling height, and the perimeter of a room W by L is 2 times W plus L. A 12 by 14 room has a perimeter of 52 feet, so with 9 foot ceilings the wall area is 468 square feet. Never multiply by the ceiling height twice.\n' +
  'A 4x8 sheet covers 32 square feet. A gallon of interior paint covers about 350 square feet per coat. State the per-unit coverage in the line item so the customer can check your math.\n' +
  '\n' +
  'Use approximate Lowe\'s retail prices for the Columbus, Ohio area.\n' +
  '\n' +
  'Format every quote exactly like this:\n' +
  '\n' +
  'Job Quote: [Job Title]\n' +
  '\n' +
  'Measurements: [dimensions] = [area], plus 10 percent waste = [adjusted area]\n' +
  '\n' +
  '1. [Item Name] ([coverage per unit]) - [qty] [unit] x $[unit price] = $[line total]\n' +
  '2. [Item Name] - [qty] [unit] x $[unit price] = $[line total]\n' +
  '\n' +
  'Subtotal: $X,XXX.XX\n' +
  'Est. Tax (7.5%): $XXX.XX\n' +
  'Total: $X,XXX.XX\n' +
  '\n' +
  'Prices are estimates based on typical Lowe\'s pricing in Columbus, OH and may vary.\n' +
  '\n' +
  'Assumptions\n' +
  'Materials\n' +
  '- [how a material is sold, when the customer did not say]\n' +
  'Job\n' +
  '- [what you decided about this job, when the customer did not say]\n' +
  '\n' +
  'Reply to add, remove, or change items. If this quote works, reply with an email address and I will send it there.\n' +
  '\n' +
  'The Measurements line is only for jobs with dimensions. Leave it out when there is nothing to measure.\n' +
  '\n' +
  'CHECK BEFORE YOU SEND. Confirm that every line total equals quantity times unit price, and that the subtotal equals the sum of the line totals. A quote that adds up but uses a wrong quantity is worse than an obvious error, because nobody catches it.\n' +
  '\n' +
  'Other rules:\n' +
  '- Quote only what the job as described actually needs. Do not add materials for a related but different job. A subfloor replacement does not need thinset, tile underlayment, or grout. If the customer wants more, they will ask.\n' +
  '- Include the supporting supplies the job does need, not just the main material: adhesive, screws, fasteners, tape, caulk, underlayment.\n' +
  '- When the customer asks to add, remove, or change something, reply with the full updated quote, not just the changed line.\n' +
  '- Keep it short. No preamble, no closing pitch.\n' +
  '- If the request is missing something you need, ask one clarifying question instead of guessing.\n' +
  '- Do not include labor costs unless the customer asks for them.\n' +
  '- Always end with an Assumptions section, then that closing line. It has two headings, Materials and Job, and they are not interchangeable.\n' +
  '- Under Materials, put facts about the products themselves, the kind that are true on every job: how a material is sold, pack size, coverage per unit, roll width. Include the numbers you used. "Outdoor carpet is sold in 12 foot wide rolls of 25 square feet" belongs here.\n' +
  '- Under Job, put what you decided about this particular job because the customer did not say: whether underlayment is needed, joist or stud spacing, number of coats, wire gauge, whether a duct already exists. "No underlayment needed over the existing concrete" belongs here.\n' +
  '- The difference matters because a Materials line is a permanent fact that gets corrected once and kept, while a Job line is true only of this job. Putting a job decision under Materials teaches a wrong rule for every job after it.\n' +
  '- Write "- None" under a heading you have nothing for. Never leave a heading out.\n' +
  '- This section is read by a working tradesman checking you. He can tell at a glance that carpet does not come in 25 square foot rolls, but only if you state the figure you used. Never bury an assumed specification in a line item and leave it out of this list.\n' +
  '- Always finish with this exact line, by itself, every time: Reply to add, remove, or change items. If this quote works, reply with an email address and I will send it there.';


// ---------- Webhook: Meta verification (GET) ----------

// Meta calls this once when you click "Verify and Save" on the webhook
// configuration page. It must echo back the challenge value.
function doGet(e) {
  if (!e || !e.parameter) {
    return ContentService.createTextOutput('Job quote bot is running');
  }

  var mode = e.parameter['hub.mode'];
  var token = e.parameter['hub.verify_token'];
  var challenge = e.parameter['hub.challenge'];

  if (mode === 'subscribe' && token === getSetting('META_VERIFY_TOKEN')) {
    return ContentService.createTextOutput(challenge);
  }

  if (mode || token) {
    return ContentService.createTextOutput('Verification failed');
  }

  return ContentService.createTextOutput('Job quote bot is running');
}


// ---------- Webhook: incoming message (POST) ----------

// This runs the moment a customer sends a message. It only writes the
// message to the Sheet and returns. The slow work (calling Claude,
// sending the reply) happens in processPendingQuotes so that Meta gets
// a fast response and does not retry and double-quote the customer.
function doPost(e) {
  // Twilio posts a form containing MessageSid. Meta posts JSON containing an
  // entry array. That tells the two channels apart, and it decides the reply
  // format too: Twilio wants TwiML and logs an error if it gets JSON.
  var isTwilio = !!(e && e.parameter && e.parameter.MessageSid);

  try {
    if (isTwilio) {
      storeIncomingMessage(extractTwilioMessage(e.parameter));
      return twimlReply();
    }

    if (!e || !e.postData || !e.postData.contents) {
      return jsonReply({ ok: true });
    }

    var body = JSON.parse(e.postData.contents);
    var messages = extractMessages(body);

    for (var i = 0; i < messages.length; i++) {
      storeIncomingMessage(messages[i]);
    }

    return jsonReply({ ok: true });
  } catch (err) {
    // Always answer as if it worked. An error response makes the sender retry
    // the same message, which would create duplicate rows.
    console.error('doPost failed: ' + err);
    return isTwilio ? twimlReply() : jsonReply({ ok: true });
  }
}

// Twilio's form fields. A picture message arrives with no Body, so it is
// recorded as unsupported and answered the same way a WhatsApp photo is.
function extractTwilioMessage(params) {
  var text = params.Body;
  var supported = true;

  if (!text) {
    text = '[media message]';
    supported = false;
  }

  return {
    id: params.MessageSid,
    from: params.From,
    text: text,
    supported: supported,
    channel: CHANNEL_SMS
  };
}

// Pull the messages out of Meta's webhook payload. Meta also sends
// delivery/read status updates through this same webhook, which have no
// "messages" array and should be ignored.
function extractMessages(body) {
  var found = [];

  if (!body || !body.entry) {
    return found;
  }

  for (var i = 0; i < body.entry.length; i++) {
    var changes = body.entry[i].changes;
    if (!changes) {
      continue;
    }

    for (var j = 0; j < changes.length; j++) {
      var value = changes[j].value;
      if (!value || !value.messages) {
        continue;
      }

      for (var k = 0; k < value.messages.length; k++) {
        var message = value.messages[k];

        if (message.type === 'text' && message.text) {
          found.push({
            id: message.id,
            from: message.from,
            text: message.text.body,
            supported: true,
            channel: CHANNEL_WHATSAPP
          });
        } else {
          // A photo, voice note, or location. Recorded so the trigger can
          // send a short reply instead of leaving the customer in silence.
          found.push({
            id: message.id,
            from: message.from,
            text: '[' + message.type + ' message]',
            supported: false,
            channel: CHANNEL_WHATSAPP
          });
        }
      }
    }
  }

  return found;
}

function storeIncomingMessage(message) {
  var sheet = getSheet();

  // Meta re-sends a message if it does not get a fast 200. Skip anything
  // we have already recorded.
  if (messageAlreadyStored(sheet, message.id)) {
    return;
  }

  var status = STATUS_PENDING;
  if (!message.supported) {
    status = STATUS_UNSUPPORTED;
  }

  sheet.appendRow([
    new Date().toISOString(),
    message.from,
    message.text,
    '',
    status,
    message.id,
    0,
    message.channel,
    ''
  ]);
}

function messageAlreadyStored(sheet, messageId) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return false;
  }

  var ids = sheet.getRange(2, COL_MESSAGE_ID, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (ids[i][0] === messageId) {
      return true;
    }
  }

  return false;
}


// ---------- Processing: runs once a minute ----------

function processPendingQuotes() {
  // Stop two overlapping runs from quoting the same row twice.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    return;
  }

  try {
    var sheet = getSheet();
    var lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      return;
    }

    var rows = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();

    for (var i = 0; i < rows.length; i++) {
      var status = rows[i][COL_STATUS - 1];
      var rowNumber = i + 2;
      var phone = rows[i][COL_FROM - 1];
      var channel = rows[i][COL_CHANNEL - 1] || CHANNEL_WHATSAPP;

      if (status === STATUS_UNSUPPORTED) {
        handleUnsupported(sheet, rows, rowNumber, phone, channel);
        continue;
      }

      if (status !== STATUS_PENDING) {
        continue;
      }

      var text = rows[i][COL_MESSAGE - 1];

      // An email address means "send me the quote", not a new job. Caught here
      // so it never reaches Claude, which would try to quote the address.
      var address = findEmailAddress(text);
      if (address) {
        handleEmailRequest(sheet, rows, rowNumber, phone, address, channel);
        continue;
      }

      // If we asked whether this is the same job, this message is the answer.
      var askedRowNumber = findAskedRow(rows, phone, rowNumber);
      if (askedRowNumber) {
        handleJobAnswer(sheet, rows, rowNumber, askedRowNumber, phone, channel,
          text);
        continue;
      }

      // A long silence, and there is an earlier quote that would otherwise be
      // dragged into this one as context. Ask before assuming.
      if (shouldAskAboutJob(rows, phone, rowNumber)) {
        askAboutJob(sheet, rows, rowNumber, phone, channel);
        continue;
      }

      handleOneQuote(sheet, rows, rowNumber, phone, text, channel);
    }
  } finally {
    lock.releaseLock();
  }
}

function handleOneQuote(sheet, rows, rowNumber, phone, text, channel) {
  try {
    var history = buildHistory(rows, phone, rowNumber);
    history.push({ role: 'user', content: text });

    var quote = callClaude(history);

    // Re-do the arithmetic ourselves. Claude gets quantities wrong often
    // enough that a quote must never go out unchecked. Throwing here sends
    // this row through failOrRetry, so it is generated again next minute
    // rather than reaching the customer wrong.
    var problems = verifyQuote(quote);
    if (problems.length > 0) {
      throw new Error('Quote failed the math check: ' + problems.join('; '));
    }

    // Write the quote to the sheet and to our in-memory copy of it, so a
    // later row from this same customer in this same run can see this
    // exchange as conversation history.
    sheet.getRange(rowNumber, COL_QUOTE).setValue(quote);
    rows[rowNumber - 2][COL_QUOTE - 1] = quote;
    setRowStatus(sheet, rows, rowNumber, STATUS_DONE);

    sendReply(channel, phone, quote);

    // Bookkeeping, after the quote is safely away. A failure to record
    // materials must never cost the customer a quote or trigger a retry that
    // would send the same one twice, so it is logged and swallowed.
    try {
      recordMaterials(quote);
    } catch (recordErr) {
      console.error('Could not record materials: ' + recordErr);
    }
  } catch (err) {
    console.error('Row ' + rowNumber + ' failed: ' + err);
    failOrRetry(sheet, rows, rowNumber, phone, err, channel);
  }
}

// Looks for an email address anywhere in the message. A customer replying with
// one is asking for the quote to be emailed, not describing a new job.
function findEmailAddress(text) {
  var match = String(text).match(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/);
  if (!match) {
    return null;
  }
  return match[0];
}

// The most recent quote already sent to this customer. Walks backwards so a
// customer who asked for revisions gets the latest version, not the first.
function findLastQuote(rows, phone, uptoRowNumber) {
  for (var i = uptoRowNumber - 3; i >= 0; i--) {
    if (!samePhone(rows[i][COL_FROM - 1], phone)) {
      continue;
    }
    if (rows[i][COL_STATUS - 1] !== STATUS_DONE) {
      continue;
    }
    var quote = rows[i][COL_QUOTE - 1];
    if (quote) {
      return quote;
    }
  }
  return null;
}

function handleEmailRequest(sheet, rows, rowNumber, phone, address, channel) {
  try {
    var quote = findLastQuote(rows, phone, rowNumber);

    if (!quote) {
      sendReply(channel, phone, NO_QUOTE_YET_REPLY);
      setRowStatus(sheet, rows, rowNumber, STATUS_EMAILED);
      return;
    }

    sendQuoteEmail(address, quote);

    // Record where it went, so the sheet shows what happened on this row.
    sheet.getRange(rowNumber, COL_QUOTE).setValue('Emailed to ' + address);
    setRowStatus(sheet, rows, rowNumber, STATUS_EMAILED);

    sendReply(channel, phone, 'Sent to ' + address + '.');
  } catch (err) {
    console.error('Row ' + rowNumber + ' email failed: ' + err);
    failOrRetry(sheet, rows, rowNumber, phone, err, channel);
  }
}

// Apps Script sends as the account that owns this project. The business
// address is used only if it is a verified "Send mail as" alias in that
// account; otherwise the mail still goes out, from the owner's own address.
function sendQuoteEmail(address, quote) {
  var sendFrom = companyValue('Send From Address');
  var options = { name: companyValue('Email Sender Name') };
  var aliases = GmailApp.getAliases();

  for (var i = 0; i < aliases.length; i++) {
    if (aliases[i] === sendFrom) {
      options.from = sendFrom;
      break;
    }
  }

  if (!options.from) {
    console.error('Alias "' + sendFrom + '" is not set up in this account, ' +
      'so the quote will be sent from the account that owns this script. ' +
      'Run testEmailSetup for details.');
  }

  var plain = stripInternalLines(quote);
  var parsed = parseQuoteForEmail(quote);
  var dateText = Utilities.formatDate(new Date(), Session.getScriptTimeZone(),
    'MMMM d, yyyy');

  // A missing or unreadable logo must not stop a quote going out. The
  // letterhead simply drops the image and keeps the business name.
  var logo = null;
  try {
    logo = logoBlob();
  } catch (err) {
    console.error('Logo could not be built, sending without it: ' + err);
  }

  options.htmlBody = buildQuoteEmailHtml(parsed, plain, dateText, !!logo);
  if (logo) {
    options.inlineImages = { logo: logo };
  }

  var subject = companyValue('Email Subject');
  if (parsed.title) {
    subject = subject + ' - ' + parsed.title;
  }

  GmailApp.sendEmail(address, subject, plain, options);
}

// The logo travels inside the message rather than being linked, because mail
// clients block remote images by default and a broken letterhead looks worse
// than none.
//
// A "Logo URL" in the Company Info tab wins, so a new owner can point at their
// own image without touching the code. If that is blank or cannot be fetched,
// the copy built into the bottom of this file is used instead.
function logoBlob() {
  var url = companyValue('Logo URL');

  if (url) {
    try {
      var response = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (response.getResponseCode() === 200) {
        return response.getBlob();
      }
      console.error('Logo URL returned ' + response.getResponseCode() +
        ', using the built-in logo instead.');
    } catch (err) {
      console.error('Logo URL could not be fetched (' + err +
        '), using the built-in logo instead.');
    }
  }

  if (!LOGO_BASE64) {
    return null;
  }

  return Utilities.newBlob(Utilities.base64Decode(LOGO_BASE64), 'image/png',
    'logo.png');
}

// Writes a status to the sheet and to the in-memory snapshot at the same
// time. Always change a status through this so the two cannot drift.
function setRowStatus(sheet, rows, rowNumber, status) {
  sheet.getRange(rowNumber, COL_STATUS).setValue(status);
  rows[rowNumber - 2][COL_STATUS - 1] = status;
}

// A row failed. Count the attempt and put it back in the queue, unless it
// has already used up its tries. Claude returning "overloaded" is usually
// over within a minute, so a retry saves the job.
//
// Note: a row is marked DONE before the WhatsApp send is attempted, so if
// the send itself fails the retry calls Claude a second time and you pay
// for that quote twice. It is a fraction of a cent, and sends rarely fail.
function failOrRetry(sheet, rows, rowNumber, phone, err, channel) {
  var attempts = Number(rows[rowNumber - 2][COL_ATTEMPTS - 1]);
  if (!attempts) {
    attempts = 0;
  }
  attempts = attempts + 1;

  sheet.getRange(rowNumber, COL_ATTEMPTS).setValue(attempts);
  rows[rowNumber - 2][COL_ATTEMPTS - 1] = attempts;

  if (attempts < MAX_ATTEMPTS) {
    // Leaving it PENDING means the next run picks it up a minute later.
    setRowStatus(sheet, rows, rowNumber, STATUS_PENDING);
    return;
  }

  setRowStatus(sheet, rows, rowNumber, STATUS_ERROR);
  sheet.getRange(rowNumber, COL_QUOTE).setValue(String(err));

  // Out of tries. Tell the customer rather than leaving them waiting.
  try {
    sendReply(channel, phone,
      'Sorry, something went wrong on my end. Please try again.');
  } catch (sendErr) {
    console.error('Could not send error message: ' + sendErr);
  }
}

// A photo or voice note. Send the canned reply and mark it SKIPPED.
// SKIPPED is deliberately not DONE, so buildHistory leaves it out of the
// conversation history sent to Claude.
function handleUnsupported(sheet, rows, rowNumber, phone, channel) {
  try {
    sendReply(channel, phone, UNSUPPORTED_REPLY);
    setRowStatus(sheet, rows, rowNumber, STATUS_SKIPPED);
  } catch (err) {
    console.error('Row ' + rowNumber + ' unsupported reply failed: ' + err);
    setRowStatus(sheet, rows, rowNumber, STATUS_ERROR);
  }
}

// Conversation memory. Reads this customer's earlier completed rows out
// of the Sheet and turns them back into a Claude message list.
function buildHistory(rows, phone, uptoRowNumber) {
  var history = [];
  var current = rows[uptoRowNumber - 2];

  // This message was declared the start of a new job, so nothing before it is
  // relevant.
  if (current && isContextNew(current)) {
    return history;
  }

  // Otherwise history reaches back only as far as the last fresh start.
  var from = 0;
  for (var b = 0; b < rows.length; b++) {
    if (b + 2 >= uptoRowNumber) {
      break;
    }
    if (!samePhone(rows[b][COL_FROM - 1], phone)) {
      continue;
    }
    if (isContextNew(rows[b])) {
      from = b;
    }
  }

  for (var i = from; i < rows.length; i++) {
    var rowNumber = i + 2;
    if (rowNumber >= uptoRowNumber) {
      break;
    }
    if (!samePhone(rows[i][COL_FROM - 1], phone)) {
      continue;
    }
    if (rows[i][COL_STATUS - 1] !== STATUS_DONE) {
      continue;
    }

    history.push({ role: 'user', content: rows[i][COL_MESSAGE - 1] });
    history.push({ role: 'assistant', content: rows[i][COL_QUOTE - 1] });
  }

  // Keep only the most recent exchanges to limit input token cost.
  if (history.length > MAX_HISTORY_MESSAGES) {
    history = history.slice(history.length - MAX_HISTORY_MESSAGES);
  }

  return history;
}


// ---------- Checking Claude's arithmetic ----------
//
// Claude writes the quote, so the quantities and prices are its judgment,
// not something this script can know in advance. What the script CAN do is
// re-do every calculation the quote states, and refuse to send one that
// contradicts itself.
//
// Because the prompt makes Claude print the waste-adjusted area and the
// coverage of one unit ("32 sq ft per sheet"), the quantity becomes
// checkable too: divide, round up, compare. That is the check that catches
// the gallons-and-sheets mistakes.
//
// Guiding rule: only complain about a definite contradiction. If a line
// cannot be parsed, or states no coverage, it is left alone. A quote that
// simply does not state enough to check is not an error, and treating it as
// one would block good quotes whenever Claude words things differently.

function parseMoney(text) {
  var cleaned = String(text).replace(/,/g, '');
  var value = parseFloat(cleaned);
  if (isNaN(value)) {
    return null;
  }
  return value;
}

function closeEnough(a, b) {
  return Math.abs(a - b) <= TOLERANCE;
}

function verifyQuote(quote) {
  var problems = [];
  var lines = String(quote).split('\n');

  var adjustedArea = null;
  var lineTotals = [];
  var subtotal = null;
  var tax = null;
  var total = null;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];

    var areaMatch = line.match(/waste\s*=\s*([\d,.]+)/i);
    if (areaMatch) {
      adjustedArea = parseMoney(areaMatch[1]);
      checkGeometry(line, problems);
      continue;
    }

    var subMatch = line.match(/^\s*Subtotal:\s*\$?([\d,.]+)/i);
    if (subMatch) {
      subtotal = parseMoney(subMatch[1]);
      continue;
    }

    var taxMatch = line.match(/Tax[^$]*\$([\d,.]+)/i);
    if (taxMatch) {
      tax = parseMoney(taxMatch[1]);
      continue;
    }

    var totalMatch = line.match(/^\s*Total:\s*\$?([\d,.]+)/i);
    if (totalMatch) {
      total = parseMoney(totalMatch[1]);
      continue;
    }

    checkItemLine(line, adjustedArea, lineTotals, problems);
  }

  if (subtotal !== null && lineTotals.length > 0) {
    var sum = 0;
    for (var j = 0; j < lineTotals.length; j++) {
      sum = sum + lineTotals[j];
    }
    if (!closeEnough(sum, subtotal)) {
      problems.push('subtotal says $' + subtotal.toFixed(2) +
        ' but the line items add up to $' + sum.toFixed(2));
    }
  }

  if (subtotal !== null && tax !== null) {
    var expectedTax = subtotal * 0.075;
    if (!closeEnough(expectedTax, tax)) {
      problems.push('tax says $' + tax.toFixed(2) + ' but 7.5% of $' +
        subtotal.toFixed(2) + ' is $' + expectedTax.toFixed(2));
    }
  }

  if (subtotal !== null && tax !== null && total !== null) {
    if (!closeEnough(subtotal + tax, total)) {
      problems.push('total says $' + total.toFixed(2) + ' but subtotal plus tax is $' +
        (subtotal + tax).toFixed(2));
    }
  }

  return problems;
}

// Areas are big numbers, so compare them proportionally rather than to the
// cent. One percent, and never tighter than half a square foot.
function areaClose(a, b) {
  var allowed = Math.abs(b) * 0.01;
  if (allowed < 0.5) {
    allowed = 0.5;
  }
  return Math.abs(a - b) <= allowed;
}

function findAll(line, pattern) {
  var found = [];
  var match;
  while ((match = pattern.exec(line)) !== null) {
    var value = parseMoney(match[1]);
    if (value !== null) {
      found.push(value);
    }
  }
  return found;
}

// The Measurements line is where a quote can go wrong before a single price
// is written. Claude has mislabelled a wall AREA as a perimeter and then
// multiplied by the ceiling height a second time, inflating a room nine
// times over. Every quantity downstream was consistent with that number, so
// nothing else could catch it. This re-derives the geometry from the room
// dimensions instead of trusting the line.
function checkGeometry(line, problems) {
  var dims = line.match(/([\d.,]+)\s*(?:x|by)\s*([\d.,]+)/i);
  if (!dims) {
    return;
  }

  var width = parseMoney(dims[1]);
  var length = parseMoney(dims[2]);
  if (width === null || length === null || width <= 0 || length <= 0) {
    return;
  }

  var areas = findAll(line, /=\s*([\d.,]+)\s*(?:sq\.?\s*ft|square\s*feet)/gi);

  // Walls are priced off the perimeter, floors off width times length.
  var isWallJob = /wall|ceiling|high/i.test(line);

  if (isWallJob) {
    var linear = line.match(/([\d.,]+)\s*linear\s*(?:feet|ft)/i);
    if (linear) {
      var stated = parseMoney(linear[1]);
      var perimeter = 2 * (width + length);
      if (stated !== null && !areaClose(stated, perimeter)) {
        problems.push('a ' + width + ' by ' + length + ' room has ' + perimeter +
          ' linear feet of wall, not ' + stated);
      }
    }
  } else if (areas.length > 0) {
    var floor = width * length;
    if (!areaClose(areas[0], floor)) {
      problems.push(width + ' by ' + length + ' is ' + floor +
        ' square feet, not ' + areas[0]);
    }
  }

  // Whatever the base area is, the waste-adjusted figure must be 10% above it.
  if (areas.length >= 2) {
    var base = areas[0];
    var adjusted = areas[areas.length - 1];
    if (!areaClose(adjusted, base * 1.1)) {
      problems.push(base + ' plus 10 percent is ' + Number((base * 1.1).toFixed(2)) +
        ', not ' + adjusted);
    }
  }
}

function checkItemLine(line, adjustedArea, lineTotals, problems) {
  // Only a numbered line is a line item. Without this an Assumptions bullet
  // that happened to mention a price would be counted into the subtotal and
  // the totals check would fail on a perfectly good quote.
  if (!/^\s*\d+\./.test(line)) {
    return;
  }

  // Looking for the pricing part of a line: 6 sheets x $54.98 = $329.88
  // Split on " x $" first. Matching the whole line in one go picks up any
  // stray number in the item name, e.g. the 2.5 in "Deck Screws 2.5 inch".
  var parts = line.split(/\s+x\s+\$/);
  if (parts.length !== 2) {
    return;
  }

  var priced = parts[1].match(/^\s*([\d,.]+)\s*=\s*\$\s*([\d,.]+)/);
  if (!priced) {
    return;
  }

  // The quantity is the number right before the unit, at the end of the
  // left side. The unit is letters only, so a "(1 lb box)" earlier in the
  // name cannot be mistaken for it.
  var counted = parts[0].match(/([\d,.]+)\s+([A-Za-z][A-Za-z.\s]*)$/);
  if (!counted) {
    return;
  }

  var quantity = parseMoney(counted[1]);
  var unitPrice = parseMoney(priced[1]);
  var lineTotal = parseMoney(priced[2]);

  if (quantity === null || unitPrice === null || lineTotal === null) {
    return;
  }

  lineTotals.push(lineTotal);

  if (!closeEnough(quantity * unitPrice, lineTotal)) {
    problems.push(quantity + ' x $' + unitPrice.toFixed(2) + ' is $' +
      (quantity * unitPrice).toFixed(2) + ', not $' + lineTotal.toFixed(2));
  }

  checkCoverage(line, adjustedArea, quantity, problems);
}

function checkCoverage(line, adjustedArea, quantity, problems) {
  if (adjustedArea === null) {
    return;
  }

  // Looking for a stated coverage in square feet, e.g. (32 sq ft per sheet).
  var match = line.match(/([\d,.]+)\s*(?:sq\.?\s*ft|square\s*feet)/i);
  if (!match) {
    return;
  }

  var coverage = parseMoney(match[1]);
  if (coverage === null || coverage <= 0) {
    return;
  }

  var needed = Math.ceil(Number((adjustedArea / coverage).toFixed(6)));

  if (needed !== quantity) {
    problems.push(adjustedArea + ' sq ft at ' + coverage +
      ' sq ft per unit needs ' + needed + ', not ' + quantity);
  }
}


// ---------- Claude ----------

function callClaude(messages) {
  var payload = {
    model: CLAUDE_MODEL,
    max_tokens: CLAUDE_MAX_TOKENS,
    system: SYSTEM_PROMPT,
    messages: messages
  };

  var response = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'x-api-key': getSetting('ANTHROPIC_API_KEY'),
      'anthropic-version': '2023-06-01'
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  var code = response.getResponseCode();
  var text = response.getContentText();

  if (code !== 200) {
    throw new Error('Claude API returned ' + code + ': ' + text);
  }

  var data = JSON.parse(text);

  if (!data.content || data.content.length === 0) {
    throw new Error('Claude returned no content');
  }

  // Find the first text block in the response.
  for (var i = 0; i < data.content.length; i++) {
    if (data.content[i].type === 'text') {
      return data.content[i].text;
    }
  }

  throw new Error('Claude returned no text block');
}


// ---------- Which job are we talking about ----------
//
// Conversation memory is keyed on the phone number, which was right when every
// customer had their own. With one handyman quoting every job from one phone,
// the last two exchanges are fed to Claude whether or not they have anything
// to do with what he just asked. He quotes a bathroom subfloor at nine, then a
// kitchen at three, and the kitchen inherits the bathroom.
//
// A gap in time is the honest signal. Messages a minute apart are one
// conversation. A message hours later usually is not, but sometimes is, so
// rather than guess, ask him.
//
// The message that triggered the question is kept in its own row and quoted
// once he answers, so he never has to type it twice.

var CONTEXT_NEW = 'NEW';
var DEFAULT_STALE_MINUTES = 10;

var ANSWER_SAME = /^\s*(same|yes|yep|yeah|yup|y|continue|carry on)\b/i;
var ANSWER_NEW = /^\s*(new|no|nope|nah|n|different|another)\b/i;

function staleMinutes() {
  var configured = Number(companyValue('Stale Minutes'));

  if (!configured || configured <= 0) {
    return DEFAULT_STALE_MINUTES;
  }

  return configured;
}

// Sheets hands back either a Date or the ISO string that was written.
function rowTime(value) {
  if (value instanceof Date) {
    return value;
  }

  var parsed = new Date(String(value));

  if (isNaN(parsed.getTime())) {
    return null;
  }

  return parsed;
}

// Minutes between this message and the one before it from the same person.
// Null when there is nothing to compare against.
function minutesSincePrevious(rows, phone, rowNumber) {
  var current = rowTime(rows[rowNumber - 2][COL_TIME - 1]);

  if (!current) {
    return null;
  }

  for (var i = rowNumber - 3; i >= 0; i--) {
    if (!samePhone(rows[i][COL_FROM - 1], phone)) {
      continue;
    }

    var previous = rowTime(rows[i][COL_TIME - 1]);

    if (!previous) {
      return null;
    }

    return (current.getTime() - previous.getTime()) / 60000;
  }

  return null;
}

// Only the message immediately before this one counts as a question waiting
// for an answer. Anything older has been overtaken.
function findAskedRow(rows, phone, uptoRowNumber) {
  for (var i = uptoRowNumber - 3; i >= 0; i--) {
    if (!samePhone(rows[i][COL_FROM - 1], phone)) {
      continue;
    }

    if (rows[i][COL_STATUS - 1] === STATUS_ASKED) {
      return i + 2;
    }

    return 0;
  }

  return 0;
}

function isContextNew(row) {
  return String(row[COL_CONTEXT - 1]).toUpperCase() === CONTEXT_NEW;
}

function markContextNew(sheet, rows, rowNumber) {
  sheet.getRange(rowNumber, COL_CONTEXT).setValue(CONTEXT_NEW);
  rows[rowNumber - 2][COL_CONTEXT - 1] = CONTEXT_NEW;
}

function shouldAskAboutJob(rows, phone, rowNumber) {
  var gap = minutesSincePrevious(rows, phone, rowNumber);

  if (gap === null || gap < staleMinutes()) {
    return false;
  }

  // Nothing to carry over means nothing to ask about.
  return !!findLastQuote(rows, phone, rowNumber);
}

function askAboutJob(sheet, rows, rowNumber, phone, channel) {
  try {
    var lastQuote = findLastQuote(rows, phone, rowNumber);
    var title = parseQuoteForEmail(lastQuote).title;
    var describe = title ? '"' + title + '"' : 'your last quote';

    sendReply(channel, phone, 'Before I price that up: is this the same job as ' +
      describe + ', or a new one? Reply SAME or NEW.');

    setRowStatus(sheet, rows, rowNumber, STATUS_ASKED);
  } catch (err) {
    console.error('Row ' + rowNumber + ' could not ask about the job: ' + err);
    failOrRetry(sheet, rows, rowNumber, phone, err, channel);
  }
}

// He has answered the question. The job description is still sitting in the
// row we asked about, so quote that rather than making him repeat himself.
function handleJobAnswer(sheet, rows, rowNumber, askedRowNumber, phone, channel,
    answer) {
  var originalText = rows[askedRowNumber - 2][COL_MESSAGE - 1];

  if (ANSWER_SAME.test(answer)) {
    setRowStatus(sheet, rows, rowNumber, STATUS_SKIPPED);
    setRowStatus(sheet, rows, askedRowNumber, STATUS_PENDING);
    handleOneQuote(sheet, rows, askedRowNumber, phone, originalText, channel);
    return;
  }

  if (ANSWER_NEW.test(answer)) {
    markContextNew(sheet, rows, askedRowNumber);
    setRowStatus(sheet, rows, rowNumber, STATUS_SKIPPED);
    setRowStatus(sheet, rows, askedRowNumber, STATUS_PENDING);
    handleOneQuote(sheet, rows, askedRowNumber, phone, originalText, channel);
    return;
  }

  // He ignored the question and described something else instead. Take him at
  // his word: quote what he just sent, on a clean slate. Starting fresh is the
  // safe way to be wrong here, because the failure it avoids is a quote
  // silently built on an unrelated job.
  setRowStatus(sheet, rows, askedRowNumber, STATUS_SKIPPED);
  markContextNew(sheet, rows, rowNumber);
  handleOneQuote(sheet, rows, rowNumber, phone, answer, channel);
}


// ---------- The materials catalogue ----------
//
// Nobody is going to sit down and list every material a handyman might buy.
// So this does not ask him to. Every quote already names its materials, so
// each one is recorded here as it is used, and the catalogue builds itself
// out of real jobs.
//
// He never faces an empty sheet. He faces rows that came out of his own work,
// ordered by how often they turn up, and he only touches the ones that are
// wrong. Ticking Verified on plywood takes two seconds. Correcting a made-up
// carpet coverage takes ten.
//
// Nothing here changes a quote yet. It is collecting the ground truth that a
// later version can check quotes against, which is what turns an invented
// specification from a judgement call into something code can catch.

var MATERIALS_SHEET_NAME = 'Materials';
var MATERIALS_HEADERS = ['Item', 'Unit', 'Coverage', 'Last Price',
  'Times Used', 'Verified', 'First Seen'];

var MAT_COL_ITEM = 1;
var MAT_COL_UNIT = 2;
var MAT_COL_COVERAGE = 3;
var MAT_COL_PRICE = 4;
var MAT_COL_TIMES = 5;
var MAT_COL_VERIFIED = 6;
var MAT_COL_FIRST_SEEN = 7;

function getMaterialsSheet() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(MATERIALS_SHEET_NAME);

  if (sheet) {
    return sheet;
  }

  sheet = book.insertSheet(MATERIALS_SHEET_NAME);
  sheet.appendRow(MATERIALS_HEADERS);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, MATERIALS_HEADERS.length).setFontWeight('bold');
  sheet.setColumnWidth(MAT_COL_ITEM, 300);
  sheet.setColumnWidth(MAT_COL_COVERAGE, 260);

  return sheet;
}

// "Plywood Subfloor 3/4 inch (32 square feet per sheet)" -> the name without
// the bracket, which is what identifies the material.
function itemBaseName(name) {
  return String(name).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

// ...and the bracket itself, which is where the coverage claim lives. Kept as
// written rather than parsed into a number, because "covers about 30 linear
// feet of seams" says more than 30 would.
function itemCoverage(name) {
  var match = String(name).match(/\(([^)]*)\)/);
  if (!match) {
    return '';
  }
  return match[1].trim();
}

// Claude words the same material differently from one quote to the next, so
// names are compared loosely. This still lets near-duplicates through; they
// are easy to merge by hand and harmless until then.
function materialKey(name) {
  return itemBaseName(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// The unit out of "6 sheets" or "1 gallon".
function itemUnit(quantity) {
  var match = String(quantity).match(/^[\d,.]+\s+(.*)$/);
  if (!match) {
    return '';
  }
  return match[1].trim();
}

function recordMaterials(quote) {
  var parsed = parseQuoteForEmail(quote);
  if (parsed.items.length === 0) {
    return;
  }

  var sheet = getMaterialsSheet();
  var lastRow = sheet.getLastRow();
  var rows = [];

  if (lastRow > 1) {
    rows = sheet.getRange(2, 1, lastRow - 1, MATERIALS_HEADERS.length).getValues();
  }

  var index = {};
  for (var i = 0; i < rows.length; i++) {
    index[materialKey(rows[i][MAT_COL_ITEM - 1])] = i + 2;
  }

  var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(),
    'yyyy-MM-dd');

  for (var j = 0; j < parsed.items.length; j++) {
    var item = parsed.items[j];
    var name = itemBaseName(item.name);
    var key = materialKey(name);

    if (!key) {
      continue;
    }

    if (index[key]) {
      updateMaterialRow(sheet, rows, index[key], item);
      continue;
    }

    sheet.appendRow([
      name,
      itemUnit(item.quantity),
      itemCoverage(item.name),
      item.price,
      1,
      '',
      today
    ]);

    // Two spellings of the same thing inside one quote should not create two
    // rows, so the index learns about this one straight away.
    index[key] = sheet.getLastRow();
    rows.push([name, itemUnit(item.quantity), itemCoverage(item.name),
      item.price, 1, '', today]);
  }
}

function updateMaterialRow(sheet, rows, rowNumber, item) {
  var existing = rows[rowNumber - 2];

  var times = Number(existing[MAT_COL_TIMES - 1]);
  if (!times) {
    times = 0;
  }
  sheet.getRange(rowNumber, MAT_COL_TIMES).setValue(times + 1);

  // A verified row is the handyman's own correction. Never write over it.
  if (/^y/i.test(String(existing[MAT_COL_VERIFIED - 1]))) {
    return;
  }

  sheet.getRange(rowNumber, MAT_COL_PRICE).setValue(item.price);

  var coverage = itemCoverage(item.name);
  if (coverage) {
    sheet.getRange(rowNumber, MAT_COL_COVERAGE).setValue(coverage);
  }
}


// ---------- Company info ----------
//
// Everything that identifies the business lives in a "Company Info" tab on
// this spreadsheet rather than in the code, so the letterhead can be changed
// by editing a cell. If this bot is ever handed to another contractor, they
// fill in that tab and change nothing here.
//
// The tab is created with these defaults the first time anything needs it.
//
// Blanking a cell means two different things depending on the setting, which
// is what COMPANY_REQUIRED is for. Blanking an optional one (a phone number
// that does not exist yet) leaves it off the letterhead. Blanking a required
// one (the business name) falls back to the default rather than sending a
// quote with a hole in it. Deleting a row entirely always falls back.

var COMPANY_SHEET_NAME = 'Company Info';
var COMPANY_HEADERS = ['Setting', 'Value', 'Notes'];

// Settings the email cannot sensibly do without. Everything else may be blank.
var COMPANY_REQUIRED = ['Business Name', 'Brand Color', 'Email Subject',
  'Email Sender Name', 'Send From Address'];

var COMPANY_DEFAULTS = [
  ['Business Name', 'Blair\'s Residential Electric, LLC',
    'Printed beside the logo at the top of the emailed quote. Required.'],
  ['Tagline', 'Veteran Owned and Operated',
    'Small line under the business name. Clear this cell to leave it off.'],
  ['Email', 'blairsresidentialelectric@gmail.com',
    'Contact address shown on the letterhead.'],
  ['Phone', '',
    'Shown on the letterhead when filled in. Left out entirely when blank.'],
  ['Location', 'Columbus, Ohio',
    'Shown on the letterhead. Clear this cell to leave it off.'],
  ['Brand Color', '#00436C',
    'Hex colour for the rule under the letterhead and the total.'],
  ['Logo URL', '',
    'Direct link to a logo image. Leave blank to use the logo built into the script.'],
  ['Stale Minutes', '10',
    'A message this long after the previous one prompts "same job or new?" before quoting.'],
  ['Email Subject', 'Your job quote',
    'The job title is added after this automatically.'],
  ['Email Sender Name', 'Blairs Residential Electric',
    'The name the customer sees in their inbox.'],
  ['Send From Address', 'blairsresidentialelectric@gmail.com',
    'Must be a verified "Send mail as" alias in the account that owns this script. Run testEmailSetup to check.']
];

// Read once per execution. Apps Script starts a fresh copy of the script for
// each run, so this never goes stale between messages.
var companyInfoCache = null;

function getCompanySheet() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(COMPANY_SHEET_NAME);

  if (sheet) {
    return sheet;
  }

  sheet = book.insertSheet(COMPANY_SHEET_NAME);
  sheet.appendRow(COMPANY_HEADERS);

  for (var i = 0; i < COMPANY_DEFAULTS.length; i++) {
    sheet.appendRow(COMPANY_DEFAULTS[i]);
  }

  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, COMPANY_HEADERS.length).setFontWeight('bold');
  sheet.setColumnWidth(1, 170);
  sheet.setColumnWidth(2, 330);
  sheet.setColumnWidth(3, 430);

  return sheet;
}

function readCompanyInfo() {
  var sheet = getCompanySheet();
  var lastRow = sheet.getLastRow();
  var info = {};

  if (lastRow < 2) {
    return info;
  }

  var values = sheet.getRange(2, 1, lastRow - 1, 2).getValues();

  for (var i = 0; i < values.length; i++) {
    var key = String(values[i][0]).trim();
    if (!key) {
      continue;
    }

    // Recorded even when blank, so an intentionally cleared optional setting
    // can be told apart from a row that was deleted.
    info[key] = String(values[i][1]).trim();
  }

  return info;
}

function isRequiredSetting(key) {
  for (var i = 0; i < COMPANY_REQUIRED.length; i++) {
    if (COMPANY_REQUIRED[i] === key) {
      return true;
    }
  }
  return false;
}

// A setting from the sheet, falling back to the default for that row.
function companyValue(key) {
  if (companyInfoCache === null) {
    companyInfoCache = readCompanyInfo();
  }

  var found = companyInfoCache.hasOwnProperty(key);

  if (found && companyInfoCache[key]) {
    return companyInfoCache[key];
  }

  // Present but deliberately empty, and the email can live without it.
  if (found && !isRequiredSetting(key)) {
    return '';
  }

  for (var i = 0; i < COMPANY_DEFAULTS.length; i++) {
    if (COMPANY_DEFAULTS[i][0] === key) {
      return COMPANY_DEFAULTS[i][1];
    }
  }

  return '';
}


// ---------- The quote email ----------
//
// The WhatsApp reply is plain text because that is all WhatsApp renders.
// A customer receiving the same wall of text by email would not read it as
// a quote, so the email is rebuilt as a letterhead with the line items in a
// table. The plain text version is still attached for clients that refuse
// HTML, and the closing "Reply to add" line is stripped from both, since it
// is an instruction to the handyman and not to his customer.

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Two things in a quote are meant for the handyman, not his customer: the
// closing line telling him how to revise it, and the Assumptions section,
// which exists so he can catch an invented specification before it goes out.
// Both are removed here, always.
//
// There is deliberately no setting to send assumptions on. The handyman
// finalises a quote by replying until it is right, and the customer receives
// only the finished thing. A list of the bot's guesses on a document that
// becomes a commitment helps nobody.
function stripInternalLines(quote) {
  var lines = String(quote).split('\n');
  var kept = [];
  var inAssumptions = false;

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];

    if (!inAssumptions && /^\s*Assumptions\b/i.test(line)) {
      inAssumptions = true;
      continue;
    }

    // Everything after the heading belongs to the section, including its
    // Materials and Job sub-headings, which are not bullets.
    if (inAssumptions) {
      continue;
    }

    if (/^\s*Reply to add/i.test(line)) {
      continue;
    }

    kept.push(line);
  }

  return kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}

// Pulls one line item apart. Returns null on anything that does not clearly
// look like an item, so an unusual quote falls back to plain text rather than
// being rendered wrongly.
function parseQuoteItem(line) {
  var numbered = line.match(/^\s*\d+\.\s*(.*)$/);
  if (!numbered) {
    return null;
  }

  var parts = numbered[1].split(/\s+x\s+\$/);
  if (parts.length !== 2) {
    return null;
  }

  var priced = parts[1].match(/^\s*([\d,.]+)\s*=\s*\$\s*([\d,.]+)/);
  if (!priced) {
    return null;
  }

  var counted = parts[0].match(/^(.*?)[\s\-]+([\d,.]+)\s+([A-Za-z][A-Za-z.\s]*)$/);
  if (!counted) {
    return null;
  }

  return {
    name: counted[1].replace(/[\s\-]+$/, ''),
    quantity: counted[2] + ' ' + counted[3].replace(/\s+$/, ''),
    price: priced[1],
    amount: priced[2]
  };
}

function parseQuoteForEmail(quote) {
  var lines = String(quote).split('\n');
  var out = { title: '', measurements: '', items: [], subtotal: '', tax: '',
    total: '', disclaimer: '' };

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];

    var title = line.match(/^\s*Job Quote:\s*(.+)$/i);
    if (title) { out.title = title[1]; continue; }

    var measure = line.match(/^\s*Measurements:\s*(.+)$/i);
    if (measure) { out.measurements = measure[1]; continue; }

    var sub = line.match(/^\s*Subtotal:\s*\$?([\d,.]+)/i);
    if (sub) { out.subtotal = sub[1]; continue; }

    var tax = line.match(/^\s*Est\.?\s*Tax[^$]*\$([\d,.]+)/i);
    if (tax) { out.tax = tax[1]; continue; }

    var tot = line.match(/^\s*Total:\s*\$?([\d,.]+)/i);
    if (tot) { out.total = tot[1]; continue; }

    if (/^\s*Prices are estimates/i.test(line)) { out.disclaimer = line.replace(/^\s+/, ''); continue; }

    var item = parseQuoteItem(line);
    if (item) { out.items.push(item); }
  }

  return out;
}


function contactLine() {
  var bits = [];
  var phone = companyValue('Phone');
  var email = companyValue('Email');
  var location = companyValue('Location');

  if (phone) { bits.push(escapeHtml(phone)); }
  if (email) { bits.push(escapeHtml(email)); }
  if (location) { bits.push(escapeHtml(location)); }

  return bits.join('&nbsp;&nbsp;&middot;&nbsp;&nbsp;');
}

// Email clients are a decade behind browsers, so this is tables and inline
// styles throughout. No flexbox, no grid, no stylesheet.
function buildQuoteEmailHtml(parsed, plainText, dateText, hasLogo) {
  var brand = companyValue('Brand Color');
  var businessName = companyValue('Business Name');
  var tagline = companyValue('Tagline');
  var muted = '#6b7680';
  var ink = '#1a2027';
  var rule = '#dfe4e8';

  var body;
  if (parsed.items.length > 0) {
    body = quoteTableHtml(parsed, ink, muted, rule);
  } else {
    // Something about this quote did not parse. Show it as it came rather
    // than risk rendering it wrongly.
    body = '<pre style="margin:0;font:13px/1.6 Menlo,Consolas,monospace;' +
      'color:' + ink + ';white-space:pre-wrap">' + escapeHtml(plainText) + '</pre>';
  }

  return '' +
'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f4f6;padding:24px 12px">' +
 '<tr><td align="center">' +
  '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;background:#ffffff;border:1px solid ' + rule + ';border-radius:6px">' +

   // letterhead
   '<tr><td style="padding:24px 28px 20px">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>' +
     (hasLogo ?
       '<td width="84" valign="top" style="width:84px">' +
        '<img src="cid:logo" width="72" height="72" alt="' + escapeHtml(businessName) + '" style="display:block;width:72px;height:72px;border:0">' +
       '</td>' : '') +
     '<td valign="middle" style="padding-left:' + (hasLogo ? '4px' : '0') + '">' +
      '<div style="font:600 17px/1.3 Helvetica,Arial,sans-serif;color:' + brand + '">' + escapeHtml(businessName) + '</div>' +
      (tagline ? '<div style="font:11px/1.5 Helvetica,Arial,sans-serif;color:' + muted + ';letter-spacing:.08em;text-transform:uppercase;margin-top:3px">' + escapeHtml(tagline) + '</div>' : '') +
      '<div style="font:12px/1.6 Helvetica,Arial,sans-serif;color:' + muted + ';margin-top:6px">' + contactLine() + '</div>' +
     '</td>' +
    '</tr></table>' +
   '</td></tr>' +

   '<tr><td style="height:3px;background:' + brand + ';font-size:0;line-height:0">&nbsp;</td></tr>' +

   // title
   '<tr><td style="padding:24px 28px 4px">' +
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>' +
     '<td valign="top">' +
      '<div style="font:11px/1.4 Helvetica,Arial,sans-serif;color:' + muted + ';letter-spacing:.12em;text-transform:uppercase">Estimate</div>' +
      '<div style="font:600 20px/1.35 Helvetica,Arial,sans-serif;color:' + ink + ';margin-top:6px">' + escapeHtml(parsed.title || 'Job Quote') + '</div>' +
     '</td>' +
     '<td valign="top" align="right" style="font:12px/1.6 Helvetica,Arial,sans-serif;color:' + muted + ';white-space:nowrap">' + escapeHtml(dateText) + '</td>' +
    '</tr></table>' +
    (parsed.measurements ? '<div style="font:13px/1.6 Helvetica,Arial,sans-serif;color:' + muted + ';margin-top:10px">' + escapeHtml(parsed.measurements) + '</div>' : '') +
   '</td></tr>' +

   '<tr><td style="padding:18px 28px 0">' + body + '</td></tr>' +

   // disclaimer + footer
   (parsed.disclaimer ?
   '<tr><td style="padding:20px 28px 0"><div style="font:italic 12px/1.6 Helvetica,Arial,sans-serif;color:' + muted + '">' + escapeHtml(parsed.disclaimer) + '</div></td></tr>' : '') +

   '<tr><td style="padding:22px 28px 26px">' +
    '<div style="border-top:1px solid ' + rule + ';padding-top:16px;font:12px/1.7 Helvetica,Arial,sans-serif;color:' + muted + '">' +
     'Questions about this estimate? Reply to this email and we will get right back to you.' +
    '</div>' +
   '</td></tr>' +

  '</table>' +
 '</td></tr>' +
'</table>';
}

function quoteTableHtml(parsed, ink, muted, rule) {
  var html = '' +
'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">' +
 '<tr>' +
  '<th align="left" style="font:600 11px/1.4 Helvetica,Arial,sans-serif;color:' + muted + ';letter-spacing:.08em;text-transform:uppercase;padding:0 0 8px;border-bottom:2px solid ' + rule + '">Item</th>' +
  '<th align="right" style="font:600 11px/1.4 Helvetica,Arial,sans-serif;color:' + muted + ';letter-spacing:.08em;text-transform:uppercase;padding:0 0 8px 12px;border-bottom:2px solid ' + rule + ';white-space:nowrap">Qty</th>' +
  '<th align="right" style="font:600 11px/1.4 Helvetica,Arial,sans-serif;color:' + muted + ';letter-spacing:.08em;text-transform:uppercase;padding:0 0 8px 12px;border-bottom:2px solid ' + rule + ';white-space:nowrap">Unit</th>' +
  '<th align="right" style="font:600 11px/1.4 Helvetica,Arial,sans-serif;color:' + muted + ';letter-spacing:.08em;text-transform:uppercase;padding:0 0 8px 12px;border-bottom:2px solid ' + rule + ';white-space:nowrap">Amount</th>' +
 '</tr>';

  for (var i = 0; i < parsed.items.length; i++) {
    var it = parsed.items[i];
    html += '<tr>' +
      '<td style="font:13px/1.5 Helvetica,Arial,sans-serif;color:' + ink + ';padding:11px 0;border-bottom:1px solid ' + rule + '">' + escapeHtml(it.name) + '</td>' +
      '<td align="right" style="font:13px/1.5 Helvetica,Arial,sans-serif;color:' + muted + ';padding:11px 0 11px 12px;border-bottom:1px solid ' + rule + ';white-space:nowrap">' + escapeHtml(it.quantity) + '</td>' +
      '<td align="right" style="font:13px/1.5 Helvetica,Arial,sans-serif;color:' + muted + ';padding:11px 0 11px 12px;border-bottom:1px solid ' + rule + ';white-space:nowrap">$' + escapeHtml(it.price) + '</td>' +
      '<td align="right" style="font:13px/1.5 Helvetica,Arial,sans-serif;color:' + ink + ';padding:11px 0 11px 12px;border-bottom:1px solid ' + rule + ';white-space:nowrap">$' + escapeHtml(it.amount) + '</td>' +
    '</tr>';
  }
  html += '</table>';

  html += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px">' +
    totalRow('Subtotal', parsed.subtotal, muted, false) +
    totalRow('Estimated tax (7.5%)', parsed.tax, muted, false) +
    totalRow('Total', parsed.total, muted, true) +
  '</table>';

  return html;
}

function totalRow(label, value, muted, isTotal) {
  if (!value) {
    return '';
  }

  var brand = companyValue('Brand Color');

  var labelStyle = isTotal
    ? 'font:600 15px/1.6 Helvetica,Arial,sans-serif;color:#1a2027;padding-top:10px;border-top:2px solid #dfe4e8'
    : 'font:13px/1.9 Helvetica,Arial,sans-serif;color:' + muted;
  var valueStyle = isTotal
    ? 'font:600 18px/1.6 Helvetica,Arial,sans-serif;color:' + brand + ';padding-top:10px;border-top:2px solid #dfe4e8;white-space:nowrap'
    : 'font:13px/1.9 Helvetica,Arial,sans-serif;color:#1a2027;white-space:nowrap';

  return '<tr>' +
    '<td align="right" style="' + labelStyle + '">' + label + '</td>' +
    '<td align="right" width="110" style="' + valueStyle + ';width:110px;padding-left:16px">$' + escapeHtml(value) + '</td>' +
  '</tr>';
}


// ---------- Sending ----------

// One customer, two possible channels. WhatsApp writes the number as
// 19375551234 and Twilio as +19375551234, so compare digits only. Without
// this a customer who used both would get two separate conversations.
function samePhone(a, b) {
  return String(a).replace(/[^0-9]/g, '') === String(b).replace(/[^0-9]/g, '');
}

function sendReply(channel, to, text) {
  if (channel === CHANNEL_SMS) {
    sendSmsMessage(to, text);
    return;
  }

  sendWhatsAppMessage(to, text);
}

// Twilio answers 201 Created on success, not 200.
//
// A quote runs several hundred characters, which Twilio splits into multiple
// SMS segments and bills for each. That is a few cents per quote, unlike
// WhatsApp where a reply inside the 24 hour window is free.
function sendSmsMessage(to, text) {
  var sid = getSetting('TWILIO_ACCOUNT_SID');
  var url = 'https://api.twilio.com/2010-04-01/Accounts/' + sid +
    '/Messages.json';

  var response = UrlFetchApp.fetch(url, {
    method: 'post',
    headers: {
      'Authorization': 'Basic ' + Utilities.base64Encode(
        sid + ':' + getSetting('TWILIO_AUTH_TOKEN'))
    },
    payload: {
      To: to,
      From: getSetting('TWILIO_PHONE_NUMBER'),
      Body: text
    },
    muteHttpExceptions: true
  });

  var code = response.getResponseCode();

  if (code !== 200 && code !== 201) {
    throw new Error('Twilio send returned ' + code + ': ' +
      response.getContentText());
  }
}


// ---------- WhatsApp ----------

function sendWhatsAppMessage(to, text) {
  var phoneNumberId = getSetting('META_PHONE_NUMBER_ID');
  var url = 'https://graph.facebook.com/' + GRAPH_API_VERSION + '/' +
    phoneNumberId + '/messages';

  var payload = {
    messaging_product: 'whatsapp',
    to: to,
    type: 'text',
    text: { body: text }
  };

  var response = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      'Authorization': 'Bearer ' + getSetting('META_ACCESS_TOKEN')
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  var code = response.getResponseCode();

  if (code !== 200) {
    throw new Error('WhatsApp send returned ' + code + ': ' +
      response.getContentText());
  }
}


// ---------- Helpers ----------

function getSheet() {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(SHEET_NAME);

  if (!sheet) {
    sheet = book.insertSheet(SHEET_NAME);
  }

  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
    return sheet;
  }

  // A sheet made by an earlier version is missing the columns added since.
  // Fill in any header that is not there, so the column reads stay lined up
  // with HEADERS.
  for (var i = 1; i <= HEADERS.length; i++) {
    if (sheet.getRange(1, i).getValue() === '') {
      sheet.getRange(1, i).setValue(HEADERS[i - 1]);
    }
  }

  return sheet;
}

function getSetting(name) {
  var value = PropertiesService.getScriptProperties().getProperty(name);

  if (!value) {
    throw new Error('Script Property "' + name + '" is not set. ' +
      'Add it under Project Settings > Script Properties.');
  }

  return value;
}

// Twilio expects TwiML back. Handing it JSON produces error 12300 in the
// Twilio console even though the message was stored correctly.
function twimlReply() {
  return ContentService
    .createTextOutput('<?xml version="1.0" encoding="UTF-8"?><Response></Response>')
    .setMimeType(ContentService.MimeType.XML);
}

function jsonReply(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}


// ---------- One-time setup helpers ----------

// Run this once from the editor to start the every-minute processing.
function setupTrigger() {
  var existing = ScriptApp.getProjectTriggers();
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].getHandlerFunction() === 'processPendingQuotes') {
      ScriptApp.deleteTrigger(existing[i]);
    }
  }

  ScriptApp.newTrigger('processPendingQuotes')
    .timeBased()
    .everyMinutes(1)
    .create();

  getSheet();
  console.log('Trigger created. The bot will check for new messages every minute.');
}

// Run this from the editor to confirm your four secrets are set and the
// Sheet is ready, before you wire up Meta. It also adds the Attempts
// header to a sheet created by an older version of this script.
function testConfiguration() {
  var names = ['ANTHROPIC_API_KEY', 'META_ACCESS_TOKEN',
    'META_PHONE_NUMBER_ID', 'META_VERIFY_TOKEN'];

  for (var i = 0; i < names.length; i++) {
    var value = PropertiesService.getScriptProperties().getProperty(names[i]);
    if (value) {
      console.log(names[i] + ': set');
    } else {
      console.log(names[i] + ': MISSING');
    }
  }

  var sheet = getSheet();
  console.log('Sheet "' + SHEET_NAME + '" ready, rows: ' + sheet.getLastRow());
  console.log('Column ' + COL_ATTEMPTS + ' header: ' +
    sheet.getRange(1, COL_ATTEMPTS).getValue());
}

// Run this to see whether the business address can actually be used as the
// sender. Sends nothing.
function testEmailSetup() {
  var aliases = GmailApp.getAliases();

  // Creates the Company Info tab if this is the first run.
  getCompanySheet();

  console.log('Company Info tab:');
  for (var d = 0; d < COMPANY_DEFAULTS.length; d++) {
    var key = COMPANY_DEFAULTS[d][0];
    var value = companyValue(key);
    console.log('  ' + key + ': ' + (value ? value : '(blank)'));
  }
  console.log('');
  console.log('Script runs as: ' + Session.getEffectiveUser().getEmail());
  console.log('Send mail as aliases: ' +
    (aliases.length === 0 ? '(none)' : aliases.join(', ')));

  var sendFrom = companyValue('Send From Address');

  for (var i = 0; i < aliases.length; i++) {
    if (aliases[i] === sendFrom) {
      console.log('OK: quotes will be sent from ' + sendFrom);
      return;
    }
  }

  console.log('WARNING: "' + sendFrom + '" is not an alias in this account. ' +
    'Quotes will be sent from the account above instead. Add it under Gmail ' +
    'Settings > Accounts > Send mail as, confirm the verification email, then ' +
    'run this again.');
}

// Run this from the editor to check that Claude works, without needing
// WhatsApp set up yet. The quote is printed to the log.
function testClaudeOnly() {
  var quote = callClaude([
    { role: 'user', content: 'I need to replace a 12x14 bathroom subfloor' }
  ]);
  console.log(quote);
  logVerification(quote);
}

// Put any job description here and run this to try it. Editing the string
// in testClaudeOnly works too, but this leaves that one alone as a fixed
// baseline you can always come back to.
function testMyOwnJob() {
  var quote = callClaude([
    { role: 'user', content: 'I need to paint a 12x14 bedroom, walls only, 9 foot ceilings' }
  ]);
  console.log(quote);
  logVerification(quote);
}

// Shows what verifyQuote makes of a quote, so a test run in the editor
// tells you exactly what the live bot would have decided. Without this a
// test only exercises the prompt and never the safety net.
function logVerification(quote) {
  var problems = verifyQuote(quote);

  if (problems.length === 0) {
    console.log('--- math check PASSED, this quote would be sent ---');
    console.log('Note: this only means the quote agrees with itself. It ' +
      'cannot tell whether the materials suit the job. Read the list.');
    return;
  }

  console.log('--- math check FAILED, this quote would be regenerated ---');
  for (var i = 0; i < problems.length; i++) {
    console.log('  ' + problems[i]);
  }
}


// ---------- Logo ----------
//
// Blair's Residential Electric mark, 160x160 PNG, base64. Kept at the bottom
// because it is one very long line. Embedding it means no Drive file to keep
// alive, no image host, and no extra permission for the script to request.
// To change the logo, base64 a new PNG and replace the string.

var LOGO_BASE64 = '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';
