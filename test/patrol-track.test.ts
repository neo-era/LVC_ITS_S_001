// Lưu vết tuần tra: ghi đường xe chạy khi bật tuần tra, lưu theo lượt, xuất KML/GPX, đếm trụ đi qua mà chưa ghi.
import { describe, expect, it } from 'vitest';
import { haversine } from '../src/core/geo';
import {
  addTrack,
  decodeTracks,
  encodeTracks,
  passedUnmarked,
  trackGpx,
  trackKml,
  TrackRecorder,
  trackLabel,
  type PatrolTrack,
} from '../src/features/patrol-track';

const T0 = Date.UTC(2026, 11, 9, 1, 0, 0); // 08:00 giờ VN
const LAT = 10.78;
const LNG = 106.7;
// ~11,1 m mỗi 0,0001° vĩ độ
const fix = (i: number, opts: Partial<{ dLat: number; dt: number; acc: number; lng: number }> = {}) => ({
  t: T0 + i * (opts.dt ?? 2000),
  lat: LAT + i * (opts.dLat ?? 0.0001),
  lng: opts.lng ?? LNG,
  speed: 5,
  accuracy: opts.acc ?? 8,
});

describe('TrackRecorder', () => {
  it('ghi điểm và cộng quãng đường', () => {
    const r = new TrackRecorder(T0);
    for (let i = 0; i < 11; i++) r.push(fix(i));
    expect(r.pointCount()).toBe(11);
    expect(r.distM()).toBeGreaterThan(105);
    expect(r.distM()).toBeLessThan(118);
  });

  it('bỏ điểm sai số lớn và điểm nhảy bất thường', () => {
    const r = new TrackRecorder(T0);
    r.push(fix(0));
    expect(r.push({ ...fix(1), accuracy: 80 })).toBe(false);
    // nhảy 2 km trong 2 giây
    expect(r.push({ ...fix(2), lat: LAT + 0.018 })).toBe(false);
    expect(r.push(fix(3))).toBe(true);
    expect(r.pointCount()).toBe(2);
  });

  it('đứng yên rung GPS không tạo điểm và không cộng km', () => {
    const r = new TrackRecorder(T0);
    r.push(fix(0));
    for (let i = 1; i < 30; i++) r.push({ ...fix(i), lat: LAT + (i % 2) * 0.00002 }); // lệch ~2 m
    expect(r.pointCount()).toBe(1);
    expect(r.distM()).toBe(0);
  });

  it('mất tín hiệu lâu thì tách đoạn, không nối thẳng qua khoảng trống', () => {
    const r = new TrackRecorder(T0);
    for (let i = 0; i < 5; i++) r.push(fix(i));
    const before = r.distM();
    // 5 phút sau xuất hiện cách 500 m (đi qua hầm / tắt GPS)
    r.push({ t: T0 + 5 * 60_000, lat: LAT + 0.0045, lng: LNG, speed: 5, accuracy: 8 });
    r.push({ t: T0 + 5 * 60_000 + 2000, lat: LAT + 0.0046, lng: LNG, speed: 5, accuracy: 8 });
    expect(r.segments().length).toBe(2);
    expect(r.distM() - before).toBeLessThan(15);
  });

  it('khôi phục được sau khi app bị đóng giữa chừng', () => {
    const r = new TrackRecorder(T0);
    for (let i = 0; i < 6; i++) r.push(fix(i));
    const back = TrackRecorder.restore(JSON.parse(JSON.stringify(r.snapshot())));
    expect(back).not.toBeNull();
    expect(back!.pointCount()).toBe(6);
    expect(Math.round(back!.distM())).toBe(Math.round(r.distM()));
    back!.push(fix(6));
    expect(back!.pointCount()).toBe(7);
    expect(TrackRecorder.restore({ bad: 1 })).toBeNull();
    expect(TrackRecorder.restore(null)).toBeNull();
  });

  it('QA: điểm GPS đầu tiên nhảy sai thì bỏ nó, không loại cả lượt và không cộng km giả', () => {
    const r = new TrackRecorder(T0);
    r.push({ ...fix(0), lat: LAT + 0.03 }); // lệch ~3,3 km
    for (let i = 1; i <= 40; i++) r.push(fix(i));
    expect(r.pointCount()).toBeGreaterThan(30);
    expect(r.distM()).toBeLessThan(500);
    expect(r.segments().flat().every((p) => p.lat < LAT + 0.01)).toBe(true);
  });

  it('QA: lưu lượt dở dạng gọn, dựng lại đủ điểm', () => {
    const r = new TrackRecorder(T0);
    for (let i = 0; i < 30_00; i++) r.push(fix(i));
    const text = r.liveText()!;
    expect(text.length).toBeLessThan(JSON.stringify(r.snapshot()).length / 3);
    const back = TrackRecorder.fromLive(text)!;
    expect(back.pointCount()).toBe(r.pointCount());
    expect(Math.round(back.distM())).toBe(Math.round(r.distM()));
    back.push(fix(3000));
    expect(back.pointCount()).toBe(r.pointCount() + 1);
    expect(TrackRecorder.fromLive('')).toBeNull();
    expect(TrackRecorder.fromLive('hỏng')).toBeNull();
    expect(new TrackRecorder(T0).liveText()).toBeNull();
  });

  it('QA v2: đứng yên lâu với điểm nhiễu lẻ tẻ không tạo gai, không cộng km ảo', () => {
    const r = new TrackRecorder(T0);
    for (let i = 0; i < 90; i++) {
      const t = T0 + i * 1000;
      const jump = i > 30 && i % 12 === 0; // 5 điểm nhảy ~1,5 km, cách nhau 12 s
      r.push({ t, lat: LAT + (jump ? 0.0135 : (i % 3) * 0.00001), lng: LNG, speed: 0, accuracy: 10 });
    }
    expect(r.distM()).toBeLessThan(30);
    expect(r.segments().flat().every((p) => p.lat < LAT + 0.001)).toBe(true);
  });

  it('giới hạn số điểm để không tràn bộ nhớ máy', () => {
    const r = new TrackRecorder(T0, 50);
    for (let i = 0; i < 80; i++) r.push(fix(i));
    expect(r.pointCount()).toBe(50);
    expect(r.full()).toBe(true);
  });

  it('kết thúc lượt: ít hơn 2 điểm thì không lưu; có kèm các trụ đã ghi trong lượt', () => {
    expect(new TrackRecorder(T0).finish(T0 + 1000, [])).toBeNull();
    const r = new TrackRecorder(T0);
    for (let i = 0; i < 4; i++) r.push(fix(i));
    const tr = r.finish(T0 + 60_000, [
      { code: 'A1', status: 'tat', t: T0 + 3000, lat: LAT, lng: LNG },
      { code: 'CU', status: 'sang', t: T0 - 999_999, lat: LAT, lng: LNG }, // lượt trước
    ])!;
    expect(tr.marks.map((m) => m.code)).toEqual(['A1']);
    expect(tr.start).toBe(T0);
    expect(tr.end).toBe(T0 + 60_000);
  });
});

function sample(): PatrolTrack {
  const r = new TrackRecorder(T0);
  for (let i = 0; i < 20; i++) r.push(fix(i));
  return r.finish(T0 + 40_000, [
    { code: 'T-01', status: 'sang', t: T0 + 2000, lat: LAT + 0.0002, lng: LNG + 0.0001 },
    { code: 'T<02>&', status: 'tat', t: T0 + 6000, lat: LAT + 0.0006, lng: LNG + 0.0001 },
  ])!;
}

describe('lưu danh sách lượt', () => {
  it('mã hoá gọn rồi đọc lại khớp (sai lệch toạ độ < 1,5 m)', () => {
    const tr = sample();
    const back = decodeTracks(encodeTracks([tr]));
    expect(back).toHaveLength(1);
    const b = back[0];
    expect(b.id).toBe(tr.id);
    expect(b.marks).toEqual(tr.marks.map((m) => ({ ...m, lat: expect.closeTo(m.lat, 5), lng: expect.closeTo(m.lng, 5) })));
    const a = tr.segs.flat();
    const c = b.segs.flat();
    expect(c).toHaveLength(a.length);
    for (let i = 0; i < a.length; i++) {
      expect(haversine(a[i], c[i])).toBeLessThan(1.5);
      expect(Math.abs(a[i].t - c[i].t)).toBeLessThan(1000);
    }
    expect(Math.round(b.distM)).toBe(Math.round(tr.distM));
    const withMissed = { ...tr, missed: [{ code: 'M1', lat: LAT, lng: LNG, route: 'Lê Lợi' }] };
    expect(decodeTracks(encodeTracks([withMissed]))[0].missed).toEqual([{ code: 'M1', lat: expect.closeTo(LAT, 5), lng: expect.closeTo(LNG, 5), route: 'Lê Lợi' }]);
    // bản lưu cũ chưa có trường x
    const old = JSON.parse(encodeTracks([tr]));
    delete old[0].x;
    expect(decodeTracks(JSON.stringify(old))[0].missed).toEqual([]);
  });

  it('dữ liệu hỏng không làm sập app', () => {
    expect(decodeTracks('không phải json')).toEqual([]);
    expect(decodeTracks('{"a":1}')).toEqual([]);
    expect(decodeTracks('[1,{"x":2},null]')).toEqual([]);
  });

  it('giữ tối đa N lượt mới nhất', () => {
    let list: PatrolTrack[] = [];
    for (let i = 0; i < 35; i++) list = addTrack(list, { ...sample(), id: `p${i}`, start: T0 + i, end: T0 + i + 1 }, 30);
    expect(list).toHaveLength(30);
    expect(list[0].id).toBe('p34');
    expect(list.some((t) => t.id === 'p0')).toBe(false);
  });
});

describe('xuất file', () => {
  it('KML: có đường đi, trụ theo trạng thái, ký tự đặc biệt được thoát', () => {
    const k = trackKml({ ...sample(), missed: [{ code: 'BO', lat: LAT + 0.001, lng: LNG }] });
    expect(k).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>/);
    expect(k).toContain('<LineString>');
    expect(k).toContain(`${LNG.toFixed(6)},${LAT.toFixed(6)}`);
    expect(k).toContain('T&lt;02&gt;&amp;');
    expect(k).not.toContain('T<02>&');
    const bad = trackKml({ ...sample(), marks: [{ code: 'X\u0001Y', status: 'tat', t: T0, lat: LAT, lng: LNG }] });
    expect(bad).toContain('<name>XY</name>');
    expect(k).toContain('Đèn tắt');
    expect(k).toContain('Chưa ghi');
    expect(k).toContain('BO');
  });

  it('GPX 1.1: mỗi đoạn một trkseg, điểm có giờ ISO', () => {
    const g = trackGpx(sample());
    expect(g).toContain('<gpx version="1.1"');
    expect((g.match(/<trkseg>/g) ?? []).length).toBe(1);
    expect((g.match(/<trkpt /g) ?? []).length).toBe(20);
    expect(g).toContain(`<time>${new Date(T0).toISOString()}</time>`);
    expect(g).toContain('<wpt ');
    expect(g).toContain('T&lt;02&gt;&amp;');
  });

  it('nhãn lượt: ngày giờ VN, km, số trụ', () => {
    const s = trackLabel(sample());
    expect(s).toContain('09/12/2026');
    expect(s).toContain('08:00');
    expect(s).toMatch(/km/);
    expect(s).toContain('2 trụ');
    expect(s).toContain('1 tắt/hư');
  });
});

describe('trụ đi qua nhưng chưa ghi', () => {
  it('chỉ đếm trụ trong 25 m quanh vết và chưa có kết quả', () => {
    const tr = sample(); // chạy dọc kinh độ LNG từ LAT tới LAT+0,0019
    const poles = [
      { code: 'GAN', lat: LAT + 0.001, lng: LNG + 0.0001 }, // ~11 m
      { code: 'XA', lat: LAT + 0.001, lng: LNG + 0.001 }, // ~110 m
      { code: 'DAGHI', lat: LAT + 0.0005, lng: LNG },
      { code: 'NGOAI', lat: LAT + 0.01, lng: LNG }, // quá cuối vết
    ];
    const out = passedUnmarked(poles, tr, new Set(['DAGHI']));
    expect(out.map((p) => p.code)).toEqual(['GAN']);
  });

  it('chạy nhanh với danh sách lớn', () => {
    const r = new TrackRecorder(T0, 100_000);
    for (let i = 0; i < 5000; i++) r.push(fix(i));
    const tr = r.finish(T0 + 1e7, [])!;
    const poles = Array.from({ length: 20_000 }, (_, i) => ({ code: `P${i}`, lat: LAT + (i % 5000) * 0.0001, lng: LNG + (i < 10_000 ? 0.0001 : 0.01) }));
    const t = performance.now();
    const out = passedUnmarked(poles, tr, new Set());
    expect(performance.now() - t).toBeLessThan(1500);
    expect(out.length).toBe(10_000);
  });
});
