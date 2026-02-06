import "dotenv/config";
import express from "express";
import smsRouter from "./routes/sms";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.urlencoded({ extended: false }));
app.use(express.json());

app.use("/", smsRouter);

app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.listen(PORT, () => {
  console.log(`Job Quote Bot server running on port ${PORT}`);
  console.log(`Webhook URL: POST http://localhost:${PORT}/sms`);
});
