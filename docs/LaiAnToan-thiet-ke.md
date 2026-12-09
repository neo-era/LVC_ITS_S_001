# Lái An Toàn — App cảnh báo giao thông + camera hành trình

> Doc thiết kế (Bước 1). Nguồn sự thật — cập nhật khi thiết kế thay đổi.
> Chốt Bước 0 ngày 2026-10-24. Tác giả: Mai Vũ Lâm. Tên tạm: "Lái An Toàn" (đổi được).
> Tham khảo chức năng: màn hình xe WYN (tốc độ + biển giới hạn), VietMap (dữ liệu đường VN), Map Me (lưu địa điểm, nhóm).

## 1. Mục tiêu
App chạy trên **điện thoại gắn kính xe** (iPhone và Android): hiện tốc độ GPS cỡ lớn, biển giới hạn tốc độ của đoạn đường, cảnh báo phía trước (camera phạt nguội, điểm đen), bản đồ + dẫn đường, và **camera hành trình** quay vòng, lưu video **trên máy**.
Ràng buộc: **0 đồng** vận hành (GitHub + Google Drive + dữ liệu mở), dữ liệu cảnh báo **cập nhật thường xuyên**.

## 2. Tiêu chí đạt (Bước 0 đã chốt)
1. Tốc độ GPS cỡ lớn, cập nhật ≥ 1 lần/giây, đọc rõ dưới nắng.
2. Biển giới hạn tốc độ của đoạn đường; không có dữ liệu → ẩn, không hiện số sai.
3. Vượt tốc độ → đổi màu + đọc cảnh báo bằng giọng tiếng Việt.
4. Cảnh báo phía trước (camera phạt nguội, điểm đen) theo bán kính cấu hình được, chạy **offline**.
5. Bản đồ nền + tìm địa điểm + vẽ tuyến + chỉ đường từng chặng bằng giọng tiếng Việt; tự tính lại ≤ 5 giây khi chạy lệch.
6. Camera hành trình: quay vòng theo đoạn, khoá clip khi va chạm hoặc bấm tay, lưu **trên máy**, tự xoá đoạn cũ khi đầy dung lượng đã đặt.
7. Lưu địa điểm, danh sách clip khoá, cài đặt lên Google Drive/Sheet.
8. Cài được trên iPhone và Android; sáng/tối; nút lớn; chữ tiếng Việt đủ dấu; WCAG AA.

**Ca xấu phải chịu được:** mất GPS (hầm, nhà cao tầng), tốc độ nhảy bất thường, từ chối quyền vị trí/camera, hết dung lượng, mất mạng khi cập nhật dữ liệu, dịch vụ tính tuyến hết hạn mức, tệp dữ liệu hỏng, đường một chiều/đường cấm.

## 3. Kiến trúc: một mã nguồn, ba cách chạy
| Cách chạy | Dùng cho | Hạn chế |
|---|---|---|
| **PWA** (GitHub Pages, HTTPS) | iPhone + Android, cài từ link | Phải để màn hình sáng (Wake Lock); không quay nền ổn định |
| **App Android** (Capacitor, APK) | GPS chạy nền, quay phim, ghi file | Cài trực tiếp APK, không phí |
| **App iOS** (Capacitor) | Như Android | Cần tài khoản Apple Developer ~99 USD/năm để cài ổn định (TestFlight); tài khoản miễn phí phải cài lại mỗi 7 ngày. Build bằng macOS runner của GitHub Actions |

**Thứ tự:** PWA + dữ liệu cảnh báo → Android → iOS.
Lõi: TypeScript + Vite + MapLibre GL. Vỏ native bằng Capacitor chỉ bổ sung quay nền và ghi file.

### Nguồn dịch vụ đã chọn (cập nhật 2026-10-24)
- **Nền bản đồ trực tuyến:** OpenFreeMap (ô vector OpenMapTiles từ dữ liệu OSM, miễn phí, không khoá, cho dùng thương mại, bắt buộc ghi nguồn). Không dùng tile.openstreetmap.org (cấm dùng offline/tải hàng loạt).
- **Bản đồ offline:** tự dựng — xem mục 4b.
- **Tìm địa điểm / tra ngược:** Photon (photon.komoot.io, "mức hợp lý", không cam kết) — chỉ gọi khi gõ ≥3 ký tự, chờ 450 ms.
- **Tìm đường:** Valhalla FOSSGIS (valhalla1.openstreetmap.de), chỉ dẫn `vi-VN`, gọi GET để tránh CORS; kiểu tìm đường theo loại xe (auto/motorcycle/truck/bus). Chưa đọc được điều khoản FOSSGIS → mức thử nghiệm cá nhân; dùng rộng cần máy chủ riêng hoặc VietMap.
- VietMap: chưa xác nhận gói miễn phí → để ngỏ.

## 4. Dữ liệu cảnh báo (toàn quốc, hằng đêm)
- **Quy trình `data.yml` (02:30 hằng đêm, ~3 phút):** tải bản trích OSM Việt Nam của Geofabrik → `osmium tags-filter` (đường cho xe + camera) → `osmium export` GeoJSONSeq → `tools/build-data.ts` → `public/data/cells/<ô>.json` (định dạng v2) + `version.json` (có thống kê độ phủ). Lưu vào cache Actions; `pages.yml` chỉ khôi phục bản đã lưu nên đăng trang vài phút.
- **Định dạng ô v2:** ô 0,01° (~1,2 km²); mỗi mục `[wayId, start, maxspeed|0, cờ, lat0, lng0, dlat, dlng…]` toạ độ ×1e5 hiệu số, hình học rút gọn 2 m. Cờ: bit0 tuyến có camera, bit1 đường đôi, bit2 không ước tính (cao tốc), bit3 đường nhỏ; `u:1` = khu đông dân cư (≥10 km đường/ô). Toàn quốc ~174 nghìn ô, ~158 MB.
- **Độ phủ `maxspeed` OSM (lần chạy đầu):** tổng 3,6% chiều dài; cao tốc 96,6%, trunk 23%, primary 19%, residential 0,5%.
- **Giới hạn ước tính theo luật** khi thiếu số (VBHN 74/2026/VBHN-TT-BXD của TT 38/2024 + 09/2025): trong khu đông dân cư 60/50 mọi xe; ngoài khu đông dân cư ô tô con 90/80, mô tô 70/60, xe khách >28 chỗ/tải >3,5 t 80/70, buýt/đầu kéo 70/60. Biển nét đứt "Ước tính theo luật", **không đọc cảnh báo vượt tốc** với số ước tính.
- **Camera:** OSM chỉ có ~45 camera cả nước. Thêm (a) nhắc "Tuyến này có camera phạt nguội" theo danh sách tên đường báo chí (~43 tuyến TP.HCM, cập nhật 01/2026, không có toạ độ); (b) nút **Đánh dấu camera** → lưu trên máy → Supabase (dự án `lai-an-toan`, bảng `lat_camera_marks`, RLS: khoá công khai chỉ gửi dấu mới và đọc dấu `duyet`) → dấu đã duyệt vào dữ liệu đêm. Không lấy dữ liệu WYN/Google Maps (bản quyền, điều khoản).

## 4b. Bản đồ offline theo tỉnh
- **Quy trình `map.yml` (ngày 1 hằng tháng, ~5 phút):** Planetiler v0.10.2 (`--area=vietnam`) → `vn.pmtiles` (~305 MB) → ranh giới tỉnh (osmium, admin_level=4, ISO VN-) → `pmtiles extract --region` từng tỉnh (34 tỉnh/thành, ~345 MB, TP.HCM ~24 MB) → `provinces.json` (kèm đa giác rút gọn 300 m để gợi ý tỉnh đang ở) + style sáng/tối (OpenFreeMap positron/dark) đổi nguồn sang `latmap://`, sprite và font đặt cùng trang. Khánh Hòa dùng khung đất liền (ranh giới có Trường Sa ngoài bản trích).
- **App:** tải tỉnh vào Cache Storage (`lat-map-offline-v1`) kèm style/sprite/font; giao thức `latmap://z/x/y`: có mạng → ô OpenFreeMap (đủ vùng biên giới), lỗi/mất mạng → ô pmtiles trên máy; ô thiếu báo lỗi để tải lại khi có mạng. Nút Cập nhật khi có bản tháng mới.
- Tổng dữ liệu + bản đồ ~500 MB < giới hạn 1 GB của GitHub Pages.

## 5. Camera hành trình
- Quay theo đoạn 1–3 phút, độ phân giải chọn được; lưu vào thư mục riêng của app trên máy.
- Quay vòng: khi vượt dung lượng đặt (mặc định 32 GB) thì xoá đoạn thường cũ nhất; **clip khoá không bị xoá**.
- Khoá clip: cảm biến gia tốc vượt ngưỡng (giữ đoạn trước + sau sự cố) hoặc bấm tay.
- Chèn tốc độ, toạ độ, giờ lên video (hoặc tệp phụ đi kèm nếu chèn trực tiếp tốn pin).
- Xem lại trong app kèm bản đồ lộ trình; chép ra qua chia sẻ/USB. **Không tải video lên Drive.**
- PWA: quay được khi màn hình sáng; quay nền và ghi file lớn chỉ đảm bảo ở bản Android/iOS.

## 6. Lưu trữ dùng chung
- Không dùng Google Apps Script (anh chốt). Dấu camera đồng bộ qua **Supabase** (mục 4). Cài đặt, dấu, bản đồ đã tải lưu trên máy.
- Địa điểm đã lưu / danh sách clip khoá: làm sau, cùng Supabase.

## 7. Module
- `core/gps` — lọc nhiễu tốc độ, phát hiện mất GPS
- `core/speedlimit` — tra giới hạn tốc độ theo vị trí (khớp đoạn đường)
- `core/alerts` — tìm cảnh báo trong bán kính/hướng đi, chống báo lặp
- `core/voice` — đọc cảnh báo tiếng Việt (Web Speech / TTS native)
- `map/` — nền bản đồ, tìm kiếm, tuyến, chỉ đường (qua provider)
- `dashcam/` — quay vòng, khoá clip, quản lý dung lượng
- `data/` — tải/ cập nhật ô lưới, IndexedDB, đồng bộ Sheet
- `ui/` — design tokens, màn hình lái xe, bản đồ, camera, cài đặt

## 8. Rủi ro
- Dữ liệu OSM thiếu `maxspeed`/camera ở nhiều đoạn → độ phủ thấp lúc đầu (giảm bằng danh sách nhập tay).
- Routing miễn phí có trần lượt/ngày; dùng chung nhiều người sẽ chạm trần.
- iOS cần tài khoản Apple trả phí để chạy ổn định; PWA trên iOS bị hạn chế nền.
- Quay phim + GPS + màn hình sáng tốn pin, nóng máy → cần chế độ tiết kiệm, khuyến cáo sạc.
- An toàn: không thao tác khi xe chạy; chỉ bấm nút lớn và dùng giọng nói.
- Pháp lý: dữ liệu camera/điểm đen chỉ mang tính tham khảo; hiển thị rõ khi dùng dữ liệu cũ (ngày cập nhật).

## 8b. Tính năng mở rộng (nhóm 1: mục 1–8, nhóm 2: mục 9–17)
| # | Tính năng | Module | Ghi chú thiết kế |
|---|---|---|---|
| 1 | Báo đèn tắt / báo ngập | `features/reports.ts`, `wire.ts` | 6,5 s hoàn tác rồi mới gửi `lat_reports`; gửi lại khi mở app / có mạng; CSV chặn công thức Excel |
| 2 | Chuyến đi + điểm lái an toàn | `trip.ts` | lưu trên máy, CSV |
| 3 | Đội xe + trang điều độ | `fleet.ts`, `fleet.html` | `fleet_ping` 15 s, `fleet_list`, `fleet_leave`; mã đội ≥ 8 ký tự; nút ‹ quay lại app |
| 4 | Nơi đã lưu | `places.ts` | |
| 5 | HUD chiếu kính lái | `hud.ts` | lật ngang/dọc |
| 6 | Nhắc nghỉ | `rest.ts` | Điều 64 Luật TTATGT 2024 (4 h liên tục, 10 h/ngày), nghỉ ≥ 15 phút |
| 7 | Lệnh giọng nói | `voicecmd.ts` | khớp nguyên từ, phân biệt “đèn/đến” |
| 8 | Camera hành trình | `dashcam.ts` | IndexedDB, quay vòng theo dung lượng, tự khoá khi va chạm |
| 9 | Tuần tra chiếu sáng | `patrol.ts` | CSV/GeoJSON; lưu danh sách đã đọc (JSON gọn); `PoleTracker` giữ trụ đang hiện 4 s; báo cáo dùng toạ độ trụ; cảnh báo mã trùng |
| 9b | Vết tuần tra | `patrol-track.ts` | Ghi khi bật tuần tra + GPS thật: lọc sai số > 35 m, bước < 8 m, nhảy > 55 m/s; mất GPS > 2 phút tách đoạn; tối đa 30.000 điểm/lượt (đầy thì lưu và mở lượt mới). Lưu lượt dở mỗi 30 s (`lat.patrol.track.live`), mở lại app thì tự lưu. Danh sách `lat.patrol.tracks.v1` (toạ độ ×1e5 hiệu số, giữ 30 lượt; đầy bộ nhớ bỏ lượt cũ). Bản đồ: vết tím khi chạy; hộp Xem lại riêng (trụ sáng/tắt/hư/đi qua chưa ghi ≤ 25 m). Xuất KML (Google Earth/My Maps) + GPX 1.1. |
| 9c | Duyệt dấu camera | `duyet.html`, `review.ts`, `supabase/lat_admin_duyet.sql` | Một người quản trị; mật khẩu ngẫu nhiên ≥ 20 ký tự (bcrypt, đặt bằng `lat_admin_set_pass` trong SQL Editor), không khoá theo số lần sai (chống khoá người quản trị); đăng nhập → mã phiên 8 giờ (lưu SHA-256, tối đa 20 phiên); anon chỉ gọi 4 hàm login/logout/marks/set; nhật ký `lat_admin_log`; trang có CSP, no-referrer, noindex; mỗi dấu hiện số dấu cùng loại ≤ 50 m + Street View. Dữ liệu đêm đọc dấu `duyet` (sửa lỗi 401: không lọc theo cột status vì anon không có quyền cột) |
| 10 | QR trên trụ | `qr.ts` | `?tru=` chỉ nhận mã an toàn; không có GPS thì xin vị trí 1 lần; gửi ngay; in theo lô 200 mã |
| 11 | Đèn tín hiệu (GLOSA) | `signals.ts` | chỉ nút phía trước (±60°); không khuyên tăng tốc, biên 3 s, cần ≥ 8 s xanh; không có giới hạn → không khuyên; giọng chỉ đọc màu + giây |
| 12 | Thời tiết | `weather.ts` | Open-Meteo, 15 phút/lần, hạn giờ bằng AbortController |
| 13 | Cấm xe tải | `pipeline/hgv.ts` | áp cho xe tải và xe buýt/đầu kéo; `hgv=no` + `yes @ (giờ)` → cấm phần còn lại |
| 14 | SOS va chạm | `sos.ts` | cú sốc → `CrashConfirm`: xe dừng < 5 km/h trong 8 s mới báo, vẫn chạy > 20 km/h thì bỏ; ngưỡng xe máy 3,5 g; không có vị trí → không gửi 0,0 |
| 15 | Chia sẻ hành trình | `wire2.ts` | token lưu sessionStorage; thẻ “Đang chia sẻ · bấm để tắt”; huỷ share sheet thì không bật |
| 16 | OBD-II (Android) | `obd.ts` | phản hồi phải đúng PID vừa hỏi, xoá bộ đệm mỗi lệnh; `ObdSanity` lệch GPS > 20 km/h trong 5 s → quay về GPS |
| 17 | Đọc biển bằng camera | `signocr.ts` | chỉ hiện thẻ tham khảo, KHÔNG đổi giới hạn; 3/5 khung, độ tin ≥ 0,4; hết hạn 5 phút |

Hướng dẫn sử dụng cho người dùng: `docs/Huong-dan-su-dung-Lai-An-Toan.docx`.

## 9. Trạng thái (2026-10-24)
- Cập nhật cuối ngày: xong 17 tính năng mở rộng (mục 8b), 350 test; đã sửa 5 lỗi mức cao + các lỗi trung bình từ lượt rà soát độc lập nhóm 2.
- Xong (PWA, repo `neo-era/LVC_ITS_S_001`, GitHub Pages bằng Actions): màn hình lái xe mẫu A (sáng/tối), mô phỏng, giọng đọc tiếng Việt (chọn giọng + kiểu Dễ thương/Bình thường/Trầm ấm), bản đồ + toàn màn hình có thẻ tốc độ/cảnh báo, dẫn đường (tìm theo tên hoặc chọn trên bản đồ, nhắc 300/100 m, tìm lại khi lệch), loại xe, dữ liệu toàn quốc, giới hạn ước tính, nhắc tuyến camera, đánh dấu camera, bản đồ offline theo tỉnh. 222 test.
- Chờ anh: dán `supabase/lat_camera_marks.sql` vào SQL Editor dự án `lai-an-toan`; chạy thử trên xe (GPS, giọng, offline trên iPhone).
- Tiếp theo: camera hành trình (Android/Capacitor), lưu địa điểm, iOS (khi quyết định tài khoản Apple), báo sự cố giai đoạn 2.
- Bài học: service worker phải `res.clone()` ngay (không trong promise); `pkill -f` trong cùng lệnh shell giết luôn shell; Playwright `setOffline` không mô phỏng đúng service worker → thử offline bằng cách tắt máy chủ.

## 10. Rà soát bổ sung tính năng (04/11/2026)
Ba chuyên gia độc lập (nghiệp vụ ATGT, kỹ thuật PWA/Supabase, UX lái xe) cùng kết luận **DUYỆT CÓ ĐIỀU KIỆN**. Kế hoạch làm theo 3 đợt; trạng thái cập nhật ở cột cuối.

### Đợt A — Độ tin cậy khi lái lâu, sóng yếu (bắt buộc, kỹ thuật)
| # | Vấn đề | Sửa | Đạt khi | TT |
|---|---|---|---|---|
| A1 | Cache dữ liệu ô đổi tên mỗi lần đăng trang → mất offline mỗi đêm | Tên cache dữ liệu cố định `lat-data`, giới hạn 3.000 mục | Sau cập nhật, ô đã xem vẫn đọc được khi máy bay || ✔ 04/11 |
| A2 | maplibre nạp động không được lưu sẵn | Lưu sẵn mọi `assets/*` theo manifest build | Mở app sau cập nhật khi mất mạng vẫn có bản đồ || ✔ 04/11 |
| A3 | `/data/` không hạn giờ, nạp ô tuần tự | Mạng > 3 s dùng bản lưu; nạp song song 4 ô, hạn 8 s | Test giả lập mạng treo || ✔ 04/11 |
| A4 | Engine giữ mọi ô đã nạp | Chỉ giữ ô ≤ 5 km, tối đa 300 ô | Test 300 km số ô ổn định || ✔ 04/11 |
| A5 | Báo cáo 4xx (cả 404) bị bỏ vĩnh viễn | Chỉ 400/409/422 là từ chối; còn lại gửi lại sau | Test 404 || ✔ 04/11 |
| A6 | Lệnh mạng không hạn giờ, kẹt cờ tìm lại đường | `fetchT` dùng chung (tìm đường 10 s, khác 8 s) | Test treo → nhả cờ || ✔ 04/11 |
| A7 | Supabase tạm dừng/thiếu bảng, báo lỗi mơ hồ | Kiểm tra sức khoẻ máy chủ, hiện trạng thái; tính năng phụ thuộc mờ đi; job đêm giữ sống | Cài đặt hiện "Máy chủ: …" || ✔ 04/11 |
| A8 | Có thể đăng trang thiếu dữ liệu | pages.yml kiểm `version.json` + dung lượng < 900 MB | Build thất bại khi thiếu || ✔ 04/11 |
| A9 | Vị trí đội xe nằm mãi trên máy chủ | Dọn toàn bảng > 24 h (SQL) | || ✔ SQL trong lat_buoc2_xoa.sql (chờ anh chạy) |
| A10 | Không có ghi lỗi | Ghi 20 lỗi gần nhất (không toạ độ), "Gửi chẩn đoán" khi đồng ý | || ✔ 04/11 |
| A11 | Dữ liệu chỉ ở localStorage | Sao lưu / khôi phục JSON | Vòng xuất → nhập khớp || ✔ 04/11 |

### Đợt B — Nghiệp vụ (bắt buộc)
| # | Vấn đề | Sửa | TT |
|---|---|---|---|
| B1 | Thiếu loại xe | Thêm xe gắn máy (≤ 50 cc, 40 km/h); ô tô kéo rơ moóc/xi téc/trộn (60/50 ngoài đô thị) || ✔ 04/11 |
| B2 | Ước tính 80–90 ở vùng ven TP.HCM | Trong TP.HCM: mọi ô (trừ cao tốc) coi là khu đông dân cư khi ước tính || ✔ 04/11 |
| B3 | Biển công bố nguồn cũ | Mỗi mục có ngày rà lại; quá 12 tháng → hạ thành ước tính (không đọc giọng) || ✔ 04/11 |
| B4 | Lời cảnh báo dễ hiểu lầm pháp lý | "Tuyến được báo có camera (báo chí 01/2026)"; "Giới hạn" chỉ cho biển thật; ước tính ghi "Ước tính"; cấm tải ghi "theo OSM, chưa đủ vùng cấm" || ✔ 04/11 |
| B5 | Số hiệu văn bản | VBHN 74/2026/VBHN-TT-BXD (hợp nhất TT 38/2024 + TT 09/2025) || ✔ 04/11 |
| B6 | Thiếu trạm thu phí | OSM `barrier=toll_booth`: báo trước 1 km theo chiều đi || ✔ 04/11 |

### Đợt C — Trải nghiệm khi lái (bắt buộc, qua chốt UI)
| # | Vấn đề | Sửa | TT |
|---|---|---|---|
| C1 | Mũi tên rẽ luôn chỉ thẳng | Biểu tượng theo loại rẽ ≥ 64 px || ✔ 04/11 |
| C2 | Câu dẫn đường 4 dòng, đè bản đồ, toạ độ thô | Thẻ nền đặc tối đa 2 dòng; "Điểm đã chọn" thay toạ độ; dải km/phút/giờ đến || ✔ 04/11 |
| C3 | Chữ phủ khó đọc ngoài nắng | Nền đục ≥ 90%, tương phản ≥ 4.5:1 || ✔ 04/11 |
| C4 | 10 nút khi đang chạy, 2 nút dừng | > 10 km/h còn 4 nút + "⋯"; ■ thành "Kết thúc" có xác nhận; Chia sẻ rời thẻ dẫn đường || ✔ 04/11 |
| C5 | Gõ chữ/cài đặt khi đang chạy | > 10 km/h khoá, "Dừng xe để thao tác" (có "Tôi ngồi cạnh") || ✔ (Tôi ngồi cạnh) |
| C6 | Trạng thái lỗi | Mất GPS > 3 s dải vàng + đọc 1 lần; ngoại tuyến khi dẫn đường; tìm lại > 10 s báo lỗi + thử lại || ✔ 04/11 |
| C7 | Dải trắng đáy iPhone | Khung app phủ đủ màn hình cài đặt || ✔ 04/11 |
| C8 | Cảnh báo vượt tốc một kiểu | 3 mức (+1–5, +6–10, > 10), tiếng bíp + rung; ước tính chỉ bíp nhẹ || ✔ 04/11 |
| C9 | Camera đọc một lần | Đọc ở 500 m, nhắc ở 150 m || ✔ 04/11 |
| C10 | Người mới | Màn đầu 3 bước: loại xe → quyền vị trí → thử giọng || ✔ 04/11 |

### Để sau (P2/P3)
Cộng đồng báo biển (ảnh + 2 người xác nhận) và vùng cấm xe tải nội đô TP.HCM (số hoá QĐ 23/2018 + theo dõi dự thảo 2026) — cần máy chủ chạy ổn định trước; đường một chiều/cấm rẽ; trường học; ngập/kẹt do cộng đồng (tự hết hạn 2 h); chế độ tiết kiệm pin; trang chẩn đoán; dự phòng Valhalla/Photon; ban đêm tự động; tương phản cao; làn đường.

### Nhật ký duyệt
- 04/11/2026 — Rà soát hiện trạng: chuyên gia nghiệp vụ ATGT, kỹ thuật PWA/Supabase, UX lái xe → DUYỆT CÓ ĐIỀU KIỆN; toàn bộ thay đổi bắt buộc đưa vào Đợt A–C.
- 04/11/2026 — Chốt UI Đợt C: 3 phương án A/B/C (dọc + ngang, sáng + tối) → chuyên gia UX độc lập chọn **C** + dòng "rồi…" và cột 4 nút của A; bắt buộc: xe ở 62–65 % chiều cao, nút Đánh dấu camera 72 px gần ngón cái, "Kết thúc" dạng viền có xác nhận, không cắt tên đường, nền ô tốc độ đổi màu theo 3 mức, viền tương phản ≥ 3:1. Đã áp.
- 04/11/2026 — Máy chủ: khôi phục dự án Supabase, tạo bảng + RLS + lat_health; 3 hàm có lệnh xoá (fleet_leave, lat_mark_withdraw, dọn đội xe 24 h) để anh chạy tay: supabase/lat_buoc2_xoa.sql. Job đêm gọi lat_health giữ máy chủ không tạm dừng.
- 05/11/2026 — QA + pháp lý độc lập: DUYỆT CÓ ĐIỀU KIỆN; 4 bắt buộc đã sửa (âm thanh iOS mở trong thao tác chạm; chống bíp lặp quanh ngưỡng — TierAlarm 8 s; dải "chưa tìm được đường" tự tắt khi về tuyến; service worker ghi kho đồng bộ waitUntil). Nhận thêm: không báo mất GPS trước điểm đầu, onboarding Esc, khôi phục báo mục lỗi, nhãn "(trừ xi téc)", chặn ngày rà lại ở tương lai. Không nhận: giới hạn theo loại xe khi đường có biển P.127 (biển áp cho mọi xe trừ khi có biển phụ — giữ theo biển; chỉ xe gắn máy bị chặn 40 theo Điều 8).
- 05/11/2026 — QA vòng 2: phát hiện service worker sao chép phản hồi sau `await` (kho dữ liệu không được ghi) → sửa sao chép đồng bộ + test tái hiện. QA vòng 3: **DUYỆT**.
- 09/12/2026 — Vết tuần tra (9b): QA độc lập 3 vòng. Vòng 1 DUYỆT CÓ ĐIỀU KIỆN: rò/chồng bản đồ khi mở-đóng hộp xem nhanh → số lượt mở + huỷ an toàn khi init dở; lượt dở mất đuôi khi app bị đóng → lưu gọn, lưu khi chuyển nền/pagehide, chỉ xoá bản dở sau khi lưu được. Vòng 2 DUYỆT CÓ ĐIỀU KIỆN: "đi qua chưa ghi" tính cả trụ đã kiểm trước lượt → chốt danh sách lúc kết thúc lượt; đứng yên lâu lọt điểm nhảy (+3 km ảo) → kiểm tốc độ theo mẫu tốt gần nhất. Vòng 3: **DUYỆT**. Rủi ro ghi nhận: mở app 2 tab cùng lúc.
- 09/12/2026 — Dữ liệu đêm lỗi 401 khi đọc dấu đã duyệt: do lọc theo cột `status` mà anon không có quyền cột → bỏ bộ lọc (RLS đã giới hạn). Trang Duyệt dấu camera: chuyên gia bảo mật độc lập 2 vòng. Vòng 1 DUYỆT CÓ ĐIỀU KIỆN: khoá tạm chung cho phép kẻ xấu khoá người quản trị → bỏ khoá, bắt buộc mật khẩu ngẫu nhiên ≥ 20 ký tự qua hàm riêng, chuyển sang mã phiên. Vòng 2 DUYỆT CÓ ĐIỀU KIỆN (chỉ khi v1 đã chạy trên Supabase — đã xác nhận chưa chạy, nên không áp dụng); nhận thêm ghi nhật ký một câu lệnh, giới hạn 20 phiên. Chạy thử SQL 2 lần trên Postgres 16 cục bộ đạt. Từ chối lấy dữ liệu wazemod.io.vn / WYN / Google không có giấy phép (bản quyền Waze/Google).
