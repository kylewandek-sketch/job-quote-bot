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
  'Attempts'];

// Column positions (1-based) so the code below stays readable.
var COL_TIME = 1;
var COL_FROM = 2;
var COL_MESSAGE = 3;
var COL_QUOTE = 4;
var COL_STATUS = 5;
var COL_MESSAGE_ID = 6;
var COL_ATTEMPTS = 7;

var STATUS_PENDING = 'PENDING';
var STATUS_DONE = 'DONE';
var STATUS_ERROR = 'ERROR';

// A photo or voice note. Gets a short canned reply, never goes to Claude.
var STATUS_UNSUPPORTED = 'UNSUPPORTED';
var STATUS_SKIPPED = 'SKIPPED';

// How many times to retry a row before giving up on it.
var MAX_ATTEMPTS = 3;

var UNSUPPORTED_REPLY = 'I can only read text messages right now. ' +
  'Please describe the job in a message and I will send you a quote.';

var CLAUDE_MODEL = 'claude-haiku-4-5-20251001';
var CLAUDE_MAX_TOKENS = 1024;

// Meta retires old Graph API versions after about two years. If sending
// starts failing with a version error, bump this. Current versions are
// listed at developers.facebook.com/docs/graph-api/changelog
var GRAPH_API_VERSION = 'v25.0';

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
  'Reply to add, remove, or change items.\n' +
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
  '- Always finish with this exact line, by itself, every time: Reply to add, remove, or change items.';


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
  try {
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
    // Always return 200. If we return an error Meta retries the same
    // message, which would create duplicate rows.
    console.error('doPost failed: ' + err);
    return jsonReply({ ok: true });
  }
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
            supported: true
          });
        } else {
          // A photo, voice note, or location. Recorded so the trigger can
          // send a short reply instead of leaving the customer in silence.
          found.push({
            id: message.id,
            from: message.from,
            text: '[' + message.type + ' message]',
            supported: false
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
    0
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

      if (status === STATUS_UNSUPPORTED) {
        handleUnsupported(sheet, rows, rowNumber, phone);
        continue;
      }

      if (status !== STATUS_PENDING) {
        continue;
      }

      handleOneQuote(sheet, rows, rowNumber, phone, rows[i][COL_MESSAGE - 1]);
    }
  } finally {
    lock.releaseLock();
  }
}

function handleOneQuote(sheet, rows, rowNumber, phone, text) {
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

    sendWhatsAppMessage(phone, quote);
  } catch (err) {
    console.error('Row ' + rowNumber + ' failed: ' + err);
    failOrRetry(sheet, rows, rowNumber, phone, err);
  }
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
function failOrRetry(sheet, rows, rowNumber, phone, err) {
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
    sendWhatsAppMessage(phone,
      'Sorry, something went wrong generating your quote. Please try again.');
  } catch (sendErr) {
    console.error('Could not send error message: ' + sendErr);
  }
}

// A photo or voice note. Send the canned reply and mark it SKIPPED.
// SKIPPED is deliberately not DONE, so buildHistory leaves it out of the
// conversation history sent to Claude.
function handleUnsupported(sheet, rows, rowNumber, phone) {
  try {
    sendWhatsAppMessage(phone, UNSUPPORTED_REPLY);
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

  for (var i = 0; i < rows.length; i++) {
    var rowNumber = i + 2;
    if (rowNumber >= uptoRowNumber) {
      break;
    }
    if (rows[i][COL_FROM - 1] !== phone) {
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

  // A sheet made before the Attempts column existed is missing that
  // header. Add it so the column reads stay lined up with HEADERS.
  if (sheet.getRange(1, COL_ATTEMPTS).getValue() === '') {
    sheet.getRange(1, COL_ATTEMPTS).setValue('Attempts');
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
