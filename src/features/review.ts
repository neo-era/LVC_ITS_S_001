import { haversine } from '../core/geo';
import { fmtVnTime } from './reports';

/** Dấu camera / điểm đen người dùng gửi, như hàm lat_admin_marks trả về. */
export interface AdminMark {
  id: string;
  type: 'camera' | 'blackspot';
  lat: number;
  lng: number;
  dir: number | null;
  device: string | null;
  created_at: string;
  status: 'moi' | 'duyet' | 'tu_choi';
}
export interface Near {
  pending: number;
  approved: number;
}

const NEAR_M = 50;
const fin = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function isMark(m: unknown): m is AdminMark {
  const o = m as AdminMark | null;
  return (
    !!o &&
    typeof o.id === 'string' &&
    (o.type === 'camera' || o.type === 'blackspot') &&
    fin(o.lat) &&
    fin(o.lng) &&
    (o.dir === null || fin(o.dir)) &&
    typeof o.created_at === 'string' &&
    ['moi', 'duyet', 'tu_choi'].includes(o.status)
  );
}

/** Đọc kết quả RPC: { rows } | { n } | { error }. */
export function parseAdmin(j: unknown): { rows: AdminMark[] } | { n: number } | { token: string } | { error: string } {
  const o = j as { rows?: unknown; n?: unknown; error?: unknown; token?: unknown } | null;
  if (!o || typeof o !== 'object') return { error: 'du_lieu' };
  if (typeof o.error === 'string') return { error: o.error };
  if (typeof o.token === 'string' && /^[0-9a-f]{64}$/.test(o.token)) return { token: o.token };
  if (Array.isArray(o.rows)) return { rows: o.rows.filter(isMark) };
  if (fin(o.n)) return { n: o.n };
  return { error: 'du_lieu' };
}

/** Số dấu cùng loại trong 50 m: còn chờ duyệt (khác chính nó) và đã duyệt — nhiều người cùng báo thì đáng tin hơn. */
export function nearbyCounts(list: AdminMark[], approved: AdminMark[] = []): Map<string, Near> {
  const out = new Map<string, Near>();
  for (const m of list) {
    const near = (o: AdminMark) => o.id !== m.id && o.type === m.type && Math.abs(o.lat - m.lat) < 0.001 && haversine(o, m) <= NEAR_M;
    out.set(m.id, { pending: list.filter(near).length, approved: approved.filter(near).length });
  }
  return out;
}

const DIRS = ['Bắc', 'Đông Bắc', 'Đông', 'Đông Nam', 'Nam', 'Tây Nam', 'Tây', 'Tây Bắc'];
const dirText = (d: number) => `hướng ${Math.round(d)}° (${DIRS[Math.round((((d % 360) + 360) % 360) / 45) % 8]})`;

export function markLine(m: AdminMark, near: Near): string {
  const parts = [m.type === 'camera' ? 'Camera' : 'Điểm đen', fmtVnTime(Date.parse(m.created_at))];
  if (m.dir !== null) parts.push(dirText(m.dir));
  if (m.device) parts.push(`máy ${m.device}`);
  if (near.pending) parts.push(`${near.pending} dấu khác gần đây`);
  if (near.approved) parts.push(`đã có ${near.approved} dấu duyệt`);
  return parts.join(' · ');
}

/** Mở Google Maps Street View tại điểm đánh dấu, nhìn theo hướng xe chạy (để người duyệt tự xem cột camera). */
export function streetViewUrl(lat: number, lng: number, dir: number | null): string {
  const u = new URL('https://www.google.com/maps/@');
  u.searchParams.set('api', '1');
  u.searchParams.set('map_action', 'pano');
  u.searchParams.set('viewpoint', `${lat},${lng}`);
  if (dir !== null) u.searchParams.set('heading', String(Math.round(dir)));
  return u.toString();
}

export function errorText(code: string): string {
  switch (code) {
    case 'sai':
      return 'Sai mật khẩu quản trị.';
    case 'phien':
      return 'Phiên đăng nhập đã hết hạn (8 giờ). Nhập lại mật khẩu.';
    case 'chua_dat_mat_khau':
      return 'Máy chủ chưa đặt mật khẩu quản trị (chạy lệnh lat_admin_set_pass trong file SQL).';
    case 'PGRST202':
    case '404':
      return 'Máy chủ chưa có chức năng duyệt — cần chạy file supabase/lat_admin_duyet.sql trong SQL Editor.';
    case 'mang':
      return 'Không kết nối được máy chủ. Kiểm tra mạng rồi thử lại.';
    default:
      return `Máy chủ báo lỗi (${code}).`;
  }
}
