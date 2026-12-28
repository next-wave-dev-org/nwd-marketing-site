// functions/api/contact.ts
// Cloudflare Pages Function: POST /api/contact
// Drops honeypot hits, verifies the Turnstile token on the server, then forwards
// the message to Google Forms. The Google Form URL lives only here, not in the page.

interface Env {
  TURNSTILE_SECRET_KEY?: string;
}

interface Context {
  request: Request;
  env: Env;
}

const GOOGLE_FORM_URL =
  'https://docs.google.com/forms/d/e/1FAIpQLSf0_xJGsi1Gx41D-qI9sgpXkuoyIBFavaZZ0TuvbRkHCF2ShA/formResponse';

// Google Form entry IDs: name, email, topic, message
const FIELDS = ['entry.466042137', 'entry.738526202', 'entry.157022988', 'entry.682184233'];
const MAX_FIELD_LENGTH = 5000;

// Must match the hidden input name in ContactSection.astro
const HONEYPOT_FIELD = 'company_website';

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

export const onRequestPost = async ({ request, env }: Context): Promise<Response> => {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, error: 'bad_request' }, 400);
  }

  // Honeypot filled: report success so the bot moves on, but forward nothing.
  const honeypot = form.get(HONEYPOT_FIELD);
  if (typeof honeypot === 'string' && honeypot.trim() !== '') {
    return json({ ok: true });
  }

  if (!env.TURNSTILE_SECRET_KEY) {
    console.error('TURNSTILE_SECRET_KEY is not set');
    return json({ ok: false, error: 'server_misconfigured' }, 500);
  }

  const token = form.get('cf-turnstile-response');
  if (typeof token !== 'string' || token === '') {
    return json({ ok: false, error: 'verification_failed' }, 403);
  }

  const verifyBody = new URLSearchParams({ secret: env.TURNSTILE_SECRET_KEY, response: token });
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) verifyBody.append('remoteip', ip);

  let verified = false;
  try {
    const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: verifyBody,
    });
    const outcome = (await verifyRes.json()) as { success?: boolean };
    verified = outcome.success === true;
  } catch (err) {
    console.error('Turnstile verification request failed', err);
    return json({ ok: false, error: 'verification_unavailable' }, 502);
  }
  if (!verified) {
    return json({ ok: false, error: 'verification_failed' }, 403);
  }

  const payload = new URLSearchParams();
  for (const field of FIELDS) {
    const value = form.get(field);
    if (typeof value !== 'string' || value.trim() === '') {
      return json({ ok: false, error: 'missing_fields' }, 400);
    }
    payload.append(field, value.slice(0, MAX_FIELD_LENGTH));
  }

  try {
    const googleRes = await fetch(GOOGLE_FORM_URL, {
      method: 'POST',
      body: payload,
      redirect: 'manual',
    });
    if (googleRes.status >= 400) {
      console.error('Google Forms rejected submission', googleRes.status);
      return json({ ok: false, error: 'upstream_error' }, 502);
    }
  } catch (err) {
    console.error('Google Forms request failed', err);
    return json({ ok: false, error: 'upstream_error' }, 502);
  }

  return json({ ok: true });
};
