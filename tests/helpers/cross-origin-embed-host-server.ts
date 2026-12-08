import http from 'node:http'

export type CrossOriginEmbedHost = {
  origin: string
  port: number
  close: () => Promise<void>
}

function buildHostHtml(appOrigin: string): string {
  const app = appOrigin.replace(/"/g, '&quot;')
  return `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Cross-origin embed host (Playwright)</title></head>
  <body>
    <iframe id="sf" title="StyleFlo App" style="width:100%;height:260px;border:0" src="${app}/login?embed=styleflo"></iframe>
    <script>
      window.__topNav = [];
      window.__embedHeights = [];
      window.__iframeHeight = 260;
      var initial = location.href;
      setInterval(function () {
        if (location.href !== initial) window.__topNav.push(location.href);
      }, 100);
      var allowedChildOrigins = { ${JSON.stringify(appOrigin)}: true };
      try {
        var u = new URL(${JSON.stringify(appOrigin)});
        if (u.hostname === 'localhost') allowedChildOrigins['http://127.0.0.1:' + u.port] = true;
        if (u.hostname === '127.0.0.1') allowedChildOrigins['http://localhost:' + u.port] = true;
      } catch (e) {}
      window.addEventListener('message', function (event) {
        if (!allowedChildOrigins[event.origin]) return;
        var data = event.data;
        if (data && data.type === 'STYLEFLO_IFRAME_RESIZE' && typeof data.height === 'number' && data.height > 0) {
          window.__embedHeights.push(data.height);
          window.__iframeHeight = data.height;
          var iframe = document.getElementById('sf');
          if (iframe) iframe.style.height = data.height + 'px';
        }
      });
      var appOrigin = ${JSON.stringify(appOrigin)};
      function sendEmbedHello() {
        var iframe = document.getElementById('sf');
        if (!iframe || !iframe.contentWindow) return;
        iframe.contentWindow.postMessage({ type: 'STYLEFLO_EMBED_HELLO' }, appOrigin);
      }
      document.getElementById('sf').addEventListener('load', sendEmbedHello);
    </script>
  </body>
</html>`
}

export function startCrossOriginEmbedHost(port = 3002): Promise<CrossOriginEmbedHost> {
  const appOrigin = (process.env.APP_URL || process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3001').replace(
    /\/$/,
    '',
  )
  const html = buildHostHtml(appOrigin)

  return new Promise((resolve, reject) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(html)
    })
    server.on('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const origin = `http://127.0.0.1:${port}`
      resolve({
        origin,
        port,
        close: () =>
          new Promise<void>((closeResolve, closeReject) => {
            server.close((err) => (err ? closeReject(err) : closeResolve()))
          }),
      })
    })
  })
}