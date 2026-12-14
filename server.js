const { PORT } = require("./src/config");
const { createApp } = require("./src/app");
const { ensureBinaries } = require("./src/services/binaries");

const app = createApp();

app.listen(PORT, () => {
  console.log(`ClipFetch server running at http://localhost:${PORT}`);
  ensureBinaries().catch((err) => {
    console.error("Background binary initialization failed:", err.message);
  });
});
