import { fetchT, NET_MS } from './core/net';
import type { AlertPoint } from './core/alerts';
import { alertsToGeoJSON, STYLE_URLS } from './map-data';
import { registerLatmap } from './offline/protocol';
import type { OfflineMaps } from './offline/store';

type MapLibre = typeof import('maplibre-gl');
type MLMap = import('maplibre-gl').Map;
type MLMarker = import('maplibre-gl').Marker;

const SRC = 'alerts';
const ROUTE = 'route';
const ROUTE_ALT = 'route-alt';
const TRACK = 'patrol-track';
const TRACK_MARKS = 'patrol-marks';

/** Bản đồ nền OpenStreetMap (OpenFreeMap) + vị trí xe + camera/điểm đen. Nạp trễ để màn hình lái xe mở nhanh. */
export class MapView {
  private ml: MapLibre | null = null;
  private map: MLMap | null = null;
  private marker: MLMarker | null = null;
  private arrow: HTMLElement | null = null;
  private dark: boolean;
  private follow = true;
  private triedFallback = false;
  private destroyed = false;
  private ro: ResizeObserver | null = null;
  private alerts: AlertPoint[] = [];
  private routePts: { lat: number; lng: number }[] = [];
  private last: { lat: number; lng: number; heading: number | null; kmh: number | null } | null = null;
  onFollowChange: (follow: boolean) => void = () => {};
  /** Chạm vào chấm cảnh báo (camera/điểm đen) trên bản đồ. */
  onAlertTap: (id: string) => void = () => {};
  /** Chạm vào một tuyến thay thế (màu xám) khi đang chọn lộ trình. */
  onAltTap: (index: number) => void = () => {};
  private alts: { lat: number; lng: number }[][] = [];
  private track: { lat: number; lng: number }[][] = [];
  private trackMarks: { lat: number; lng: number; kind: string; name: string }[] = [];

  private static registered = false;
  private readonly styles = new Map<string, unknown>();

  constructor(
    private readonly container: HTMLElement,
    dark: boolean,
    private readonly offline: OfflineMaps | null = null,
  ) {
    this.dark = dark;
  }

  /**
   * Style tự dựng (map/style-*.json, nguồn latmap:// đọc bản đồ offline hoặc trực tuyến).
   * Chưa có (quy trình dựng bản đồ chưa chạy) → dùng style trực tuyến OpenFreeMap như trước.
   */
  private async styleFor(dark: boolean): Promise<unknown> {
    const key = dark ? 'dark' : 'light';
    if (this.styles.has(key)) return this.styles.get(key);
    let st: unknown = dark ? STYLE_URLS.dark : STYLE_URLS.light;
    if (this.offline) {
      try {
        const r = await fetchT(`./map/style-${key}.json`, NET_MS);
        if (r.ok) {
          const j = await r.json();
          const base = new URL('./', location.href).href;
          if (typeof j.glyphs === 'string' && !/^https?:/.test(j.glyphs)) j.glyphs = base + j.glyphs;
          if (typeof j.sprite === 'string' && !/^https?:/.test(j.sprite)) j.sprite = base + j.sprite;
          if (Array.isArray(j.sprite)) for (const sp of j.sprite) if (!/^https?:/.test(sp.url)) sp.url = base + sp.url;
          this.styles.set(key, j); // chỉ nhớ style tự dựng; bản dự phòng trực tuyến thì lần sau thử lại
          return j;
        }
      } catch {
        /* giữ style trực tuyến */
      }
    }
    return st;
  }

  private async styleOrStop(): Promise<unknown> {
    const st = await this.styleFor(this.dark);
    if (this.destroyed) throw new Error('destroyed');
    return st;
  }

  async init(center: { lat: number; lng: number }): Promise<void> {
    const ml = (await import('maplibre-gl')).default as unknown as MapLibre;
    await import('maplibre-gl/dist/maplibre-gl.css');
    if (this.destroyed) throw new Error('destroyed');
    this.ml = ml;
    if (this.offline && !MapView.registered) {
      registerLatmap(ml, this.offline);
      MapView.registered = true;
    }
    const map = new ml.Map({
      container: this.container,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      style: (await this.styleOrStop()) as any,
      center: [center.lng, center.lat],
      zoom: 16,
      attributionControl: { compact: true },
      // kéo/thu phóng được ngay trên màn hình lái; xoay bản đồ theo hướng xe nên tắt xoay bằng tay
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disable();
    this.map = map;
    map.on('error', (e) => {
      // Style chính lỗi (mạng, URL) → thử style dự phòng một lần.
      const msg = String((e as { error?: unknown }).error ?? '');
      const usingOwn = [...this.styles.values()].length > 0; // style tự dựng (latmap) không đổi sang trực tuyến
      if (
        !usingOwn &&
        navigator.onLine &&
        !this.triedFallback &&
        /style|404|Failed to fetch|NetworkError|Load failed/i.test(msg) &&
        !map.isStyleLoaded()
      ) {
        this.triedFallback = true;
        map.setStyle(STYLE_URLS.fallback);
      }
    });
    this.ro = new ResizeObserver(() => map.resize());
    this.ro.observe(this.container);
    map.on('style.load', () => this.ensureLayers());
    // chạm chấm camera → hỏi xem/xoá (vùng chạm rộng hơn chấm cho dễ bấm khi trên xe)
    map.on('click', (e) => {
      if (!map.getLayer('alerts-dot')) return;
      const r = 22;
      const hits = map.queryRenderedFeatures(
        [
          [e.point.x - r, e.point.y - r],
          [e.point.x + r, e.point.y + r],
        ],
        { layers: ['alerts-dot'] },
      );
      const id = hits[0]?.properties?.id;
      if (typeof id === 'string') return this.onAlertTap(id);
      if (!map.getLayer('route-alt') || !this.alts.length) return;
      const alt = map.queryRenderedFeatures(
        [
          [e.point.x - r, e.point.y - r],
          [e.point.x + r, e.point.y + r],
        ],
        { layers: ['route-alt'] },
      )[0]?.properties?.idx;
      if (typeof alt === 'number') this.onAltTap(alt);
    });
    map.on('dragstart', () => {
      this.setFollow(false);
      this.armAutoFollow();
    });
    // đang thao tác thì hoãn tự quay về xe
    map.on('zoomstart', () => !this.follow && this.armAutoFollow());

    this.arrow = document.createElement('div');
    this.arrow.className = 'car-marker';
    this.arrow.innerHTML =
      '<svg viewBox="0 0 24 24" width="36" height="36" aria-hidden="true"><path d="M12 2 20 21 12 17 4 21z" fill="#3B82F6" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
    this.marker = new ml.Marker({ element: this.arrow, rotationAlignment: 'map', pitchAlignment: 'map' })
      .setLngLat([center.lng, center.lat])
      .addTo(map);
  }

  private ensureLayers(): void {
    const map = this.map;
    if (!map || map.getSource(SRC)) return;
    map.addSource(ROUTE, { type: 'geojson', data: this.routeGeoJSON() });
    map.addSource(ROUTE_ALT, { type: 'geojson', data: this.altGeoJSON() });
    map.addSource(TRACK, { type: 'geojson', data: this.trackGeoJSON() });
    // vết tuần tra nằm dưới tuyến dẫn đường
    map.addLayer({
      id: 'patrol-track-casing',
      type: 'line',
      source: TRACK,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 7, 'line-opacity': 0.9 },
    });
    map.addLayer({
      id: 'patrol-track-line',
      type: 'line',
      source: TRACK,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#9333EA', 'line-width': 4 },
    });
    map.addLayer({
      id: 'route-alt-casing',
      type: 'line',
      source: ROUTE_ALT,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 9 },
    });
    map.addLayer({
      id: 'route-alt',
      type: 'line',
      source: ROUTE_ALT,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#8A94A6', 'line-width': 6 },
    });
    map.addLayer({
      id: 'route-casing',
      type: 'line',
      source: ROUTE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#ffffff', 'line-width': 10 },
    });
    map.addLayer({
      id: 'route-line',
      type: 'line',
      source: ROUTE,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#2563EB', 'line-width': 6 },
    });
    map.addSource(TRACK_MARKS, { type: 'geojson', data: this.marksGeoJSON() });
    map.addLayer({
      id: 'patrol-marks-dot',
      type: 'circle',
      source: TRACK_MARKS,
      paint: {
        'circle-radius': 7,
        'circle-color': ['match', ['get', 'kind'], 'sang', '#16A34A', 'tat', '#DC2626', 'hu', '#EA580C', '#FACC15'],
        'circle-stroke-width': 2,
        'circle-stroke-color': '#ffffff',
      },
    });
    map.addSource(SRC, { type: 'geojson', data: alertsToGeoJSON(this.alerts) });
    map.addLayer({
      id: 'alerts-halo',
      type: 'circle',
      source: SRC,
      paint: { 'circle-radius': 14, 'circle-color': '#ffffff' },
    });
    map.addLayer({
      id: 'alerts-dot',
      type: 'circle',
      source: SRC,
      paint: {
        'circle-radius': 10,
        'circle-color': ['match', ['get', 'kind'], 'camera', '#FFB020', 'toll', '#2563EB', '#E53935'],
        'circle-stroke-width': 2,
        'circle-stroke-color': '#1a1200',
      },
    });
  }

  private routeGeoJSON() {
    return {
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'LineString' as const, coordinates: this.routePts.map((p) => [p.lng, p.lat]) },
    };
  }

  private trackGeoJSON() {
    return {
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'MultiLineString' as const, coordinates: this.track.filter((s) => s.length > 1).map((s) => s.map((p) => [p.lng, p.lat])) },
    };
  }

  private marksGeoJSON() {
    return {
      type: 'FeatureCollection' as const,
      features: this.trackMarks.map((m) => ({
        type: 'Feature' as const,
        properties: { kind: m.kind, name: m.name },
        geometry: { type: 'Point' as const, coordinates: [m.lng, m.lat] },
      })),
    };
  }

  /** Trụ trên vết tuần tra, tô theo trạng thái: sang / tat / hu / chua (đi qua mà chưa ghi). */
  setTrackMarks(marks: { lat: number; lng: number; kind: string; name: string }[]): void {
    this.trackMarks = marks;
    (this.map?.getSource(TRACK_MARKS) as import('maplibre-gl').GeoJSONSource | undefined)?.setData(this.marksGeoJSON());
  }

  /** Bỏ mũi tên xe (bản đồ chỉ để xem lại, không theo vị trí). */
  hideCar(): void {
    this.marker?.remove();
    this.marker = null;
  }

  /** Vết tuần tra (tím); mảng rỗng = xoá. */
  setTrack(segs: { lat: number; lng: number }[][]): void {
    this.track = segs;
    (this.map?.getSource(TRACK) as import('maplibre-gl').GeoJSONSource | undefined)?.setData(this.trackGeoJSON());
  }

  private altGeoJSON() {
    return {
      type: 'FeatureCollection' as const,
      features: this.alts.map((pts, idx) => ({
        type: 'Feature' as const,
        properties: { idx },
        geometry: { type: 'LineString' as const, coordinates: pts.map((p) => [p.lng, p.lat]) },
      })),
    };
  }

  /** Các tuyến thay thế (xám) khi chọn lộ trình; mảng rỗng = xoá. idx của mỗi tuyến = vị trí trong danh sách gốc. */
  setAltRoutes(alts: { idx: number; points: { lat: number; lng: number }[] }[]): void {
    this.alts = [];
    for (const a of alts) this.alts[a.idx] = a.points;
    const src = this.map?.getSource(ROUTE_ALT) as import('maplibre-gl').GeoJSONSource | undefined;
    src?.setData({
      type: 'FeatureCollection',
      features: alts.map((a) => ({ type: 'Feature', properties: { idx: a.idx }, geometry: { type: 'LineString', coordinates: a.points.map((p) => [p.lng, p.lat]) } })),
    });
  }

  /** Thu phóng để thấy trọn các tuyến (dừng bám theo xe). */
  fitRoutes(lists: { lat: number; lng: number }[][], pad: { top: number; bottom: number; left: number; right: number }): void {
    const m = this.map;
    const all = lists.flat();
    if (!m || all.length < 2) return;
    this.stopFollow();
    let w = 180, s = 90, e = -180, n = -90;
    for (const p of all) {
      w = Math.min(w, p.lng);
      e = Math.max(e, p.lng);
      s = Math.min(s, p.lat);
      n = Math.max(n, p.lat);
    }
    m.fitBounds([[w, s], [e, n]], { padding: pad, bearing: 0, duration: 600, maxZoom: 16 });
  }

  /** Vẽ tuyến đường dẫn (rỗng = xoá). */
  setRoute(points: { lat: number; lng: number }[]): void {
    this.routePts = points;
    (this.map?.getSource(ROUTE) as import('maplibre-gl').GeoJSONSource | undefined)?.setData(this.routeGeoJSON());
  }

  private setFollow(v: boolean): void {
    if (this.follow === v) return;
    this.follow = v;
    this.onFollowChange(v);
  }

  /** Chừa chỗ cho các thẻ nổi phía trên/dưới để xe nằm ở vùng bản đồ còn trống. */
  setPadding(p: { top: number; bottom: number; left?: number; right?: number }): void {
    this.map?.setPadding({ top: p.top, bottom: p.bottom, left: p.left ?? 0, right: p.right ?? 0 });
  }

  /** Tải lại các ô bản đồ (vd khi có mạng trở lại sau đoạn mất sóng). */
  reloadTiles(): void {
    const m = this.map;
    if (!m) return;
    for (const id of Object.keys(m.getStyle()?.sources ?? {})) {
      const src = m.getSource(id) as { type?: string; setTiles?: (t: string[]) => void; tiles?: string[] } | undefined;
      if (src?.type === 'vector' && src.setTiles && src.tiles) src.setTiles([...src.tiles]);
    }
  }

  /** Tâm bản đồ hiện tại (dùng khi chọn điểm đến). */
  center(): { lat: number; lng: number } | null {
    const c = this.map?.getCenter();
    return c ? { lat: c.lat, lng: c.lng } : null;
  }

  /** Ngừng bám theo xe (để người dùng kéo bản đồ chọn điểm). Không tự quay về. */
  stopFollow(): void {
    this.holdFollow = true;
    this.clearAutoFollow();
    this.setFollow(false);
  }

  /** Sau khi kéo bản đồ lúc đang chạy: 15 s không chạm thì tự quay về theo xe (trừ khi đang chọn điểm). */
  private autoTimer: number | null = null;
  private holdFollow = false;
  private clearAutoFollow(): void {
    if (this.autoTimer !== null) clearTimeout(this.autoTimer);
    this.autoTimer = null;
  }
  private armAutoFollow(): void {
    this.clearAutoFollow();
    if (this.holdFollow) return;
    this.autoTimer = window.setTimeout(() => {
      this.autoTimer = null;
      if (!this.holdFollow && (this.last?.kmh ?? 0) > 5) this.recenter();
    }, 15_000);
  }

  recenter(): void {
    this.holdFollow = false;
    this.clearAutoFollow();
    this.setFollow(true);
    if (this.last) this.move(this.last.lat, this.last.lng, this.last.heading, this.last.kmh);
  }

  /** Bật/tắt thao tác chạm. */
  setInteractive(on: boolean): void {
    const m = this.map;
    if (!m) return;
    for (const h of [m.dragPan, m.touchZoomRotate, m.scrollZoom, m.doubleClickZoom]) on ? h.enable() : h.disable();
    if (on) m.touchZoomRotate.disableRotation();
  }

  resize(): void {
    this.map?.resize();
  }

  setDark(dark: boolean): void {
    if (this.dark === dark) return;
    this.dark = dark;
    this.triedFallback = false;
    void this.styleFor(dark).then((st) => {
      if (this.dark === dark) this.map?.setStyle(st as never);
    });
  }

  setAlerts(alerts: AlertPoint[]): void {
    this.alerts = alerts;
    const src = this.map?.getSource(SRC) as import('maplibre-gl').GeoJSONSource | undefined;
    src?.setData(alertsToGeoJSON(alerts));
  }

  update(lat: number, lng: number, heading: number | null, kmh: number | null): void {
    this.last = { lat, lng, heading, kmh };
    this.move(lat, lng, heading, kmh);
  }

  private move(lat: number, lng: number, heading: number | null, kmh: number | null): void {
    if (!this.map || !this.marker) return;
    this.marker.setLngLat([lng, lat]);
    const moving = heading !== null && (kmh ?? 0) > 5;
    if (moving) this.marker.setRotation(heading);
    if (this.follow) {
      this.map.easeTo({
        center: [lng, lat],
        bearing: moving ? heading : this.map.getBearing(),
        duration: 900,
        easing: (t) => t,
      });
    }
  }

  /** Huỷ bản đồ (gọi được cả khi init còn đang chạy: init sẽ dừng và báo lỗi). */
  destroy(): void {
    this.destroyed = true;
    this.clearAutoFollow();
    this.ro?.disconnect();
    this.ro = null;
    this.marker?.remove();
    this.marker = null;
    this.map?.remove();
    this.map = null;
  }
}
