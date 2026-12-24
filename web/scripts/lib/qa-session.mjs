// How the real-API QA signs its browser in. The page holds no credential: its
// session is the HttpOnly cookie. So the token is exchanged for that cookie
// inside the browser context, through the site's own /api (the page must be
// built with LIBRARIAN_API_URL=/api), and the page gets only the signed-in
// hint and the profile. The token never reaches the page.
export async function seedSession(context, { baseUrl, token, email, profile }) {
  const exchange = await context.request.post(`${String(baseUrl).replace(/\/$/, '')}/api/auth`, {
    headers: { authorization: `Bearer ${token}` },
    data: { action: 'refresh_session', email }
  });
  if (!exchange.ok()) throw new Error(`Session cookie exchange failed: ${exchange.status()}`);
  await context.addInitScript(
    (auth) => {
      window.localStorage.setItem('thingySignedIn', '1');
      window.localStorage.setItem('thingyUserEmail', auth.email);
      window.localStorage.setItem('thingyUserProfile', JSON.stringify(auth.profile));
    },
    { email, profile }
  );
}
