# GIF 下載器（Windows 瀏覽器擴充功能）v1.1

在 Chrome / Edge 上一鍵抓出目前網頁所有動圖與短影片（GIF / MP4 / WebM），預覽後單筆或批次下載。

Manifest V3，純本地執行，不連任何外部伺服器、不上傳任何資料。

---

## 安裝（30 秒）

1. 打開瀏覽器，進入擴充功能管理頁：
   - Chrome：網址列輸入 `chrome://extensions`
   - Edge：網址列輸入 `edge://extensions`
2. 打開右上（Edge 為左下）的 **開發人員模式** 開關。
3. 點 **載入未封裝項目 / 載入解壓縮**，選擇本資料夾 `gif-downloader-extension`（就是含 `manifest.json` 的那一層）。
4. 工具列出現紫色圖示即完成，建議釘選。

> **從 v1.0 升級**：把新檔案覆蓋進同一資料夾，回擴充功能頁點該項目的「重新載入」。舊的 `GIF下載` 資料夾不再使用，新的存到 `動圖下載`。

---

## 使用

1. 打開想抓的網頁（先把頁面捲到底，讓懶加載內容出現）。
2. 點工具列圖示 → 彈窗自動掃描。
3. 頂部三個分類切換：**全部 / GIF / 影片**，後面的數字是各自數量。
4. 每張卡片可看縮圖、尺寸、時長、檔案大小：
   - **下載** → 存到 `下載\動圖下載\GIF\` 或 `下載\動圖下載\影片\`
   - **開啟** → 新分頁看原檔
   - **複製** → 複製直連網址
5. 底部 **全部下載** 抓完目前篩選結果；**複製全部連結** 一次複製。

清單一次只渲染 48 張，往下捲自動載入更多——頁面有上千張圖也不會卡死彈窗。

---

## 抓得到的來源

| 來源 | 說明 |
|---|---|
| `<img>` / `<picture><source>` | 含 `srcset` 各解析度 |
| 懶加載屬性 | `data-src`、`data-original`、`data-lazy-src` 等 11 種寫法 |
| CSS `background-image` | 掃 computed style 與樣式表規則，抓沒有 img 標籤的圖 |
| `<video>` / `<source>` | `currentSrc`、`src`、`data-src` 等播放器屬性，附尺寸與時長 |
| `a[href]` 直連影音 | 網址結尾是 `.gif`/`.mp4`/`.webm`/`.mov` 的連結 |
| `performance` 資源清單 | 頁面確實載入過、但已從 DOM 移除的檔案 |
| **網路請求監聽** | 用 `webRequest` 記錄所有 `image/gif`、`video/mp4`、`video/webm` 回應，能抓到網址**沒有副檔名**的圖與影片（Giphy、Threads、Instagram 都是這種） |
| `blob:` | 點下載時在頁面內即時轉成 data URL 再存檔 |
| iframe | 內容腳本以 `all_frames` 注入，跨網域 iframe 也會掃 |

---

## Threads / Instagram / X 這類網站

這些站不是直接放 `.gif` 檔，而是：

- **動圖貼圖走 Giphy**，網址長這樣 `https://media2.giphy.com/media/v1.Y2lk.../200.gif`，**沒有 `.gif` 結尾的直連很難肉眼辨識**，只能靠 Content-Type 判斷 → 本擴充功能就是靠這條抓到的。
- **貼文主體常是 MP4 影片**（Instagram 系一律把 GIF 轉成 mp4 播放）。這類內容要切到「影片」分類才看得到。
- Giphy 的 CDN **會擋 Referer**，所以縮圖必須用 `no-referrer` 才能顯示——已在 v1.1 修正。

---

## 已知限制

- **瀏覽器內建頁面不能掃**：`chrome://`、`edge://`、擴充功能商店、PDF 檢視器禁止注入腳本。
- **要重新掃描**：內容捲動或點擊後才載入時，先讓它出現，再按「重新掃描」。
- **需要登入的媒體**：帶 token／需授權的檔案直接下載可能失敗，可改用「開啟」在新分頁看。
- **串流分段（HLS/DASH）**：`.m3u8` / `.mpd` 不會列入，因為那本身不是一個檔案。
- **blob 大檔**：超過 40 MB 會被擋下，避免彈窗記憶體爆掉。
- **影片縮圖**：部分 CDN 不允許在彈窗內解碼，會顯示「▶」佔位，但仍可正常下載。

---

## 檔案結構

```
gif-downloader-extension/
├── manifest.json      # 擴充功能設定（MV3）
├── background.js      # 網路請求監聽 + 下載排程
├── content.js         # 頁面掃描（圖 / 影片 / 背景 / iframe）
├── popup.html         # 彈出視窗介面
├── popup.css          # 介面樣式
├── popup.js           # 彈出視窗邏輯（分類、分批渲染、下載）
├── test.html          # 本地測試頁（驗證 5 種來源）
└── icons/             # 16 / 48 / 128 圖示
```

---

## 驗證紀錄

### GIF 核心功能回歸（Chrome 159，全離線，22/22 通過）

| 項目 | 結果 |
|---|---|
| 瀏覽器接受 manifest 並註冊背景腳本 | 通過 |
| 掃描 `<img>`、CSS `background-image`、`data-src` 懶加載、`display:none` 隱藏圖 | 通過（4 種來源都抓到且去重） |
| 讀取圖片實際尺寸 | 通過 |
| `webRequest` 攔到 `image/gif` 並取得 Content-Length | 通過 |
| 點「下載」按鈕實際寫檔 | 通過 |
| 「全部下載」批次完成 | 通過 |
| 下載檔為合法 GIF（檔頭 `GIF8x`）且落在 `動圖下載\GIF\` | 通過（5/5） |
| blob → data URL 下載通道 | 通過 |
| 重新掃描、清空紀錄、搜尋過濾 | 通過 |
| 全程無 JS 例外 | 通過 |

### 真實網站驗證（Threads 貼文頁）

| 項目 | 結果 |
|---|---|
| 抓到 Giphy 動圖（網址無 `.gif` 結尾） | 596 個 |
| 抓到 MP4 影片 | 5 支（含 588×1274 / 40 秒那支） |
| 動圖縮圖正常顯示 | 48/48 |
| 影片下載 | 成功，3,437,280 bytes，檔頭 `ftyp`（合法 MP4） |
| 分批渲染 | 顯示 48 / 596，捲動續載 |

> v1.0 → v1.1 修掉的問題：① manifest 誤留 `default_locale` 但沒有 `_locales`，Chrome 直接拒絕載入；② Giphy 縮圖被 Referer 防盜鏈擋掉導致整片空白；③ 不支援 MP4 影片。

### 環境提醒

Chrome 137 之後官方已移除 `--load-extension` 命令列參數，不能靠命令列自動載入未封裝擴充功能。**手動用 `chrome://extensions` 的「載入未封裝項目」不受影響。**

---

## 想改成桌面程式？

這是瀏覽器擴充功能（在 Windows 上的 Chrome/Edge 執行）。如果你要的是**獨立的 Windows 桌面程式**（例如貼上網址就整站批次下載，或監看資料夾自動抓取），架構完全不同，告訴我一聲我另寫一份。
