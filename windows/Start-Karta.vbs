' نظام السائقين - مشغل Windows الصامت
' يبدأ خادم Node.js في الخلفية بدون نافذة، يمنع التكرار، ويفتح المتصفح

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

' تحديد مجلد البيانات
dataDir = sh.ExpandEnvironmentStrings("%KARTA_DATA_DIR%")
If dataDir = "%KARTA_DATA_DIR%" Then dataDir = ""
dataDir = Trim(dataDir)
If dataDir = "" Then
    On Error Resume Next
    dataDir = Trim(sh.Environment("PROCESS")("KARTA_DATA_DIR"))
    On Error GoTo 0
End If
If Trim(dataDir) = "" Then
    Dim legacy
    legacy = sh.ExpandEnvironmentStrings("%DATA_DIR%")
    If legacy <> "%DATA_DIR%" And Trim(legacy) <> "" Then
        dataDir = Trim(legacy)
    Else
        dataDir = "D:\Karta"
    End If
End If

pidFile = dataDir & "\karta.pid"
logFile = dataDir & "\karta-launcher.log"

' --- منع التكرار عبر ملف PID ---
If fso.FileExists(pidFile) Then
    On Error Resume Next
    Dim pidContent, pidNum, execCheck, outCheck
    pidContent = Trim(fso.OpenTextFile(pidFile, 1).ReadAll)
    If IsNumeric(pidContent) Then
        pidNum = CLng(pidContent)
        Set execCheck = sh.Exec("cmd /c tasklist /FI ""PID eq " & pidNum & """ /NH")
        outCheck = execCheck.StdOut.ReadAll
        If InStr(outCheck, CStr(pidNum)) > 0 Then
            ' يعمل بالفعل
            Dim existingUrl
            existingUrl = GetUrl(appDir, dataDir, fso, sh)
            If existingUrl = "" Then existingUrl = "http://127.0.0.1:33100/"
            sh.Run "cmd /c start """" """ & existingUrl & """", 0, False
            WScript.Quit 0
        Else
            fso.DeleteFile pidFile, True
        End If
    End If
    On Error GoTo 0
End If

' فحص سريع: هل المنفذ يستجيب بالفعل؟
Dim quickPort, quickUrl
quickPort = GetPort(appDir, dataDir, fso, sh)
If quickPort <> 0 Then
    quickUrl = "http://127.0.0.1:" & quickPort & "/"
    If HealthOk(quickPort) Then
        sh.Run "cmd /c start """" """ & quickUrl & """", 0, False
        WScript.Quit 0
    End If
End If

' --- البحث عن Node ---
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

' الحصول على المنفذ والرابط
port = GetPort(appDir, dataDir, fso, sh)
If port = 0 Then port = 33100
url = "http://127.0.0.1:" & port & "/"

serverScript = appDir & "\server\index.js"

' --- تشغيل الخادم في الخلفية ---
Dim tempBat, batFile, wmi, ret, newPid
tempBat = fso.GetSpecialFolder(2) & "\karta-start-" & CLng(Rnd*1000000) & ".bat"
Set batFile = fso.CreateTextFile(tempBat, True)
batFile.WriteLine "@echo off"
batFile.WriteLine "set KARTA_DATA_DIR=" & dataDir
batFile.WriteLine """" & nodePath & """ """ & serverScript & """ >> """ & logFile & """ 2>&1"
batFile.Close

Set wmi = GetObject("winmgmts:\\.\root\cimv2:Win32_Process")
ret = wmi.Create("cmd /c """ & tempBat & """", Null, Null, newPid)
If ret <> 0 Then
    MsgBox "فشل تشغيل الخادم (رمز " & ret & "). راجع: " & logFile, vbCritical, "خطأ - نظام السائقين"
    On Error Resume Next: fso.DeleteFile tempBat, True: On Error GoTo 0
    WScript.Quit 1
End If

' انتظار الجاهزية 30 ثانية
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
        On Error GoTo 0
    End If
Loop

On Error Resume Next
WScript.Sleep 600
fso.DeleteFile tempBat, True
On Error GoTo 0

If ok Then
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
    If InStr(LCase(logContent), "karta data directory") > 0 Then
        MsgBox "فشل التشغيل - القرص غير متوفر:" & vbCrLf & dataDir & vbCrLf & vbCrLf & _
               "الحل: انقل مجلد Karta إلى قرص متاح (E:\Karta أو G:\Karta)" & vbCrLf & _
               "ثم حدد: $env:KARTA_DATA_DIR=""E:\Karta""", vbCritical, "خطأ - نظام السائقين"
    ElseIf InStr(LCase(logContent), "eaddrinuse") > 0 Then
        MsgBox "النظام يعمل بالفعل. تم فتح المتصفح على:" & vbCrLf & url, vbInformation, "نظام السائقين"
        sh.Run "cmd /c start """" """ & url & """", 0, False
    Else
        MsgBox "فشل تشغيل الخادم خلال 30 ثانية." & vbCrLf & "الرابط: " & url & vbCrLf & "السجل: " & logFile & vbCrLf & vbCrLf & Left(logContent, 800), vbCritical, "خطأ - نظام السائقين"
    End If
End If

' === دوال مساعدة ===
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

Function GetPort(appDirP, dataDirP, fsoObj, shObj)
    GetPort = 0
    On Error Resume Next
    Dim nodeExe, helper, cmd, execP, outP, parts, i, cand
    nodeExe = FindNode(fsoObj, shObj)
    If nodeExe = "" Then Exit Function
    helper = appDirP & "\windows\get-port.mjs"
    If Not fsoObj.FileExists(helper) Then Exit Function
    cmd = "cmd /c set KARTA_DATA_DIR=" & dataDirP & " && """ & nodeExe & """ """ & helper & """ 2>nul"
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
        If IsNumeric(cand) Then GetPort = CLng(cand): Exit Function
    Next
    parts = Split(outP, vbLf)
    For i = UBound(parts) To 0 Step -1
        cand = Trim(parts(i))
        If IsNumeric(cand) Then GetPort = CLng(cand): Exit Function
    Next
    On Error GoTo 0
End Function

Function GetUrl(appDirP, dataDirP, fsoObj, shObj)
    Dim p
    p = GetPort(appDirP, dataDirP, fsoObj, shObj)
    If p = 0 Then GetUrl = "": Exit Function
    GetUrl = "http://127.0.0.1:" & p & "/"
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
