const http = require("http");

// Path must match the versioned route prefix (/api/v1); the bare /api/* wildcard
// returns HTTP 308, which would cause this script to always exit 1.
const options = {
  host: "localhost",
  port: process.env.PORT || 3000,
  path: "/api/v1/health/live",
  // options.timeout only schedules the "timeout" event — it does not abort the
  // request on its own. The handler below calls request.destroy() to actually
  // close the socket and trigger the "error" handler within the allotted time.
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

// Without this handler the socket stays open until the OS closes it, making the
// timeout option above a no-op in practice.
request.on("timeout", () => {
  request.destroy(new Error("Healthcheck timeout"));
});

request.on("error", (err) => {
  console.error("ERROR:", err.message);
  process.exit(1);
});

request.end();
