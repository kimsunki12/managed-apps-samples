import { createApp } from "./app.js";
import { loadConfig } from "./config.js";

const cfg = loadConfig();
const app = createApp(cfg);

app.listen(cfg.port, cfg.host, () => {
  console.log(
    `Viva Engage MCP server listening on http://${cfg.host === "::" ? "localhost" : cfg.host}:${cfg.port}/mcp ` +
      `(mock=${cfg.mockMode}, writeTools=${cfg.enableWriteTools})`,
  );
});
