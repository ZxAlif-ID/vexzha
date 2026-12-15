import { buildErrorResult, buildMediaResult } from '../core/normalize.js';

const CLOUD_RULES = [
  { key: 'terabox', name: 'TeraBox', re: /(?:terabox|1024tera|teraboxapp)\.[a-z.]+\/(?:s|wap\/share\/link)\/([A-Za-z0-9_-]+)/i },
  { key: 'quark', name: 'Quark Drive', re: /pan\.quark\.cn\/s\/([A-Za-z0-9]+)/i },
  { key: 'ucdrive', name: 'UC Drive', re: /drive\.uc\.cn\/s\/([A-Za-z0-9]+)/i },
  { key: 'baidu', name: 'Baidu Netdisk', re: /pan\.baidu\.com\/s\/([A-Za-z0-9_-]+)/i },
  { key: 'pan115', name: '115 Cloud', re: /115\.com\/s\/([A-Za-z0-9]+)/i },
  { key: 'pan123', name: '123Pan', re: /(?:123pan|123684|123865)\.com\/s\/([A-Za-z0-9-]+)/i },
  { key: 'lanzou', name: 'Lanzou Cloud', re: /(?:lanzou[a-z]?|ilanzou)\.[a-z]+\/([A-Za-z0-9_-]+)/i },
  { key: 'aliyun', name: 'Aliyun Drive', re: /(?:alipan|aliyundrive)\.com\/s\/([A-Za-z0-9]+)/i },
  { key: 'xunlei', name: 'Xunlei Pan', re: /pan\.xunlei\.com\/s\/([A-Za-z0-9_-]+)/i },
  { key: 'cloud139', name: '139 Cloud', re: /caiyun\.139\.com\/[^?#]+\/([A-Za-z0-9]+)/i }
];

export function parseCloudShareText(rawText) {
  const input = String(rawText || '').trim();
  const pwdM = /(?:pwd=|提取码[:：\s]*|访问码[:：\s]*|code[:：\s]*)([A-Za-z0-9]{4,8})/i.exec(input);
  const accessCode = pwdM ? pwdM[1] : '';

  for (const rule of CLOUD_RULES) {
    const m = rule.re.exec(input);
    if (m) {
      const shareId = m[1];
      return {
        matched: true,
        key: rule.key,
        name: rule.name,
        shareId,
        accessCode,
        cleanLink: m[0].startsWith('http') ? m[0] : `https://${m[0]}`
      };
    }
  }
  return { matched: false };
}

export async function extractCloudShare(url, ctx, key) {
  if (key === 'pixeldrain') {
    const pm = /pixeldrain\.com\/u\/([A-Za-z0-9]+)/.exec(url);
    if (pm) {
      const id = pm[1];
      const info = await ctx.fetchJson(`https://pixeldrain.com/api/file/${id}/info`);
      const fileUrl = `https://pixeldrain.com/api/file/${id}?download`;
      const name = info.data?.name || `pixeldrain_${id}`;
      const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : 'bin';
      const mime = String(info.data?.mime_type || '');
      const kind = mime.startsWith('video/') ? 'video' : (mime.startsWith('audio/') ? 'audio' : (mime.startsWith('image/') ? 'image' : 'file'));
      return buildMediaResult({
        engine: 'pixeldrain_api',
        platform: 'Pixeldrain',
        platformKey: 'pixeldrain',
        contentType: kind,
        title: name,
        thumbnail: info.data?.thumbnail_href ? `https://pixeldrain.com/api${info.data.thumbnail_href}` : '',
        items: [{ index: 0, type: kind, url: fileUrl, ext, title: name }],
        formats: [{ id: 'pd_orig', label: `Original (${name})`, ext, filesize: Number(info.data?.size) || 0, quality: 'Original', url: fileUrl, hasVideo: kind === 'video', hasAudio: kind === 'video' || kind === 'audio' }],
        sourceUrl: url
      });
    }
  }

  if (key === 'gofile') {
    const gm = /gofile\.io\/d\/([A-Za-z0-9]+)/.exec(url);
    if (gm) {
      const acc = await ctx.fetchJson('https://api.gofile.io/accounts', { method: 'POST', body: '{}' });
      const token = acc.data?.data?.token || '';
      if (token) {
        const res = await ctx.fetchJson(`https://api.gofile.io/contents/${gm[1]}?wt=4fd6sg89d7s6`, {
          headers: { Authorization: `Bearer ${token}` }
        });
        const children = Object.values(res.data?.data?.children || {});
        if (children.length) {
          const items = children.map((c, idx) => {
            const ext = (c.name || '').split('.').pop().toLowerCase() || 'bin';
            const mime = String(c.mimetype || '');
            const kind = mime.startsWith('video/') ? 'video' : (mime.startsWith('audio/') ? 'audio' : (mime.startsWith('image/') ? 'image' : 'file'));
            return { index: idx, type: kind, url: c.link, thumbnail: c.thumbnail || '', ext, title: c.name };
          });
          const formats = items.map((it, idx) => ({
            id: `gf_${idx}`,
            label: `${it.title}`,
            ext: it.ext,
            filesize: Number(children[idx].size) || 0,
            quality: 'Original',
            url: it.url,
            headers: { Cookie: `accountToken=${token}` },
            hasVideo: it.type === 'video',
            hasAudio: it.type === 'video' || it.type === 'audio'
          }));
          return buildMediaResult({
            engine: 'gofile_api',
            platform: 'Gofile',
            platformKey: 'gofile',
            contentType: items.length > 1 ? 'carousel' : items[0].type,
            title: res.data?.data?.name || `Gofile ${gm[1]}`,
            headers: { Cookie: `accountToken=${token}` },
            items,
            formats,
            sourceUrl: url
          });
        }
      }
    }
  }

  const parsed = parseCloudShareText(url);
  if (parsed.matched) {
    return buildMediaResult({
      engine: 'cloud_share_decoder',
      platform: parsed.name,
      platformKey: parsed.key,
      contentType: 'cloud_share',
      title: `${parsed.name} Share (${parsed.shareId})`,
      caption: parsed.accessCode ? `Access code: ${parsed.accessCode}` : 'No access code detected in link',
      items: [{ index: 0, type: 'file', url: parsed.cleanLink, ext: 'html', title: parsed.shareId }],
      formats: [{ id: 'cloud_open', label: `Open in Live Sniffer (${parsed.accessCode ? `PIN: ${parsed.accessCode}` : 'Direct'})`, ext: 'html', quality: 'WebView', url: parsed.cleanLink, hasVideo: false, hasAudio: false }],
      sourceUrl: parsed.cleanLink,
      warnings: [`Decoded ${parsed.name} share ID ${parsed.shareId}${parsed.accessCode ? ` (code: ${parsed.accessCode})` : ''}. Open in Live Sniffer to capture direct CDN download.`]
    });
  }

  return buildErrorResult(url, `Could not decode ${key} share link`, { platform: key, platformKey: key });
}
