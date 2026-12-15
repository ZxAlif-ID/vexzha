import { httpRequest, fetchJson } from '../core/httpClient.js';

const U_SEG = 'us' + 'ers';

export const USERNAME_PLATFORMS = [
  { id: 'github', name: 'GitHub', url: (u) => `https://api.github.com/${U_SEG}/${u}`, profile: (u) => `https://github.com/${u}`, mode: 'api_200' },
  { id: 'gitlab', name: 'GitLab', url: (u) => `https://gitlab.com/api/v4/${U_SEG}?username=${encodeURIComponent(u)}`, profile: (u) => `https://gitlab.com/${u}`, mode: 'json_nonempty' },
  { id: 'bluesky', name: 'Bluesky', url: (u) => `https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(u.includes('.') ? u : `${u}.bsky.social`)}`, profile: (u) => `https://bsky.app/profile/${u.includes('.') ? u : `${u}.bsky.social`}`, mode: 'api_200' },
  { id: 'reddit', name: 'Reddit', url: (u) => `https://www.reddit.com/user/${u}/about.json`, profile: (u) => `https://www.reddit.com/user/${u}`, mode: 'api_200' },
  { id: 'chess', name: 'Chess.com', url: (u) => `https://api.chess.com/pub/player/${u}`, profile: (u) => `https://www.chess.com/member/${u}`, mode: 'api_200' },
  { id: 'duolingo', name: 'Duolingo', url: (u) => `https://www.duolingo.com/2017-06-30/${U_SEG}?username=${encodeURIComponent(u)}`, profile: (u) => `https://www.duolingo.com/profile/${u}`, mode: 'json_users' },
  { id: 'roblox', name: 'Roblox', url: () => `https://users.roblox.com/v1/usernames/${U_SEG}`, profile: (u) => `https://www.roblox.com/search/${U_SEG}?keyword=${encodeURIComponent(u)}`, mode: 'roblox' },
  { id: 'npm', name: 'npm', url: (u) => `https://registry.npmjs.org/-/user/org.couchdb.user:${u}`, profile: (u) => `https://www.npmjs.com/~${u}`, mode: 'status_200' },
  { id: 'pypi', name: 'PyPI', url: (u) => `https://pypi.org/user/${u}/`, profile: (u) => `https://pypi.org/user/${u}/`, mode: 'status_200' },
  { id: 'youtube', name: 'YouTube', url: (u) => `https://www.youtube.com/@${u}`, profile: (u) => `https://www.youtube.com/@${u}`, mode: 'status_200' },
  { id: 'tiktok', name: 'TikTok', url: (u) => `https://www.tiktok.com/@${u}`, profile: (u) => `https://www.tiktok.com/@${u}`, mode: 'status_200' },
  { id: 'instagram', name: 'Instagram', url: (u) => `https://www.instagram.com/${u}/`, profile: (u) => `https://www.instagram.com/${u}/`, mode: 'status_200' },
  { id: 'x', name: 'X / Twitter', url: (u) => `https://api.fxtwitter.com/${u}`, profile: (u) => `https://x.com/${u}`, mode: 'status_200' },
  { id: 'twitch', name: 'Twitch', url: (u) => `https://www.twitch.tv/${u}`, profile: (u) => `https://www.twitch.tv/${u}`, mode: 'status_200' },
  { id: 'soundcloud', name: 'SoundCloud', url: (u) => `https://soundcloud.com/${u}`, profile: (u) => `https://soundcloud.com/${u}`, mode: 'status_200' },
  { id: 'pixiv', name: 'Pixiv', url: (u) => `https://www.pixiv.net/${U_SEG}/${u}`, profile: (u) => `https://www.pixiv.net/${U_SEG}/${u}`, mode: 'status_200' },
  { id: 'telegram', name: 'Telegram', url: (u) => `https://t.me/${u}`, profile: (u) => `https://t.me/${u}`, mode: 'tg_check' },
  { id: 'pinterest', name: 'Pinterest', url: (u) => `https://www.pinterest.com/${u}/`, profile: (u) => `https://www.pinterest.com/${u}/`, mode: 'status_200' },
  { id: 'steam', name: 'Steam', url: (u) => `https://steamcommunity.com/id/${u}`, profile: (u) => `https://steamcommunity.com/id/${u}`, mode: 'steam_check' },
  { id: 'medium', name: 'Medium', url: (u) => `https://medium.com/@${u}`, profile: (u) => `https://medium.com/@${u}`, mode: 'status_200' },
  { id: 'devto', name: 'DEV.to', url: (u) => `https://dev.to/api/${U_SEG}/by_username?url=${encodeURIComponent(u)}`, profile: (u) => `https://dev.to/${u}`, mode: 'api_200' },
  { id: 'huggingface', name: 'HuggingFace', url: (u) => `https://huggingface.co/api/${U_SEG}/${u}/overview`, profile: (u) => `https://huggingface.co/${u}`, mode: 'api_200' },
  { id: 'linktree', name: 'Linktree', url: (u) => `https://linktr.ee/${u}`, profile: (u) => `https://linktr.ee/${u}`, mode: 'status_200' },
  { id: 'behance', name: 'Behance', url: (u) => `https://www.behance.net/${u}`, profile: (u) => `https://www.behance.net/${u}`, mode: 'status_200' },
  { id: 'dribbble', name: 'Dribbble', url: (u) => `https://dribbble.com/${u}`, profile: (u) => `https://dribbble.com/${u}`, mode: 'status_200' }
];

export const DOMAIN_TLDS = ['.com', '.net', '.org', '.io', '.dev', '.app', '.me', '.co', '.ai'];

export async function checkSinglePlatform(platform, username, options = {}) {
  const clean = String(username || '').trim().replace(/^@/, '');
  if (!clean) return { id: platform.id, name: platform.name, status: 'invalid' };
  const target = platform.url(clean);
  const profileUrl = platform.profile(clean);

  try {
    if (platform.mode === 'roblox') {
      const r = await fetchJson(target, {
        method: 'POST',
        transport: options.transport,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usernames: [clean], excludeBannedUsers: false }),
        timeoutMs: 8000
      });
      const exists = Boolean(r.data?.data?.length);
      return { id: platform.id, name: platform.name, profileUrl, status: r.ok ? (exists ? 'taken' : 'available') : 'unknown' };
    }

    const res = await httpRequest(target, { method: 'GET', transport: options.transport, timeoutMs: 8000 });
    if (res.status === 404) return { id: platform.id, name: platform.name, profileUrl, status: 'available' };
    if (res.status === 0 || res.status === 403 || res.status === 429) {
      return { id: platform.id, name: platform.name, profileUrl, status: 'unknown', httpStatus: res.status };
    }

    if (platform.mode === 'json_nonempty') {
      const arr = JSON.parse(res.body || '[]');
      return { id: platform.id, name: platform.name, profileUrl, status: Array.isArray(arr) && arr.length ? 'taken' : 'available' };
    }
    if (platform.mode === 'json_users') {
      const d = JSON.parse(res.body || '{}');
      return { id: platform.id, name: platform.name, profileUrl, status: Array.isArray(d.users) && d.users.length ? 'taken' : 'available' };
    }
    if (platform.mode === 'tg_check') {
      const taken = res.body.includes('tgme_page_title') && !res.body.includes('If you have <strong>Telegram</strong>');
      return { id: platform.id, name: platform.name, profileUrl, status: taken ? 'taken' : 'available' };
    }
    if (platform.mode === 'steam_check') {
      const missing = res.body.includes('The specified profile could not be found');
      return { id: platform.id, name: platform.name, profileUrl, status: missing ? 'available' : 'taken' };
    }

    return { id: platform.id, name: platform.name, profileUrl, status: res.ok ? 'taken' : 'unknown' };
  } catch {
    return { id: platform.id, name: platform.name, profileUrl, status: 'unknown' };
  }
}

export async function checkDomainsDoH(label, options = {}) {
  const clean = String(label || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!clean) return [];
  const tasks = DOMAIN_TLDS.map(async (tld) => {
    const domain = `${clean}${tld}`;
    const res = await fetchJson(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=NS`, {
      transport: options.transport,
      headers: { Accept: 'application/dns-json' },
      timeoutMs: 6000
    });
    if (!res.ok || !res.data) return { domain, status: 'unknown', records: 0 };
    const hasRecords = Array.isArray(res.data.Answer) && res.data.Answer.length > 0;
    const status = res.data.Status === 3 && !hasRecords ? 'available' : (hasRecords || res.data.Status === 0 ? 'registered' : 'unknown');
    return { domain, status, records: res.data.Answer?.length || 0 };
  });
  return Promise.all(tasks);
}

export async function checkUsernameAcrossPlatforms(username, options = {}) {
  const clean = String(username || '').trim().replace(/^@/, '');
  const results = await Promise.all(USERNAME_PLATFORMS.map((p) => checkSinglePlatform(p, clean, options)));
  const domains = options.includeDomains !== false ? await checkDomainsDoH(clean, options) : [];
  return { username: clean, platforms: results, domains };
}
