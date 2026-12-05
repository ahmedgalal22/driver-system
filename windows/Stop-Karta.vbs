' إيقاف نظام السائقين - يوقف خادم Node.js بأمان
Option Explicit
Dim fso, sh, dataDir, pidFile, logFile
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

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

If Not fso.FileExists(pidFile) Then
    ' لا يوجد ملف PID - حاول إيقاف عبر المنفذ (ابحث عن node)
    Dim port, url, health
    port = GetPortForStop(dataDir, fso, sh)
    If port <> 0 Then
        health = HealthOk(port)
        If health Then
            ' الخادم يعمل لكن بدون PID - نحاول إيقاف عبر taskkill node
            Dim answer1
            answer1 = MsgBox("النظام قيد التشغيل لكن ملف التعريف غير موجود." & vbCrLf & "هل تريد محاولة إيقاف جميع عمليات Node؟", vbYesNo + vbQuestion, "إيقاف نظام السائقين")
            If answer1 = vbYes Then
                On Error Resume Next
                sh.Run "cmd /c taskkill /IM node.exe /F 2>nul", 0, True
                MsgBox "تم إرسال أمر الإيقاف. إذا استمرت النافذة، أعد تشغيل الحاسوب.", vbInformation, "إيقاف نظام السائقين"
            End If
            WScript.Quit 0
        End If
    End If
    MsgBox "النظام غير قيد التشغيل (لا يوجد ملف: " & pidFile & ").", vbInformation, "إيقاف نظام السائقين"
    WScript.Quit 0
End If

Dim pidContent, pidNum
On Error Resume Next
pidContent = Trim(fso.OpenTextFile(pidFile, 1).ReadAll)
On Error GoTo 0

If Not IsNumeric(pidContent) Then
    MsgBox "ملف التعريف تالف: " & pidFile & vbCrLf & "سيتم حذفه.", vbExclamation, "إيقاف نظام السائقين"
    On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
    WScript.Quit 0
End If

pidNum = CLng(pidContent)

' تأكد أن العملية موجودة
Dim execCheck, outCheck, found
Set execCheck = sh.Exec("cmd /c tasklist /FI ""PID eq " & pidNum & """ /NH")
outCheck = execCheck.StdOut.ReadAll
found = (InStr(outCheck, CStr(pidNum)) > 0)

If Not found Then
    MsgBox "العملية " & pidNum & " غير موجودة بالفعل. سيتم تنظيف الملف.", vbInformation, "إيقاف نظام السائقين"
    On Error Resume Next: fso.DeleteFile pidFile, True: On Error GoTo 0
    WScript.Quit 0
End If

' إيقاف العملية
Dim ret
On Error Resume Next
ret = sh.Run("cmd /c taskkill /PID " & pidNum & " /T /F", 0, True)
WScript.Sleep 800
' تحقق من الإيقاف
Set execCheck = sh.Exec("cmd /c tasklist /FI ""PID eq " & pidNum & """ /NH")
outCheck = execCheck.StdOut.ReadAll
found = (InStr(outCheck, CStr(pidNum)) > 0)
On Error GoTo 0

If found Then
    ' فشل الإيقاف العادي - جرب taskkill node
    sh.Run "cmd /c taskkill /IM node.exe /F 2>nul", 0, True
    WScript.Sleep 500
    Set execCheck = sh.Exec("cmd /c tasklist /FI ""PID eq " & pidNum & """ /NH")
    outCheck = execCheck.StdOut.ReadAll
    found = (InStr(outCheck, CStr(pidNum)) > 0)
    If found Then
        MsgBox "تعذر إيقاف الخادم (PID " & pidNum & "). جرب إعادة تشغيل الحاسوب أو تشغيل كمسؤول.", vbCritical, "خطأ - إيقاف نظام السائقين"
        WScript.Quit 1
    End If
End If

On Error Resume Next
fso.DeleteFile pidFile, True
On Error GoTo 0

MsgBox "تم إيقاف نظام السائقين بنجاح." & vbCrLf & "يمكنك الآن إغلاق المتصفح أو إعادة تشغيل النظام.", vbInformation, "تم الإيقاف - نظام السائقين"

' === دوال مساعدة ===
Function GetPortForStop(dataDirP, fsoObj, shObj)
    GetPortForStop = 0
    On Error Resume Next
    Dim scriptDir, appDir, nodeExe, helper, cmd, execP, outP, parts, i, cand
    scriptDir = fsoObj.GetParentFolderName(WScript.ScriptFullName)
    If LCase(fsoObj.GetFileName(scriptDir)) = "windows" Then
        appDir = fsoObj.GetParentFolderName(scriptDir)
    Else
        appDir = scriptDir
    End If
    nodeExe = FindNodeForStop(fsoObj, shObj)
    If nodeExe = "" Then Exit Function
    helper = appDir & "\windows\get-port.mjs"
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
        If IsNumeric(cand) Then GetPortForStop = CLng(cand): Exit Function
    Next
    parts = Split(outP, vbLf)
    For i = UBound(parts) To 0 Step -1
        cand = Trim(parts(i))
        If IsNumeric(cand) Then GetPortForStop = CLng(cand): Exit Function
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
