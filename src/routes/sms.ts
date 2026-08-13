import { Router, Request, Response, RequestHandler } from "express";
import twilio from "twilio";
import { getOrCreateSession } from "../services/session";
import { getQuoteResponse } from "../services/claude";
import { saveQuote } from "../services/store";
import { appendQuote } from "../services/sheets";

const router = Router();

const validateTwilioRequest: RequestHandler = (req, res, next) => {
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) {
    console.error("TWILIO_AUTH_TOKEN not set — skipping validation");
    next();
    return;
  }

  const signature = req.headers["x-twilio-signature"] as string | undefined;
  if (!signature) {
    res.status(403).send("Forbidden");
    return;
  }

  const url = `${req.protocol}://${req.get("host")}${req.originalUrl}`;
  const isValid = twilio.validateRequest(authToken, signature, url, req.body);

  if (!isValid) {
    res.status(403).send("Forbidden");
    return;
  }

  next();
};

router.post("/sms", validateTwilioRequest, async (req: Request, res: Response) => {
  const from: string = req.body.From;
  const body: string = req.body.Body;

  if (!from || !body) {
    res.status(400).send("Missing From or Body");
    return;
  }

  console.log(`SMS from ${from}: ${body}`);

  try {
    const session = getOrCreateSession(from);
    const reply = await getQuoteResponse(session, body);

    const record = {
      time: new Date().toISOString(),
      from,
      message: body,
      quote: reply,
    };
    await saveQuote(record); // local source of truth
    await appendQuote(record); // best-effort mirror to Google Sheet

    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message(reply);

    res.type("text/xml");
    res.send(twiml.toString());
  } catch (err) {
    console.error("Error processing SMS:", err);
    const twiml = new twilio.twiml.MessagingResponse();
    twiml.message(
      "Sorry, something went wrong generating your quote. Please try again."
    );
    res.type("text/xml");
    res.send(twiml.toString());
  }
});

export default router;
