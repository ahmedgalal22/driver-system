' إيقاف نظام السائقين - يوقف خادم Node.js بأمان (مُحصن)
' الحماية: تحقق ملكية PID عبر WMI Win32_Process بالمسار الدقيق قبل أي إيقاف، بدون إيقاف جماعي
' الملكية: Node وحده يملك karta.lock — Stop يحذف فقط بعد تأكد من الإيقاف والملكية

Option Explicit
Dim fso, sh, dataDir, pidFile, lockFile, logFile, appDir, serverScript
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

' تحديد مجلد التطبيق للمسار الدقيق
Dim scriptDir: scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
If LCase(fso.GetFileName(scriptDir)) = "windows" Then
    appDir = fso.GetParentFolderName(scriptDir)
Else
    appDir = scriptDir
End If
serverScript = appDir & "\server\index.js"

' تحديد مجلد البيانات مع التحقق
dataDir = ResolveDataDir(sh)
If dataDir = "" Then dataDir = "D:\Karta"
If Not IsSafeDataDir(dataDir) Then
    MsgBox "مسار البيانات غير آمن:" & vbCrLf & dataDir, vbCritical, "خطأ - إيقاف نظام السائقين"
    WScript.Quit 1
End If

pidFile = dataDir & "\karta.pid"
lockFile = dataDir & "\karta.lock"
logFile = dataDir & "\karta-launcher.log"

If Not fso.FileExists(pidFile) Then
    ' لا يوجد ملف PID - حاول اكتشاف الخادم عبر WMI بالمسار الدقيق (بدون إيقاف جماعي)
    Dim port, health, discovered
    port = GetPortForStopSafe(dataDir, fso, sh)
    If port <> 0 Then health = HealthOk(port) Else health = False
    discovered = FindKartaPidViaWmi(fso, serverScript)
    If discovered <> 0 And health Then
        Dim infoD: Set infoD = GetWmiProcessInfo(discovered, serverScript)
        If infoD("isKarta") Then
            Dim ans
            ans = MsgBox("النظام قيد التشغيل (PID " & discovered & ") لكن ملف التعريف مفقود." & vbCrLf & _
                         "المسار: " & infoD("exePath") & vbCrLf & vbCrLf & _
                         "هل تريد إيقاف هذه العملية المحددة بأمان؟" & vbCrLf & _
                         "(لن يتم إيقاف عمليات Node الأخرى)", vbYesNo + vbQuestion, "إيقاف نظام السائقين")
            If ans = vbYes Then
                Dim r: r = SafeKillPid(discovered, fso, serverScript)
                If r Then
                    MsgBox "تم إيقاف نظام السائقين (PID " & discovered & ").", vbInformation, "تم الإيقاف - نظام السائقين"
                    ' احذف القفل فقط إذا كان يخص هذا PID (ملكية بعد الإيقاف)
                    On Error Resume Next
                    If fso.FileExists(lockFile) Then
                        Dim lp: lp = ExtractPidFromLock(lockFile, fso)
                        If lp = CStr(discovered) Then fso.DeleteFile lockFile, True
                    End If
                    On Error GoTo 0
                Else
                    MsgBox "تعذر إيقاف العملية " & discovered & ". جرب كمسؤول.", vbCritical, "خطأ - إيقاف نظام السائقين"
                End If
            End If
            WScript.Quit 0
        End If
    End If
    If health Then
        MsgBox "النظام يستجيب على المنفذ " & port & " لكن بدون ملف PID قابل للتحقق." & vbCrLf & _
               "لن يتم إيقاف أي عملية تلقائيًا حفاظًا على السلامة." & vbCrLf & _
               "أغلق النظام من مدير المهام (ابحث عن node.exe مع " & serverScript & ") أو أعد تشغيل الحاسوب.", vbExclamation, "إيقاف نظام السائقين - تحقق يدوي مطلوب"
        WScript.Quit 0
    End If
    MsgBox "النظام غير قيد التشغيل (لا يوجد ملف: " & pidFile & ").", vbInformation, "إيقاف نظام السائقين"
    WScript.Quit 0
End If

Dim pidContent, pidNum
pidContent = ReadFirstLine(pidFile, fso)

If Not IsValidPidStrict(pidContent) Then
    Dim hPort: hPort = GetPortForStopSafe(dataDir, fso, sh)
    Dim hOk: hOk = False
    If hPort <> 0 Then hOk = HealthOk(hPort)
    If hOk Then
        Dim disc2: disc2 = FindKartaPidViaWmi(fso, serverScript)
        If disc2 <> 0 Then
            MsgBox "ملف التعريف تالف لكن الخادم يعمل (PID " & disc2 & ")." & vbCrLf & _
                   "سيتم تنظيف الملف التالف. استخدم الإيقاف مرة أخرى لإيقاف " & disc2 & ".", vbExclamation, "إيقاف نظام السائقين"
            On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
            WScript.Quit 0
        End If
    End If
    MsgBox "ملف التعريف تالف: " & pidFile & vbCrLf & "المحتوى: " & Left(pidContent, 100) & vbCrLf & "سيتم حذفه.", vbExclamation, "إيقاف نظام السائقين"
    On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
    If fso.FileExists(lockFile) Then
        Dim lc0: lc0 = ExtractPidFromLock(lockFile, fso)
        If Not IsValidPidStrict(lc0) Then On Error Resume Next: fso.DeleteFile lockFile, True: On Error GoTo 0
    End If
    WScript.Quit 0
End If

pidNum = CLng(pidContent)

' تحقق الملكية عبر WMI بالمسار الدقيق قبل أي إجراء
Dim procInfo: Set procInfo = GetWmiProcessInfo(pidNum, serverScript)

If procInfo("wmiError") <> "" Then
    MsgBox "تعذر التحقق من ملكية العملية PID " & pidNum & " - خطأ WMI:" & vbCrLf & procInfo("wmiError") & vbCrLf & vbCrLf & _
           "لن يتم إيقاف أي عملية تلقائيًا." & vbCrLf & "شغل الإيقاف كمسؤول أو استخدم مدير المهام.", vbExclamation, "نظام السائقين - تعذر التحقق"
    WScript.Quit 1
End If

If Not procInfo("found") Then
    MsgBox "العملية " & pidNum & " غير موجودة بالفعل. سيتم تنظيف الملف.", vbInformation, "إيقاف نظام السائقين"
    On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
    If fso.FileExists(lockFile) Then
        Dim lc1: lc1 = ExtractPidFromLock(lockFile, fso)
        If lc1 = CStr(pidNum) Then On Error Resume Next: fso.DeleteFile lockFile, True: On Error GoTo 0
    End If
    WScript.Quit 0
End If

If Not procInfo("isKarta") Then
    MsgBox "العملية " & pidNum & " لا تخص نظام السائقين ولن يتم إيقافها." & vbCrLf & _
           "اسم العملية: " & procInfo("name") & vbCrLf & _
           "المسار: " & procInfo("exePath") & vbCrLf & _
           "سطر الأوامر: " & Left(procInfo("cmdLine"), 200) & vbCrLf & vbCrLf & _
           "هذا يحدث عند إعادة استخدام PID بعد تعطل أو من نظام آخر." & vbCrLf & _
           "سيتم حذف الملف التالف فقط.", vbExclamation, "نظام السائقين - عملية غير مالكة"
    On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
    WScript.Quit 0
End If

' العملية مؤكدة أنها Karta لهذا التثبيت - إيقاف آمن عبر PID فقط (بدون /T؟ نحتفظ بـ /T لكن بعد تحقق صارم)
Dim ret
ret = SafeKillPid(pidNum, fso, serverScript)

If Not ret Then
    MsgBox "تعذر إيقاف الخادم (PID " & pidNum & ")." & vbCrLf & _
           "العملية: " & procInfo("name") & " - " & procInfo("exePath") & vbCrLf & _
           "جرب تشغيل ""إيقاف نظام السائقين"" كمسؤول أو أعد تشغيل الحاسوب.", vbCritical, "خطأ - إيقاف نظام السائقين"
    WScript.Quit 1
End If

' نجح الإيقاف - نظف الملفات المملوكة فقط (تحقق من pid في القفل)
On Error Resume Next
fso.DeleteFile pidFile, True
If fso.FileExists(lockFile) Then
    Dim lc2: lc2 = ExtractPidFromLock(lockFile, fso)
    If lc2 = CStr(pidNum) Then fso.DeleteFile lockFile, True
End If
On Error GoTo 0

MsgBox "تم إيقاف نظام السائقين بنجاح." & vbCrLf & "يمكنك الآن إغلاق المتصفح أو إعادة تشغيل النظام.", vbInformation, "تم الإيقاف - نظام السائقين"

' === دوال مساعدة ===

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
    Dim j
    For j = 0 To UBound(lines)
        Dim t: t = Trim(lines(j))
        If t <> "" Then ReadFirstLine = t: Exit For
    Next
    If ReadFirstLine = "" Then
        lines = Split(content, vbLf)
        For j = 0 To UBound(lines)
            t = Trim(lines(j))
            If t <> "" Then ReadFirstLine = t: Exit For
        Next
    End If
    On Error GoTo 0
End Function

Function ExtractPidFromLock(lockPath, fsoObj)
    ExtractPidFromLock = ""
    On Error Resume Next
    Dim raw: raw = fsoObj.OpenTextFile(lockPath, 1).ReadAll
    If Err.Number <> 0 Then Exit Function
    ' حاول JSON: "pid":1234
    Dim re: Set re = CreateObject("VBScript.RegExp")
    re.Pattern = """pid""\s*:\s*([0-9]+)"
    re.Global = False
    re.IgnoreCase = True
    Dim m: Set m = re.Execute(raw)
    If m.Count > 0 Then
        ExtractPidFromLock = m(0).SubMatches(0)
        Exit Function
    End If
    ' fallback: legacy single line PID
    ExtractPidFromLock = ReadFirstLine(lockPath, fsoObj)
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
    Dim expNorm, lc, idx, afterIdx, beforeChar, afterChar
    expNorm = NormalizeForMatch(expectedScript)
    If expNorm = "" Then Exit Function
    lc = LCase(cmdLine)
    idx = InStr(lc, expNorm)
    If idx = 0 Then Exit Function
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

Function SafeKillPid(pidNum, fsoObj, expectedScript)
    SafeKillPid = False
    On Error Resume Next
    ' تحقق مرة أخيرة قبل القتل أن المسار لا يزال مطابقًا (يمنع قتل عملية أعيد استخدام PID لها)
    Dim preInfo: Set preInfo = GetWmiProcessInfo(pidNum, expectedScript)
    If preInfo("wmiError") <> "" Then Exit Function
    If Not preInfo("found") Or Not preInfo("isKarta") Then Exit Function
    Dim ret: ret = sh.Run("cmd /c taskkill /PID " & pidNum & " /F", 0, True)
    ' إزالة /T لتجنب قتل شجرة أبناء غير ذات صلة — /F وحده يكفي لخادم Node
    WScript.Sleep 800
    Dim info: Set info = GetWmiProcessInfo(pidNum, expectedScript)
    If info("wmiError") <> "" Then
        If ret = 0 Then SafeKillPid = True
        Exit Function
    End If
    If Not info("found") Then SafeKillPid = True Else SafeKillPid = False
    On Error GoTo 0
End Function

Function GetPortForStopSafe(dataDirP, fsoObj, shObj)
    GetPortForStopSafe = 0
    On Error Resume Next
    Dim sDir, aDir, nodeExe, helper, cmd, execP, outP, parts, i, cand
    sDir = fsoObj.GetParentFolderName(WScript.ScriptFullName)
    If LCase(fsoObj.GetFileName(sDir)) = "windows" Then
        aDir = fsoObj.GetParentFolderName(sDir)
    Else
        aDir = sDir
    End If
    nodeExe = FindNodeForStop(fsoObj, shObj)
    If nodeExe = "" Then Exit Function
    helper = aDir & "\windows\get-port.mjs"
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
            If pn >= 33100 And pn <= 43100 Then GetPortForStopSafe = pn: Exit Function
        End If
    Next
    parts = Split(outP, vbLf)
    For i = UBound(parts) To 0 Step -1
        cand = Trim(parts(i))
        If IsNumeric(cand) Then
            Dim pn2: pn2 = CLng(cand)
            If pn2 >= 33100 And pn2 <= 43100 Then GetPortForStopSafe = pn2: Exit Function
        End If
    Next
    On Error GoTo 0
End Function

Function FindNodeForStop(fsoObj, shObj)
    FindNodeForStop = ""
    On Error Resume Next
    Dim execWhere, whereOut, lines
    Set execWhere = shObj.Exec("cmd /c where node 2>nul")
    whereOut = Trim(execWhere.StdOut.ReadAll)
    If whereOut <> "" Then
        lines = Split(whereOut, vbCrLf)
        If Trim(lines(0)) <> "" And fsoObj.FileExists(Trim(lines(0))) Then
            FindNodeForStop = Trim(lines(0))
            Exit Function
        End If
    End If
    If fsoObj.FileExists("C:\Program Files\nodejs\node.exe") Then FindNodeForStop = "C:\Program Files\nodejs\node.exe"
    On Error GoTo 0
End Function

Function HealthOk(portP)
    On Error Resume Next
    Dim http
    Set http = CreateObject("MSXML2.XMLHTTP")
    http.Open "GET", "http://127.0.0.1:" & portP & "/api/health", False
    http.Send
    If Err.Number <> 0 Then HealthOk = False: Exit Function
    If http.Status = 200 Then HealthOk = True Else HealthOk = False
    On Error GoTo 0
End Function
