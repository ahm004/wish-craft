// GET /api/health?secret=YOUR_CRON_SECRET: tests your Supabase and Razorpay settings from inside Vercel.
// It answers in plain text, never prints a secret, and only works with your CRON_SECRET.
import crypto from 'node:crypto';
import { route, query, httpError } from './_lib/http.js';
import { LOCAL_MODE } from './_lib/store.js';
import { PRICE_INR, LIST_PRICE_INR, CARD_LIFETIME_DAYS } from './_lib/rules.js';

const env = (k) => String(process.env[k] || '').trim();

export default route(['GET'], async (req, res) => {
  const secret = env('CRON_SECRET');
  const given = String(query(req).get('secret') || (req.headers.authorization || '').replace(/^Bearer /, ''));
  const a = Buffer.from(given), b = Buffer.from(secret);
  if (!secret) throw httpError(401, 'Add a CRON_SECRET setting in Vercel first, redeploy, then open /api/health?secret=THAT_VALUE');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw httpError(401, 'Unauthorized');

  const lines = []; let bad = 0;
  const ok = (t) => lines.push('OK    ' + t);
  const no = (t, fix) => { bad++; lines.push('FIX   ' + t + (fix ? '\n      -> ' + fix : '')); };
  const info = (t) => lines.push('INFO  ' + t);

  /* ---- Supabase ---- */
  lines.push('SUPABASE (cards and photos)');
  const url = env('SUPABASE_URL'), key = env('SUPABASE_SERVICE_KEY'), bucket = env('SUPABASE_BUCKET') || 'wish-media';
  let canCall = true;
  if (!url) { no('SUPABASE_URL is not set in Vercel for this project.', 'Vercel -> this project -> Settings -> Environment Variables -> add SUPABASE_URL, then Redeploy.'); canCall = false; }
  else if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url)) { no('SUPABASE_URL looks wrong: it must be like https://abcdefghijklmnopqrst.supabase.co (no / at the end, nothing after .co, no quotes or spaces).', 'Re-copy "Project URL" from Supabase.'); canCall = false; }
  else ok('SUPABASE_URL has the right shape: ' + url);
  if (!key) { no('SUPABASE_SERVICE_KEY is not set in Vercel for this project.', 'Add the SECRET key from Supabase -> Project Settings -> API.'); canCall = false; }
  else if (/^sb_publishable_/.test(key)) { no('SUPABASE_SERVICE_KEY is the PUBLIC (publishable) key.', 'Use the secret key: it starts with sb_secret_ (or the long service_role key).'); canCall = false; }
  else if (/^eyJ/.test(key)) {
    let role = '?'; try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString('utf8')).role; } catch { /* ignore */ }
    if (role === 'anon') { no('SUPABASE_SERVICE_KEY is the PUBLIC "anon" key.', 'Use the service_role key instead.'); canCall = false; } else ok('SUPABASE_SERVICE_KEY looks like a ' + role + ' key.');
  } else if (/^sb_secret_/.test(key)) ok('SUPABASE_SERVICE_KEY looks like a secret key.');
  else info('SUPABASE_SERVICE_KEY has an unusual format (length ' + key.length + '). Make sure you copied all of it.');

  if (canCall) {
    const headers = { apikey: key }; if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
    const call = async (p) => { const r = await fetch(url + p, { headers, signal: AbortSignal.timeout(10000) }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch { /* text */ } return { s: r.status, j, t }; };
    try {
      const t = await call('/rest/v1/cards?select=id,expires_at&limit=1');
      if (t.s === 200) ok('Supabase answered and the "cards" table is ready.');
      else if (t.s === 401 || t.s === 403) no('Supabase REFUSED the key (' + t.s + '): ' + String((t.j && (t.j.message || t.j.hint)) || '').slice(0, 120), 'The key is wrong, or it belongs to a different Supabase project than SUPABASE_URL. Copy both again from the SAME project.');
      else if (t.j && (t.j.code === 'PGRST205' || t.j.code === '42P01')) no('The "cards" table does not exist in this Supabase project.', 'Run supabase/schema.sql in the SQL Editor.');
      else if (t.j && (t.j.code === '42703' || /expires_at/.test(t.t))) no('The "cards" table is missing the "expires_at" column.', 'Run supabase/schema.sql again in the SQL Editor.');
      else no('Supabase answered ' + t.s + ': ' + t.t.slice(0, 160));
      const bk = await call('/storage/v1/bucket/' + encodeURIComponent(bucket));
      if (bk.s === 200 && bk.j) { ok('Photo bucket "' + bucket + '" exists.'); if (bk.j.public) no('The bucket is PUBLIC.', 'Make it private (run supabase/schema.sql again).'); }
      else no('Photo bucket "' + bucket + '" check gave ' + bk.s + ': ' + bk.t.slice(0, 120), 'Run supabase/schema.sql: it creates the bucket.');
    } catch (e) { no('Could not reach Supabase (' + (e.cause?.code || e.name) + ').', 'Check SUPABASE_URL for typos, and that the Supabase project is not paused.'); }
  }
  if (LOCAL_MODE) info('Because SUPABASE_URL is empty, the server is in local test mode.');

  /* ---- Razorpay ---- */
  lines.push('', 'RAZORPAY (payments)');
  const kid = env('RAZORPAY_KEY_ID'), ksec = env('RAZORPAY_KEY_SECRET');
  if (!kid || !ksec) no('Razorpay keys are missing in Vercel for this project (RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET).', 'Add both, then Redeploy.');
  else if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(kid)) no('RAZORPAY_KEY_ID should look like rzp_test_xxxx or rzp_live_xxxx.');
  else {
    info('Mode: ' + (kid.startsWith('rzp_live_') ? 'LIVE (real money)' : 'TEST (no real money)'));
    try {
      const r = await fetch('https://api.razorpay.com/v1/orders?count=1', { headers: { Authorization: 'Basic ' + Buffer.from(kid + ':' + ksec).toString('base64') }, signal: AbortSignal.timeout(10000) });
      const j = await r.json().catch(() => ({}));
      if (r.ok) ok('Razorpay accepted your key and secret.');
      else no('Razorpay REFUSED the keys (' + r.status + '): ' + String(j.error?.description || '').slice(0, 140), 'Key ID and secret must be a matching pair from the same mode (both test or both live). Live keys also need an activated Razorpay account.');
    } catch (e) { no('Could not reach Razorpay (' + (e.cause?.code || e.name) + ').'); }
  }

  /* ---- the rest ---- */
  lines.push('', 'OTHER');
  ok('Price charged: Rs ' + PRICE_INR + (LIST_PRICE_INR > PRICE_INR ? ' (usual ' + LIST_PRICE_INR + ')' : ''));
  ok('Cards are deleted ' + CARD_LIFETIME_DAYS + ' days after payment.');

  lines.push('', bad ? bad + ' thing(s) to fix. Fix them in Vercel -> Settings -> Environment Variables, then Redeploy.' : 'Everything looks right.');
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.end(lines.join('\n') + '\n');
});
