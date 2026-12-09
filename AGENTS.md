# Quy ước làm việc với Codex

- Trước mỗi lần sửa mã nguồn, chạy `git fetch origin` và đối chiếu nhánh cục bộ với `origin/main`. Nếu `main` cục bộ chỉ đang chậm và thư mục làm việc sạch, cập nhật bằng `git merge --ff-only origin/main` trước khi sửa. Nếu có thay đổi cục bộ hoặc lịch sử đã phân nhánh, kiểm tra và giữ các thay đổi đó khi đồng bộ.
- Sau khi hoàn thành một yêu cầu thay đổi mã nguồn, chạy các kiểm tra phù hợp, commit các thay đổi thuộc yêu cầu và tự push lên `origin/main`. Việc push đã được chủ dự án cho phép. Xác nhận commit đã có trên nhánh đích trước khi báo hoàn tất.
- Giữ `.env`, dữ liệu phiên `.whatsapp-session/` và thông tin xác thực ngoài commit. Nếu Git từ chối push, chẩn đoán và xử lý bằng thao tác Git thông thường. Giữ lịch sử hiện có của nhánh đích.
