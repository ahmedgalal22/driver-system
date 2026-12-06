# دليل تثبيت وتشغيل المشروع على ويندوز للمبتدئين تمامًا — إصدار SQLite

> **هذا الدليل لمستخدمي ويندوز العاديين (بدون خبرة Git/Node).** سنشرح كل نقرة وكل أمر حرفيًا. انسخ الأوامر كما هي ولا تحذف أي ملف يدويًا إلا إذا طُلب منك ذلك صراحة.
>
> **الفرع الصحيح:** `arena/0651ab05-driver-system-sqlite`  
> **المستودع الرسمي:** https://github.com/ahmedgalal22/driver-system  
> **الالتزام المُتحقّق:** `2711b8a` — `fix(security): escape receipt datalist option values`  
> **الحالة:** تثبيت إنتاج SQLite على ويندوز (وليس تدريب اختبار معزول).

---

## قبل أن نبدأ — معلومات أساسية

### ما هو هذا المشروع؟
نظام "الكارتة / النظام المالي" — تطبيق ويب محلي لإدارة السائقين والمركبات والمكاتب والإيصالات والأرصدة. يعمل بخادم Node.js على جهازك ويحفظ البيانات في ملف SQLite `karta.db`. الواجهة بالعربية (`drievrsystem/index.html`) وتُفتح في المتصفح على `http://127.0.0.1:PORT` حيث `PORT` يُحسب تلقائيًا من مجلد البيانات.

### ما هو GitHub و ZIP؟
GitHub موقع يحفظ ملفات المشروع. ستُنزّل **نسخة ZIP** من الفرع الصحيح إلى حاسوبك. أي تغيير على جهازك لا يؤثر على GitHub إلا بعمل Push (لن نقوم به).

### ما هو Node.js و npm؟
- **Node.js 22.22.3** — يشغّل الخادم (`server/index.js`). الإصدار مثبت في `package.json` → `"engines": { "node": "22.22.3" }`.
- **npm** — يأتي مع Node.js ويُحمّل المكتبات (`express@4.21.2`, `cookie-parser@1.4.6`). لا تثبته منفصلًا.

### ما هو PowerShell؟
نافذة أوامر سوداء/زرقاء (بديل CMD). كل خطوات التثبيت والتشغيل تتم فيه.

### ما الفرق بين مجلد المشروع ومجلد البيانات؟
- **مجلد المشروع:** `D:\driversystem` — ملفات البرنامج التي تستبدلها عند التحديث (يحتوي `package.json`, `server/`, `drievrsystem/`).
- **مجلد البيانات:** `D:\Karta` — قاعدة البيانات الحقيقية `karta.db` وملفاتها (`karta.pid`, `karta.lock`, `karta.db-wal`...). **يبقى دائمًا** حتى عند تحديث المشروع.

> **القاعدة الذهبية:** التحديث يستبدل `D:\driversystem` فقط — **لا تلمس `D:\Karta` أبدًا.**

---

## أ) متطلبات النظام

### إلزامية
- **ويندوز:** 10 أو 11 (64-bit). ويندوز 7/8 غير مختبر. يحتاج كتابة على `D:\Karta` (قرص `D:` يجب أن يكون موجودًا).
- **Node.js:** `22.22.3` تحديدًا (مذكور في `package.json` engines, `engineStrict: false` لكن `node:sqlite` و `WAL` اختُبرت فقط على 22.22.3 — `docs/runtime.md`).
- **المتصفح:** Edge أو Chrome حديث.
- **الصلاحيات:** مستخدم عادي يكفي لإنشاء `D:\Karta` وكتابة `D:\driversystem`. لا يحتاج "Run as Administrator" إلا لإنشاء اختصارات سطح المكتب إذا كانت سياسة النظام تمنعها.
- **المساحة:** ~50 ميجابايت للمشروع + `node_modules` (~5 ميجابايت) + قاعدة البيانات (تنمو مع البيانات، عادة <100 ميجابايت).

### اختيارية / غير مطلوبة
- لا حاجة لـ Git على جهازك العادي (التنزيل ZIP يكفي).
- لا حاجة لـ `better-sqlite3`, `PHP`, `MySQL`, `XAMPP`, أو اتصال إنترنت بعد `npm ci` — التطبيق يعمل **Offline** على `127.0.0.1` فقط.

---

## ب) تنزيل المشروع وتجهيزه

> **المصدر:** الفرع `arena/0651ab05-driver-system-sqlite` على `ahmedgalal22/driver-system`.

1. افتح المتصفح وادخل:
   ```
   https://github.com/ahmedgalal22/driver-system
   ```
2. انقر زر **Code** الأخضر → قائمة الفروع (مكتوب `main`) → اكتب:
   ```
   arena/0651ab05-driver-system-sqlite
   ```
   اختره. تأكد أن العنوان ينتهي بـ `tree/arena/0651ab05-driver-system-sqlite`.
   > ⚠️ تنزيل `main` أو الفرع القديم `arena/0651ab05-driver-system` سيعطيك كودًا قديمًا (IndexedDB) غير صالح.

3. انقر **Code** → **Download ZIP** → انتظر (اسم الملف `driver-system-arena/0651ab05-driver-system-sqlite.zip`).

4. في **File Explorer** → `Downloads` → كليك يمين ZIP → **Extract All...** → اختر:
   ```
   D:\driversystem
   ```
   **مباشرة** `D:` ليس `C:`. إذا اقترح ويندوز `Downloads\driver-system-…` انقر **Browse** واختر `D:\` ثم أنشئ مجلد `driversystem`.

5. افتح `D:\driversystem` حتى ترى **مباشرة**:
   ```
   package.json
   package-lock.json
   server/
   drievrsystem/
   windows/
   docs/
   ```
   إذا لم ترَ `package.json`، أنت داخل مجلد فرعي زائد — ادخل أعمق أو انقل المحتويات إلى `D:\driversystem`.

> **لا تستخدم `git pull` على جهاز المستخدم العادي.** حدّث فقط بتنزيل ZIP جديد واستبدال ملفات المشروع (انظر فصل التحديث).

---

## ج) قاعدة البيانات والتخزين

**المكان الفعلي:** `server/config.js:resolveDataDir()` يحسم مجلد البيانات بهذا الترتيب:
1. `KARTA_DATA_DIR` إن وُجد (متغير بيئة)
2. وإلا `DATA_DIR` (متوافق قديم)
3. وإلا على ويندوز `D:\Karta` **افتراضيًا** — أبدًا `C:\Users\...\AppData`.

**الملفات الدائمة في `D:\Karta` (لا تحذفها):**
```
D:\Karta\karta.db                          — قاعدة SQLite ( STRICT 10 جداول, WAL )
D:\Karta\karta.db-wal, karta.db-shm        — ملفات WAL المؤقتة
D:\Karta\karta.pid, karta.lock             — قفل التشغيل (يملكه Node وحده)
D:\Karta\karta.db.restore-in-progress.json — علامة الاستعادة (عند الاستعادة فقط)
```

**الإنشاء التلقائي:** عند أول تشغيل `npm start` → `server/db.js:getDB()` يستدعي `ensureDataDir()` → `fs.mkdirSync(D:\Karta,{recursive:true})` → `PRAGMA journal_mode=WAL; foreign_keys=ON; busy_timeout=5000;` → إنشاء 10 جداول `STRICT`.

**أول تشغيل:** لا توجد كلمة مرور — صفحة `login.html` ستوجهك لإنشاء مسؤول (انظر أول تثبيت).

**إذا كان المجلد مفقود/مقفل:** الخادم يطبع بوضوح (`server/index.js:20`):
```
Karta data directory "D:\Karta" is unavailable — drive not found...
Set KARTA_DATA_DIR to an available drive. Example: $env:KARTA_DATA_DIR="E:\Karta"
```
ثم يخرج `1`. الحل: أنشئ القرص أو غيّر `KARTA_DATA_DIR`.

---

## د) التثبيت لأول مرة — خطوات متسلسلة

> **تحقق مسبق:** `D:\driversystem\package.json` موجود، `D:` موجود.

1. **افتح PowerShell في المشروع:** في File Explorer افتح `D:\driversystem` → انقر شريط العنوان → اكتب `powershell` → Enter. أو Shift+يمين → Open PowerShell here. تأكد:
   ```powershell
   Get-Location  # يجب: D:\driversystem
   Get-ChildItem # يجب: package.json, server, drievrsystem, windows
   ```

2. **ثبت Node.js 22.22.3** (إذا لم يكن مثبتًا):
   - `https://nodejs.org` → Windows Installer (.msi) x64 → اترك `C:\Program Files\nodejs\` → Finish → أغلق PowerShell وأعد فتحه.
   - تحقق:
     ```powershell
     node -v  # v22.22.3
     npm -v   # 10.x
     ```

3. **ثبت الاعتمادات (مرة واحدة):**
   ```powershell
   npm ci
   ```
   نجاح: `audited 70 packages in 400ms / found 0 vulnerabilities` ويُنشأ `node_modules`. أخطاء الشبكة `ECONNRESET/certificate` لا علاقة لها بـ `better-sqlite3` — المشروع لا يحتاجه (`docs/runtime.md`).

4. **أنشئ اختصارات سطح المكتب (اختياري لكن موصى):**
   - في File Explorer انقر مرتين `D:\driversystem\windows\Install-Shortcut.bat`
   - سيُنشئ على سطح المكتب: `نظام السائقين.lnk` (يشغّل `Start-Karta.vbs`) و `إيقاف نظام السائقين.lnk` (يشغّل `Stop-Karta.vbs`) — عبر PowerShell `WScript.Shell`.

5. **شغّل التطبيق لأول مرة:**
   - **الطريقة الموصى بها (ويندوز):** انقر مرتين `نظام السائقين` على سطح المكتب. سيعمل `windows/Start-Karta.vbs` مخفيًا (بدون نافذة سوداء).
   - **أو يدويًا:**
     ```powershell
     npm start
     # أو: node server/index.js  (يستمع على 127.0.0.1 فقط)
     ```

6. **اعرف عنوانك:** في `D:\Karta\karta-launcher.log` أو في نافذة PowerShell (إذا شغلت يدويًا) سترى:
   ```
   Karta server listening on http://127.0.0.1:3XXXX
   ```
   المنفذ `3XXXX` محسوب من `D:\Karta` عبر `fnv1a %10000 +33100` (`server/config.js:getPort`). **لا تخترعه.** على `D:\Karta` الافتراضي يكون عادة `~37799` لكن احسبه عبر `windows/get-port.mjs` أو من السجل.

7. **افتح المتصفح:** `http://127.0.0.1:PORT/` (مثال `http://127.0.0.1:37799/`). لا تضف `/api`.

8. **أنشئ المسؤول:** أول زيارة → `login.html` → سيُطلب `POST /api/auth/setup` (مرة واحدة، يتطلب `Origin: http://127.0.0.1:PORT`): أدخل كلمة مرور قوية → `201`. الثانية → `403 already_setup`. ثم `POST /api/auth/login` → كوكي `karta_sid` (`HttpOnly SameSite=Lax Max-Age=7d`, لا `Secure` محليًا) + `csrfToken` 43 حرف.

9. **تأكد:** `curl.exe http://127.0.0.1:PORT/api/health` → `{"ok":true,"db":"karta.db"}`. المتصفح يظهر "النظام المالي" بالعربية.

---

## هـ) التشغيل والإيقاف اليومي

**التشغيل العادي:**
- انقر `نظام السائقين` على سطح المكتب. `Start-Karta.vbs`:
  1. يحدد `D:\Karta` (أو `KARTA_DATA_DIR`) ويتحقق `IsSafeDataDir` (يرفض `& | < > ^ " ' % !` وغيرها).
  2. يقرأ `D:\Karta\karta.pid` ويتحقق عبر WMI `Win32_Process` (`ProcessId+$Pid` + `node.exe` + المسار الدقيق `D:\driversystem\server\index.js` + `ExecutablePath`) — إذا كان نفس النظام يعمل، يفتح المتصفح فقط ولا يبدأ جديدًا.
  3. وإلا يشغّل `node server/index.js` مخفيًا (WindowStyle 0) ويكتب `karta.pid`/`karta.lock` (Node يملك القفل وحده).

**كيف تعرف أنه يعمل:**
- المتصفح يفتح تلقائيًا على `http://127.0.0.1:PORT`.
- `D:\Karta\karta.pid` موجود ويحتوي رقم عملية صحيح (`1..4194303`).
- `curl.exe http://127.0.0.1:PORT/api/health` → `200`.

**الإيقاف الآمن:**
- انقر `إيقاف نظام السائقين` على سطح المكتب (`Stop-Karta.vbs` يتحقق WMI قبل `taskkill /PID … /F` ولا يقتل عملية غير مالكة).
- أو إذا شغلت يدويًا: `Ctrl+C` في نافذة PowerShell (الخادم يزيل `karta.pid`/`karta.lock` بعد التأكد من الملكية).

**إذا كان يعمل بالفعل:** `Start-Karta` يطبع "الخادم يعمل" ويفتح المتصفح — لا تشغّل ثانية بنفس `D:\Karta` (سترى `Port XXX already in use — No fallback`).

**القفل والاستعادة:** `D:\Karta\karta.lock` يُنشر ذريًا (`linkSync` + `fsync`) قبل الاستماع، مع ملف تنسيق `.karta.acquire.lock` برمز عشوائي لمنع سباق الاستعادة. عند التعطل، يبقى القفل — احذفه يدويًا فقط إذا `health` لا يستجيب وتحققت عبر `Get-CimInstance`.

---

## و) تحديث تثبيت موجود — هام جدًا

> **لا تحذف `D:\Karta` أبدًا عند التحديث.** التحديث يستبدل **ملفات المشروع فقط**.

1. **أوقف التطبيق أولًا:** انقر `إيقاف نظام السائقين` أو `Ctrl+C`. تأكد `netstat -ano | findstr :PORT` لا يظهر العملية.

2. **نزّل ZIP الجديد** من `https://github.com/ahmedgalal22/driver-system` فرع `arena/0651ab05-driver-system-sqlite` (كما في فصل ب).

3. **استبدل ملفات المشروع فقط:** فك ZIP إلى مجلد مؤقت (مثل `Downloads\driver-system-new`) ثم انسخ محتوياته **فوق** `D:\driversystem` (استبدال). **لا تنسخ `D:\Karta` ولا تنشئها كـ `D:\driversystem\Karta`.**

   التي تُستبدل:
   ```
   D:\driversystem\server\
   D:\driversystem\drievrsystem\
   D:\driversystem\windows\
   D:\driversystem\package.json / package-lock.json
   docs/ , WINDOWS_BEGINNER_SETUP_GUIDE_AR.md
   ```
   التي **تبقى كما هي** (لا تستبدلها يدويًا):
   ```
   D:\Karta\karta.db (وقاعدة البيانات)
   D:\Karta\karta.pid / karta.lock (سيُعاد إنشاؤهما)
   ```

4. **حدّث الاعتمادات إذا لزم:** في PowerShell داخل `D:\driversystem`:
   ```powershell
   npm ci
   ```
   فقط إذا تغيّر `package.json` (سيُعاد `node_modules`).

5. **شغّل:** انقر `نظام السائقين` أو `npm start` → تأكد من `Karta server listening on http://127.0.0.1:PORT`.

6. **تحقق:** افتح `http://127.0.0.1:PORT/` → سجل دخول بكلمة مرورك القديمة (لم تتغير) → البيانات (مكاتب/مركبات/إيصالات) كما هي.

> لا حاجة لنسخ احتياطي كإجراء روتيني، لكن **قبل التحديث الكبير** يمكنك تصدير نسخة من **Backup/Restore** داخل التطبيق (انظر الفصل التالي).

---

## ز) النسخ الاحتياطي والاستعادة

**إنشاء نسخة:** داخل التطبيق → **النسخ الاحتياطي** → **تصدير**. الخادم (`server/routes/backup.js POST /api/backup/export` يتطلب `Origin`+`CSRF`) ينشئ JSON:
```json
{
  "_meta": { "formatVersion":2, "entryFormat":"key-value-v1", "storeNames":[...10 stores...], "recordCounts":{...}, "tableHashes":{...SHA-256...} },
  "stores": { "adminCredentials":[...], "vehicles":[], ... }
}
```
يحفظه المتصفح كملف (عادة في `Downloads`). احتفظ به.

**الاستعادة:** **النسخ الاحتياطي** → **استعادة** → اختر ملف JSON → `POST /api/backup/restore` (يتطلب `Origin`+`CSRF`). الخادم يفحص:
- `formatVersion==2`, `entryFormat=="key-value-v1"`, `storeNames` كاملة (10), `recordCounts` تطابق الطول، كل عمود مسموح (`validateColumn` ضد `SCHEMA_COLUMNS`), `admin id=admin` واحد, `password_hash` بصيغة `scrypt$N=16384$r=8$p=5$…`, `tableHashes` مطابقة إن وجدت — وإلا `backup hash mismatch`.

**السلامة:** الاستعادة تكتب علامة `D:\Karta\karta.db.restore-in-progress.json` (`pending` + `preRestore` counts/hashes) ثم **معاملة واحدة** `BEGIN IMMEDIATE` داخل `karta.db`. أثناء `pending` كل مسارات الأعمال تُرجع `503 restore_in_progress` (`restoreGuard` يسمح فقط `/api/backup/*`, `/api/health`, `/api/auth/status/csrf`). عند النجاح تكتب `gone` ثم `unlink` وتعيد الخدمة؛ عند الفشل تتحقق من الأصل (`integrity_check=ok`, `foreign_key_check=0`, counts/hashes) وتكتب `verified_rollback` ثم تحذف العلامة (انظر `docs/recovery.md`). **لا يُعد بـ ROLLBACK بدون تحقق.**

**احتياطات:** قبل الاستعادة أوقف التعديلات، لا تقاطع بـ `Ctrl+C` حتى `200 {ok:true}` أو `503 verifiedRollback` أو `500` مع رسالة.

---

## ح) استكشاف الأخطاء — حالات حقيقية

| المشكلة | كيف تعرفها | الحل الآمن |
|---|---|---|
| **لا يبدأ** | لا سطر `listening`, `health` يفشل `Could not connect` | تحقق `node -v` `v22.22.3`, `Get-Location` يحوي `package.json`, `npm ci` تم، `D:` موجود |
| **المنفذ مشغول** | `Port XXX already in use — No fallback` | نسخة تعمل بنفس `D:\Karta`: `netstat -ano | findstr :PORT` → `taskkill /PID <PID> /F` أو غيّر `KARTA_DATA_DIR` |
| **يعمل بالفعل** | `Start-Karta` يفتح المتصفح فقط | طبيعي — استخدم المتصفح، لا تشغّل ثانية |
| **قاعدة مقفلة** | `EBUSY/EPERM` أو `karta.db-wal` مقفل | لا تفتح `karta.db` ببرنامج خارجي أثناء التشغيل؛ أوقف بـ `Ctrl+C`/`Stop-Karta` ثم أعد `npm start` (`db.js busy_timeout=5000 WAL`) |
| **اعتمادات ناقصة** | `node:internal/modules ... ERR_MODULE_NOT_FOUND express` | كنت خارج `D:\driversystem` أو لم تنفذ `npm ci` — عد للمسار الصحيح |
| **كلمة مرور خاطئة** | `401` login | تأكد من `setup` تم مرة واحدة؛ الجلسات تُحذف عند إعادة التشغيل (Map في الذاكرة 7أيام) — أعد `login` |
| **المشغل يرفض المسار** | `مسار البيانات غير آمن` مع رموز `&|<>^"'%!` | استخدم `D:\Karta` أو `E:\Karta` بسيط بدون رموز |
| **Backup مرفوض** | `backup hash mismatch`/`column invalid` | الملف تالف/من إصدار قديم — استخدم تصدير v2 الحديث |
| **Restore يبقى 503** | `restore_in_progress` بعد إعادة التشغيل | افحص `D:\Karta\karta.db.restore-in-progress.json` — لا تحذفه قبل التحقق (`docs/recovery.md`) → `sqlite3 … "PRAGMA integrity_check"` |

> **لا تحذف `D:\Karta\karta.db` أو `D:\Karta` كحل عام.**

---

## ط) الأمان وحماية البيانات

- أبق `D:\Karta` سليمًا — لا تشاركه عبر الشبكة، لا تفتح `karta.db` ببرامج أخرى أثناء التشغيل.
- احمِ `karta_sid` (كوكي `HttpOnly SameSite=Lax`) وكلمة مرور المسؤول (`scrypt N=16384 r=8 p=5` مشفرة في `adminCredentials`).
- لا تعرّض الخادم للإنترنت — هو `127.0.0.1` فقط (`server/index.js:337 exclusive:true`). الوصول الخارجي يحتاج وكيل عكسي آمن غير موثّق.
- تعامل مع ملفات النسخ بحذر (تحتوي كل البيانات) — احذفها بعد نقل آمن.
- أوقف التطبيق (`Stop-Karta`/`Ctrl+C`) قبل استبدال `D:\driversystem` — إغلاق المتصفح لا يكفي.

---

## ي) إزالة أو إعادة التثبيت

- **إزالة البرنامج:** حذف `D:\driversystem` (وفك اختصارات سطح المكتب) — **لا يحذف `D:\Karta`** تلقائيًا. بياناتك تبقى.
- **إعادة التثبيت:** أعد فك ZIP إلى `D:\driversystem` + `npm ci` → شغّل — سيقرأ `D:\Karta` القديم فورًا.
- **حذف البيانات نهائيًا (اختياري وخطير):** فقط إذا أردت البدء من صفر — أوقف الخادم ثم احذف **يدويًا** `D:\Karta` كاملًا (سيُعاد إنشاؤه فارغًا في التشغيل التالي). لا توجد واجهة داخل التطبيق لحذف كل البيانات.

---

## التحقق السريع بعد التثبيت

- [ ] نُزّل من `.../tree/arena/0651ab05-driver-system-sqlite` (ليس `main`)
- [ ] فك إلى `D:\driversystem` وترى `package.json`
- [ ] `node -v → v22.22.3`
- [ ] `npm ci → 0 vulnerabilities`
- [ ] `D:\Karta\karta.db` أُنشئ بعد أول `npm start` (وليس في `%APPDATA%`)
- [ ] `Karta server listening on http://127.0.0.1:PORT`
- [ ] `curl.exe http://127.0.0.1:PORT/api/health → {"ok":true,"db":"karta.db"}`
- [ ] المتصفح `http://127.0.0.1:PORT/` يظهر النظام المالي
- [ ] `Ctrl+C`/`إيقاف` يوقف، ويمكن إعادة التشغيل بنفس `D:\Karta`

> **مراجع:** `server/config.js` (المنفذ والمسار), `server/index.js` (التشغيل والقفل), `server/db.js` (WAL/FK), `windows/Start-Karta.vbs`, `windows/Stop-Karta.vbs`, `windows/Install-Shortcut.bat`, `docs/runtime.md`, `docs/recovery.md`.

> **رابط الدليل بعد الرفع:**  
> `https://github.com/ahmedgalal22/driver-system/blob/arena/0651ab05-driver-system-sqlite/WINDOWS_BEGINNER_SETUP_GUIDE_AR.md`
