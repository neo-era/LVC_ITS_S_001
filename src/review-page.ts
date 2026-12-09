import { fetchT, NET_MS } from './core/net';
import './styles.css';
import { errorText, markLine, nearbyCounts, parseAdmin, streetViewUrl, type AdminMark } from './features/review';
import { STYLE_URLS } from './map-data';
import { authHeaders, SUPABASE_URL } from './sync';

type Status = AdminMark['status'];
const $ = (id: string) => document.getElementById(id)!;
const TOKEN_KEY = 'lat.admin.token';
const ss = {
  get: (): string => {
    try {
      return sessionStorage.getItem(TOKEN_KEY) ?? '';
    } catch {
      return '';
    }
  },
  set: (v: string): void => {
    try {
      if (v) sessionStorage.setItem(TOKEN_KEY, v);
      else sessionStorage.removeItem(TOKEN_KEY);
    } catch {
      /* bỏ qua */
    }
  },
};

/** Mã phiên (không giữ mật khẩu trên trình duyệt). */
let token = ss.get();
let tab: Status = 'moi';
let rows: AdminMark[] = [];
let approved: AdminMark[] = [];
let selected: string | null = null;
let busy = false;

function msg(text: string, undo?: () => void): void {
  const p = $('rv-msg');
  p.textContent = text;
  if (undo) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'secondary';
    b.textContent = 'Hoàn tác';
    b.addEventListener('click', () => {
      b.remove();
      undo();
    });
    p.append(b);
  }
}

async function rpc(fn: 'lat_admin_login' | 'lat_admin_logout' | 'lat_admin_marks' | 'lat_admin_set', body: Record<string, unknown>) {
  let r: Response;
  try {
    r = await fetchT(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, NET_MS, {
      method: 'POST',
      headers: { ...authHeaders(), 'content-type': 'application/json' },
      body: JSON.stringify(fn === 'lat_admin_login' ? body : { p_token: token, ...body }),
    });
  } catch {
    return { error: 'mang' };
  }
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { code?: string } | null;
    return { error: j?.code ?? String(r.status) };
  }
  return parseAdmin(await r.json().catch(() => null));
}

/* ---------- bản đồ ---------- */
type ML = typeof import('maplibre-gl');
let ml: ML | null = null;
let map: import('maplibre-gl').Map | null = null;
let mapReady: Promise<void> | null = null;

function geo() {
  return {
    type: 'FeatureCollection' as const,
    features: rows.map((m) => ({
      type: 'Feature' as const,
      properties: { id: m.id, kind: m.type, sel: m.id === selected ? 1 : 0 },
      geometry: { type: 'Point' as const, coordinates: [m.lng, m.lat] },
    })),
  };
}

function ensureMap(): Promise<void> {
  mapReady ??= (async () => {
    ml = (await import('maplibre-gl')).default as unknown as ML;
    await import('maplibre-gl/dist/maplibre-gl.css');
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    map = new ml.Map({ container: 'rv-map', style: dark ? STYLE_URLS.dark : STYLE_URLS.light, center: [106.7, 10.78], zoom: 11 });
    await new Promise<void>((ok) => map!.once('load', () => ok()));
    map.addSource('rv', { type: 'geojson', data: geo() });
    map.addLayer({
      id: 'rv-dot',
      type: 'circle',
      source: 'rv',
      paint: {
        'circle-radius': ['case', ['==', ['get', 'sel'], 1], 11, 8],
        'circle-color': ['match', ['get', 'kind'], 'camera', '#F59E0B', '#DC2626'],
        'circle-stroke-width': ['case', ['==', ['get', 'sel'], 1], 4, 2],
        'circle-stroke-color': ['case', ['==', ['get', 'sel'], 1], '#2563EB', '#FFFFFF'],
      },
    });
    map.on('click', 'rv-dot', (e) => {
      const id = e.features?.[0]?.properties?.id as string | undefined;
      if (id) select(id, true);
    });
    map.on('mouseenter', 'rv-dot', () => (map!.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', 'rv-dot', () => (map!.getCanvas().style.cursor = ''));
  })();
  return mapReady;
}

function drawMap(fit: boolean): void {
  if (!map || !ml) return;
  (map.getSource('rv') as import('maplibre-gl').GeoJSONSource | undefined)?.setData(geo());
  if (fit && rows.length) {
    const b = new ml.LngLatBounds();
    rows.forEach((m) => b.extend([m.lng, m.lat]));
    map.fitBounds(b, { padding: 70, maxZoom: 17, duration: 0 });
  }
}

function select(id: string, fromMap = false): void {
  selected = id;
  const m = rows.find((x) => x.id === id);
  drawMap(false);
  document.querySelectorAll('#rv-list .off-row').forEach((li) => li.classList.toggle('sel', (li as HTMLElement).dataset.id === id));
  if (m && !fromMap) map?.flyTo({ center: [m.lng, m.lat], zoom: 18 });
  if (fromMap) document.querySelector(`#rv-list [data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/* ---------- danh sách ---------- */
const ACTIONS: Record<Status, [string, Status, string][]> = {
  moi: [
    ['Duyệt', 'duyet', 'ok'],
    ['Từ chối', 'tu_choi', 'del'],
  ],
  duyet: [['Bỏ duyệt', 'moi', 'del']],
  tu_choi: [['Xét lại', 'moi', 'del']],
};
const DONE: Record<Status, string> = { moi: 'Đã chuyển về chờ duyệt', duyet: 'Đã duyệt', tu_choi: 'Đã từ chối' };

function renderList(): void {
  const near = nearbyCounts(rows, tab === 'moi' ? approved : []);
  $('rv-list').replaceChildren(
    ...rows.map((m) => {
      const li = document.createElement('li');
      li.className = `off-row${m.id === selected ? ' sel' : ''}`;
      li.dataset.id = m.id;
      const d = document.createElement('div');
      d.className = 'off-name';
      d.textContent = m.type === 'camera' ? 'Camera phạt nguội' : 'Điểm đen';
      const sm = document.createElement('small');
      sm.textContent = markLine(m, near.get(m.id) ?? { pending: 0, approved: 0 });
      d.append(sm);
      const view = document.createElement('button');
      view.type = 'button';
      view.className = 'del';
      view.textContent = 'Xem';
      view.setAttribute('aria-label', `Xem vị trí dấu ${m.id} trên bản đồ`);
      view.addEventListener('click', () => select(m.id));
      const sv = document.createElement('a');
      sv.className = 'del';
      sv.href = streetViewUrl(m.lat, m.lng, m.dir);
      sv.target = '_blank';
      sv.rel = 'noopener noreferrer';
      sv.textContent = 'Street View';
      li.append(d, view, sv);
      for (const [label, to, cls] of ACTIONS[tab]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = cls;
        b.textContent = label;
        b.addEventListener('click', () => void setStatus([m.id], to));
        li.append(b);
      }
      return li;
    }),
  );
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'muted note';
    li.textContent = tab === 'moi' ? 'Không có dấu nào chờ duyệt.' : 'Danh sách trống.';
    $('rv-list').append(li);
  }
}

function setCount(st: Status, n: number): void {
  const s = document.querySelector(`.rv-tabs [data-st="${st}"] span`);
  if (s) s.textContent = `(${n})`;
}

async function load(fit = true): Promise<boolean> {
  if (busy) return false;
  busy = true;
  msg('Đang tải…');
  try {
    const r = await rpc('lat_admin_marks', { p_status: tab, p_limit: 2000 });
    if ('error' in r) {
      if (r.error === 'phien') signOut(false);
      msg(errorText(r.error));
      return false;
    }
    if (!('rows' in r)) return false;
    rows = r.rows;
    setCount(tab, rows.length);
    if (tab === 'moi') {
      const a = await rpc('lat_admin_marks', { p_status: 'duyet', p_limit: 2000 });
      approved = 'rows' in a ? a.rows : [];
      setCount('duyet', approved.length);
    }
    if (selected && !rows.some((m) => m.id === selected)) selected = null;
    await ensureMap();
    renderList();
    drawMap(fit);
    msg(rows.length ? `${rows.length} dấu. Bấm Street View để xem tận nơi trước khi duyệt.` : tab === 'moi' ? 'Không có dấu nào chờ duyệt.' : 'Danh sách trống.');
    return true;
  } finally {
    busy = false;
  }
}

async function setStatus(ids: string[], to: Status): Promise<void> {
  const from = tab;
  const r = await rpc('lat_admin_set', { p_ids: ids, p_status: to });
  if ('error' in r) return msg(errorText(r.error));
  await load(false);
  const n = 'n' in r ? r.n : ids.length;
  msg(`${DONE[to]} ${n} dấu.${to === 'duyet' ? ' Dữ liệu đêm sẽ đưa vào app.' : ''}`, async () => {
    if (!token) return msg('Đã thoát — đăng nhập lại để hoàn tác.');
    const u = await rpc('lat_admin_set', { p_ids: ids, p_status: from });
    if ('error' in u) return msg(errorText(u.error));
    await load(false);
    msg('Đã hoàn tác.');
  });
}

/* ---------- đăng nhập / tab ---------- */
function showIn(on: boolean): void {
  ($('rv-form') as HTMLFormElement).hidden = on;
  (document.querySelector('.rv-tabs') as HTMLElement).hidden = !on;
  ($('rv-out') as HTMLButtonElement).hidden = !on;
}
function signOut(clearMsg = true): void {
  if (clearMsg && token) void rpc('lat_admin_logout', {});
  token = '';
  ss.set('');
  rows = [];
  approved = [];
  showIn(false);
  $('rv-list').replaceChildren();
  drawMap(false);
  if (clearMsg) msg('Đã thoát.');
}

let loggingIn = false;
$('rv-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('rv-pass') as HTMLInputElement;
  if (!input.value) return msg('Nhập mật khẩu quản trị.');
  if (loggingIn || busy) return msg('Đang xử lý, chờ giây lát…');
  loggingIn = true;
  msg('Đang đăng nhập…');
  try {
    const r = await rpc('lat_admin_login', { p_pass: input.value });
    if ('error' in r) return msg(errorText(r.error));
    if (!('token' in r)) return msg(errorText('du_lieu'));
    token = r.token;
    ss.set(token);
    input.value = '';
    showIn(true);
    await load();
  } finally {
    loggingIn = false;
  }
});
$('rv-out').addEventListener('click', () => signOut());
document.querySelectorAll<HTMLButtonElement>('.rv-tabs [data-st]').forEach((b) =>
  b.addEventListener('click', () => {
    tab = b.dataset.st as Status;
    selected = null;
    document.querySelectorAll('.rv-tabs [data-st]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    void load();
  }),
);
if (token) {
  showIn(true);
  void load();
}

// Nút quay lại: mở từ app → quay lại đúng trạng thái cũ; mở trực tiếp → vào app.
$('rv-back').addEventListener('click', (e) => {
  let fromApp = false;
  try {
    fromApp = !!document.referrer && new URL(document.referrer).origin === location.origin && history.length > 1;
  } catch {
    /* bỏ qua */
  }
  if (fromApp) {
    e.preventDefault();
    history.back();
  }
});
