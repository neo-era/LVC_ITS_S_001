-- Lái An Toàn: trang Duyệt dấu camera (duyet.html).
-- Chạy một lần trong Supabase → SQL Editor của dự án "lai-an-toan" (chạy lại được, không mất dữ liệu).
--
-- Cách bảo vệ:
--  • Mật khẩu quản trị NGẪU NHIÊN ≥ 20 ký tự (hàm đặt mật khẩu từ chối mật khẩu ngắn) → dò không khả thi,
--    nên KHÔNG có khoá tạm theo số lần sai (tránh kẻ xấu cố tình gõ sai để khoá người quản trị).
--  • Máy chủ chỉ lưu bản băm bcrypt. Đăng nhập đúng → nhận MÃ PHIÊN ngẫu nhiên hạn 8 giờ (máy chủ chỉ lưu SHA-256 của mã).
--    Trình duyệt chỉ giữ mã phiên, không giữ mật khẩu.
--  • anon chỉ gọi được 4 hàm: lat_admin_login / lat_admin_logout / lat_admin_marks / lat_admin_set. Không đọc được bảng quản trị.
--  • Mọi lần đổi trạng thái ghi vào nhật ký lat_admin_log.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.lat_admin (
  id          integer primary key default 1 check (id = 1),
  pass_hash   text not null,
  updated_at  timestamptz not null default now()
);

create table if not exists public.lat_admin_session (
  token_hash  text primary key,
  expires_at  timestamptz not null
);

create table if not exists public.lat_admin_log (
  at          timestamptz not null default now(),
  mark_id     text not null,
  from_status text,
  to_status   text not null
);
create index if not exists lat_admin_log_at_idx on public.lat_admin_log (at desc);

alter table public.lat_admin enable row level security;
alter table public.lat_admin_session enable row level security;
alter table public.lat_admin_log enable row level security;
revoke all on table public.lat_admin, public.lat_admin_session, public.lat_admin_log from anon, authenticated;

-- Đặt / đổi mật khẩu (KHÔNG mở cho anon). Đổi mật khẩu thì mọi phiên cũ hết hiệu lực.
create or replace function public.lat_admin_set_pass(p text)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if p is null or char_length(p) < 20 then raise exception 'Mật khẩu phải dài ít nhất 20 ký tự'; end if;
  if octet_length(p) > 72 then raise exception 'Mật khẩu quá dài (tối đa 72 byte; chữ có dấu tốn 2–3 byte)'; end if;
  insert into public.lat_admin (id, pass_hash) values (1, extensions.crypt(p, extensions.gen_salt('bf', 10)))
  on conflict (id) do update set pass_hash = excluded.pass_hash, updated_at = now();
  delete from public.lat_admin_session where true;
  return 'Đã đặt mật khẩu quản trị.';
end $$;
revoke all on function public.lat_admin_set_pass(text) from public, anon, authenticated;

-- Đăng nhập: đúng mật khẩu → mã phiên 8 giờ.
create or replace function public.lat_admin_login(p_pass text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare h text; tok text;
begin
  select pass_hash into h from public.lat_admin where id = 1;
  if h is null then return jsonb_build_object('error', 'chua_dat_mat_khau'); end if;
  if p_pass is null or octet_length(p_pass) not between 1 and 72 or extensions.crypt(p_pass, h) <> h then
    return jsonb_build_object('error', 'sai');
  end if;
  -- dọn phiên hết hạn; giữ tối đa 20 phiên còn hạn (bỏ phiên cũ nhất)
  delete from public.lat_admin_session where expires_at < now();
  delete from public.lat_admin_session where token_hash in (
    select token_hash from public.lat_admin_session order by expires_at desc offset 19);
  tok := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.lat_admin_session (token_hash, expires_at)
  values (encode(extensions.digest(tok, 'sha256'), 'hex'), now() + interval '8 hours');
  return jsonb_build_object('token', tok, 'expires_at', now() + interval '8 hours');
end $$;

-- Kiểm mã phiên (nội bộ).
create or replace function public.lat_admin_session_ok(p_token text)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_token is not null and char_length(p_token) = 64 and exists (
    select 1 from public.lat_admin_session
    where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex') and expires_at > now());
$$;
revoke all on function public.lat_admin_session_ok(text) from public, anon, authenticated;

create or replace function public.lat_admin_logout(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  delete from public.lat_admin_session where token_hash = encode(extensions.digest(coalesce(p_token, ''), 'sha256'), 'hex');
  return jsonb_build_object('n', 0);
end $$;

-- Danh sách dấu theo trạng thái (mới nhất trước). Mã máy chỉ trả 8 ký tự đầu.
create or replace function public.lat_admin_marks(p_token text, p_status text default 'moi', p_limit integer default 500)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.lat_admin_session_ok(p_token) then return jsonb_build_object('error', 'phien'); end if;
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

-- Đổi trạng thái tối đa 500 dấu mỗi lần; ghi nhật ký; n = số dấu thực sự đổi.
create or replace function public.lat_admin_set(p_token text, p_ids text[], p_status text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare n integer;
begin
  if not public.lat_admin_session_ok(p_token) then return jsonb_build_object('error', 'phien'); end if;
  if p_status is null or p_status not in ('moi', 'duyet', 'tu_choi') then return jsonb_build_object('error', 'trang_thai'); end if;
  -- một câu lệnh: khoá dòng, đổi trạng thái, ghi nhật ký đúng trạng thái cũ
  with old as (
    select id, status from public.lat_camera_marks
    where id = any (p_ids[1:500]) and status is distinct from p_status
    for update
  ), up as (
    update public.lat_camera_marks m set status = p_status
    from old where m.id = old.id
    returning old.id, old.status
  ), lg as (
    insert into public.lat_admin_log (mark_id, from_status, to_status)
    select id, status, p_status from up
    returning 1
  )
  select count(*) into n from lg;
  return jsonb_build_object('n', n);
end $$;

revoke all on function public.lat_admin_login(text) from public, authenticated;
revoke all on function public.lat_admin_logout(text) from public, authenticated;
revoke all on function public.lat_admin_marks(text, text, integer) from public, authenticated;
revoke all on function public.lat_admin_set(text, text[], text) from public, authenticated;
grant execute on function public.lat_admin_login(text) to anon;
grant execute on function public.lat_admin_logout(text) to anon;
grant execute on function public.lat_admin_marks(text, text, integer) to anon;
grant execute on function public.lat_admin_set(text, text[], text) to anon;

-- ĐẶT MẬT KHẨU (chạy riêng, thay chuỗi bằng mật khẩu NGẪU NHIÊN ≥ 20 ký tự, lưu vào trình quản lý mật khẩu,
-- chạy xong thì XOÁ lệnh này khỏi SQL Editor để mật khẩu không nằm lại trong lịch sử):
--   select public.lat_admin_set_pass('MẬT KHẨU NGẪU NHIÊN ÍT NHẤT 20 KÝ TỰ');
-- Xem nhật ký duyệt:
--   select * from public.lat_admin_log order by at desc limit 100;
