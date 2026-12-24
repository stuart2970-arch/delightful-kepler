import http from 'node:http';

export const DESIGNMYNIGHT_MOCK_PORT = 17991;
export const DESIGNMYNIGHT_MOCK_BASE_URL = `http://127.0.0.1:${DESIGNMYNIGHT_MOCK_PORT}/v4`;
export const DESIGNMYNIGHT_FAIL_API_KEY = 'fail-key';
export const DESIGNMYNIGHT_MISSING_VENUE_ID = 'missing-venue';

type MockHandle = {
  close: () => Promise<void>;
};

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * Local DesignMyNight v4 stand-in for Playwright. When PLAYWRIGHT_TEST=true
 * (or DESIGNMYNIGHT_API_BASE_URL is set), dashboard probes hit this origin.
 */
export function startDesignMyNightMockServer(): Promise<MockHandle> {
  const server = http.createServer((req, res) => {
    const auth = String(req.headers.authorization || '');
    const url = String(req.url || '');

    if (auth.includes(DESIGNMYNIGHT_FAIL_API_KEY)) {
      sendJson(res, 401, {
        status: 401,
        statusText: 'Unauthorized',
        payload: { message: 'Unauthorized' },
      });
      return;
    }

    if (url.includes(DESIGNMYNIGHT_MISSING_VENUE_ID)) {
      sendJson(res, 404, {
        status: 404,
        statusText: 'Not Found',
        payload: { message: 'Not Found' },
      });
      return;
    }

    if (req.method === 'POST' && url.includes('/booking-availability')) {
      sendJson(res, 200, {
        payload: { valid: true, action: 'accept' },
        status: 200,
        statusText: 'OK',
      });
      return;
    }

    sendJson(res, 404, { status: 404, statusText: 'Not Found' });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(DESIGNMYNIGHT_MOCK_PORT, '127.0.0.1', () => {
      resolve({
        close: () =>
          new Promise((closeResolve, closeReject) => {
            server.close((error) => (error ? closeReject(error) : closeResolve()));
          }),
      });
    });
  });
}
