# Question Bank 01 (TurtleDeck)

Ngân hàng câu hỏi chuẩn `catalog.json` (schema v1) dành cho ứng dụng **TurtleDeck**.

- **Catalog URL:** `https://quocviet15t12.github.io/question_bank_01/catalog.json`

## Cấu trúc thư mục

```text
decks/
├── lpic/
│   └── lpic-1-101-500-topic-101-system-architecture-vi-en/
│       └── deck.json
└── ptit/
    └── lsd/
        └── lich-su-dang-csvn/
            └── deck.json
```

## Quy ước bảo toàn tiến độ học (SRS)

- **Sửa nội dung câu hỏi**: luôn **giữ nguyên `item.id`**.
- **Thêm câu hỏi mới**: tạo `item.id` mới, không trùng ID cũ.
- **Xóa câu hỏi cũ**: CI sẽ báo lỗi nếu một `item.id` đã publish biến mất. Nếu thật sự cần xóa có chủ đích, hãy khai báo ID đó trong file `retired-ids.json` (mảng JSON các chuỗi ID) đặt cùng thư mục với `deck.json`.
- **Ngày tạo & tác giả**: nên ghi `meta.author` và `meta.created` trong `deck.json` để không bị lệch khi đổi tên/di chuyển thư mục.

## Kiểm tra cục bộ trước khi push

```bash
npm install
npm test
npm run check
npm run build
```

Khi push lên nhánh `main`, GitHub Actions (`.github/workflows/publish.yml`) sẽ tự động kiểm tra, đóng gói `.sdeck` deterministic và xuất bản lên GitHub Pages.
