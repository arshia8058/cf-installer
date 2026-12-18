# 🚀 CF Panel Installer

<p align="center">
  <img src="https://img.shields.io/badge/Version-v8.0.0-3b82f6?style=for-the-badge" alt="Version"/>
  <img src="https://img.shields.io/badge/API-v1-22c55e?style=for-the-badge" alt="API"/>
  <img src="https://img.shields.io/badge/Tests-18%20passed-brightgreen?style=flat" alt="Tests"/>
  <br/>
  <a href="https://arshia8058.github.io/cf-installer/"><strong>🌐 نصب‌کننده</strong></a> •
  <a href="https://arshia8058.github.io/cf-installer/dashboard.html">📊 داشبورد</a>
</p>

> استقرار خودکار ۹ پنل VPN روی **Cloudflare Workers** — بدون سرور، از مرورگر یا ترمینال.

---

## ✨ ویژگی‌ها

- 🌐 وب‌اپ واکنش‌گرا + PWA + تم تیره/روشن
- 🛠️ ۹ پنل — ۵ لایه تشخیص هوشمند
- 🔐 دو حالت نصب: عادی / Obfuscated (رمزگذاری رشته‌ها، بدون eval — روی Workers واقعاً اجرا می‌شود)
- 🔑 رمز مدیریت تصادفی برای هر نصب (به‌جای `admin` ثابت)
- 🩺 چک سلامت بعد از نصب و تشخیص خطای 1101 + فعال‌سازی لاگ ورکر
- 📊 داشبورد مدیریت ورکرها
- ⚡ API نسخه ۱ + 🧪 ۱۸ تست + 🐳 Docker

## 📋 پنل‌ها

| # | پنل | شناسه | منبع | بایندینگ |
|---:|------|-------|------|---------|
| 1 | نهان | `nahan` | itsyebekhe/nahan | D1 `IOT_DB` |
| 2 | ادج‌تانل | `edge` | cmliu/edgetunnel | KV `KV` |
| 3 | سی‌اف‌نیو | `cfnew` | byjoey/cfnew | KV `C` |
| 4 | ایدی‌تانل | `edgtun` | 6Kmfi6HP/EDtunnel | — |
| 5 | فاکس‌کلاود | `fox` | code3-dev/foxcloud | — |
| 6 | وی‌تی‌پنل | `vtpanel` | bayueqi/ZQ-VTPanel | KV `JKPanel` |
| 7 | نواوا | `nova` | IRNova/NovaWorker | KV `KV` |
| 8 | آی‌ام‌سی‌اف | `amcf` | amclubs/am-cf-tunnel | KV `amclubs` |
| 9 | v2ray | `v2ray` | vfarid/v2ray-worker | KV `settings` |

حالت Obfuscated برای همه پنل‌ها در دسترس است؛ برای باندل‌های خیلی بزرگ (EdgeTunnel و Nova) به‌خاطر سقف CPU ورکر، نصب به‌صورت عادی انجام و در لاگ اعلام می‌شود.

---

## 🚀 شروع سریع

**۱. وب (پیشنهادی)**

[صفحه نصب](https://arshia8058.github.io/cf-installer/) → توکن `cfut_...` → انتخاب پنل → حالت نصب → نصب

**۲. ترمینال**

```bash
curl -fsSL https://raw.githubusercontent.com/arshia8058/cf-installer/main/install.sh | bash
```

<details>
<summary>📖 راهنمای کامل CLI — کلیک کنید</summary>

**روش ۱: یک‌خطی**

```bash
curl -fsSL https://raw.githubusercontent.com/arshia8058/cf-installer/main/install.sh | bash
```

**روش ۲: دانلود**

```bash
wget https://raw.githubusercontent.com/arshia8058/cf-installer/main/install.sh
chmod +x install.sh
./install.sh
```

جریان: توکن → انتخاب پنل ۱-۹ → حالت (۱ عادی / ۲ Obfuscated) → دیپلوی

| حالت | توضیح |
|------|-------|
| `1` عادی | بدون رمزنگاری |
| `2` Obfuscated | رمزگذاری رشته‌های کد و حذف کامنت‌ها در سرور |

خطاها با `Code / Category` نمایش داده می‌شوند (`AUTH_ERROR` → توکن را دوباره بسازید، `RATE_LIMIT_ERROR` → صبر کنید، `QUOTA_ERROR` → Worker حذف کنید).

</details>

---

## 🔑 توکن Cloudflare

| دسترسی | سطح |
|--------|-----|
| Account → Workers Scripts | Edit |
| Account → Workers KV Storage | Edit |
| Account → D1 | Edit |
| Account → Account Settings | Read |
| User → User Details | Read |

توکن فقط برای همان درخواست استفاده می‌شود و هیچ‌جا ذخیره نمی‌شود.

https://dash.cloudflare.com/profile/api-tokens

---

## 📦 ساختار فایل‌ها

| فایل | نقش |
|------|-----|
| `index.html` | فرانت‌اند |
| `dashboard.html` | داشبورد مدیریت |
| `worker-backend.js` | بک‌اند `/v1/*` |
| `install.sh` | CLI |
| `sw.js` + `manifest.json` | PWA |
| `docker-compose.yml` | لوکال |

---

## 🔌 API

| مسیر | توضیح |
|------|-------|
| `GET /health` | سلامت |
| `POST /v1/deploy` | استقرار |
| `POST /v1/list-workers` | لیست ورکرها |
| `POST /v1/delete-worker` | حذف |
| `POST /v1/get-subdomain` | ساب‌دامین |
| `POST /v1/panel-source` | دانلود کد پنل |
| `POST /v1/obfuscate` | Obfuscation کد |
| `POST /v1/cf` / `POST /v1/github` | پراکسی محدود |

> مسیرهای قدیمی با `308` به `/v1` ریدایرکت می‌شوند.

<details>
<summary>📖 جزئیات API و خطاها</summary>

هر خطا: `{ error, code, category }`

| Category | معنی |
|----------|------|
| `AUTH_ERROR` | توکن/دسترسی |
| `RATE_LIMIT_ERROR` | محدودیت نرخ |
| `QUOTA_ERROR` | سقف Worker |
| `VALIDATION_ERROR` | ورودی |
| `NOT_FOUND_ERROR` | یافت نشد |
| `SERVER_ERROR` / `NETWORK_ERROR` | سرور/شبکه |

</details>

<details>
<summary>🔒 Obfuscation پیشرفته</summary>

کامنت‌ها حذف و رشته‌های کد به فراخوانی دیکدر XOR تبدیل می‌شوند؛ ماژول خروجی معتبر و بدون `eval` است (نسخه قبلی با AES-GCM + eval روی Workers اجرا نمی‌شد). پیاده‌سازی در `worker-backend.js` است و فرانت‌اند از `POST /v1/obfuscate` استفاده می‌کند.

</details>

<details>
<summary>🐳 اجرای محلی & تست</summary>

```bash
# Docker
docker compose up --build  # :8080 frontend, :8787 API

# بدون Docker
npm install
npm run dev     # wrangler dev --local
npm test        # 18 tests
```

</details>

<details>
<summary>🚀 استقرار خودکار (CI)</summary>

- `.github/workflows/ci.yml` روی هر push و PR: `npm ci` → بررسی سینتکس → تست‌ها → dry-run دیپلوی بک‌اند.
- `.github/workflows/deploy.yml` فقط دستی (workflow_dispatch) بک‌اند را دیپلوی می‌کند.

Secrets برای دیپلوی دستی: `CF_API_TOKEN` / `CF_ACCOUNT_ID` در `Settings → Secrets → Actions`.

</details>

---

## 🐛 عیب‌یابی

| مشکل | راه‌حل |
|------|--------|
| دکمه‌ها نیست | `Ctrl+F5` — SW v10 |
| `AUTH_ERROR` | توکن را دوباره بسازید |
| `QUOTA_ERROR` | از داشبورد Worker حذف کنید |

## 🤝 مشارکت

- [CONTRIBUTING.md](./CONTRIBUTING.md) — راهنمای PR
- [SECURITY.md](./SECURITY.md) — گزارش خصوصی باگ امنیتی
- قالب باگ: `.github/ISSUE_TEMPLATE/bug_report.yml`

---

## 🆕 تغییرات

**v8.0.0** — حذف ربات تلگرام از پروژه، Obfuscation واقعی و قابل‌اجرا روی Workers، رمز مدیریت تصادفی، اصلاح منبع Nova/EDtunnel/Nahan و بایندینگ VTPanel، لایسنس MIT، CI واقعی، آپدیت wrangler 4 و vitest 5

**v7.0.0** — API v1, داشبورد, تست, Docker, خطای دسته‌بندی‌شده, PWA

**v6.0.2** — SW refresh

[تاریخچه کامل](../../commits/main)

---

## 📄 لایسنس

[MIT](./LICENSE) — [idvdjd8388](https://github.com/idvdjd8388) و مشارکت‌کنندگان

<p align="center"><sub>⚡️ PRها خوش‌آمدند!</sub></p>
