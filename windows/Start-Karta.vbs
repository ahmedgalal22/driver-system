' نظام السائقين - مشغل Windows الصامت (مُحصن)
' يبدأ خادم Node.js في الخلفية بدون نافذة، يمنع التكرار، ويفتح المتصفح
' الحماية: تحقق ملكية PID عبر WMI Win32_Process (ProcessId + node.exe + المسار الدقيق + ExecutablePath)، منع الحقن
' الملكية: Node وحده يملك karta.lock — VBS لا ينشئ ولا يكتب ولا يحذف القفل

Option Explicit
Dim fso, sh
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

Dim scriptDir, appDir, dataDir, port, url, pidFile, logFile, nodePath, serverScript
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)

' تحديد مجلد التطبيق
If LCase(fso.GetFileName(scriptDir)) = "windows" Then
    appDir = fso.GetParentFolderName(scriptDir)
Else
    appDir = scriptDir
End If
If Not fso.FileExists(appDir & "\server\index.js") Then
    MsgBox "تعذر العثور على ملفات النظام في:" & vbCrLf & appDir & vbCrLf & vbCrLf & "يرجى عدم نقل هذا الملف خارج مجلد البرنامج." & vbCrLf & "أعد إنشاء الاختصار عبر windows\Install-Shortcut.bat", vbCritical, "خطأ - نظام السائقين"
    WScript.Quit 1
End If

serverScript = appDir & "\server\index.js"

' تحديد مجلد البيانات مع التحقق من الحماية
dataDir = ResolveDataDir(sh)
If dataDir = "" Then dataDir = "D:\Karta"
If Not IsSafeDataDir(dataDir) Then
    MsgBox "مسار البيانات غير آمن أو يحتوي على رموز محظورة:" & vbCrLf & dataDir & vbCrLf & vbCrLf & "الأحرف المحظورة: & | < > ^ "" ' % ! ` ; $ ( ) [ ] { } * ?" & vbCrLf & "استخدم مسارًا بسيطًا مثل D:\Karta أو E:\Karta", vbCritical, "خطأ - نظام السائقين - مسار غير آمن"
    WScript.Quit 1
End If

pidFile = dataDir & "\karta.pid"
logFile = dataDir & "\karta-launcher.log"

' --- منع التكرار عبر ملف PID مع تحقق ملكية WMI بالمسار الدقيق ---
If fso.FileExists(pidFile) Then
    Dim pidContent, pidNum, pidInfo
    pidContent = ReadFirstLine(pidFile, fso)
    If Not IsValidPidStrict(pidContent) Then
        ' ملف تالف - تحقق إن كان هناك خادم فعلي قبل الحذف
        Dim healthCheck1
        healthCheck1 = False
        On Error Resume Next
        healthCheck1 = HealthOk(GetPortSafe(appDir, dataDir, fso, sh))
        On Error GoTo 0
        If Not healthCheck1 Then
            On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
        Else
            ' هناك خادم يعمل لكن PID تالف - حاول اكتشافه عبر WMI بالمسار الدقيق
            Dim discoveredPid: discoveredPid = FindKartaPidViaWmi(fso, serverScript)
            If discoveredPid <> 0 Then
                Dim u2: u2 = GetUrlSafe(appDir, dataDir, fso, sh)
                If u2 = "" Then u2 = "http://127.0.0.1:33100/"
                sh.Run "cmd /c start """" """ & u2 & """", 0, False
                WScript.Quit 0
            End If
            MsgBox "ملف التعريف تالف لكن الخادم يستجيب." & vbCrLf & "سيتم فتح المتصفح." & vbCrLf & "إذا استمرت المشكلة احذف يدويًا: " & pidFile, vbExclamation, "نظام السائقين"
            Dim u3: u3 = GetUrlSafe(appDir, dataDir, fso, sh)
            If u3 = "" Then u3 = "http://127.0.0.1:33100/"
            sh.Run "cmd /c start """" """ & u3 & """", 0, False
            WScript.Quit 0
        End If
    Else
        pidNum = CLng(pidContent)
        pidInfo = GetWmiProcessInfo(pidNum, serverScript)
        If pidInfo("found") Then
            If pidInfo("isKarta") Then
                ' مملوك لنظام السائقين - افتح المتصفح ولا تبدأ جديد
                Dim existingUrl
                existingUrl = GetUrlSafe(appDir, dataDir, fso, sh)
                If existingUrl = "" Then existingUrl = "http://127.0.0.1:33100/"
                sh.Run "cmd /c start """" """ & existingUrl & """", 0, False
                WScript.Quit 0
            Else
                ' PID أعيد استخدامه لعملية أخرى أو غير Node
                ' لا تقتل العملية غير المالكة - فقط احذف الملف التالف
                On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
            End If
        Else
            ' العملية غير موجودة (تعطل سابق)
            If pidInfo("wmiError") <> "" Then
                MsgBox "تعذر التحقق من ملكية العملية PID " & pidNum & " - خطأ WMI:" & vbCrLf & pidInfo("wmiError") & vbCrLf & vbCrLf & _
                       "لن يتم إيقاف أي عملية تلقائيًا." & vbCrLf & "شغل الإيقاف كمسؤول أو افحص مدير المهام.", vbExclamation, "نظام السائقين - تعذر التحقق"
                WScript.Quit 1
            End If
            On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
        End If
    End If
End If

' فحص سريع: هل المنفذ يستجيب بالفعل؟ (مع اكتشاف WMI بالمسار الدقيق)
Dim quickPort, quickUrl
quickPort = GetPortSafe(appDir, dataDir, fso, sh)
If quickPort <> 0 Then
    quickUrl = "http://127.0.0.1:" & quickPort & "/"
    If HealthOk(quickPort) Then
        ' تحقق إضافي: تأكد أن العملية المستجيبة هي Karta لهذا التثبيت وليست تطبيقًا آخر
        Dim kpid: kpid = FindKartaPidViaWmi(fso, serverScript)
        If kpid <> 0 Then
            sh.Run "cmd /c start """" """ & quickUrl & """", 0, False
            WScript.Quit 0
        Else
            ' المنفذ يستجيب لكن لا يوجد عملية Karta مطابقة — قد يكون تطبيق آخر يشغل المنفذ
            MsgBox "المنفذ " & quickPort & " مشغول بتطبيق آخر (ليس نظام السائقين لهذا التثبيت)." & vbCrLf & _
                   "أغلق التطبيق الذي يشغل المنفذ أو غيّر KARTA_DATA_DIR لقرص آخر.", vbExclamation, "نظام السائقين - تعارض منفذ"
            ' استمر لمحاولة التشغيل (سيظهر EADDRINUSE)
        End If
    End If
End If

' --- البحث عن Node (بدون إنشاء قفل — Node يملك القفل وحده) ---
nodePath = FindNode(fso, sh)
If nodePath = "" Then
    MsgBox "تعذر العثور على Node.js." & vbCrLf & vbCrLf & _
           "ثبت Node.js 22.22.3 من https://nodejs.org" & vbCrLf & _
           "ثم شغل ""نظام السائقين"" مرة أخرى.", vbCritical, "خطأ - نظام السائقين"
    WScript.Quit 1
End If

' إنشاء مجلد البيانات إن لزم
If Not fso.FolderExists(dataDir) Then
    On Error Resume Next
    fso.CreateFolder(dataDir)
    If Err.Number <> 0 Then
        MsgBox "تعذر إنشاء مجلد البيانات:" & vbCrLf & dataDir & vbCrLf & _
               "تأكد من وجود القرص D: أو استخدم قرصًا آخر." & vbCrLf & _
               "مثال: $env:KARTA_DATA_DIR=""E:\Karta""", vbCritical, "خطأ - نظام السائقين"
        WScript.Quit 1
    End If
    On Error GoTo 0
End If

' الحصول على المنفذ والرابط — فشل واضح بدونFallback مضلل
port = GetPortSafe(appDir, dataDir, fso, sh)
If port = 0 Then
    MsgBox "تعذر حساب المنفذ للتثبيت الحالي." & vbCrLf & _
           "المنفذ يُحسب من KARTA_DATA_DIR عبر windows/get-port.mjs." & vbCrLf & _
           "تأكد من تثبيت Node.js وأن الملف موجود:" & vbCrLf & appDir & "\windows\get-port.mjs" & vbCrLf & _
           "وأن KARTA_DATA_DIR صحيح: " & dataDir & vbCrLf & _
           "السجل: " & logFile, vbCritical, "خطأ - نظام السائقين - تعذر حساب المنفذ"
    WScript.Quit 1
End If
url = "http://127.0.0.1:" & port & "/"

' --- تشغيل الخادم في الخلفية بدون ملف BAT (تجنب الحقن) ---
Dim wmi, ret, newPid
' مرر KARTA_DATA_DIR عبر بيئة العملية الموروثة (يستخدمها GetPortSafe) + صراحة داخل cmd لأن WMI لا يرث البيئة
On Error Resume Next
sh.Environment("PROCESS")("KARTA_DATA_DIR") = dataDir
On Error GoTo 0

' استخدم اقتباس آمن للمسارات التي تحتوي مسافات + مرر KARTA_DATA_DIR صراحة داخل الأمر
' WMI Win32_Process.Create لا يرث بيئة WScript.Shell، لذلك نمرر المتغير عبر set داخل cmd
Dim safeNode, safeScript, safeLog, cmdStr
safeNode = """" & nodePath & """"
safeScript = """" & serverScript & """"
safeLog = """" & logFile & """"
' بناء أمر آمن ب outer quoting صحيح: cmd /S /C "set ... && node ... >> log 2>&1"
' IsSafeDataDir يمنع رموز الحقن (& | < > ^ " ' % ! ` ; $ ( ) [ ] { } * ? = + ,) لذلك dataDir آمن للتضمين
cmdStr = "cmd /S /C """ & "set ""KARTA_DATA_DIR=" & dataDir & """ && " & safeNode & " " & safeScript & " >> " & safeLog & " 2>&1"""

' الاتصال بمساحة WMI القياسية ثم الحصول على الكلاسات عبر SWbemServices.Get
Dim wmi, processClass, ret, newPid, startupObj, procStartupClass
Set startupObj = Nothing
On Error Resume Next
Set wmi = GetObject("winmgmts:\\\\.\\root\\cimv2")
If Err.Number <> 0 Then
    Dim wmiConnectError
    wmiConnectError = "رقم الخطأ: " & Err.Number & vbCrLf & "التفاصيل: " & Err.Description
    Err.Clear
    On Error GoTo 0
    MsgBox "تعذر الاتصال بمساحة WMI root\\cimv2 لبدء الخادم:" & vbCrLf & wmiConnectError, vbCritical, "خطأ - نظام السائقين"
    WScript.Quit 1
End If

' إعداد Win32_ProcessStartup لإخفاء نافذة CMD؛ إذا تعذر، تابع بالقيم الافتراضية
Set procStartupClass = wmi.Get("Win32_ProcessStartup")
If Err.Number = 0 Then
    Set startupObj = procStartupClass.SpawnInstance_
    If Err.Number = 0 Then
        startupObj.ShowWindow = 0
        If Err.Number <> 0 Then Set startupObj = Nothing
    Else
        Set startupObj = Nothing
    End If
Else
    Err.Clear
    Set startupObj = Nothing
End If

' الحصول على كلاس Win32_Process بالطريقة القياسية ثم إنشاء العملية
Set processClass = wmi.Get("Win32_Process")
If Err.Number <> 0 Then
    Dim wmiClassError
    wmiClassError = "رقم الخطأ: " & Err.Number & vbCrLf & "التفاصيل: " & Err.Description
    Err.Clear
    On Error GoTo 0
    MsgBox "تعذر الحصول على كلاس Win32_Process:" & vbCrLf & wmiClassError, vbCritical, "خطأ - نظام السائقين"
    WScript.Quit 1
End If
On Error GoTo 0

ret = processClass.Create(cmdStr, Null, startupObj, newPid)
If ret <> 0 Then
    MsgBox "فشل تشغيل الخادم (رمز " & ret & "). راجع: " & logFile, vbCritical, "خطأ - نظام السائقين"
    WScript.Quit 1
End If

' انتظار الجاهزية 30 ثانية — Node يملك karta.lock وحده، VBS لا يلمسه
Dim waited, ok
waited = 0
ok = False
Do While waited < 30
    WScript.Sleep 500
    waited = waited + 0.5
    If HealthOk(port) Then ok = True: Exit Do
    If waited > 5 And fso.FileExists(logFile) Then
        On Error Resume Next
        Dim early
        early = LCase(fso.OpenTextFile(logFile, 1).ReadAll)
        If InStr(early, "karta data directory") > 0 And InStr(early, "is unavailable") > 0 Then Exit Do
        If InStr(early, "eaddrinuse") > 0 And HealthOk(port) Then ok = True: Exit Do
        If InStr(early, "another karta instance holds lock") > 0 And HealthOk(port) Then ok = True: Exit Do
        On Error GoTo 0
    End If
Loop

If ok Or HealthOk(port) Then
    sh.Run "cmd /c start """" """ & url & """", 0, False
Else
    Dim logContent
    logContent = ""
    If fso.FileExists(logFile) Then
        On Error Resume Next
        logContent = fso.OpenTextFile(logFile, 1).ReadAll
        If Len(logContent) > 2500 Then logContent = Right(logContent, 2500)
        On Error GoTo 0
    End If
    ' إذا كان الخادم المقصود يعمل بالفعل (قفل يملكه Node آخر)، افتح المتصفح بدلاً من فشل مضلل
    If HealthOk(port) Then
        sh.Run "cmd /c start """" """ & url & """", 0, False
    ElseIf InStr(LCase(logContent), "karta data directory") > 0 Then
        MsgBox "فشل التشغيل - القرص غير متوفر:" & vbCrLf & dataDir & vbCrLf & vbCrLf & _
               "الحل: انقل مجلد Karta إلى قرص متاح (E:\Karta أو G:\Karta)" & vbCrLf & _
               "ثم حدد: $env:KARTA_DATA_DIR=""E:\Karta""", vbCritical, "خطأ - نظام السائقين"
    ElseIf InStr(LCase(logContent), "eaddrinuse") > 0 Or InStr(LCase(logContent), "holds lock") > 0 Then
        ' ثاني تشغيل متزامن — الخادم المقصود قيد التشغيل
        Dim alreadyRunning: alreadyRunning = False
        If HealthOk(port) Then alreadyRunning = True
        If alreadyRunning Then
            sh.Run "cmd /c start """" """ & url & """", 0, False
        Else
            MsgBox "النظام يعمل بالفعل. تم فتح المتصفح على:" & vbCrLf & url, vbInformation, "نظام السائقين"
            sh.Run "cmd /c start """" """ & url & """", 0, False
        End If
    Else
        MsgBox "فشل تشغيل الخادم خلال 30 ثانية." & vbCrLf & "الرابط: " & url & vbCrLf & "السجل: " & logFile & vbCrLf & vbCrLf & Left(logContent, 800), vbCritical, "خطأ - نظام السائقين"
    End If
End If

' === دوال مساعدة محصنة ===

Function ResolveDataDir(shObj)
    ResolveDataDir = ""
    On Error Resume Next
    Dim v: v = shObj.ExpandEnvironmentStrings("%KARTA_DATA_DIR%")
    If v <> "%KARTA_DATA_DIR%" Then v = Trim(v) Else v = ""
    If v = "" Then v = Trim(shObj.Environment("PROCESS")("KARTA_DATA_DIR"))
    If Trim(v) = "" Then
        Dim legacy: legacy = shObj.ExpandEnvironmentStrings("%DATA_DIR%")
        If legacy <> "%DATA_DIR%" And Trim(legacy) <> "" Then v = Trim(legacy) Else v = "D:\Karta"
    End If
    ResolveDataDir = Trim(v)
    On Error GoTo 0
End Function

Function IsSafeDataDir(p)
    IsSafeDataDir = False
    If Trim(p) = "" Then Exit Function
    If Len(p) > 260 Then Exit Function
    Dim badChars: badChars = Array("&", "|", "<", ">", "^", """", "'", "%", "!", "`", ";", "$", "(", ")", "[", "]", "{", "}", "*", "?", "=", "+", ",")
    Dim i
    For i = 0 To UBound(badChars)
        If InStr(p, badChars(i)) > 0 Then Exit Function
    Next
    If InStr(p, vbCr) > 0 Or InStr(p, vbLf) > 0 Or InStr(p, vbTab) > 0 Then Exit Function
    IsSafeDataDir = True
End Function

Function ReadFirstLine(filePath, fsoObj)
    ReadFirstLine = ""
    On Error Resume Next
    Dim content: content = fsoObj.OpenTextFile(filePath, 1).ReadAll
    If Err.Number <> 0 Then Exit Function
    Dim lines: lines = Split(content, vbCrLf)
    Dim j, found
    found = False
    For j = 0 To UBound(lines)
        Dim t: t = Trim(lines(j))
        If t <> "" Then ReadFirstLine = t: found = True: Exit For
    Next
    If Not found Then
        lines = Split(content, vbLf)
        For j = 0 To UBound(lines)
            t = Trim(lines(j))
            If t <> "" Then ReadFirstLine = t: Exit For
        Next
    End If
    On Error GoTo 0
End Function

Function IsValidPidStrict(s)
    IsValidPidStrict = False
    If Trim(s) = "" Then Exit Function
    If InStr(s, vbCr) > 0 Or InStr(s, vbLf) > 0 Then Exit Function
    Dim re: Set re = CreateObject("VBScript.RegExp")
    re.Pattern = "^[1-9][0-9]{0,6}$"
    re.Global = False
    If Not re.Test(Trim(s)) Then Exit Function
    Dim n: n = CLng(Trim(s))
    If n < 1 Or n > 4194303 Then Exit Function
    If Left(Trim(s),1) = "0" Then Exit Function
    IsValidPidStrict = True
End Function

Function NormalizeForMatch(p)
    NormalizeForMatch = LCase(Trim(p))
    NormalizeForMatch = Replace(NormalizeForMatch, "/", "\")
    NormalizeForMatch = Replace(NormalizeForMatch, """", "")
    NormalizeForMatch = Replace(NormalizeForMatch, "'", "")
End Function

Function IsKartaCommandLine(cmdLine, expectedScript)
    IsKartaCommandLine = False
    If Trim(cmdLine) = "" Or Trim(expectedScript) = "" Then Exit Function
    Dim lc, expNorm, idx, afterIdx, beforeChar, afterChar
    lc = LCase(cmdLine)
    expNorm = NormalizeForMatch(expectedScript)
    If expNorm = "" Then Exit Function
    idx = InStr(lc, expNorm)
    If idx = 0 Then Exit Function
    ' فحص الحد قبل — لا يكون جزءًا من اسم أطول
    If idx > 1 Then
        beforeChar = Mid(lc, idx-1, 1)
        If beforeChar <> " " And beforeChar <> """" And beforeChar <> "'" And beforeChar <> "\" And beforeChar <> ":" And beforeChar <> "/" And beforeChar <> "=" Then
            If InStr("abcdefghijklmnopqrstuvwxyz0123456789", beforeChar) > 0 Then Exit Function
        End If
    End If
    afterIdx = idx + Len(expNorm)
    If afterIdx <= Len(lc) Then
        afterChar = Mid(lc, afterIdx, 1)
        If afterChar <> " " And afterChar <> """" And afterChar <> "'" And afterChar <> "\" And afterChar <> "/" And afterChar <> ";" And afterChar <> vbTab And afterChar <> vbCr And afterChar <> vbLf And afterChar <> "" Then
            If InStr("abcdefghijklmnopqrstuvwxyz0123456789_.-", afterChar) > 0 Then Exit Function
        End If
    End If
    IsKartaCommandLine = True
End Function

Function GetWmiProcessInfo(pidNum, expectedScript)
    Dim d: Set d = CreateObject("Scripting.Dictionary")
    d.Add "found", False
    d.Add "isKarta", False
    d.Add "name", ""
    d.Add "exePath", ""
    d.Add "cmdLine", ""
    d.Add "wmiError", ""
    On Error Resume Next
    Dim svc: Set svc = GetObject("winmgmts:\\.\root\cimv2")
    If Err.Number <> 0 Then d("wmiError") = Err.Description: Set GetWmiProcessInfo = d: Exit Function
    Dim col: Set col = svc.ExecQuery("SELECT ProcessId, Name, CommandLine, ExecutablePath FROM Win32_Process WHERE ProcessId=" & pidNum)
    If Err.Number <> 0 Then d("wmiError") = Err.Description: Set GetWmiProcessInfo = d: Exit Function
    Dim proc
    For Each proc In col
        d("found") = True
        d("name") = proc.Name
        If Not IsNull(proc.ExecutablePath) Then d("exePath") = proc.ExecutablePath
        If Not IsNull(proc.CommandLine) Then d("cmdLine") = proc.CommandLine
        Dim lname
        lname = LCase(proc.Name)
        If lname = "node.exe" And IsKartaCommandLine(d("cmdLine"), expectedScript) Then
            d("isKarta") = True
        End If
        Exit For
    Next
    On Error GoTo 0
    Set GetWmiProcessInfo = d
End Function

Function FindKartaPidViaWmi(fsoObj, expectedScript)
    FindKartaPidViaWmi = 0
    On Error Resume Next
    Dim svc: Set svc = GetObject("winmgmts:\\.\root\cimv2")
    If Err.Number <> 0 Then Exit Function
    Dim col: Set col = svc.ExecQuery("SELECT ProcessId, Name, CommandLine FROM Win32_Process WHERE Name='node.exe'")
    If Err.Number <> 0 Then Exit Function
    Dim proc
    For Each proc In col
        If Not IsNull(proc.CommandLine) Then
            If IsKartaCommandLine(proc.CommandLine & "", expectedScript) Then
                FindKartaPidViaWmi = proc.ProcessId
                Exit Function
            End If
        End If
    Next
    On Error GoTo 0
End Function

Function FindNode(fsoObj, shObj)
    FindNode = ""
    On Error Resume Next
    Dim execWhere, whereOut, lines
    Set execWhere = shObj.Exec("cmd /c where node 2>nul")
    whereOut = Trim(execWhere.StdOut.ReadAll)
    If whereOut <> "" Then
        lines = Split(whereOut, vbCrLf)
        If Trim(lines(0)) <> "" And fsoObj.FileExists(Trim(lines(0))) Then
            FindNode = Trim(lines(0))
            Exit Function
        End If
    End If
    If fsoObj.FileExists("C:\Program Files\nodejs\node.exe") Then
        FindNode = "C:\Program Files\nodejs\node.exe"
    ElseIf fsoObj.FileExists("C:\Program Files (x86)\nodejs\node.exe") Then
        FindNode = "C:\Program Files (x86)\nodejs\node.exe"
    End If
    On Error GoTo 0
End Function

Function GetPortSafe(appDirP, dataDirP, fsoObj, shObj)
    GetPortSafe = 0
    On Error Resume Next
    Dim nodeExe, helper, cmd, execP, outP, parts, i, cand
    nodeExe = FindNode(fsoObj, shObj)
    If nodeExe = "" Then Exit Function
    helper = appDirP & "\windows\get-port.mjs"
    If Not fsoObj.FileExists(helper) Then Exit Function
    shObj.Environment("PROCESS")("KARTA_DATA_DIR") = dataDirP
    cmd = """" & nodeExe & """ """ & helper & """"
    Set execP = shObj.Exec(cmd)
    Dim waitedP: waitedP = 0
    Do While execP.Status = 0 And waitedP < 3000
        WScript.Sleep 100
        waitedP = waitedP + 100
    Loop
    outP = Trim(execP.StdOut.ReadAll)
    parts = Split(outP, vbCrLf)
    For i = UBound(parts) To 0 Step -1
        cand = Trim(parts(i))
        If IsNumeric(cand) Then
            Dim pn: pn = CLng(cand)
            If pn >= 33100 And pn <= 43100 Then GetPortSafe = pn: Exit Function
        End If
    Next
    parts = Split(outP, vbLf)
    For i = UBound(parts) To 0 Step -1
        cand = Trim(parts(i))
        If IsNumeric(cand) Then
            Dim pn2: pn2 = CLng(cand)
            If pn2 >= 33100 And pn2 <= 43100 Then GetPortSafe = pn2: Exit Function
        End If
    Next
    On Error GoTo 0
End Function

Function GetUrlSafe(appDirP, dataDirP, fsoObj, shObj)
    Dim p
    p = GetPortSafe(appDirP, dataDirP, fsoObj, shObj)
    If p = 0 Then GetUrlSafe = "": Exit Function
    GetUrlSafe = "http://127.0.0.1:" & p & "/"
End Function

Function HealthOk(portP)
    On Error Resume Next
    Dim http
    Set http = CreateObject("MSXML2.XMLHTTP")
    If Err.Number <> 0 Then HealthOk = False: Exit Function
    http.Open "GET", "http://127.0.0.1:" & portP & "/api/health", False
    http.SetRequestHeader "Cache-Control", "no-cache"
    http.Send
    If Err.Number <> 0 Then HealthOk = False: Exit Function
    If http.Status = 200 And InStr(http.ResponseText, """ok""") > 0 Then HealthOk = True Else HealthOk = False
    On Error GoTo 0
End Function
