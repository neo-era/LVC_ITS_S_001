// Trang Duyệt dấu camera: gom dấu gần nhau, nhãn, liên kết Street View, thông báo lỗi.
import { describe, expect, it } from 'vitest';
import { errorText, markLine, nearbyCounts, parseAdmin, streetViewUrl, type AdminMark } from '../src/features/review';

const mk = (id: string, lat: number, lng: number, type: 'camera' | 'blackspot' = 'camera', dir: number | null = 90): AdminMark => ({
  id,
  type,
  lat,
  lng,
  dir,
  device: 'abcd1234',
  created_at: '2026-12-09T01:10:00Z',
  status: 'moi',
});

describe('nearbyCounts', () => {
  it('đếm dấu cùng loại trong 50 m (kể cả dấu đã duyệt truyền thêm vào)', () => {
    const list = [mk('a', 10.78, 106.7), mk('b', 10.7802, 106.7), mk('c', 10.79, 106.7), mk('d', 10.78, 106.7001, 'blackspot')];
    const approved = [mk('x', 10.7801, 106.7)];
    const n = nearbyCounts(list, approved);
    expect(n.get('a')).toEqual({ pending: 1, approved: 1 }); // b ~22 m; x ~11 m; d khác loại
    expect(n.get('c')).toEqual({ pending: 0, approved: 0 });
    expect(n.get('d')).toEqual({ pending: 0, approved: 0 });
  });
});

describe('nhãn & liên kết', () => {
  it('dòng mô tả có loại, giờ VN, hướng, mã máy, số dấu gần', () => {
    const s = markLine(mk('a', 10.78, 106.7), { pending: 2, approved: 1 });
    expect(s).toContain('Camera');
    expect(s).toContain('09/12/2026 08:10');
    expect(s).toContain('hướng 90° (Đông)');
    expect(s).toContain('máy abcd1234');
    expect(s).toContain('2 dấu khác gần đây');
    expect(s).toContain('đã có 1 dấu duyệt');
    expect(markLine(mk('b', 1, 1, 'blackspot', null), { pending: 0, approved: 0 })).toContain('Điểm đen');
  });

  it('Street View đúng toạ độ và hướng nhìn', () => {
    const u = new URL(streetViewUrl(10.78, 106.7, 45));
    expect(u.hostname).toBe('www.google.com');
    expect(u.searchParams.get('map_action')).toBe('pano');
    expect(u.searchParams.get('viewpoint')).toBe('10.78,106.7');
    expect(u.searchParams.get('heading')).toBe('45');
    expect(new URL(streetViewUrl(10.78, 106.7, null)).searchParams.has('heading')).toBe(false);
  });

  it('lỗi máy chủ ra câu tiếng Việt dễ hiểu', () => {
    expect(errorText('sai')).toMatch(/Sai mật khẩu/);
    expect(errorText('phien')).toMatch(/hết hạn/);
    expect(errorText('chua_dat_mat_khau')).toMatch(/chưa đặt/i);
    expect(errorText('PGRST202')).toMatch(/SQL/);
    expect(errorText('???')).toMatch(/\?\?\?/);
  });
});

describe('parseAdmin', () => {
  it('đọc kết quả hợp lệ, bỏ dòng hỏng', () => {
    const r = parseAdmin({ rows: [mk('a', 10.78, 106.7), { id: 1 }, null, { ...mk('b', 10.7, 106.6), type: 'khac' }] });
    expect(r).toEqual({ rows: [mk('a', 10.78, 106.7)] });
  });
  it('trả lỗi khi máy chủ báo lỗi hoặc dữ liệu lạ', () => {
    expect(parseAdmin({ error: 'sai' })).toEqual({ error: 'sai' });
    expect(parseAdmin(null)).toEqual({ error: 'du_lieu' });
    expect(parseAdmin({ n: 3 })).toEqual({ n: 3 });
    const tok = 'a'.repeat(64);
    expect(parseAdmin({ token: tok, expires_at: 'x' })).toEqual({ token: tok });
    expect(parseAdmin({ token: '<script>' })).toEqual({ error: 'du_lieu' });
  });
});
