# PropFirm Simulation (PWA)

以數學精算（馬可夫鏈 Dynamic Programming）與蒙地卡羅模擬，統計在特定勝率與盈虧比（R:R）下，應對 Propfirm（參考 Apex Trader Funding 規則）的最佳單筆風險金額 `$R`、Trailing vs Static Drawdown 對過關率的影響，以及投入 100 次帳戶的綜合出金率與 ROI。

## 主要功能

- **策略參數與邊際統計**：輸入勝率與盈虧比，即時算出單筆期望值（Expectancy）、損益兩平勝率與 Kelly 比例。
- **Propfirm 規則預設與自訂**：預設 `$50,000` 本金、`$2,000` 最大回撤、`$3,000` 考核目標、`$53,000` 出金門檻與 `$52,100` 最低維持餘額（單次最高可出金 `$900`），全部欄位皆可自由修改。
- **Trailing vs Static 回撤精算**：精確比較靜態回撤（Static）、Apex PA 鎖定保本回撤（`+$100` Safety Net）與持續追蹤回撤（Trailing HWM）的過關率差異。
- **100 次投入漏斗與 ROI**：輸入單個帳戶費用（與可選的 PA 啟動費），同時展示「數學期望值」與「100 帳戶隨機抽樣」的過關數、出金數、淨利與 ROI%。
- **Bento Card UI & PWA**：支援深色/淺色切換，可於 GitHub Pages 直接以 PWA 加入主畫面並離線使用。

## 線上開啟與 PWA 安裝

1. 若已啟用 GitHub Pages，請開啟：`https://patr1cklok.github.io/propfirm-simulator/`
2. **iOS Safari**：點擊「分享」→「加入主畫面」。
3. **Desktop Chrome / Edge**：點擊網址列右側「安裝 PropFirm Simulation」。

## 本地執行與測試

```bash
# 執行數學引擎單元測試 (Node >= 20)
npm test

# 本地啟動靜態伺服器預覽 PWA
npx serve .
```
