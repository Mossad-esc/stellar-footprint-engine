const http = require("http");

const options = {
  host: "localhost",
  port: process.env.PORT || 3000,
  path: "/api/v1/health/live",
  timeout: 2000,
};

const request = http.request(options, (res) => {
  console.warn(`STATUS: ${res.statusCode}`);
  if (res.statusCode === 200) {
    process.exit(0);
  } else {
    process.exit(1);
  }
});

request.on("timeout", () => {
  request.destroy(new Error("Healthcheck timeout"));
});

request.on("error", (err) => {
  console.error("ERROR:", err.message);
  process.exit(1);
});

request.end();
