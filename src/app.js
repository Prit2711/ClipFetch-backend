const express = require("express");
const { FRONTEND_DIR } = require("./config");
const apiRouter = require("./routes/api");

function createApp() {
  const app = express();

  app.use(express.json({ limit: "64kb" }));

  // Allow decoupled frontend servers on other local ports to call the API if run separately
  app.use("/api", (req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.use("/api", apiRouter);
  app.use(express.static(FRONTEND_DIR));

  return app;
}

module.exports = { createApp };
