import "dotenv/config";
import express from "express";
import smsRouter from "./routes/sms";
import quotesRouter from "./routes/quotes";

const app = express();
const PORT = process.env.PORT || 3000;

// Trust the tunnel/proxy's forwarding headers so req.protocol reports "https".
// Without this, Twilio signature validation fails behind a tunnel or host.
app.set("trust proxy", true);

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

app.use("/", smsRouter);
app.use("/", quotesRouter);

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.listen(PORT, () => {
  console.log(`Job Quote Bot server running on port ${PORT}`);
  console.log(`Webhook URL: POST http://localhost:${PORT}/sms`);
});
