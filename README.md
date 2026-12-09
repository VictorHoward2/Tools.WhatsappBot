# Bot tự động trả lời WhatsApp cá nhân

Bot chạy trên máy tính bằng Node.js. Bot xử lý tin nhắn văn bản mới trong cuộc trò chuyện riêng bằng câu mẫu hoặc Gemini. Khi chạy thử, bot in câu trả lời dự kiến ra cửa sổ lệnh. Bot bỏ qua nhóm, trạng thái, tin nhắn từ chính tài khoản đã liên kết và tin cũ hơn hai phút.

Baileys kết nối dưới dạng thiết bị liên kết qua giao thức WhatsApp Web. Đây là tích hợp không chính thức, có thể mất tương thích khi WhatsApp cập nhật. WhatsApp có thể giới hạn tài khoản hoặc tính năng liên kết theo điều khoản của họ. API chính thức của Meta yêu cầu tài khoản WhatsApp Business. [Điều khoản WhatsApp](https://www.whatsapp.com/legal/terms-of-service?lang=en) · [Tài liệu Meta Cloud API](https://www.postman.com/meta/whatsapp-business-platform/documentation/wlk6lh4/whatsapp-cloud-api)

## Chạy thử trên Windows

Cần Node.js 22 trở lên. Mở PowerShell trong thư mục dự án rồi chạy:

```powershell
npm.cmd ci
Copy-Item .env.example .env
npm.cmd start
```

1. Trên điện thoại, mở **WhatsApp → Thiết bị đã liên kết → Liên kết thiết bị** rồi quét mã QR trong PowerShell.
2. Đợi thông báo **Đã kết nối**. Nhờ một số WhatsApp khác gửi tin nhắn riêng vào tài khoản vừa liên kết. Cửa sổ PowerShell sẽ hiện **Phản hồi dự kiến** khi tin nhắn đủ điều kiện.
3. Để bật gửi thật, nhấn **Ctrl+C** rồi chạy `npm.cmd start -- --send`. Giữ máy thức và cửa sổ lệnh mở trong lúc dùng bot. Chỉ chạy một phiên bot cho thư mục này.

## Liên kết bằng mã nhập tay

Nếu gặp khó khăn khi quét QR, dừng bot bằng **Ctrl+C** rồi chạy `npm.cmd start -- --pair`. Nhập số WhatsApp của cậu trực tiếp trong PowerShell theo định dạng quốc tế. Ví dụ, số Việt Nam `0912345678` nhập là `+84912345678`.

Trên điện thoại chính, mở **WhatsApp → Thiết bị đã liên kết → Liên kết thiết bị → Liên kết bằng số điện thoại**. Nhập mã 8 ký tự hiện trong PowerShell. Cậu cũng có thể mở thông báo liên kết từ WhatsApp trên điện thoại nếu nhận được. Sau khi liên kết, bot tiếp tục chạy ở chế độ thử. Phiên WhatsApp trên trình duyệt có thể tiếp tục dùng song song, miễn là tài khoản còn chỗ cho thiết bị liên kết.

Nếu mã hết hạn trước khi liên kết, chạy lại lệnh để lấy mã mới. Giữ mã liên kết riêng tư.

## Trả lời bằng Gemini

1. Tạo một API key trong [Google AI Studio](https://aistudio.google.com/apikey).
2. Mở `.env`, đặt `BOT_REPLY_MODE=gemini` và điền khóa vào `GEMINI_API_KEY`. Dùng phần `GEMINI_PROFILE` trong `.env.example` làm mẫu. Điền tên, cách xưng hô, giọng điệu và những thông tin cậu cho phép bot chia sẻ. Giữ khóa trong `.env`.
3. Khởi động lại bằng `npm.cmd start`. Nhờ một số khác nhắn thử và xem dòng **Phản hồi dự kiến**. Khi sẵn sàng gửi thật, dừng bot rồi chạy `npm.cmd start -- --send`. Bot dùng lại phiên WhatsApp đã lưu.

Gemini nhận nội dung văn bản đủ điều kiện, hồ sơ đã cấu hình và tối đa bốn lượt hỏi đáp gần nhất của đúng cuộc trò chuyện đó. Lịch sử được giữ trong bộ nhớ cho đến khi bot khởi động lại hoặc qua 30 phút kể từ phản hồi gần nhất. Chế độ thử cũng gửi dữ liệu này tới Google để tạo câu trả lời. [Điều khoản Gemini API](https://ai.google.dev/gemini-api/terms)

Bot xử lý một câu trả lời tại một thời điểm cho mỗi cuộc trò chuyện và bỏ qua tin đến trong lúc đang xử lý hoặc đang trong thời gian nghỉ. Nếu mô hình chính gặp lỗi máy chủ hoặc hết thời gian chờ, bot thử mô hình dự phòng trong 60 giây rồi thử lại mô hình chính ở tin nhắn tiếp theo. Nếu Gemini vẫn không tạo được phản hồi, bot dùng `FIXED_GEMINI_REPLY_TEXT`. Đặt `BOT_REPLY_MODE=fixed` để trở về chế độ câu mẫu.

## Nhường khi cậu đã xem tin

Bot chờ theo `FIXED_GEMINI_READ_WAIT_SECONDS` kể từ tin đến mới nhất trong chat, mặc định 15 giây. Nếu trong khoảng chờ bot nhận được tín hiệu tài khoản của cậu đã xem đúng tin mới nhất, bot bỏ lượt trả lời của chat đó. Tin đến mới hơn trong lúc chờ bắt đầu lại khoảng chờ. Khi hết thời gian chờ, bot dùng tin văn bản mới nhất trong lượt chờ để trả lời. Quy tắc áp dụng cho cả câu mẫu và Gemini.

Tính năng phụ thuộc vào việc WhatsApp đồng bộ trạng thái đã xem của từng tin về phiên bot. Hãy thử trên điện thoại với một số khác và kiểm tra dòng **Bot đã nhường** trong PowerShell. Cậu có thể đặt `FIXED_GEMINI_YIELD_ON_READ=false` rồi khởi động lại để bot xử lý ngay.

## Nhường khi cậu trả lời

Khi WhatsApp đồng bộ tin do cậu gửi, bot hủy lượt đang chờ trong cùng chat. Nếu Gemini đã bắt đầu soạn, bot bỏ kết quả trước khi gửi. Tính năng này luôn bật, kể cả khi tắt phần chờ dấu đã xem. Khách nhắn tiếp vẫn có thể tạo lượt mới.

PowerShell ghi thời điểm, mã ẩn danh của chat và lý do bot chờ, bỏ qua, nhường hoặc gửi. Mã chat được tạo lại khi bot khởi động lại. Nhật ký quyết định không chứa số điện thoại hay nội dung tin. Chế độ thử vẫn in câu trả lời dự kiến để cậu xem.

## Điều khiển Fi bằng tin nhắn

Gửi lệnh từ tài khoản của cậu trong chat riêng muốn điều khiển. Khách nhìn thấy tin nhắn chứa lệnh. Tin do khách gửi và tin phản hồi do bot gửi không có quyền điều khiển.

| Lệnh | Tác dụng |
| --- | --- |
| `Fi ơi, tạm dừng hoạt động nhé` | Hủy lượt đang chờ và tạm dừng chat cho đến khi bật lại. |
| `Fi ơi, tạm dừng 30 phút` | Tạm dừng trong số phút đã nhập, từ 1 đến 10.080 phút. |
| `Fi ơi, bật lại nhé` | Bật lại tự động trả lời cho tin mới trong chat. |
| `Fi ơi, trạng thái` | Xem chat đang bật hay tạm dừng. |
| `Fi ơi, giới thiệu` | Giới thiệu tên và vai trò của trợ lý. |
| `Fi ơi, trợ giúp` | Xem danh sách lệnh. |

Trạng thái tạm dừng được lưu trên máy và dùng lại khi bot khởi động. Lệnh có hiệu lực trong lúc bot đang chạy. Mặc định kết quả lệnh hiện trong PowerShell. Đặt `BOT_COMMAND_REPLY_IN_CHAT=true` để Fi gửi xác nhận vào chat khi chạy với `--send`. Cả khách và cậu đều thấy xác nhận đó.

## Cấu hình

| Biến trong `.env` | Tác dụng |
| --- | --- |
| `BOT_NAME` | Tên gọi để điều khiển bot và tên trợ lý trong Gemini. Mặc định `Fi`. |
| `BOT_REPLY_MODE` | `fixed` dùng câu mẫu, `gemini` tạo câu trả lời theo ngữ cảnh. |
| `BOT_COMMAND_REPLY_IN_CHAT` | `false` chỉ báo kết quả lệnh ở terminal. `true` gửi thêm xác nhận trong chat ở chế độ gửi thật. Mặc định `false`. |
| `FIXED_GEMINI_REPLY_TEXT` | Câu mẫu trong chế độ `fixed` và câu dự phòng trong chế độ `gemini`. |
| `FIXED_GEMINI_ONLY_NUMBERS` | Các số quốc tế được phép nhận phản hồi, cách nhau bằng dấu phẩy, ví dụ `84912345678,66812345678`. Để trống để áp dụng cho mọi cuộc trò chuyện riêng. Nếu bot chưa xác định được số của người gửi, bộ lọc sẽ bỏ qua tin đó. |
| `FIXED_GEMINI_YIELD_ON_READ` | `true` bật chờ theo trạng thái đã xem. `false` xử lý ngay. Mặc định `true`. |
| `FIXED_GEMINI_READ_WAIT_SECONDS` | Số giây chờ khi `FIXED_GEMINI_YIELD_ON_READ=true`. Mặc định 15 giây. |
| `FIXED_COOLDOWN_MINUTES` | Thời gian nghỉ theo từng chat, chỉ áp dụng ở chế độ `fixed`. Mặc định 60 phút. |
| `GEMINI_API_KEY` | Khóa từ Google AI Studio. Bắt buộc trong chế độ Gemini. |
| `GEMINI_MODEL` | Mã mô hình. Mặc định `gemini-3.5-flash-lite`. |
| `GEMINI_FALLBACK_MODEL` | Mô hình dự phòng khi mô hình chính tạm lỗi. Mặc định `gemini-3.5-flash-lite`. Có thể để trống để tắt. |
| `GEMINI_COOLDOWN_SECONDS` | Thời gian nghỉ giữa các lần xử lý cho cùng một người ở chế độ Gemini. Mặc định 10 giây. |
| `GEMINI_PROFILE` | Tên, cách xưng hô, giọng điệu, thông tin được chia sẻ và việc cần chuyển lại cho chủ tài khoản. |

Khởi động lại bot sau khi chỉnh cấu hình. Thời gian nghỉ được tính lại khi khởi động lại tiến trình. Bot lưu thông tin phiên cục bộ trong `.whatsapp-session/` để dùng lại khi khởi động. Giữ thư mục phiên và mã QR riêng tư.

Biến có tiền tố `FIXED_GEMINI_` áp dụng cho cả hai chế độ. Bot vẫn đọc các tên `REPLY_` cũ khi biến tương ứng theo tên mới chưa có.

## Dừng hoặc kết nối lại

Nhấn **Ctrl+C** để dừng bot. Có thể gỡ phiên trong **Thiết bị đã liên kết** trên điện thoại. Để liên kết lại sau khi phiên bị gỡ hoặc hỏng, dừng bot, đổi tên thư mục `.whatsapp-session` rồi chạy `npm.cmd start` hoặc `npm.cmd start -- --pair`.

Chạy `npm.cmd test` để kiểm tra bộ lọc, ngữ cảnh theo cuộc trò chuyện và tích hợp Gemini bằng dữ liệu giả lập.
