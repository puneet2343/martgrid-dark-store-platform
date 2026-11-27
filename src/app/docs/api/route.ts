/**
 * Interactive API reference (Scalar, loaded from a pinned CDN version) on top of the
 * generated OpenAPI document. Served as a standalone page so Scalar controls the full layout.
 */
const HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>API reference · MartGrid</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; }
    .mg-bar { display: flex; gap: 16px; align-items: center; padding: 10px 16px; border-bottom: 1px solid #e3e3e8; font-size: 14px; background: #fff; }
    .mg-bar a { color: #0071e3; text-decoration: none; cursor: pointer; }
    .mg-bar a:hover { text-decoration: underline; }
    .mg-bar b { color: #1d1d1f; }
    .mg-bar span { color: #6e6e73; font-size: 12px; }
  </style>
</head>
<body>
  <div class="mg-bar">
    <b>MartGrid API</b>
    <a href="/">Console</a>
    <a href="/docs">Docs</a>
    <a href="/api/v1/openapi.json">openapi.json</a>
    <span>Demo key for write endpoints: <code>mg_demo_2026_public</code> (rate limited). All data is simulated.</span>
  </div>
  <div id="app"></div>
  <script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.77.0/dist/browser/standalone.js"></script>
  <script>
    Scalar.createApiReference('#app', {
      url: '/api/v1/openapi.json',
      theme: 'default',
      darkMode: false,
      hideDarkModeToggle: true,
      layout: 'modern',
      authentication: { preferredSecurityScheme: 'apiKey', securitySchemes: { apiKey: { value: 'mg_demo_2026_public' } } },
    });
  </script>
</body>
</html>`;

export function GET() {
  return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
}
