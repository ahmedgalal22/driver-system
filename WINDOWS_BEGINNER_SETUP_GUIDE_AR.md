# دليل تثبيت وتشغيل المشروع على ويندوز للمبتدئين تمامًا

> **هذا الدليل مخصص لمن لم يستخدم GitHub أو Git أو Node.js أو PowerShell من قبل.**
> سنشرح كل نقرة وكل أمر حرفيًا. انسخ الأوامر كما هي ولا تحذف أي ملف يدويًا.
>
> **الفرع الصحيح:** `arena/0651ab05-driver-system`  
> **المستودع الرسمي:** https://github.com/ahmedgalal22/driver-system  
> **الالتزام (Commit) المُتحقّق:** `b97f495` — `fix: crash-safe restore, SQL quoting, authz...`  
> **هذا الدليل لا يثبت كل ميزة في ويندوز — إنه تدريب آمن لاختبار التشغيل الأول فقط.**

---

## قبل أن نبدأ — معلومات أساسية لك

### ما هو هذا المشروع؟
نظام "الكارتة / النظام المالي" — تطبيق ويب لإدارة السائقين والمركبات والمكاتب والإيصالات والرصيد، يعمل على جهازك المحلي مع خادم Node.js وقاعدة بيانات SQLite. الواجهة بالعربية (`drievrsystem/index.html`) وتُفتح في المتصفح على `http://127.0.0.1:XXXXX`.

### ما هو GitHub؟
موقع لتخزين ملفات المشروع على الإنترنت. ملفات هذا المشروع موجودة على GitHub في `ahmedgalal22/driver-system`. أنت سـ **تنزّل نسخة** إلى حاسوبك، ولن تغيّر شيئًا على GitHub.

### ما هو Node.js و npm؟
- **Node.js:** برنامج يشغّل لغة JavaScript خارج المتصفح — الخادم نفسه (`server/index.js`) يعمل به.
- **npm:** مدير حزم يأتي مع Node.js، وظيفته تنزيل المكتبات التي يعتمد عليها المشروع (`express`, `cookie-parser`). إصدار المشروع **مثبّت** في `package.json` → `"engines": { "node": "22.22.3" }` — سنثبت هذا الإصدار تحديدًا.

### ما هو PowerShell؟
نافذة سوداء/زرقاء تكتب فيها أوامر. بديل مطابق لـ CMD لكن أحدث. كل خطوات التثبيت والتشغيل تتم فيه.

### ما هو SQLite وكيف يستخدمه المشروع؟
قاعدة بيانات خفيفة محفوظة في ملف واحد `karta.db`. المشروع يستخدم `node:sqlite` المدمج في Node 22 (لا يحتاج تركيب منفصل). الملفات تُنشأ تلقائيًا عند أول تشغيل في مجلد البيانات `DATA_DIR`.

### ماذا ستنجز بهذا الدليل؟
ستنزّل المشروع من الفرع الصحيح، تثبت Node 22.22.3، تفتح PowerShell في المجلد الصحيح، تثبت الاعتماديات، وتشغّل الخادم على مجلد اختبار معزول `C:\Karta-Windows-Test` وتتأكد أن صفحة الصحة تستجيب في المتصفح. **لن نحذف أي بيانات قديمة** ولن نطلب منك إنشاء نسخة تالفة يدويًا.

### الفرق بين GitHub والحاسوب
- على GitHub: الملفات الأصلية + تاريخ التعديلات.
- على حاسوبك: نسخة محلية (مجلد مُستخرج من ZIP) تعمل بشكل مستقل. أي تغيير على حاسوبك لا يؤثر على GitHub إلا بعمل Push (لن نفعله إلا لهذا الدليل).

---

## المرحلة 1 — فهم ما ستنزله وما ستشغله

| الخطوة | ماذا يحدث | أين |
|---|---|---|
| تنزيل ZIP من GitHub | نسخ ملفات المشروع | على حاسوبك في `Downloads` |
| فك الضغط | إنشاء مجلد `driver-system` | `Downloads` أو مكان تختاره |
| `npm ci` | تنزيل المكتبات من `package.json` + `package-lock.json` | مجلد المشروع |
| `npm start` | تشغيل `node server/index.js`، إنشاء `karta.db` | `C:\Karta-Windows-Test` (معزول) |
| فتح المتصفح | عرض `http://127.0.0.1:XXXXX` | متصفحك |

---

## المرحلة 2 — تنزيل المشروع من GitHub (الطريقة الأساسية: ZIP)

> لا تستخدم بحث Google العشوائي — استخدم الرابط الرسمي.

### الخطوات

1. افتح المتصفح (Edge/Chrome) وادخل:
   ```
   https://github.com/ahmedgalal22/driver-system
   ```
2. فوق قائمة الملفات، انقر على زر **Code** الأخضر → ستظهر نافذة صغيرة.
3. **تغيير الفرع:** انقر على قائمة الفروع (مكتوب عليها `main` افتراضيًا) → اكتب في البحث:
   ```
   arena/0651ab05-driver-system
   ```
   → اختره. تأكد أن عنوان الصفحة انتهى بـ `tree/arena/0651ab05-driver-system` أو أنك ترى نفس اسم الفرع بجوار زر `Code`.

   > ⚠️ خطأ شائع: تنزيل `main` بدل هذا الفرع — التطبيق لن يحتوي على الإصلاحات.

4. بعد اختيار الفرع الصحيح، انقر **Code** مرة أخرى → **Download ZIP**.
5. انتظر اكتمال التنزيل (أسفل المتصفح أو `Ctrl+J` لترى التنزيلات). اسم الملف سيكون مثل:
   ```
   driver-system-arena-0651ab05-driver-system.zip
   ```
6. افتح **File Explorer** → `Downloads` → انقر بزر يمين على ZIP → **Extract All...** (فك الضغط بأداة ويندوز المدمجة).
7. اختر مكانًا سهل التذكر، مثل:
   ```
   C:\Users\<اسمك>\Desktop\driver-system
   ```
   أو دعه في `Downloads` ثم انقله لاحقًا. اضغط **Extract**.
8. افتح المجلد المستخرج — قد تجد داخله مجلدًا فرعيًا بنفس الاسم. **افتح حتى تصل للمجلد الذي يحتوي على `package.json` مباشرة.**
9. **تحقق:** داخل المجلد الصحيح يجب أن ترى:
   ```
   package.json
   package-lock.json (30000 بايت تقريبًا)
   server/
   drievrsystem/
   docs/
   .gitignore
   ```
   إذا لم ترَ `package.json`، فأنت داخل مجلد خاطئ — ادخل مجلدًا أعمق.

### طريقة اختيارية: Git Clone (لمن يعرف Git)

إذا لديك Git مثبت، كمبتدئ يمكنك تجاوزها، لكن للعلم:
```powershell
git clone --branch arena/0651ab05-driver-system https://github.com/ahmedgalal22/driver-system.git
cd driver-system
```
النتيجة نفسها — مجلد يحتوي `package.json`.

> رابط مباشر للفرع (للتحقق فقط، لا تنسخه يدويًا من هنا بل عبر GitHub):
> `https://github.com/ahmedgalal22/driver-system/tree/arena/0651ab05-driver-system`

---

## المرحلة 3 — تثبيت Node.js

> المشروع يتطلب **Node.js 22.22.3** تحديدًا (`package.json` → `"engines"`). لا تثبت 16/18/20/21.

### أين التحميل؟
الموقع الرسمي فقط: https://nodejs.org

1. ادخل `https://nodejs.org` → انقر **Prebuilt Installer** أو **Download**.
2. اختر **Windows Installer (.msi)** → **x64** (معظم الأجهزة الحديثة 64-bit). إذا جهازك 32-bit (نادر)، اختر x86.
3. لا تختار "Source Code".

### شاشات التثبيت

- **Welcome:** Next.
- **License:** I accept → Next.
- **Destination:** اتركه `C:\Program Files\nodejs\` → Next.
- **Custom Setup:** اترك كل شيء محددًا → Next.
- **Tools for Native Modules:** **لا تحدد** تثبيت أدوات إضافية (المشروع لا يحتاج `better-sqlite3` — موضح في `docs/runtime.md`).
- **Install** → انتظر → **Finish.**

### ماذا تعني PATH و npm؟
- **PATH:** متغير يخبر ويندوز أين يجد `node` و `npm` عند كتابتها في PowerShell. المثبت يضيفه تلقائيًا.
- **npm:** يأتي مع Node.js — لا تثبته منفصلًا.

### هل تحتاج إعادة تشغيل؟
أغلق أي نافذة PowerShell مفتوحة وافتح واحدة جديدة. إعادة تشغيل ويندوز ليست ضرورية إلا إذا ظهر خطأ `not recognized` بعد الإغلاق/الفتح.

### التحقق

افتح **PowerShell جديد**:
```powershell
node -v
# المتوقع: v22.22.3
npm -v
# المتوقع: 10.x.x (أي 10 يُقبل)
```
**إذا ظهر `is not recognized`:**
1. أغلق PowerShell وأعد فتحه.
2. تحقق أن المسار مضاف:
   ```powershell
   $env:Path -split ";" | Where-Object { $_ -like "*nodejs*" }
   ```
   يجب أن ترى `C:\Program Files\nodejs\`.
3. إذا لم يظهر، أعد تثبيت Node.js مع خيار **Add to PATH** محددًا.

### ماذا إذا كان الإصدار خطأ؟
```powershell
nvm install 22.22.3   # إذا تستخدم nvm-windows
nvm use 22.22.3
```
أو احذف الإصدار القديم من `Add/Remove Programs` وثبت 22.22.3.

---

## المرحلة 4 — فتح PowerShell في مجلد المشروع الصحيح

> الهدف: أن تكون داخل المجلد الذي يحتوي `package.json` مباشرة.

### 3 طرق سهلة (اختر واحدة)

**طريقة A — عبر شريط العنوان (الأسهل):**
1. افتح المجلد المستخرج في File Explorer حتى ترى `package.json`.
2. انقر في شريط العنوان العلوي (حيث مكتوب `C:\...`) → اكتب:
   ```
   powershell
   ```
   → Enter. ستُفتح PowerShell مباشرة في هذا المجلد.

**طريقة B — زر يمين:**
1. داخل المجلد، Shift+زر يمين على مساحة فارغة → **Open PowerShell window here**.

**طريقة C — يدويًا:**
1. افتح PowerShell من Start → ثم:
   ```powershell
   cd "C:\Users\YourName\Desktop\driver-system"
   # استبدل المسار بمسارك الحقيقي المحتوي على package.json
   ```

### التحقق

```powershell
Get-Location
# يجب أن يطبع مسارك الصحيح، مثل: C:\Users\Ahmed\Desktop\driver-system

Get-ChildItem
# يجب أن ترى: package.json, package-lock.json, server, drievrsystem
```

**إذا كنت في المكان الخطأ:**
```powershell
# مثال واقعي للتصحيح:
cd ..                     # اطلع مستوى
Get-ChildItem            # راجع الملفات
cd .\driver-system-arena-0651ab05-driver-system
Get-ChildItem
```

> ⚠️ لا تكتب مسارات وهمية مثل `C:\path\to\...` — استبدلها بمسارك الفعلي.

---

## المرحلة 5 — تثبيت اعتماديات المشروع

### ما هي الاعتماديات؟
مكتبات جاهزة (`express@4.21.2`, `cookie-parser@1.4.6` في `package.json` → `dependencies`) يحتاجها الخادم. بدونها لا يعمل.

### لماذا `npm ci` وليس `npm install`؟
- `npm ci` يقرأ `package-lock.json` حرفيًا (1828 سطر حقيقي عند `b97f495`) ويضمن نفس الإصدارات التي اختُبرت.
- يجب تشغيله من **جذر المشروع** (حيث `package.json`).

### الأمر الدقيق

في نفس PowerShell (داخل مجلد المشروع):
```powershell
npm ci
```

**ما تراه عند النجاح:**
```
audited 70 packages in 400ms
18 packages are looking for funding
  run `npm fund` for details
found 0 vulnerabilities
```
سيُنشأ مجلد `node_modules`.

**كيف تعرف أنه انتهى؟** ظهور موجه الأوامر الجديد `PS C:\...>` بدون أخطاء حمراء.

### ماذا إذا فشل؟

| الرسالة | المعنى | الحل الآمن |
|---|---|---|
| `node: command not found` / `not recognized` | Node غير مثبت أو PATH مفقود | أعد المرحلة 3، أغلق PowerShell |
| `Wrong Node version` | إصدار غير 22.22.3 | ثبت 22.22.3 |
| `network error` / `ECONNRESET` / `certificate` | إنترنت ضعيف أو بروكسي | تحقق من الإنترنت، أغلق VPN، أعد `npm ci`، لا تغير ملفات المشروع |
| `EACCES` / `EPERM` | لا صلاحية كتابة | لا تشغل كمسؤول إلا إذا لزم، تحقق أن المجلد ليس للقراءة فقط (خصائص المجلد) |

> لا تحذف `package-lock.json` ولا تعدل `package.json` كحل سريع.

---

## المرحلة 6 — التشغيل الأول الآمن على ويندوز

> سنستخدم مجلد اختبار معزول **لا يمس بياناتك القديمة أبدًا**.

### فهم `DATA_DIR`

- `server/config.js`:
  ```js
  DATA_DIR = process.env.DATA_DIR ? path.resolve(...) : path.resolve(APPDATA || HOME, 'Karta')
  ```
- افتراضيًا على ويندوز: `%APPDATA%\Karta` → `C:\Users\<you>\AppData\Roaming\Karta`
- فيها: `karta.db` (قاعدة البيانات)، `karta.db-wal`/`-shm` (ملفات WAL)، `karta.db.restore-in-progress.json` (علامة الاستعادة).
- SQLite يُنشئها تلقائيًا عند أول `getDB()` (`PRAGMA journal_mode=WAL; foreign_keys=ON; busy_timeout=5000`).

**لن نحذف `%APPDATA%\Karta`.** سننشئ مجلد اختبار:

### إنشاء مجلد الاختبار

في PowerShell:
```powershell
mkdir C:\Karta-Windows-Test -Force
```

### ضبط متغير البيئة

في **نفس نافذة PowerShell** التي ستشغل الخادم:
```powershell
$env:DATA_DIR = "C:\Karta-Windows-Test"
$env:PORT = ""   # اتركه فارغًا ليتحدد تلقائيًا (Port = 33100 + fnv1a(DATA_DIR)%10000)
# تحقق:
echo $env:DATA_DIR
# يجب أن يطبع: C:\Karta-Windows-Test
```

> ملاحظة: `$env:DATA_DIR` يبقى فقط لهذه الجلسة. إذا فتحت PowerShell جديدة، أعد الأمر.

### أمر التشغيل المحقق (من `package.json`)

```powershell
npm start
# مطابق لـ: npm run dev  أو  node server/index.js
```

**لا تخترع أوامر مثل `ng serve` أو `npm run serve`.**

### ما تتوقع رؤيته

```
(node:xxxx) ExperimentalWarning: SQLite is an experimental feature and might change at any time
Karta server listening on http://127.0.0.1:XXXXX
DATA_DIR=C:\Karta-Windows-Test
```
- `ExperimentalWarning` طبيعي — `node:sqlite` تجريبي منذ 22.5.0 (`docs/runtime.md`) ومستقر للاستخدام.
- السطر الثاني هو **عنوانك الفعلي**. انسخه — كل شيء يعتمد عليه. المنفذ `XXXXX` يُحسب من `C:\Karta-Windows-Test` (عادة بين `33100-43100`، مثل `37799` في الاختبار). **لا تخترع رقم منفذ.**
- `DATA_DIR` يجب أن يكون `C:\Karta-Windows-Test` — إذا ظهر `%APPDATA%`، فالمتغير لم يُضبط قبل التشغيل.

### كيف تتجنب استخدام بيانات قديمة؟

راجع السطر `DATA_DIR=`. إذا ظل `C:\Karta-Windows-Test`، فأنت معزول. إبقاء الخادم يعمل يمنع قفل الملفات — لا تفتح نسختين بنفس `DATA_DIR` (سترى `Port already in use ... No fallback` من `server/index.js:20`).

**اترك هذه النافذة مفتوحة** — إغلاقها يوقف الخادم.

---

## المرحلة 7 — التأكد أن الخادم يعمل

**لماذا نافذتان؟** نافذة تشغيل الخادم لا تستجيب لأوامر أثناء التشغيل؛ نحتاج نافذة ثانية للاختبار.

1. افتح PowerShell **ثانية** (Start → PowerShell) — لا تغلق الأولى.
2. جرب نقطة الصحة المحققة (`server/app.js:27` — مسموحة حتى أثناء الاستعادة):

```powershell
curl.exe http://127.0.0.1:XXXXX/api/health
```
- استبدل `XXXXX` بالرقم من سطر `Karta server listening ...`
- **استخدم `curl.exe`** وليس `curl` (الذي هو alias لـ `Invoke-WebRequest` ويعطي HTML).

**المتوقع:**
```json
{"ok":true,"db":"karta.db"}
```

**بديل PowerShell الأصلي:**
```powershell
Invoke-RestMethod http://127.0.0.1:XXXXX/api/health | ConvertTo-Json
```

**أخطاء شائعة:**
- `Could not connect` → الخادم لم يبدأ أو المنفذ خطأ. تحقق من سطر `listening` وراجع `netstat -ano | findstr :XXXXX`.
- `{"ok":false}` → قاعدة البيانات لم تُفتح؛ راجع `C:\Karta-Windows-Test` صلاحيات الكتابة.
- استخدام `localhost` بدل `127.0.0.1` — المشروع يستمع على `127.0.0.1` حصريًا (`server/index.js:14`).

إذا نجحت `health`، الخادم يعمل على ويندوز بشكل صحيح.

---

## المرحلة 8 — فتح التطبيق في المتصفح

1. في المتصفح، افتح نفس العنوان:
   ```
   http://127.0.0.1:XXXXX/
   ```
   (لا تضف `/api` — ذلك للواجهة البرمجية فقط).

2. **أول مرة:** سترى `drievrsystem/index.html` بالعربية (عنوان "النظام المالي")، وربما صفحة تسجيل دخول (`login.html`) إذا لم يكن هناك مسؤول.

3. **المصادقة المحققة** (`server/routes/auth.js` + `server/auth/store.js`):
   - `POST /api/auth/setup` (مرة واحدة فقط، يتطلب `Origin`): إنشاء كلمة مرور أولى → `201 {ok:true}`، الثانية → `403 already_setup`.
   - `POST /api/auth/login` (يتطلب `Origin`): إرسال كلمة المرور → `200 {authenticated:true, csrfToken:"43-char"}` + كوكي `karta_sid` (`HttpOnly; SameSite=Lax; Max-Age=604800`، لا `Secure`، تُخزن في Map بالذاكرة لمدة 7 أيام).
   - كل عملية تغيير (`POST/PUT/DELETE` على offices/vehicles/drivers/receipts/backup) تتطلب `Origin: http://127.0.0.1:XXXXX` + `X-CSRF-Token: <43-char>` (`server/middleware/origin.js`, `csrf.js`). إذا نسيت الهيدر سترى `403 origin` أو `csrf`.
   - لا توجد كلمة مرور افتراضية مُتحققّة — أنشئها أنت في `setup`. لا تخمن `admin123`.

4. **فحوص آمنة الآن:**
   - إنشاء مسؤول و تسجيل دخول/خروج.
   - النظر إلى الصفحات — لا تختبر استعادة نسخة الآن.

**إذا ظهر خطأ في المتصفح:** افحص Network (F12) → `health` يجب أن يكون `200`. إذا كان الخادم يعمل، أعد تحميل `http://127.0.0.1:XXXXX/` بدون كاش (`Ctrl+F5`).

---

## المرحلة 9 — إيقاف الخادم بأمان

- **الإيقاف:** في نافذة التشغيل (الأولى)، اضغط `Ctrl+C`.
- **التأكد:** ستظهر رسالة توقف وسيعود الموجه `PS>`. `netstat` لن يظهر المنفذ.
- إغلاق المتصفح **لا يوقف** الخادم — يجب `Ctrl+C`.
- لإعادة التشغيل لاحقًا:
  ```powershell
  cd C:\path\to\driver-system
  $env:DATA_DIR = "C:\Karta-Windows-Test"
  npm start
  ```
- **لا تقاطع الاستعادة:** إذا كنت تستعيد نسخة، لا تضغط `Ctrl+C` حتى تظهر `200 {ok:true}` أو `500 verifiedRollback`.

---

## المرحلة 10 — استكشاف الأخطاء (حالات حقيقية)

### 1. `node` is not recognized
**تعرفه:** PowerShell يطبع `The term 'node' is not recognized`.
**المعنى:** Node غير مثبت أو PATH مفقود.
**الحل:** أغلق PowerShell، ثبت من `nodejs.org` مع `Add to PATH` محددًا، أعد فتح PowerShell، جرّب `node -v`.
**إذا فشل:** `where.exe node` يجب أن يشير لـ `C:\Program Files\nodejs\node.exe`.

### 2. `npm` is not recognized
نفس الحل — يأتي مع Node.

### 3. إصدار Node خاطئ (مثلاً `v20.x` أو `v18.x`)
**تعرفه:** `node -v` لا يطبع `v22.22.3`.
**الحل:** ثبت 22.22.3 أو `nvm use 22.22.3`. `engineStrict=false` لن يمنع التشغيل لكن WAL/FK اختُبرت فقط على 22.22.3 (`docs/runtime.md`).

### 4. `npm ci` fails
**تعرفه:** `npm ERR!` أحمر.
**الحل:** تأكد أنك في مجلد `package.json` (`Get-ChildItem` يظهره)، تحقق من الإنترنت، أعد المحاولة. لا تغير `package.json`.

### 5. Certificate / Network Errors (`unable to verify first certificate`, `ECONNRESET`)
**تعرفه:** أثناء `npm ci` أو محاولة تثبيت `better-sqlite3` القديم.
**الحل:** المشروع **لا يحتاج** `better-sqlite3` — `node:sqlite` مدمج. لا تحاول تثبيته يدويًا (موضح في `docs/runtime.md` فشل `FetchError nodejs.org/.../node-v22.22.3-headers.tar.gz`). فقط `npm ci`.

### 6. PowerShell في مجلد خاطئ
**تعرفه:** `npm ci` يقول `could not read package.json`.
**الحل:** `Get-Location` → تصحيح `cd "C:\...\driver-system"` حيث `package.json` موجود.

### 7. `package.json` cannot be found
نفس أعلاه — تأكد من فك ZIP حتى عمق صحيح.

### 8. Port already in use (`EADDRINUSE`)
**تعرفه:** `Port XXXX already in use — another Karta instance ... No fallback.`
**الحل:** نسخة أخرى تعمل بنفس `DATA_DIR` (نفس المنفذ). `netstat -ano | findstr :XXXXX` → `taskkill /PID <PID> /F`، أو اختبر بمنفذ جديد:
```powershell
$env:DATA_DIR = "C:\Karta-Windows-Test-2"
npm start
```
أو ` $env:PORT=43111; npm start` (مؤكد في `server/config.js:16`).

### 9. Server starts but browser cannot connect
**تعرفه:** `health` يفشل `Could not connect`.
**الحل:** تأكد من نسخ المنفذ من `Karta server listening ...`، استخدم `curl.exe` وليس alias، تحقق من جدار حماية ويندوز للسماح لـ Node على `127.0.0.1`.

### 10. Health endpoint fails (`500`)
**تعرفه:** `{"ok":false}`.
**الحل:** قاعدة البيانات لم تُفتح — تحقق من `dir C:\Karta-Windows-Test` قابل للكتابة؛ `icacls` يجب أن يسمح للمستخدم.

### 11. SQLite cannot be opened / WAL files locked
**تعرفه:** `EBUSY`/`EPERM` عند بداية التشغيل، `karta.db-wal` يبقى مقفل.
**الحل:** `server/db.js` يستخدم `busy_timeout=5000` و `WAL`. لا تفتح `karta.db` ببرنامج خارجي أثناء تشغيل الخادم. أوقف الخادم بـ `Ctrl+C` ثم `dir` — `closeDB()` يحرر القفل متزامنًا على ويندوز (`server/utils/sqliteCompat.js` يعالج إعادة المحاولة 6 مرات). لا تحذف WAL يدويًا.

### 12. Authentication error (`401 auth` / `403 origin/csrf`)
**تعرفه:** `{"code":"auth"}` بعد محاولة إنشاء مكتب.
**الحل:** سجل دخولك — عمليات `POST /api/offices`, `vehicles`, `owners`, `drivers`, `receipts`, `backup` تحتاج كوكي `karta_sid` + هيدر `Origin: http://127.0.0.1:XXXXX` + `X-CSRF-Token: <43-char>` (`server/middleware/*`). أعد تسجيل الدخول؛ الجلسات تُحذف عند إعادة التشغيل (Map في الذاكرة).

> لا تحذف `karta.db` أو `%APPDATA%\Karta` كحل عام لمشكلة مصادقة.

---

## المرحلة 11 — بيئة اختبار آمنة وحماية البيانات

- هذا الدليل **اختبار دخان** أولي معزول، ليس ترحيل إنتاج.
- نستخدم `C:\Karta-Windows-Test` مع ` $env:DATA_DIR = "C:\Karta-Windows-Test"` — كل قاعدة بيانات وعلامة استعادة معزولة. تحقق قبل التشغيل:
  ```powershell
  echo $env:DATA_DIR
  ```
  يجب أن يطبع `C:\Karta-Windows-Test`. إذا كان فارغًا، سيستخدم `%APPDATA%\Karta` الافتراضي.
- **لا تحذف أبدًا `C:\Users\<you>\AppData\Roaming\Karta` أو أي `karta.db` موجود.** لا تحذف `karta.db-wal`/`-shm` منفصلين.
- لا تستبدل أو تعيد ضبط قاعدة بيانات حالية كإجراء استكشاف عادي.
- تجنب أثناء الاختبار الأول: تشغيل نسختين بنفس `DATA_DIR`، إيقاف قسري أثناء استعادة، أو بناء نسخة تالفة يدويًا (الاختبارات الآمنة تأتي في مرحلة 2 المنفصلة).
- هذا الدليل لا يثبت كل ميزة ويندوز — فقط أن التثبيت والتشغيل والصحة تعمل على ويندوز.

---

## المرحلة 12 — قائمة التحقق النهائية

- [ ] تم التنزيل من https://github.com/ahmedgalal22/driver-system فرع `arena/0651ab05-driver-system`
- [ ] تم فك ZIP ورؤية `package.json` في جذر المشروع
- [ ] `node -v` → `v22.22.3` و `npm -v` تعمل
- [ ] `npm ci` نجح (0 vulnerabilities)
- [ ] `mkdir C:\Karta-Windows-Test` موجود
- [ ] `$env:DATA_DIR = "C:\Karta-Windows-Test"` قبل `npm start`
- [ ] الخادم يطبع `Karta server listening on http://127.0.0.1:XXXXX` و `DATA_DIR=C:\Karta-Windows-Test`
- [ ] `curl.exe http://127.0.0.1:XXXXX/api/health` → `{"ok":true,"db":"karta.db"}`
- [ ] المتصفح يفتح `http://127.0.0.1:XXXXX/` ويظهر النظام المالي
- [ ] `C:\Karta-Windows-Test\karta.db` موجود و `%APPDATA%\Karta` لم يتغير
- [ ] `Ctrl+C` يوقف الخادم ويمكن إعادة `npm start` مع نفس `DATA_DIR`

إذا اجتزت كلها، أرسل نتائج المرحلة 1 وسنرسل المرحلة 2 (setup/login، السائقون/المركبات/المكاتب، إيصال مع عمود `"add"`، رصيد، تصدير/استعادة آمنة، إعادة تشغيل مع فحص `docs/recovery.md` `karta.db.restore-in-progress.json`).

> **رابط الدليل بعد الرفع:**  
> `https://github.com/ahmedgalal22/driver-system/blob/arena/0651ab05-driver-system/WINDOWS_BEGINNER_SETUP_GUIDE_AR.md`

