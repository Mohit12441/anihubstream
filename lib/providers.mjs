export const PROVIDERS = {
  beta: {
    hosts: ['beta.cno.to', 'cno.to', 'flashpod.top', 'beamcube.top'],
    referer: 'https://beta.cno.to/',
    origin: 'https://beta.cno.to',
  },
  hdrezka: {
    hosts: ['rezka.ag', 'hdrezka.ag', 'voidboost.cc', 'voidboost.net', 'voidboost.one', 'streamguard.cc', 'static.voidboost.net'],
    referer: 'https://hdrezka.ag/',
    origin: 'https://hdrezka.ag',
  },
  hindiflix: {
    hosts: ['hindiflix.cc', 'storage.hindiflix.cc'],
    referer: 'https://hindiflix.cc/',
    origin: 'https://hindiflix.cc',
  },
  kaa: {
    hosts: ['krussdomi.com', 'hls.krussdomi.com', 'kaa.lt', 'www.kaa.lt', 'advancedairesearchlab.xyz'],
    referer: 'https://krussdomi.com/',
    origin: 'https://krussdomi.com',
  },
  anikoto: {
    hosts: ['nekotube.cc', 'nexabloom.top', 'megaplay.buzz', 'megaplay-1.buzz', 'emeralddrift.world', 'mysubsplay.com'],
    referer: 'https://megaplay.buzz/',
    origin: 'https://megaplay.buzz',
  },
};

export function upstreamHeaders(key, extra = {}) {
  const p = PROVIDERS[key];
  if (!p) throw new Error(`unknown provider ${key}`);
  return {
    Referer: p.referer,
    Origin: p.origin,
    Accept: 'application/json',
    ...extra,
  };
}

export function assertAllowed(url, key) {
  const p = PROVIDERS[key];
  if (!p) throw new Error('unknown provider');
  const host = new URL(url).host;
  const isAllowed =
    p.hosts.some((h) => host === h || host.endsWith(`.${h}`)) ||
    (key === 'beta' && (host.endsWith('.top') || host.endsWith('.cno.to'))) ||
    (key === 'kaa' && host.endsWith('.xyz'));
  if (!isAllowed) throw new Error(`host ${host} not allowed for ${key}`);
}
