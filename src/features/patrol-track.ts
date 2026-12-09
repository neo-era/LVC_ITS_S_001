import { haversine, type LatLng } from '../core/geo';
import { STATUS_LABEL, type Pole, type PoleStatus } from './patrol';
import { fmtVnTime } from './reports';

/**
 * Lưu vết tuần tra: khi bật chế độ tuần tra và đang lái (GPS thật), ghi lại đường xe đã chạy theo từng lượt,
 * kèm các trụ đã ghi kết quả trong lượt. Dùng để chứng minh tuyến đã đi, xem lại trên bản đồ,
 * xuất KML (Google Earth / My Maps) và GPX, và chỉ ra trụ đi qua mà chưa ghi.
 */
export interface TrackPoint extends LatLng {
  t: number;
}
export interface TrackMark extends LatLng {
  code: string;
  status: PoleStatus;
  t: number;
}
export interface PatrolTrack {
  id: string;
  start: number;
  end: number;
  distM: number;
  /** Các đoạn liền mạch; mất GPS lâu thì sang đoạn mới (không nối thẳng qua khoảng trống). */
  segs: TrackPoint[][];
  marks: TrackMark[];
  /** Trụ đi qua (≤ 25 m) mà chưa có kết quả, chốt lúc kết thúc lượt (theo các trụ đã kiểm khi đó). */
  missed: { code: string; lat: number; lng: number; route?: string }[];
}

/** Sai số GPS tối đa để ghi điểm (m). */
const MAX_ACC_M = 35;
/** Bước tối thiểu giữa hai điểm (m) — lọc rung GPS khi đứng yên. */
const MIN_STEP_M = 8;
/** Mất tín hiệu lâu hơn thì tách đoạn. */
const GAP_MS = 120_000;
/** Tốc độ ngầm định quá mức này coi là điểm nhảy (≈ 200 km/h). */
const MAX_MPS = 55;
/** ~8 giờ tuần tra với 1 điểm mỗi 8–10 m. */
export const MAX_POINTS = 30_000;

const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

export class TrackRecorder {
  private segs: TrackPoint[][] = [];
  private dist = 0;
  private n = 0;
  private last: TrackPoint | null = null;
  private isFull = false;
  /** Số điểm liên tiếp bị loại vì "nhảy" — nhiều quá thì chính điểm trước mới là điểm sai. */
  private jumps = 0;
  private seen: TrackPoint | null = null;

  constructor(
    readonly start: number,
    private readonly max = MAX_POINTS,
  ) {}

  /** Thêm một mẫu GPS; trả true nếu được ghi. */
  push(f: { t: number; lat: number; lng: number; accuracy: number; speed?: number | null }): boolean {
    if (!fin(f.lat) || !fin(f.lng) || !fin(f.t) || !(f.accuracy <= MAX_ACC_M)) return false;
    if (this.n >= this.max) {
      this.isFull = true;
      return false;
    }
    const p: TrackPoint = { lat: f.lat, lng: f.lng, t: f.t };
    const last = this.last;
    // `seen`: mẫu tốt gần nhất (kể cả mẫu không ghi vì đứng yên) — kiểm tốc độ/khoảng trống so với nó,
    // để đứng yên lâu không làm khoảng thời gian phình ra và cho điểm nhảy lọt qua.
    const seen = this.seen ?? last;
    if (!last || !seen) {
      this.segs.push([p]);
    } else {
      const dtMs = p.t - seen.t;
      if (dtMs <= 0) return false;
      if (dtMs > GAP_MS) {
        this.segs.push([p]);
      } else {
        if (haversine(seen, p) / (dtMs / 1000) > MAX_MPS) {
          if (++this.jumps < 5) return false;
          // 5 điểm liền không khớp điểm trước: điểm trước sai (thường là điểm GPS đầu tiên) → bỏ nó / sang đoạn mới
          this.jumps = 0;
          this.seen = p;
          const seg = this.segs[this.segs.length - 1];
          if (seg.length === 1) seg[0] = p;
          else {
            this.segs.push([p]);
            this.n++;
          }
          this.last = p;
          return true;
        }
        this.jumps = 0;
        this.seen = p;
        const d = haversine(last, p);
        if (d < MIN_STEP_M) return false;
        this.dist += d;
        this.segs[this.segs.length - 1].push(p);
      }
    }
    this.jumps = 0;
    this.seen = p;
    this.last = p;
    this.n++;
    return true;
  }

  pointCount(): number {
    return this.n;
  }
  distM(): number {
    return this.dist;
  }
  full(): boolean {
    return this.isFull;
  }
  segments(): TrackPoint[][] {
    return this.segs;
  }
  lastT(): number {
    return this.last?.t ?? this.start;
  }

  snapshot(): { v: 1; start: number; max: number; dist: number; segs: number[][][] } {
    return { v: 1, start: this.start, max: this.max, dist: this.dist, segs: this.segs.map((s) => s.map((p) => [p.lat, p.lng, p.t])) };
  }

  static restore(s: unknown): TrackRecorder | null {
    const o = s as { v?: unknown; start?: unknown; max?: unknown; dist?: unknown; segs?: unknown } | null;
    if (!o || o.v !== 1 || !fin(o.start) || !fin(o.dist) || !Array.isArray(o.segs)) return null;
    const r = new TrackRecorder(o.start, fin(o.max) ? o.max : MAX_POINTS);
    for (const seg of o.segs) {
      if (!Array.isArray(seg)) return null;
      const out: TrackPoint[] = [];
      for (const q of seg) {
        if (!Array.isArray(q) || !fin(q[0]) || !fin(q[1]) || !fin(q[2])) return null;
        out.push({ lat: q[0], lng: q[1], t: q[2] });
      }
      if (out.length) r.segs.push(out);
      r.n += out.length;
    }
    r.dist = o.dist;
    r.last = r.segs.at(-1)?.at(-1) ?? null;
    return r;
  }

  /** Lượt đang ghi ở dạng gọn (để lưu phòng app bị đóng); null khi chưa có điểm. */
  liveText(): string | null {
    if (!this.n) return null;
    return encodeTracks([{ id: `p${this.start.toString(36)}`, start: this.start, end: this.lastT(), distM: this.dist, segs: this.segs, marks: [], missed: [] }]);
  }

  /** Dựng lại từ liveText(). */
  static fromLive(text: string | null, max = MAX_POINTS): TrackRecorder | null {
    const tr = decodeTracks(text)[0];
    if (!tr) return null;
    const r = new TrackRecorder(tr.start, max);
    r.segs = tr.segs.filter((x) => x.length);
    r.n = r.segs.reduce((a, x) => a + x.length, 0);
    if (!r.n) return null;
    r.dist = tr.distM;
    r.last = r.segs.at(-1)!.at(-1)!;
    return r;
  }

  /** Kết thúc lượt; ít hơn 2 điểm thì không đáng lưu. Chỉ giữ các trụ ghi trong khoảng thời gian của lượt. */
  finish(end: number, marks: TrackMark[]): PatrolTrack | null {
    if (this.n < 2) return null;
    return {
      id: `p${this.start.toString(36)}`,
      start: this.start,
      end: Math.max(end, this.lastT()),
      distM: this.dist,
      segs: this.segs.map((s) => s.slice()),
      marks: marks.filter((m) => m.t >= this.start && m.t <= end).map((m) => ({ ...m })),
      missed: [],
    };
  }
}

/* ---------- lưu gọn trong localStorage ---------- */
const E5 = 1e5;
const STATUSES: PoleStatus[] = ['sang', 'tat', 'hu'];

/** Toạ độ ×1e5 (≈ 1 m) và giây tính từ đầu lượt, lưu hiệu số liên tiếp. */
export function encodeTracks(list: PatrolTrack[]): string {
  return JSON.stringify(
    list.map((tr) => ({
      id: tr.id,
      s: tr.start,
      e: tr.end,
      d: tr.distM,
      g: tr.segs.map((seg) => {
        const out: number[] = [];
        let pl = 0, pg = 0, pt = 0;
        for (const p of seg) {
          const a = Math.round(p.lat * E5), b = Math.round(p.lng * E5), c = Math.round((p.t - tr.start) / 1000);
          out.push(a - pl, b - pg, c - pt);
          pl = a;
          pg = b;
          pt = c;
        }
        return out;
      }),
      m: tr.marks.map((m) => [m.code, m.status, Math.round((m.t - tr.start) / 1000), Math.round(m.lat * E5), Math.round(m.lng * E5)]),
      x: tr.missed.map((p) => (p.route ? [p.code, Math.round(p.lat * E5), Math.round(p.lng * E5), p.route] : [p.code, Math.round(p.lat * E5), Math.round(p.lng * E5)])),
    })),
  );
}

export function decodeTracks(text: string | null): PatrolTrack[] {
  let j: unknown;
  try {
    j = JSON.parse(text ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(j)) return [];
  const out: PatrolTrack[] = [];
  for (const o of j as Record<string, unknown>[]) {
    if (!o || typeof o.id !== 'string' || !fin(o.s) || !fin(o.e) || !fin(o.d) || !Array.isArray(o.g) || !Array.isArray(o.m)) continue;
    const start = o.s;
    const segs: TrackPoint[][] = [];
    let bad = false;
    for (const g of o.g) {
      if (!Array.isArray(g) || g.length % 3 || !g.every(fin)) {
        bad = true;
        break;
      }
      const seg: TrackPoint[] = [];
      let a = 0, b = 0, c = 0;
      for (let i = 0; i < g.length; i += 3) {
        a += g[i];
        b += g[i + 1];
        c += g[i + 2];
        seg.push({ lat: a / E5, lng: b / E5, t: start + c * 1000 });
      }
      segs.push(seg);
    }
    if (bad) continue;
    const marks: TrackMark[] = [];
    for (const m of o.m) {
      if (!Array.isArray(m) || typeof m[0] !== 'string' || !STATUSES.includes(m[1]) || !fin(m[2]) || !fin(m[3]) || !fin(m[4])) continue;
      marks.push({ code: m[0], status: m[1], t: start + m[2] * 1000, lat: m[3] / E5, lng: m[4] / E5 });
    }
    const missed: PatrolTrack['missed'] = [];
    for (const x of Array.isArray(o.x) ? o.x : []) {
      if (!Array.isArray(x) || typeof x[0] !== 'string' || !fin(x[1]) || !fin(x[2])) continue;
      missed.push({ code: x[0], lat: x[1] / E5, lng: x[2] / E5, ...(typeof x[3] === 'string' ? { route: x[3] } : {}) });
    }
    out.push({ id: o.id, start, end: o.e, distM: o.d, segs, marks, missed });
  }
  return out;
}

/** Thêm lượt mới lên đầu, giữ tối đa `max` lượt mới nhất. */
export function addTrack(list: PatrolTrack[], tr: PatrolTrack, max = 30): PatrolTrack[] {
  return [tr, ...list.filter((x) => x.id !== tr.id)].sort((a, b) => b.start - a.start).slice(0, max);
}

/* ---------- hiển thị & xuất file ---------- */
export const fmtKm = (m: number) => `${(m / 1000).toFixed(1).replace('.', ',')} km`;

export function trackLabel(tr: PatrolTrack): string {
  const bad = tr.marks.filter((m) => m.status !== 'sang').length;
  const endHm = fmtVnTime(tr.end).slice(11);
  return `${fmtVnTime(tr.start)}–${endHm} · ${fmtKm(tr.distM)} · ${tr.marks.length} trụ${bad ? ` (${bad} tắt/hư)` : ''}`;
}

// eslint-disable-next-line no-control-regex
const esc = (s: string) => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const c6 = (x: number) => x.toFixed(6);

/** Tên tệp gọn theo giờ bắt đầu, vd tuan-tra-2026-12-09-0800. */
export function trackFileBase(tr: PatrolTrack): string {
  const s = fmtVnTime(tr.start); // dd/mm/yyyy HH:MM
  return `tuan-tra-${s.slice(6, 10)}-${s.slice(3, 5)}-${s.slice(0, 2)}-${s.slice(11, 13)}${s.slice(14, 16)}`;
}

const KML_ICON: Record<PoleStatus | 'chua', [string, string]> = {
  sang: ['grn-circle', 'ff3cb44b'],
  tat: ['red-circle', 'ff3c3ce5'],
  hu: ['orange-circle', 'ff1e8cff'],
  chua: ['ylw-circle', 'ff00d7ff'],
};

/** KML mở được bằng Google Earth, Google My Maps; `missed` = trụ đi qua mà chưa ghi (màu vàng). */
export function trackKml(tr: PatrolTrack, missed: Pole[] = tr.missed): string {
  const title = `Vết tuần tra ${fmtVnTime(tr.start)}`;
  const styles = (Object.keys(KML_ICON) as (keyof typeof KML_ICON)[])
    .map(
      (k) =>
        `<Style id="${k}"><IconStyle><color>${KML_ICON[k][1]}</color><Icon><href>https://maps.google.com/mapfiles/kml/paddle/${KML_ICON[k][0]}.png</href></Icon></IconStyle></Style>`,
    )
    .join('');
  const line = tr.segs
    .filter((s) => s.length > 1)
    .map((s) => `<LineString><tessellate>1</tessellate><coordinates>${s.map((p) => `${c6(p.lng)},${c6(p.lat)},0`).join(' ')}</coordinates></LineString>`)
    .join('');
  const pm = (name: string, style: string, desc: string, p: LatLng) =>
    `<Placemark><name>${esc(name)}</name><description>${esc(desc)}</description><styleUrl>#${style}</styleUrl><Point><coordinates>${c6(p.lng)},${c6(p.lat)},0</coordinates></Point></Placemark>`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
    `<name>${esc(title)}</name>` +
    `<description>${esc(trackLabel(tr))}</description>` +
    '<Style id="vet"><LineStyle><color>ffea3393</color><width>4</width></LineStyle></Style>' +
    styles +
    `<Placemark><name>Đường đã chạy (${esc(fmtKm(tr.distM))})</name><styleUrl>#vet</styleUrl><MultiGeometry>${line}</MultiGeometry></Placemark>` +
    '<Folder><name>Trụ đã ghi</name>' +
    tr.marks.map((m) => pm(m.code, m.status, `${STATUS_LABEL[m.status]} · ${fmtVnTime(m.t)}`, m)).join('') +
    '</Folder>' +
    (missed.length ? `<Folder><name>Đi qua nhưng chưa ghi (${missed.length})</name>${missed.map((p) => pm(p.code, 'chua', `Chưa ghi${p.route ? ` · ${p.route}` : ''}`, p)).join('')}</Folder>` : '') +
    '</Document></kml>\n'
  );
}

/** GPX 1.1 (mở bằng hầu hết app bản đồ/GPS). */
export function trackGpx(tr: PatrolTrack): string {
  const iso = (t: number) => new Date(t).toISOString();
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<gpx version="1.1" creator="Lái An Toàn" xmlns="http://www.topografix.com/GPX/1/1">' +
    `<metadata><name>${esc(`Vết tuần tra ${fmtVnTime(tr.start)}`)}</name><time>${iso(tr.start)}</time></metadata>` +
    tr.marks
      .map((m) => `<wpt lat="${c6(m.lat)}" lon="${c6(m.lng)}"><time>${iso(m.t)}</time><name>${esc(m.code)}</name><desc>${esc(STATUS_LABEL[m.status])}</desc></wpt>`)
      .join('') +
    `<trk><name>${esc(trackLabel(tr))}</name>` +
    tr.segs.map((s) => `<trkseg>${s.map((p) => `<trkpt lat="${c6(p.lat)}" lon="${c6(p.lng)}"><time>${iso(p.t)}</time></trkpt>`).join('')}</trkseg>`).join('') +
    '</trk></gpx>\n'
  );
}

/* ---------- trụ đi qua nhưng chưa ghi ---------- */
const CELL = 0.0005; // ~55 m

/** Trụ cách vết ≤ withinM mà chưa có kết quả — để biết lượt này bỏ sót trụ nào. */
export function passedUnmarked<P extends LatLng & { code: string }>(poles: P[], tr: PatrolTrack, marked: Set<string>, withinM = 25): P[] {
  const grid = new Map<string, [TrackPoint, TrackPoint][]>();
  const key = (y: number, x: number) => `${y}:${x}`;
  for (const seg of tr.segs) {
    const pairs: [TrackPoint, TrackPoint][] = seg.length === 1 ? [[seg[0], seg[0]]] : [];
    for (let i = 1; i < seg.length; i++) pairs.push([seg[i - 1], seg[i]]);
    for (const pr of pairs) {
      const y0 = Math.floor(Math.min(pr[0].lat, pr[1].lat) / CELL), y1 = Math.floor(Math.max(pr[0].lat, pr[1].lat) / CELL);
      const x0 = Math.floor(Math.min(pr[0].lng, pr[1].lng) / CELL), x1 = Math.floor(Math.max(pr[0].lng, pr[1].lng) / CELL);
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const k = key(y, x);
          const l = grid.get(k);
          if (l) l.push(pr);
          else grid.set(k, [pr]);
        }
    }
  }
  const out: P[] = [];
  for (const p of poles) {
    if (marked.has(p.code)) continue;
    const cy = Math.floor(p.lat / CELL), cx = Math.floor(p.lng / CELL);
    let hit = false;
    for (let dy = -1; dy <= 1 && !hit; dy++)
      for (let dx = -1; dx <= 1 && !hit; dx++) {
        for (const [a, b] of grid.get(key(cy + dy, cx + dx)) ?? []) {
          if (distToSeg(p, a, b) <= withinM) {
            hit = true;
            break;
          }
        }
      }
    if (hit) out.push(p);
  }
  return out;
}

/** Khoảng cách điểm → đoạn thẳng (chiếu phẳng cục bộ, đủ chính xác trong vài trăm mét). */
function distToSeg(p: LatLng, a: LatLng, b: LatLng): number {
  const ky = 111_320;
  const kx = 111_320 * Math.cos((p.lat * Math.PI) / 180);
  const ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky;
  const bx = (b.lng - p.lng) * kx, by = (b.lat - p.lat) * ky;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
