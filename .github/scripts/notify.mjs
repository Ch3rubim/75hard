// Sends 75 Hard notifications. Runs on a schedule from .github/workflows/notify.yml.
// Logs only counts: Actions logs on a public repo are public, so no names or addresses.
import fs from 'node:fs';
import webpush from 'web-push';

const cfg = fs.readFileSync('config.js', 'utf8');
const get = k => (cfg.match(new RegExp(k + ':\\s*"([^"]*)"')) || [])[1] || '';
const SUPABASE_URL = get('SUPABASE_URL').replace(/\/$/, '');
const ANON = get('SUPABASE_ANON_KEY');
const { PUSH_SECRET, VAPID_PRIVATE_KEY, KIND = 'auto', GITHUB_REPOSITORY = '' } = process.env;
const [owner, repo] = GITHUB_REPOSITORY.split('/');
const APP_URL = process.env.APP_URL || (owner ? `https://${owner.toLowerCase()}.github.io/${repo}/` : 'https://example.com/');
if (!SUPABASE_URL || !PUSH_SECRET || !VAPID_PRIVATE_KEY) { console.log('Missing settings; nothing sent.'); process.exit(1); }
webpush.setVapidDetails(APP_URL, get('VAPID_PUBLIC_KEY'), VAPID_PRIVATE_KEY);

// The group's local date and hour
const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Edmonton', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
}).formatToParts(new Date()).map(p => [p.type, p.value]));
const today = `${parts.year}-${parts.month}-${parts.day}`, hour = Number(parts.hour);
if (today < get('SOFT_START') || today > get('HARD_END')) { console.log('Outside the challenge dates; nothing to send.'); process.exit(0); }

const kinds = KIND !== 'auto' ? [KIND] : [
  ...(hour >= 21 && hour < 23 ? ['reminder'] : []),   // once a day, between 9 and 11pm
  ...(hour >= 8 && hour < 23 ? ['cheers'] : []),      // no cheers overnight; they wait for morning
];

const rpc = async (fn, args) => {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: ANON, ...(ANON.startsWith('eyJ') ? { Authorization: 'Bearer ' + ANON } : {}) },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${fn} answered ${res.status}`);
  return res.json();
};
const first = name => String(name || '').trim().split(/\s+/)[0];
const names = list => list.length <= 2 ? list.join(' and ') : `${list.slice(0, 2).join(', ')} and ${list.length - 2} more`;

let failed = false;
for (const kind of kinds) {
  const r = await rpc('push_jobs', { p_secret: PUSH_SECRET, p_kind: kind });
  if (r.status !== 'ok') { console.log(`${kind}: ${r.status}`); failed = true; continue; }
  let sent = 0, gone = 0, errors = 0;
  for (const job of r.jobs) {
    const msg = kind === 'reminder'
      ? { title: '75 Hard', body: `Still going, ${first(job.name)}? Finish your list and check in before bed.`, tag: 'reminder' }
      : { title: 'You got a cheer 🔥', body: `${names(job.names.map(first))} cheered you on.`, tag: 'cheers' };
    try {
      await webpush.sendNotification(job.sub, JSON.stringify(msg), { TTL: 4 * 3600 });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) { gone++; await rpc('push_gone', { p_secret: PUSH_SECRET, p_endpoint: job.sub.endpoint }); }
      else errors++;
    }
  }
  console.log(`${kind}: ${sent} sent, ${gone} expired removed, ${errors} failed`);
}
if (!kinds.length) console.log('Quiet hours; nothing to send.');
process.exit(failed ? 1 : 0);
