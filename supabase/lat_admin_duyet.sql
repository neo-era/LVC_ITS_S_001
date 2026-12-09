-- Lái An Toàn: trang Duyệt dấu camera (duyet.html).
-- Người duyệt nhập MẬT KHẨU QUẢN TRỊ; máy chủ chỉ lưu bản băm bcrypt. Sai 20 lần trong 15 phút → tạm khoá 15 phút.
-- Khoá công khai (anon) chỉ gọi được 2 hàm lat_admin_marks / lat_admin_set; không đọc được bảng lat_admin.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.lat_admin (
  id          integer primary key default 1 check (id = 1),
  pass_hash   text not null,
  fails       integer not null default 0,
  fail_since  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.lat_admin enable row level security;
revoke all on table public.lat_admin from anon, authenticated;

-- Kiểm mật khẩu (dùng nội bộ, không mở cho anon). Không ném lỗi để lần sai vẫn được ghi đếm.
create or replace function public.lat_admin_ok(p_pass text)
returns text language plpgsql security definer set search_path = '' as $$
declare a public.lat_admin%rowtype;
begin
  select * into a from public.lat_admin where id = 1 for update;
  if not found then return 'chua_dat_mat_khau'; end if;
  if a.fail_since < now() - interval '15 minutes' then
    update public.lat_admin set fails = 0, fail_since = now() where id = 1;
    a.fails := 0;
  end if;
  if a.fails >= 20 then return 'tam_khoa'; end if;
  if p_pass is null or char_length(p_pass) not between 1 and 200
     or extensions.crypt(p_pass, a.pass_hash) <> a.pass_hash then
    update public.lat_admin
      set fails = fails + 1, fail_since = case when fails = 0 then now() else fail_since end
      where id = 1;
    return 'sai';
  end if;
  return 'ok';
end $$;
revoke all on function public.lat_admin_ok(text) from public, anon, authenticated;

-- Danh sách dấu theo trạng thái (mới nhất trước). Mã máy chỉ trả 8 ký tự đầu.
create or replace function public.lat_admin_marks(p_pass text, p_status text default 'moi', p_limit integer default 500)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r text;
begin
  r := public.lat_admin_ok(p_pass);
  if r <> 'ok' then return jsonb_build_object('error', r); end if;
  if p_status is null or p_status not in ('moi', 'duyet', 'tu_choi') then return jsonb_build_object('error', 'trang_thai'); end if;
  return jsonb_build_object('rows', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.created_at desc)
    from (
      select id, type, lat, lng, dir, left(device, 8) as device, created_at, status
      from public.lat_camera_marks
      where status = p_status
      order by created_at desc
      limit least(greatest(coalesce(p_limit, 500), 1), 2000)
    ) x
  ), '[]'::jsonb));
end $$;

-- Đổi trạng thái tối đa 500 dấu mỗi lần: moi / duyet / tu_choi.
create or replace function public.lat_admin_set(p_pass text, p_ids text[], p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r text; n integer;
begin
  r := public.lat_admin_ok(p_pass);
  if r <> 'ok' then return jsonb_build_object('error', r); end if;
  if p_status is null or p_status not in ('moi', 'duyet', 'tu_choi') then return jsonb_build_object('error', 'trang_thai'); end if;
  update public.lat_camera_marks set status = p_status where id = any (p_ids[1:500]);
  get diagnostics n = row_count;
  return jsonb_build_object('n', n);
end $$;

revoke all on function public.lat_admin_marks(text, text, integer) from public;
revoke all on function public.lat_admin_set(text, text[], text) from public;
grant execute on function public.lat_admin_marks(text, text, integer) to anon;
grant execute on function public.lat_admin_set(text, text[], text) to anon;

-- Đặt / đổi mật khẩu quản trị (chạy trong SQL Editor, thay chuỗi bên dưới):
--   insert into public.lat_admin (id, pass_hash) values (1, extensions.crypt('MẬT KHẨU MỚI', extensions.gen_salt('bf', 10)))
--   on conflict (id) do update set pass_hash = excluded.pass_hash, fails = 0, updated_at = now();
-- Mở khoá ngay khi bị tạm khoá:
--   update public.lat_admin set fails = 0 where id = 1;
